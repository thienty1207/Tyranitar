import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { redactSensitiveText } from "../state/redaction";
import { ensureGraphifyRuntime, graphifyRuntimeStatus, type GraphifyRuntimeStatus } from "../setup/graphify-runtime";
import { ensureGraphifyOutputExcluded } from "../setup/project-excludes";

const MAX_QUERY_CHARS = 600;
const MAX_QUERY_CONTEXT_CHARS = 3_000;
const MAX_PROCESS_OUTPUT_CHARS = 16_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const NO_MATCH_EXIT_CODES = new Set([3, 4]);
const GRAPHIFY_CACHE_FILE = ".tyrant-fingerprint.json";
const GRAPHIFY_LOCK_FILE = ".tyrant-refresh.lock";
// These paths contain Tyrant-installed adapters and bundled skills, not the host project's application code.
const TYRANT_ARTIFACT_EXCLUDES = [".tyrant", ".agents/skills", ".opencode/plugins"] as const;
const SECRET_ENVIRONMENT_KEY = /(?:API[_-]?KEY|(?:^|[_-])(?:ACCESS[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|AUTH[_-]?TOKEN|SESSION[_-]?TOKEN|TOKEN|KEY|SECRET|PASSWORD|CREDENTIALS?)(?:$|[_-])|BASE[_-]?URL)/i;

export type GraphifyInvocation = {
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
};

export type GraphifyRunResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type GraphifyRunner = (invocation: GraphifyInvocation) => Promise<GraphifyRunResult>;

export type GraphifyContextResult = {
  status: "ready" | "incomplete" | "unavailable" | "not_required";
  mapStatus: "current" | "stale" | "missing" | "unsafe";
  context: string;
  references: string[];
  errorCode?: string;
  cacheHit?: boolean;
};

type GraphifyProviderOptions = {
  projectRoot?: string;
  /** Set null in tests or setup checks to represent a missing Graphify executable. */
  executable?: string | null;
  timeoutMs?: number;
  runner?: GraphifyRunner;
  runtimeStatus?: (signal?: AbortSignal) => Promise<GraphifyRuntimeStatus>;
  ensureRuntime?: (signal?: AbortSignal) => Promise<GraphifyRuntimeStatus & { status: "ready" }>;
};

function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

function isWithin(parent: string, candidate: string) {
  const pathFromParent = relative(parent, candidate);
  return pathFromParent === "" || (!pathFromParent.startsWith(`..${sep}`) && pathFromParent !== ".." && !isAbsolute(pathFromParent));
}

function boundedText(value: string, max: number) {
  const clean = redactSensitiveText(value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ").trim());
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function childEnvironment(projectRoot: string) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !SECRET_ENVIRONMENT_KEY.test(key)) env[key] = value;
  }
  env.GRAPHIFY_BACKEND = "none";
  env.GRAPHIFY_OUT = resolve(projectRoot, "graphify-out");
  env.GRAPHIFY_QUERY_LOG_DISABLE = "1";
  return env;
}

async function readBounded(stream: ReadableStream<Uint8Array>, maxChars: number) {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let output = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (output.length < maxChars) {
        output += decoder.decode(value, { stream: true });
        if (output.length > maxChars) output = output.slice(0, maxChars);
      }
    }
    output += decoder.decode();
    return output.slice(0, maxChars);
  } finally {
    reader.releaseLock();
  }
}

async function spawnGraphify(invocation: GraphifyInvocation): Promise<GraphifyRunResult> {
  const child = Bun.spawn([invocation.executable, ...invocation.args], {
    cwd: invocation.cwd,
    env: invocation.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  const abort = () => {
    timedOut = true;
    try { child.kill(); } catch { /* The process may exit while cancellation is delivered. */ }
  };
  invocation.signal?.addEventListener("abort", abort, { once: true });
  if (invocation.signal?.aborted) abort();
  const timer = setTimeout(() => {
    abort();
  }, invocation.timeoutMs);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      readBounded(child.stdout, MAX_PROCESS_OUTPUT_CHARS),
      readBounded(child.stderr, MAX_PROCESS_OUTPUT_CHARS),
    ]);
    return { exitCode, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
    invocation.signal?.removeEventListener("abort", abort);
  }
}

function excludedFingerprintPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return normalized === ".git" || normalized.startsWith(".git/")
    || normalized === "node_modules" || normalized.startsWith("node_modules/")
    || normalized === "graphify-out" || normalized.startsWith("graphify-out/")
    || [".tyrant/", ".agents/skills/", ".opencode/plugins/", ".claude/skills/", ".codex/skills/"]
      .some((prefix) => normalized.startsWith(prefix));
}

async function runGit(projectRoot: string, args: string[], signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) return undefined;
  let child: ReturnType<typeof Bun.spawn>;
  try { child = Bun.spawn(["git", ...args], { cwd: projectRoot, stdin: "ignore", stdout: "pipe", stderr: "ignore" }); }
  catch { return undefined; }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* process exited */ } }, 1_500);
  const abort = () => { timedOut = true; try { child.kill(); } catch { /* process exited */ } };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    if (!child.stdout || typeof child.stdout === "number") return undefined;
    const [exitCode, output] = await Promise.all([child.exited, readBounded(child.stdout, 1_000_000)]);
    return exitCode === 0 && !timedOut ? output : undefined;
  } catch { return undefined; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}

async function walkFingerprint(root: string, signal?: AbortSignal): Promise<string | undefined> {
  const hash = createHash("sha256");
  let files = 0;
  let bytes = 0;
  const walk = async (directory: string, prefix = "") => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (signal?.aborted) throw new Error("fingerprint_cancelled");
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (excludedFingerprintPath(rel)) continue;
      const path = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("fingerprint_symlink");
      if (entry.isDirectory()) await walk(path, rel);
      else if (entry.isFile()) {
        const info = await lstat(path);
        if (info.size > 20_000_000 || ++files > 20_000) throw new Error("fingerprint_limit");
        const content = await readFile(path);
        bytes += content.length;
        if (bytes > 100_000_000) throw new Error("fingerprint_limit");
        hash.update(rel).update("\0").update(content).update("\0");
      }
    }
  };
  try { await walk(root); return hash.digest("hex"); } catch { return undefined; }
}

async function sourceFingerprint(projectRoot: string, signal?: AbortSignal): Promise<string | undefined> {
  const head = await runGit(projectRoot, ["rev-parse", "HEAD"], signal);
  const status = await runGit(projectRoot, ["status", "--porcelain=v1", "--untracked-files=all", "-z"], signal);
  if (head === undefined || status === undefined) return walkFingerprint(projectRoot, signal);
  const paths = status.split("\0").filter(Boolean).map((entry) => entry.slice(3)).filter((path) => path && !excludedFingerprintPath(path));
  const hash = createHash("sha256").update(head.trim()).update("\0").update(status);
  let bytes = 0;
  for (const path of [...new Set(paths)].sort()) {
    try {
      const absolute = resolve(projectRoot, path);
      if (!isWithin(projectRoot, absolute)) return undefined;
      const info = await lstat(absolute);
      if (info.isSymbolicLink() || info.isDirectory() || !info.isFile() || info.size > 20_000_000) return undefined;
      const content = await readFile(absolute);
      bytes += content.length;
      if (bytes > 100_000_000) return undefined;
      hash.update(path).update("\0").update(content).update("\0");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") hash.update(path).update("\0missing\0");
      else return undefined;
    }
  }
  return hash.digest("hex");
}

async function readCurrentGraph(graphPath: string): Promise<{ bytes?: Uint8Array; errorCode?: string }> {
  try {
    const info = await Bun.file(graphPath).stat();
    if (!info.isFile() || info.size === 0) return { errorCode: "graph_empty" };
    if (info.size > 100_000_000) return { errorCode: "graph_too_large" };
    const bytes = new Uint8Array(await Bun.file(graphPath).arrayBuffer());
    const graph = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (typeof graph !== "object" || graph === null || Array.isArray(graph) || Object.keys(graph).length === 0) return { errorCode: "graph_invalid" };
    const nodes = (graph as Record<string, unknown>).nodes;
    if (!(Array.isArray(nodes) ? nodes.length > 0 : typeof nodes === "object" && nodes !== null && Object.keys(nodes).length > 0)) return { errorCode: "graph_empty" };
    return { bytes };
  } catch { return { errorCode: "graph_invalid" }; }
}

async function cachedGraph(graphPath: string, cachePath: string, fingerprint: string): Promise<Uint8Array | undefined> {
  try {
    const cache = JSON.parse(await readFile(cachePath, "utf8")) as { schema_version?: number; fingerprint?: string; graph_sha256?: string };
    if (cache.schema_version !== 1 || cache.fingerprint !== fingerprint || !/^[a-f0-9]{64}$/.test(cache.graph_sha256 ?? "")) return undefined;
    const graph = await readCurrentGraph(graphPath);
    return graph.bytes && sha256(graph.bytes) === cache.graph_sha256 ? graph.bytes : undefined;
  } catch { return undefined; }
}

async function writeGraphCache(cachePath: string, fingerprint: string, graphBytes: Uint8Array): Promise<void> {
  const temp = `${cachePath}.${crypto.randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify({ schema_version: 1, fingerprint, graph_sha256: sha256(graphBytes) }), { flag: "wx" });
  await rename(temp, cachePath);
}

async function acquireGraphifyLock(outputRoot: string, signal: AbortSignal | undefined, waitMs: number): Promise<() => Promise<void>> {
  await mkdir(outputRoot, { recursive: true });
  const path = resolve(outputRoot, GRAPHIFY_LOCK_FILE);
  const deadline = Date.now() + Math.min(2_000, Math.max(0, waitMs));
  while (Date.now() <= deadline) {
    if (signal?.aborted) throw new Error("graphify_cancelled");
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, created_at: Date.now() }));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const lock = JSON.parse(await readFile(path, "utf8")) as { pid?: number };
        if (!Number.isInteger(lock.pid)) throw new Error("lock_invalid");
        try { process.kill(lock.pid!, 0); }
        catch (processError) {
          if ((processError as NodeJS.ErrnoException).code === "ESRCH") { await rm(path, { force: true }); continue; }
          throw new Error("graphify_locked");
        }
      } catch (lockError) {
        if (lockError instanceof Error && lockError.message === "graphify_locked") throw lockError;
        const info = await lstat(path).catch(() => undefined);
        if (info && Date.now() - info.mtimeMs > 10_000) { await rm(path, { force: true }); continue; }
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("graphify_refresh_locked");
}

async function pathExists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function isSafeOutputPath(projectRoot: string, outputRoot: string, graphPath: string) {
  for (const path of [outputRoot, graphPath]) {
    try {
      const actual = await realpath(path);
      if (!isWithin(projectRoot, actual)) return false;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || (error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

function result(
  status: GraphifyContextResult["status"],
  mapStatus: GraphifyContextResult["mapStatus"],
  errorCode?: string,
): GraphifyContextResult {
  return { status, mapStatus, context: "", references: [], ...(errorCode ? { errorCode } : {}) };
}

export class GraphifyProvider {
  private readonly projectRoot: string;
  private readonly executable: string | null;
  private readonly resolveRuntime: boolean;
  private readonly runtimeStatus: (signal?: AbortSignal) => Promise<GraphifyRuntimeStatus>;
  private readonly ensureRuntime: (signal?: AbortSignal) => Promise<GraphifyRuntimeStatus & { status: "ready" }>;
  private readonly timeoutMs: number;
  private readonly runner: GraphifyRunner;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(options: GraphifyProviderOptions = {}) {
    this.projectRoot = resolve(options.projectRoot ?? process.env.TYRANT_PROJECT_ROOT ?? process.cwd());
    this.resolveRuntime = options.executable === undefined;
    this.executable = options.executable?.trim() || null;
    this.runtimeStatus = options.runtimeStatus ?? ((signal) => graphifyRuntimeStatus({ signal }));
    this.ensureRuntime = options.ensureRuntime ?? ((signal) => ensureGraphifyRuntime({ signal }));
    const timeoutValue = options.timeoutMs ?? Number(process.env.TYRANT_GRAPHIFY_TIMEOUT_MS);
    this.timeoutMs = Number.isFinite(timeoutValue) && timeoutValue >= 1_000 && timeoutValue <= 300_000
      ? timeoutValue
      : DEFAULT_TIMEOUT_MS;
    this.runner = options.runner ?? spawnGraphify;
  }

  async loadContext(input: { summary: string; timeoutMs?: number; signal?: AbortSignal }): Promise<GraphifyContextResult> {
    const operation = this.operationQueue.then(() => this.loadContextNow(input));
    this.operationQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async loadContextNow(input: { summary: string; timeoutMs?: number; signal?: AbortSignal }): Promise<GraphifyContextResult> {
    const graphPath = resolve(this.projectRoot, "graphify-out", "graph.json");
    const outputRoot = resolve(this.projectRoot, "graphify-out");
    if (input.signal?.aborted) return result("unavailable", await pathExists(graphPath) ? "stale" : "missing", "deadline_exceeded");
    let executable = this.executable;
    if (!executable && this.resolveRuntime) {
      let runtime: GraphifyRuntimeStatus;
      try {
        runtime = await this.runtimeStatus(input.signal);
      } catch {
        runtime = { status: "missing" };
      }
      if (runtime.status === "ready") executable = runtime.executable ?? null;
      else {
        try {
          const recovered = await this.ensureRuntime(input.signal);
          executable = recovered.executable ?? null;
        } catch (error) {
          if (input.signal?.aborted) return result("unavailable", await pathExists(graphPath) ? "stale" : "missing", "deadline_exceeded");
          const errorCode = error instanceof Error ? error.message : "graphify_runtime_unavailable";
          const stableCode = /^[a-z][a-z0-9_]{1,63}$/.test(errorCode) ? errorCode : "graphify_runtime_unavailable";
          const isVersionMismatch = runtime.status === "version_mismatch" || /version_mismatch/.test(stableCode);
          return result("unavailable", await pathExists(graphPath) ? "stale" : "missing", isVersionMismatch ? "version_mismatch" : stableCode);
        }
      }
    }
    if (!executable) return result("unavailable", await pathExists(graphPath) ? "stale" : "missing", "command_missing");

    let projectRoot: string;
    try {
      projectRoot = await realpath(this.projectRoot);
    } catch {
      return result("unavailable", "missing", "project_unavailable");
    }
    if (!await isSafeOutputPath(projectRoot, outputRoot, graphPath)) {
      return result("unavailable", "unsafe", "unsafe_output_path");
    }

    try { await ensureGraphifyOutputExcluded(projectRoot); } catch { /* Ignore failures; never block the user prompt. */ }

    const env = childEnvironment(projectRoot);
    const operationTimeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs! >= 1_000
      ? Math.min(this.timeoutMs, Math.floor(input.timeoutMs!))
      : this.timeoutMs;
    const invoke = (args: string[]) => this.runner({
      executable: executable!, args, cwd: projectRoot, env, timeoutMs: operationTimeoutMs, signal: input.signal,
    });
    const cachePath = resolve(outputRoot, GRAPHIFY_CACHE_FILE);
    let fingerprint = await sourceFingerprint(projectRoot, input.signal);
    let graphBytes = fingerprint ? await cachedGraph(graphPath, cachePath, fingerprint) : undefined;
    let cacheHit = Boolean(graphBytes);
    if (!graphBytes) {
      let unlock: (() => Promise<void>) | undefined;
      try {
        unlock = await acquireGraphifyLock(outputRoot, input.signal, operationTimeoutMs);
        fingerprint = await sourceFingerprint(projectRoot, input.signal) ?? fingerprint;
        graphBytes = fingerprint ? await cachedGraph(graphPath, cachePath, fingerprint) : undefined;
        cacheHit = Boolean(graphBytes);
        if (!graphBytes) {
          const refresh = await invoke([
            "extract", projectRoot, "--code-only", "--no-viz", "--no-label",
            ...TYRANT_ARTIFACT_EXCLUDES.flatMap((path) => ["--exclude", path]),
            "--out", projectRoot,
          ]);
          if (refresh.timedOut || input.signal?.aborted) {
            const existing = await pathExists(graphPath);
            return result(existing ? "incomplete" : "unavailable", existing ? "stale" : "missing", "deadline_exceeded");
          }
          if (refresh.exitCode !== 0) {
            const existing = await pathExists(graphPath);
            return result(existing ? "incomplete" : "unavailable", existing ? "stale" : "missing", "refresh_failed");
          }
          if (!await isSafeOutputPath(projectRoot, outputRoot, graphPath)) return result("unavailable", "unsafe", "unsafe_output_path");
          const graph = await readCurrentGraph(graphPath);
          graphBytes = graph.bytes;
          if (!graphBytes) return result("incomplete", "stale", graph.errorCode ?? "graph_invalid");
          if (fingerprint) await writeGraphCache(cachePath, fingerprint, graphBytes).catch(() => undefined);
        }
      } catch (error) {
        const existing = await pathExists(graphPath);
        const code = error instanceof Error && error.message === "graphify_refresh_locked" ? "refresh_locked"
          : input.signal?.aborted ? "deadline_exceeded" : "command_failed";
        return result(existing ? "incomplete" : "unavailable", existing ? "stale" : "missing", code);
      } finally {
        await unlock?.().catch(() => undefined);
      }
    }
    if (!graphBytes) return result("incomplete", "stale", "graph_invalid");

    let query: GraphifyRunResult;
    try {
      if (input.signal?.aborted) return result("incomplete", "stale", "deadline_exceeded");
      query = await invoke([
        "query", boundedText(input.summary, MAX_QUERY_CHARS),
        "--budget", "500", "--depth", "2", "--graph", graphPath,
      ]);
    } catch {
      return result("incomplete", "current", input.signal?.aborted ? "deadline_exceeded" : "query_failed");
    }
    if (query.timedOut || input.signal?.aborted) return result("incomplete", "current", "deadline_exceeded");
    if (query.exitCode !== 0 && !NO_MATCH_EXIT_CODES.has(query.exitCode)) {
      return result("incomplete", "current", "query_failed");
    }

    const queryContext = boundedText(query.stdout, MAX_QUERY_CONTEXT_CHARS)
      || (query.exitCode === 3 ? "Graphify found ambiguous matching nodes; no node was selected." : query.exitCode === 4 ? "Graphify found no matching node in the current map." : "");
    if (!queryContext) return result("incomplete", "current", "query_empty");
    const graphHash = sha256(graphBytes);
    const queryHash = sha256(queryContext);
    return {
      status: "ready",
      mapStatus: "current",
      context: `Derived Graphify context; verify against source:\n${queryContext}`.slice(0, MAX_QUERY_CONTEXT_CHARS),
      references: [
        `graphify:graph:graphify-out/graph.json#sha256=${graphHash}`,
        `graphify:query:${queryHash}`,
      ],
      cacheHit,
    };
  }
}

/** Small pure path guard kept public so Windows and Unix traversal cases are testable. */
export function isGraphifyPathWithinProject(projectRoot: string, candidate: string) {
  return isWithin(resolve(projectRoot), resolve(candidate));
}
