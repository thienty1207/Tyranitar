import { randomUUID } from "node:crypto";
import { copyFile, cp, lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

type SnapshotEntry = { target: string; backup: string; existed: boolean };
type SnapshotJournal = { schema_version: 1; status: "prepared" | "committed"; entries: SnapshotEntry[] };

const JOURNAL_DIRECTORY = ".tyrant-snapshot-journal";
const LOCK_FILE = ".tyrant-snapshot.lock";

function safeTarget(root: string, target: string): string {
  if (!target || target.includes("\0") || isAbsolute(target)) throw new Error("snapshot_target_invalid");
  const absolute = resolve(root, target);
  const rel = relative(resolve(root), absolute);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("snapshot_target_invalid");
  return absolute;
}

async function acquireLock(root: string): Promise<() => Promise<void>> {
  const path = join(root, LOCK_FILE);
  await mkdir(root, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }));
      await handle.close();
      return async () => { await rm(path, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const lock = JSON.parse(await readFile(path, "utf8")) as { pid?: number };
        if (!Number.isInteger(lock.pid) || lock.pid! <= 0) throw new Error("stale_lock");
        try { process.kill(lock.pid!, 0); } catch (processError) {
          if ((processError as NodeJS.ErrnoException).code !== "ESRCH") throw new Error("snapshot_refresh_locked");
          await rm(path, { force: true });
          continue;
        }
      } catch (lockError) {
        if (lockError instanceof Error && lockError.message === "snapshot_refresh_locked") throw lockError;
        const info = await lstat(path).catch(() => undefined);
        if (info && Date.now() - info.mtimeMs < 60_000) throw new Error("snapshot_refresh_locked");
        await rm(path, { force: true });
        continue;
      }
      throw new Error("snapshot_refresh_locked");
    }
  }
  throw new Error("snapshot_refresh_locked");
}

async function copyExisting(source: string, destination: string): Promise<boolean> {
  let info;
  try { info = await lstat(source); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error("snapshot_target_type_invalid");
  await mkdir(resolve(destination, ".."), { recursive: true });
  if (info.isDirectory()) await cp(source, destination, { recursive: true, errorOnExist: true, force: false });
  else await copyFile(source, destination);
  return true;
}

async function atomicWriteJournal(path: string, value: SnapshotJournal): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  await rename(temp, path);
}

async function rollback(root: string, journalRoot: string, journal: SnapshotJournal): Promise<void> {
  for (const entry of [...journal.entries].reverse()) {
    const target = safeTarget(root, entry.target);
    await rm(target, { recursive: true, force: true });
    if (!entry.existed) continue;
    const backup = join(journalRoot, entry.backup);
    const temporary = `${target}.${randomUUID()}.restore`;
    await mkdir(resolve(target, ".."), { recursive: true });
    const info = await lstat(backup);
    if (info.isDirectory()) await cp(backup, temporary, { recursive: true, errorOnExist: true, force: false });
    else await copyFile(backup, temporary);
    await rename(temporary, target);
  }
}

async function recoverUnderLock(root: string): Promise<void> {
  const journalRoot = join(root, JOURNAL_DIRECTORY);
  let journal: SnapshotJournal;
  try { journal = JSON.parse(await readFile(join(journalRoot, "journal.json"), "utf8")) as SnapshotJournal; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await rm(journalRoot, { recursive: true, force: true });
      return;
    }
    throw new Error("snapshot_journal_invalid");
  }
  if (journal.schema_version !== 1 || !Array.isArray(journal.entries)
    || !["prepared", "committed"].includes(journal.status)) throw new Error("snapshot_journal_invalid");
  if (journal.status === "prepared") await rollback(root, journalRoot, journal);
  await rm(journalRoot, { recursive: true, force: true });
}

/** Restores a snapshot interrupted before its commit marker, if one exists. */
export async function recoverAtomicSnapshot(root: string): Promise<void> {
  const absoluteRoot = resolve(root);
  const unlock = await acquireLock(absoluteRoot);
  try { await recoverUnderLock(absoluteRoot); } finally { await unlock(); }
}

/** Journals all target files/directories and restores the old generation after any failed activation. */
export async function runAtomicSnapshot<T>(
  root: string,
  targets: string[],
  activate: () => Promise<T>,
  options: { beforeTarget?: (index: number, target: string) => Promise<void> } = {},
): Promise<T> {
  const absoluteRoot = resolve(root);
  const unlock = await acquireLock(absoluteRoot);
  const journalRoot = join(absoluteRoot, JOURNAL_DIRECTORY);
  try {
    await recoverUnderLock(absoluteRoot);
    await mkdir(join(journalRoot, "backup"), { recursive: true });
    const entries: SnapshotEntry[] = [];
    for (const target of [...new Set(targets)]) {
      const absolute = safeTarget(absoluteRoot, target);
      const backup = `backup/${entries.length}`;
      const existed = await copyExisting(absolute, join(journalRoot, backup));
      entries.push({ target, backup, existed });
    }
    const journalPath = join(journalRoot, "journal.json");
    const journal: SnapshotJournal = { schema_version: 1, status: "prepared", entries };
    await atomicWriteJournal(journalPath, journal);
    try {
      for (const [index, target] of targets.entries()) await options.beforeTarget?.(index, target);
      const result = await activate();
      await atomicWriteJournal(journalPath, { ...journal, status: "committed" });
      await rm(journalRoot, { recursive: true, force: true });
      return result;
    } catch (error) {
      await rollback(absoluteRoot, journalRoot, journal);
      await rm(journalRoot, { recursive: true, force: true });
      throw error;
    }
  } catch (error) {
    if (await lstat(journalRoot).then(() => true, () => false)) {
      await recoverUnderLock(absoluteRoot).catch(() => undefined);
    }
    throw error;
  } finally {
    await unlock();
  }
}
