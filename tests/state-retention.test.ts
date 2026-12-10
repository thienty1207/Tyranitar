import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TyrantStore } from "../src/state/store";

const FIXED_NOW = new Date("2026-12-09T00:00:00.000Z");

async function stores() {
  const root = await mkdtemp(join(tmpdir(), "tyrant-retention-"));
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  const state = join(root, "state");
  await Promise.all([mkdir(projectA), mkdir(projectB)]);
  const options = { stateDirectory: state, clock: () => new Date(FIXED_NOW) };
  const a = new TyrantStore({ ...options, projectRoot: projectA });
  const b = new TyrantStore({ ...options, projectRoot: projectB });
  return { root, a, b };
}

function prepare(store: TyrantStore, requestId: string) {
  return store.prepare({ task: `Task ${requestId}`, request_id: requestId, route: {}, blockers: [] }) as any;
}

function markOld(store: TyrantStore, taskId: string) {
  (store as any).db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", taskId);
}

function completeSynced(store: TyrantStore, taskId: string, requestId: string) {
  store.finish({ task_id: taskId, request_id: requestId, status: "completed", summary: "Completed" });
  store.recordMemorySync({ task_id: taskId, status: "synced", handoff_status: "not_required" });
  markOld(store, taskId);
}

test("expired replay rows are pruned before project and global budgets are checked", async () => {
  const f = await stores();
  try {
    const task = prepare(f.a, "retention-task");
    const db = new Database(join(f.root, "state", "tyrant.sqlite3"));
    db.query("INSERT INTO idempotency(scope,request_id,payload_hash,response_json,created_at,project_id) VALUES(?,?,?,?,?,?)")
      .run("legacy-project-scope", "expired", "hash", "{}", "2026-12-01T00:00:00.000Z", f.a.projectId);
    db.close();

    const result = f.a.recordEvent({
      task_id: task.task.id, request_id: "retention-write", event_type: "test", summary: "Still writable",
      evidence_refs: [], artifact_refs: [],
    });
    expect((result as any).event.summary).toBe("Still writable");
    expect((f.a as any).db.query("SELECT COUNT(*) AS count FROM idempotency WHERE created_at < ?").get("2026-12-02T00:00:00.000Z").count).toBe(0);
  } finally {
    f.a.close(); f.b.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a noisy project's recent replay rows do not consume another project's allocation", async () => {
  const f = await stores();
  try {
    const taskA = prepare(f.a, "noisy-project-task");
    const db = new Database(join(f.root, "state", "tyrant.sqlite3"));
    const fill = db.prepare("INSERT INTO idempotency(scope,request_id,payload_hash,response_json,created_at,project_id) VALUES(?,?,?,?,?,?)");
    for (let index = 0; index < 999; index += 1) {
      fill.run("fixture", `recent-${index}`, "hash", "{}", FIXED_NOW.toISOString(), f.a.projectId);
    }
    fill.finalize();
    db.close();

    try {
      f.a.recordEvent({
        task_id: taskA.task.id, request_id: "noisy-write", event_type: "test", summary: "Over budget",
        evidence_refs: [], artifact_refs: [],
      });
      throw new Error("expected_state_quota_error");
    } catch (error) {
      expect(error).toMatchObject({ code: "STATE_QUOTA_REACHED" });
    }

    const taskB = prepare(f.b, "quiet-project-task");
    expect(taskB.task.id).toBeTruthy();
  } finally {
    f.a.close(); f.b.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("cleanup retains active, blocked, pending-sync and unclaimed handoff tasks", async () => {
  const f = await stores();
  try {
    const completed = prepare(f.a, "old-completed");
    completeSynced(f.a, completed.task.id, "complete-finish");

    const active = prepare(f.a, "old-active");
    markOld(f.a, active.task.id);

    const blocked = prepare(f.a, "old-blocked");
    f.a.transition({ task_id: blocked.task.id, request_id: "block-task", next_state: "blocked", reason: "Waiting" });
    markOld(f.a, blocked.task.id);

    const pending = prepare(f.a, "old-pending-sync");
    f.a.finish({ task_id: pending.task.id, request_id: "pending-finish", status: "completed", summary: "Pending sync" });
    markOld(f.a, pending.task.id);

    const handoff = prepare(f.a, "old-handoff");
    f.a.finish({ task_id: handoff.task.id, request_id: "handoff-finish", status: "handoff", summary: "Unclaimed" });
    markOld(f.a, handoff.task.id);

    const preview = f.a.previewCleanup({ olderThanDays: 90, now: FIXED_NOW });
    expect(preview.task_ids).toEqual([completed.task.id]);
    const result = f.a.cleanup({ olderThanDays: 90, now: FIXED_NOW });
    expect(result).toMatchObject({ tasks: 1, task_ids: [completed.task.id] });
    for (const task of [active, blocked, pending, handoff]) {
      expect(f.a.getTask(task.task.id).task.id).toBe(task.task.id);
    }
  } finally {
    f.a.close(); f.b.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("cleanup rechecks age at execution and expires project replay rows without eligible tasks", async () => {
  const f = await stores();
  try {
    const completed = prepare(f.a, "cleanup-race");
    completeSynced(f.a, completed.task.id, "cleanup-race-finish");
    const before = f.a.previewCleanup({ olderThanDays: 90, now: FIXED_NOW });
    expect(before.task_ids).toContain(completed.task.id);

    (f.a as any).db.query("UPDATE tasks SET updated_at = ? WHERE id = ?").run(FIXED_NOW.toISOString(), completed.task.id);
    const db = new Database(join(f.root, "state", "tyrant.sqlite3"));
    db.query("INSERT INTO idempotency(scope,request_id,payload_hash,response_json,created_at,project_id) VALUES(?,?,?,?,?,?)")
      .run(f.a.projectId, "expired-project-replay", "hash", "{}", "2026-12-01T00:00:00.000Z", f.a.projectId);
    db.close();

    const result = f.a.cleanup({ olderThanDays: 90, now: FIXED_NOW });
    expect(result.task_ids).not.toContain(completed.task.id);
    expect(f.a.getTask(completed.task.id).task.id).toBe(completed.task.id);
    expect(result.replay_records).toBeGreaterThanOrEqual(1);
    expect((f.a as any).db.query("SELECT COUNT(*) AS count FROM idempotency WHERE request_id = 'expired-project-replay'").get().count).toBe(0);
  } finally {
    f.a.close(); f.b.close();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("all-project cleanup scopes across projects without opting into active deletion", async () => {
  const f = await stores();
  try {
    const completedA = prepare(f.a, "all-completed-a");
    completeSynced(f.a, completedA.task.id, "all-finish-a");
    const completedB = prepare(f.b, "all-completed-b");
    completeSynced(f.b, completedB.task.id, "all-finish-b");
    const activeB = prepare(f.b, "all-active-b");
    markOld(f.b, activeB.task.id);

    const result = f.a.cleanup({ all: true, olderThanDays: 90, now: FIXED_NOW });
    expect(result).toMatchObject({ scope: "all_projects", tasks: 2 });
    expect(() => f.a.getTask(completedA.task.id)).toThrow();
    expect(() => f.b.getTask(completedB.task.id)).toThrow();
    expect(f.b.getTask(activeB.task.id).task.id).toBe(activeB.task.id);
  } finally {
    f.a.close(); f.b.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
