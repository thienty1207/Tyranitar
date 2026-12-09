import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TyrantStore } from "../src/state/store";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "tyrant-state-cleanup-"));
  await mkdir(join(root, "project-a"));
  await mkdir(join(root, "project-b"));
  const state = join(root, "state");
  const first = new TyrantStore({ projectRoot: join(root, "project-a"), stateDirectory: state });
  const second = new TyrantStore({ projectRoot: join(root, "project-b"), stateDirectory: state });
  const prepare = (store: TyrantStore, request_id: string, task: string) => store.prepare({
    task, request_id, route: {}, blockers: [], host_id: "test", session_id: request_id,
  });
  return { root, first, second, prepare };
}

test("cleanup previews and removes only aged records for the current project", async () => {
  const f = await fixture();
  try {
    const oldTask = f.prepare(f.first, "old", "older task") as any;
    const retainedTask = f.prepare(f.first, "new", "recent task") as any;
    const otherProjectTask = f.prepare(f.second, "other", "other project") as any;
    (f.first as any).db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run("2025-01-01T00:00:00.000Z", oldTask.task.id);
    const now = new Date("2026-01-01T00:00:00.000Z");
    const preview = f.first.previewCleanup({ olderThanDays: 90, now });
    expect(preview).toMatchObject({ scope: "current_project", tasks: 1, task_ids: [oldTask.task.id] });
    expect(f.first.getTask(oldTask.task.id).task.id).toBe(oldTask.task.id);
    const cleaned = f.first.cleanup({ olderThanDays: 90, now });
    expect(cleaned).toMatchObject({ status: "cleaned", tasks: 1 });
    expect(() => f.first.getTask(oldTask.task.id)).toThrow();
    expect(f.first.getTask(retainedTask.task.id).task.id).toBe(retainedTask.task.id);
    expect(f.second.getTask(otherProjectTask.task.id).task.id).toBe(otherProjectTask.task.id);
  } finally {
    f.first.close(); f.second.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("explicit all-state cleanup previews across projects and removes their replay rows", async () => {
  const f = await fixture();
  try {
    f.prepare(f.first, "first", "first task");
    f.prepare(f.second, "second", "second task");
    const preview = f.first.previewCleanup({ all: true });
    expect(preview).toMatchObject({ scope: "all_projects", tasks: 2 });
    expect(preview.replay_records).toBeGreaterThan(0);
    const result = f.first.cleanup({ all: true });
    expect(result).toMatchObject({ status: "cleaned", scope: "all_projects", tasks: 2 });
    expect(f.first.previewCleanup({ all: true })).toMatchObject({ tasks: 0, replay_records: 0 });
  } finally {
    f.first.close(); f.second.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
