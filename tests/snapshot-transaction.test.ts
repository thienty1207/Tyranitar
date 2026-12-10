import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverAtomicSnapshot, runAtomicSnapshot } from "../src/state/snapshot-transaction";

test("failed multi-file activation restores the complete prior snapshot", async () => {
  const root = await mkdtemp(join(tmpdir(), "tyrant-snapshot-rollback-"));
  try {
    await mkdir(join(root, "vendor", "skills"), { recursive: true });
    await writeFile(join(root, "vendor", "skills", "SKILL.md"), "old body");
    await writeFile(join(root, "catalog.ts"), "old catalog");
    await expect(runAtomicSnapshot(root, ["vendor/skills", "catalog.ts"], async () => {
      await rm(join(root, "vendor", "skills"), { recursive: true, force: true });
      await mkdir(join(root, "vendor", "skills"), { recursive: true });
      await writeFile(join(root, "vendor", "skills", "SKILL.md"), "new body");
      await writeFile(join(root, "catalog.ts"), "new catalog");
      throw new Error("synthetic_build_failure");
    })).rejects.toThrow("synthetic_build_failure");
    expect(await readFile(join(root, "vendor", "skills", "SKILL.md"), "utf8")).toBe("old body");
    expect(await readFile(join(root, "catalog.ts"), "utf8")).toBe("old catalog");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("startup recovery rolls back an interrupted journal and removes its journal", async () => {
  const root = await mkdtemp(join(tmpdir(), "tyrant-snapshot-recovery-"));
  try {
    const journalRoot = join(root, ".tyrant-snapshot-journal");
    await mkdir(join(journalRoot, "backup"), { recursive: true });
    await writeFile(join(root, "catalog.ts"), "partially replaced");
    await writeFile(join(journalRoot, "backup", "0"), "last known good");
    await writeFile(join(journalRoot, "journal.json"), JSON.stringify({
      schema_version: 1, status: "prepared", entries: [{ target: "catalog.ts", backup: "backup/0", existed: true }],
    }));
    await recoverAtomicSnapshot(root);
    expect(await readFile(join(root, "catalog.ts"), "utf8")).toBe("last known good");
    await expect(readFile(join(journalRoot, "journal.json"), "utf8")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("concurrent snapshot activation is rejected while another writer holds the lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "tyrant-snapshot-lock-"));
  let release: (() => void) | undefined;
  let entered: (() => void) | undefined;
  const active = new Promise<void>((resolve) => { entered = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const first = runAtomicSnapshot(root, ["catalog.ts"], async () => {
      entered?.();
      await gate;
      await writeFile(join(root, "catalog.ts"), "first");
    });
    await active;
    await expect(runAtomicSnapshot(root, ["catalog.ts"], async () => undefined)).rejects.toThrow("snapshot_refresh_locked");
    release?.();
    await first;
  } finally {
    release?.();
    await rm(root, { recursive: true, force: true });
  }
});
