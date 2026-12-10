import { randomUUID } from "node:crypto";
import { copyFile, link, lstat, mkdir, open, readFile, readdir, readlink, rename, rm, stat, symlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

type UpdateLock = { pid: number; token: string; created_at: string };

function insideDirectory(root: string, target: string): boolean {
  const path = relative(resolve(root), resolve(target));
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function refreshWritesFile(path: string): boolean {
  return path === "vendor/upstream-runtimes.json"
    || path.startsWith("vendor/skills/")
    || path === "src/routing/catalog.ts"
    || path === "src/routing/skill-integrity.ts"
    || path === "integrations/command-hook.js"
    || path === "integrations/dsh/index.js"
    || path === "integrations/opencode/index.js";
}

async function cloneReleaseTree(source: string, destination: string, relativePath = ""): Promise<void> {
  const info = await lstat(source);
  if (info.isSymbolicLink()) {
    const target = await readlink(source);
    const targetInfo = await stat(source).catch(() => undefined);
    const type = process.platform === "win32" ? (targetInfo?.isDirectory() ? "junction" : "file") : undefined;
    await symlink(target, destination, type);
    return;
  }
  if (info.isDirectory()) {
    await mkdir(destination, { mode: info.mode & 0o777 });
    for (const name of await readdir(source)) {
      const childPath = relativePath ? `${relativePath}/${name}` : name;
      await cloneReleaseTree(join(source, name), join(destination, name), childPath);
    }
    return;
  }
  if (!info.isFile()) throw new Error("release_snapshot_entry_invalid");
  if (refreshWritesFile(relativePath)) {
    await copyFile(source, destination);
    return;
  }
  try { await link(source, destination); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!new Set(["EXDEV", "EPERM", "EACCES", "ENOTSUP", "EMLINK"]).has(code ?? "")) throw error;
    await copyFile(source, destination);
  }
}

async function lockIsStale(path: string): Promise<boolean> {
  try {
    const lock = JSON.parse(await readFile(path, "utf8")) as Partial<UpdateLock>;
    if (!Number.isInteger(lock.pid) || (lock.pid ?? 0) <= 0 || typeof lock.token !== "string") {
      const info = await lstat(path);
      return Date.now() - info.mtimeMs > 60_000;
    }
    try {
      process.kill(lock.pid!, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    const info = await lstat(path).catch(() => undefined);
    return Boolean(info && Date.now() - info.mtimeMs > 60_000);
  }
}

/** Serializes release refreshes so a later refresh cannot activate stale project files. */
export async function runWithReleaseUpdateLock<T>(stateDirectory: string, operation: () => Promise<T>): Promise<T> {
  const root = resolve(stateDirectory);
  await mkdir(root, { recursive: true });
  const path = join(root, ".tyrant-update.lock");
  let token = "";
  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    token = randomUUID();
    const temporary = `${path}.${token}.tmp`;
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, token, created_at: new Date().toISOString() } satisfies UpdateLock));
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        // Linking a fully written temp file publishes a complete lock atomically and exclusively.
        await link(temporary, path);
        acquired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!await lockIsStale(path)) throw new Error("release_update_locked");
        await rm(path, { force: true });
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
      if (acquired) break;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      if (error instanceof Error && error.message === "release_update_locked") throw error;
      throw error;
    }
  }
  if (!acquired) throw new Error("release_update_locked");

  try {
    return await operation();
  } finally {
    try {
      const lock = JSON.parse(await readFile(path, "utf8")) as Partial<UpdateLock>;
      if (lock.token === token) await rm(path, { force: true });
    } catch {
      // A replacement owner controls its own lock lifecycle.
    }
  }
}

export type ReleaseSnapshotPreparation<T> = { activate: boolean; value: T };

export async function stageReleaseGeneration<T>(input: {
  currentRoot: string;
  stateDirectory: string;
  version: string;
  prepare: (candidateRoot: string) => Promise<ReleaseSnapshotPreparation<T>>;
  activate?: (candidateRoot: string) => Promise<void>;
}): Promise<{ activeRoot?: string; value: T }> {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(input.version)) throw new Error("release_version_invalid");
  const stateDirectory = resolve(input.stateDirectory);
  const versionsRoot = join(stateDirectory, "versions");
  const currentRoot = resolve(input.currentRoot);
  if (!insideDirectory(versionsRoot, currentRoot)) throw new Error("release_root_not_managed");
  const currentInfo = await lstat(currentRoot).catch(() => undefined);
  if (!currentInfo?.isDirectory() || currentInfo.isSymbolicLink()) throw new Error("release_root_invalid");
  await mkdir(versionsRoot, { recursive: true });

  // A process can stop while copying or preparing; hidden staging trees were never active.
  for (const name of await readdir(versionsRoot)) {
    if (!name.startsWith(".tyrant-refresh-")) continue;
    await rm(join(versionsRoot, name), { recursive: true, force: true });
  }

  const candidateRoot = join(versionsRoot, `.tyrant-refresh-${input.version}-${randomUUID()}`);
  let finalRoot: string | undefined;
  try {
    await cloneReleaseTree(currentRoot, candidateRoot);
    const copiedRoot = await lstat(candidateRoot).catch(() => undefined);
    if (!copiedRoot?.isDirectory() || copiedRoot.isSymbolicLink()) throw new Error("release_stage_invalid");

    const prepared = await input.prepare(candidateRoot);
    if (!prepared.activate) return { value: prepared.value };

    finalRoot = join(versionsRoot, `${input.version}-generation-${randomUUID()}`);
    await rename(candidateRoot, finalRoot);
    const activate = input.activate ?? ((root: string) => activateCurrentRoot(root, stateDirectory, input.version));
    try {
      await activate(finalRoot);
    } catch (error) {
      const active = await readFile(join(stateDirectory, "current.txt"), "utf8").catch(() => "");
      if (resolve(active.trim() || ".") !== finalRoot) await rm(finalRoot, { recursive: true, force: true });
      throw error;
    }
    return { activeRoot: finalRoot, value: prepared.value };
  } finally {
    await rm(candidateRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function activateCurrentRoot(
  versionRoot: string,
  stateDirectory: string,
  expectedVersion: string,
  options: { replacePointer?: (temporaryPath: string, pointerPath: string) => Promise<void> } = {},
): Promise<void> {
  const root = resolve(versionRoot);
  const state = resolve(stateDirectory);
  const versionsRoot = join(state, "versions");
  if (!insideDirectory(versionsRoot, root)) throw new Error("release_activation_path_invalid");
  const info = await lstat(root).catch(() => undefined);
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error("release_activation_path_invalid");

  let manifest: unknown;
  try { manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as unknown; }
  catch { throw new Error("release_package_invalid"); }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)
    || (manifest as Record<string, unknown>).name !== "tyrant-engine"
    || (manifest as Record<string, unknown>).version !== expectedVersion) throw new Error("release_package_version_mismatch");

  const pointer = join(state, "current.txt");
  const prior = await lstat(pointer).catch(() => undefined);
  if (prior) {
    if (!prior.isFile() || prior.isSymbolicLink()) throw new Error("release_active_pointer_invalid");
    const previousRoot = resolve((await readFile(pointer, "utf8")).trim());
    if (!insideDirectory(versionsRoot, previousRoot)) throw new Error("release_active_pointer_invalid");
    const previousInfo = await lstat(previousRoot).catch(() => undefined);
    if (!previousInfo?.isDirectory() || previousInfo.isSymbolicLink()) throw new Error("release_active_pointer_invalid");
  }

  await mkdir(dirname(pointer), { recursive: true });
  const temporary = `${pointer}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${root}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await (options.replacePointer ?? rename)(temporary, pointer);
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new Error("release_activation_failed");
  }
}
