import { cpus, totalmem } from "node:os";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { GraphifyProvider } from "../src/providers/graphify";

const graphify = process.env.TYRANT_GRAPHIFY_BIN?.trim() || Bun.which("graphify") || Bun.which("graphify.exe");
if (!graphify) throw new Error("Set TYRANT_GRAPHIFY_BIN to the pinned Graphify executable before benchmarking.");

const smallFiles = Number(process.env.TYRANT_BENCH_SMALL_FILES ?? 32);
const largeFiles = Number(process.env.TYRANT_BENCH_LARGE_FILES ?? 1_000);
const coldRuns = Number(process.env.TYRANT_BENCH_COLD_RUNS ?? 3);
const warmRuns = Number(process.env.TYRANT_BENCH_WARM_RUNS ?? 10);
for (const [name, value, min, max] of [
  ["small_files", smallFiles, 1, 10_000], ["large_files", largeFiles, 2, 20_000],
  ["cold_runs", coldRuns, 1, 10], ["warm_runs", warmRuns, 2, 100],
] as const) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`benchmark_${name}_invalid`);
}

const sandbox = await mkdtemp(join(tmpdir(), "tyrant-graphify-benchmark-"));

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;
}

async function makeFixture(root: string, count: number): Promise<number> {
  const services = join(root, "src", "services");
  const utils = join(root, "src", "utils");
  await Promise.all([mkdir(services, { recursive: true }), mkdir(utils, { recursive: true })]);
  const utility = "export function normalizeName(value: string): string { return value.trim().toLowerCase(); }\n";
  await writeFile(join(utils, "normalize-name.ts"), utility);
  let bytes = Buffer.byteLength(utility);
  for (let start = 0; start < count; start += 32) {
    const batch = Array.from({ length: Math.min(32, count - start) }, async (_, offset) => {
      const index = start + offset;
      const body = [
        `import { normalizeName } from "../utils/normalize-name";`,
        `export interface ServiceRequest${index} { id: string; name: string; active: boolean; }`,
        `export function handleService${index}(request: ServiceRequest${index}): ServiceRequest${index} {`,
        `  return { ...request, id: normalizeName(request.id), name: normalizeName(request.name), active: request.active };`,
        `}`,
        `export function canHandleService${index}(request: ServiceRequest${index}): boolean { return request.active && Boolean(request.id); }`,
        "",
      ].join("\n");
      bytes += Buffer.byteLength(body);
      await writeFile(join(services, `service-${String(index).padStart(5, "0")}.ts`), body);
    });
    await Promise.all(batch);
  }
  await writeFile(join(root, "README.md"), `Synthetic TypeScript benchmark fixture with ${count} service modules.\n`);
  return bytes + Buffer.byteLength(`Synthetic TypeScript benchmark fixture with ${count} service modules.\n`);
}

async function runProvider(projectRoot: string, summary: string): Promise<number> {
  const provider = new GraphifyProvider({ projectRoot, executable: graphify, timeoutMs: 300_000 });
  const started = performance.now();
  const result = await provider.loadContext({ summary, timeoutMs: 300_000 });
  const elapsed = performance.now() - started;
  if (result.status !== "ready") throw new Error(`benchmark_graphify_${result.errorCode ?? result.status}`);
  return elapsed;
}

async function benchmark(label: string, count: number) {
  const root = join(sandbox, label);
  const bytes = await makeFixture(root, count);
  const cold: number[] = [];
  for (let index = 0; index < coldRuns; index += 1) {
    await rm(join(root, "graphify-out"), { recursive: true, force: true });
    cold.push(await runProvider(root, "Trace the service request handler and its normalization dependency."));
  }
  const warm: number[] = [];
  for (let index = 0; index < warmRuns; index += 1) {
    warm.push(await runProvider(root, "Trace the service request handler and its normalization dependency."));
  }
  return {
    label, source_files: count + 1, source_bytes: bytes,
    cold_preflight_ms: { p50: Math.round(percentile(cold, 0.5)), p95: Math.round(percentile(cold, 0.95)), samples: cold.map(Math.round) },
    warm_preflight_ms: { p50: Math.round(percentile(warm, 0.5)), p95: Math.round(percentile(warm, 0.95)), samples: warm.map(Math.round) },
  };
}

try {
  const small = await benchmark("small-repo", smallFiles);
  const large = await benchmark("large-repo", largeFiles);
  const version = Bun.spawnSync([graphify, "--version"], { stdout: "pipe", stderr: "ignore" });
  if (version.exitCode !== 0) throw new Error("benchmark_graphify_version_unavailable");
  process.stdout.write(`${JSON.stringify({
    graphify_executable: graphify,
    graphify_version: version.stdout.toString("utf8").trim(),
    bun_version: Bun.version,
    platform: process.platform, arch: process.arch,
    cpu_model: cpus()[0]?.model ?? "unknown", logical_cpus: cpus().length, memory_bytes: totalmem(),
    cold_runs: coldRuns, warm_runs: warmRuns,
    command: "TYRANT_GRAPHIFY_BIN=<pinned Graphify path> bun run scripts/benchmark-graphify.ts",
    repositories: [small, large],
  }, null, 2)}\n`);
} finally {
  await rm(sandbox, { recursive: true, force: true });
}
