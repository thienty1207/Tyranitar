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
  const completeOld = (store: TyrantStore, id: string, taskId: string) => {
    store.finish({ task_id: taskId, request_id: `${id}-finish`, status: "completed", summary: "Finished" });
    store.recordMemorySync({ task_id: taskId, status: "synced", handoff_status: "not_required" });
    (store as any).db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run("2025-01-01T00:00:00.000Z", taskId);
  };
  return { root, first, second, prepare, completeOld };
}

test("cleanup previews and removes only aged records for the current project", async () => {
  const f = await fixture();
  try {
    const oldTask = f.prepare(f.first, "old", "older task") as any;
    const retainedTask = f.prepare(f.first, "new", "recent task") as any;
    const otherProjectTask = f.prepare(f.second, "other", "other project") as any;
    f.completeOld(f.first, "old", oldTask.task.id);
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

test("all-project cleanup previews across projects without deleting active tasks", async () => {
  const f = await fixture();
  try {
    const first = f.prepare(f.first, "first", "first task") as any;
    const second = f.prepare(f.second, "second", "second task") as any;
    const active = f.prepare(f.second, "active", "active task") as any;
    f.completeOld(f.first, "first", first.task.id);
    f.completeOld(f.second, "second", second.task.id);
    (f.second as any).db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run("2025-01-01T00:00:00.000Z", active.task.id);
    const now = new Date("2026-12-09T00:00:00.000Z");
    const preview = f.first.previewCleanup({ all: true, olderThanDays: 90, now });
    expect(preview).toMatchObject({ scope: "all_projects", tasks: 2 });
    expect(preview.replay_records).toBeGreaterThan(0);
    const result = f.first.cleanup({ all: true, olderThanDays: 90, now });
    expect(result).toMatchObject({ status: "cleaned", scope: "all_projects", tasks: 2 });
    expect(() => f.first.getTask(first.task.id)).toThrow();
    expect(() => f.second.getTask(second.task.id)).toThrow();
    expect(f.second.getTask(active.task.id).task.id).toBe(active.task.id);
  } finally {
    f.first.close(); f.second.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
