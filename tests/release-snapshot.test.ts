import { afterAll, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { activateCurrentRoot, runWithReleaseUpdateLock, stageReleaseGeneration } from "../src/setup/release-snapshot";
import { refreshPackageComponents } from "../src/setup/release-update";

const sandbox = await mkdtemp(join(tmpdir(), "tyrant-release-snapshot-"));
afterAll(async () => { await rm(sandbox, { recursive: true, force: true }); });

async function activeFixture(name: string) {
  const stateDirectory = join(sandbox, name);
  const versions = join(stateDirectory, "versions");
  const activeRoot = join(versions, "0.1.2");
  await mkdir(join(activeRoot, "vendor", "skills"), { recursive: true });
  await writeFile(join(activeRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.2" }));
  await writeFile(join(activeRoot, "vendor", "skills", "manifest.json"), "old-manifest\n");
  await writeFile(join(activeRoot, "src-catalog.txt"), "old-catalog\n");
  await writeFile(join(stateDirectory, "current.txt"), `${activeRoot}\n`);
  return { stateDirectory, versions, activeRoot, currentFile: join(stateDirectory, "current.txt") };
}

async function packageFixture(name: string) {
  const fixture = await activeFixture(name);
  await Promise.all([
    mkdir(join(fixture.activeRoot, "scripts"), { recursive: true }),
    mkdir(join(fixture.activeRoot, "src", "routing"), { recursive: true }),
    mkdir(join(fixture.activeRoot, "integrations", "dsh"), { recursive: true }),
    mkdir(join(fixture.activeRoot, "integrations", "opencode"), { recursive: true }),
    mkdir(join(fixture.activeRoot, "vendor", "skills"), { recursive: true }),
  ]);
  await writeFile(join(fixture.activeRoot, "vendor", "upstream-runtimes.json"), "old-runtime\n");
  await writeFile(join(fixture.activeRoot, "src", "routing", "catalog.ts"), "old-catalog\n");
  await writeFile(join(fixture.activeRoot, "src", "routing", "skill-integrity.ts"), "old-integrity\n");
  await writeFile(join(fixture.activeRoot, "integrations", "command-hook.js"), "old-hook\n");
  await writeFile(join(fixture.activeRoot, "integrations", "dsh", "index.js"), "old-dsh\n");
  await writeFile(join(fixture.activeRoot, "integrations", "opencode", "index.js"), "old-opencode\n");
  return fixture;
}

function refreshRunner(failAt?: string) {
  const roots = new Set<string>();
  const runner = async (root: string, args: string[]) => {
    roots.add(root);
    const command = args.join(" ").replaceAll("\\", "/");
    if (command.endsWith("refresh-runtime-manifest.ts")) {
      if (failAt === "runtime_refresh") return { status: "unavailable" as const, stdout: "" };
      await writeFile(join(root, "vendor", "upstream-runtimes.json"), "new-runtime\n");
    } else if (command.endsWith("refresh-vendored-skills.ts")) {
      if (failAt === "skills_refresh") {
        await writeFile(join(root, "vendor", "skills", "manifest.json"), "partial-manifest\n");
        return { status: "unavailable" as const, stdout: "" };
      }
      await writeFile(join(root, "vendor", "skills", "manifest.json"), "new-skill-manifest\n");
      await writeFile(join(root, "src", "routing", "catalog.ts"), "new-catalog\n");
      await writeFile(join(root, "src", "routing", "skill-integrity.ts"), "new-integrity\n");
    } else if (command === "run build:integrations") {
      await writeFile(join(root, "integrations", "command-hook.js"), "new-hook\n");
      if (failAt === "integration_build") return { status: "unavailable" as const, stdout: "" };
      await writeFile(join(root, "integrations", "dsh", "index.js"), "new-dsh\n");
      await writeFile(join(root, "integrations", "opencode", "index.js"), "new-opencode\n");
    } else if (command.endsWith("verify-release-inputs.ts")) {
      if (failAt === "snapshot_verification") return { status: "unavailable" as const, stdout: "" };
      const complete = await Promise.all([
        readFile(join(root, "vendor", "upstream-runtimes.json"), "utf8"),
        readFile(join(root, "vendor", "skills", "manifest.json"), "utf8"),
        readFile(join(root, "src", "routing", "catalog.ts"), "utf8"),
        readFile(join(root, "src", "routing", "skill-integrity.ts"), "utf8"),
        readFile(join(root, "integrations", "command-hook.js"), "utf8"),
        readFile(join(root, "integrations", "dsh", "index.js"), "utf8"),
        readFile(join(root, "integrations", "opencode", "index.js"), "utf8"),
      ]);
      if (complete.some((value) => value.startsWith("old-") || value.startsWith("partial-"))) return { status: "unavailable" as const, stdout: "" };
    } else if (command.endsWith("src/cli.ts bootstrap")) {
      return { status: failAt === "bootstrap" ? "unavailable" as const : "ready" as const, stdout: '{"status":"ready"}' };
    }
    return { status: "ready" as const, stdout: "" };
  };
  return { runner, roots };
}

test("release snapshot activation switches one pointer only after the whole generation is ready", async () => {
  const fixture = await activeFixture("success");
  const result = await stageReleaseGeneration({
    currentRoot: fixture.activeRoot,
    stateDirectory: fixture.stateDirectory,
    version: "0.1.2",
    prepare: async (candidateRoot) => {
      expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
      await writeFile(join(candidateRoot, "vendor", "skills", "manifest.json"), "new-manifest\n");
      await writeFile(join(candidateRoot, "src-catalog.txt"), "new-catalog\n");
      expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
      return { activate: true, value: { status: "ready" } };
    },
  });

  expect(result.value).toEqual({ status: "ready" });
  expect(result.activeRoot).toBeDefined();
  expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(result.activeRoot!);
  expect(await readFile(join(fixture.activeRoot, "vendor", "skills", "manifest.json"), "utf8")).toBe("old-manifest\n");
  expect(await readFile(join(result.activeRoot!, "vendor", "skills", "manifest.json"), "utf8")).toBe("new-manifest\n");
  expect(await readFile(join(result.activeRoot!, "src-catalog.txt"), "utf8")).toBe("new-catalog\n");
});

test("a failed refresh preserves the active root and removes its incomplete staging directory", async () => {
  const fixture = await activeFixture("failed-refresh");
  await expect(stageReleaseGeneration({
    currentRoot: fixture.activeRoot,
    stateDirectory: fixture.stateDirectory,
    version: "0.1.2",
    prepare: async (candidateRoot) => {
      await writeFile(join(candidateRoot, "vendor", "skills", "manifest.json"), "partial-manifest\n");
      throw new Error("integration_build_failed");
    },
  })).rejects.toThrow("integration_build_failed");

  expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
  expect(await readFile(join(fixture.activeRoot, "vendor", "skills", "manifest.json"), "utf8")).toBe("old-manifest\n");
  expect((await readdir(fixture.versions)).filter((name) => name.startsWith(".tyrant-refresh-"))).toEqual([]);
});

test("startup cleanup removes an interrupted staging directory without changing the active pointer", async () => {
  const fixture = await activeFixture("restart-recovery");
  const abandoned = join(fixture.versions, ".tyrant-refresh-0.1.2-interrupted");
  await mkdir(abandoned, { recursive: true });
  await writeFile(join(abandoned, "partial.txt"), "incomplete\n");

  await stageReleaseGeneration({
    currentRoot: fixture.activeRoot,
    stateDirectory: fixture.stateDirectory,
    version: "0.1.2",
    prepare: async () => ({ activate: false, value: { status: "ready_with_gaps" } }),
  });

  expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
  expect(await readdir(fixture.versions)).not.toContain(".tyrant-refresh-0.1.2-interrupted");
});

test("atomic activation rejects a failed pointer replacement without deleting the prior pointer", async () => {
  const fixture = await activeFixture("pointer-failure");
  const candidateRoot = join(fixture.versions, "0.1.2-generation-test");
  await mkdir(candidateRoot, { recursive: true });
  await writeFile(join(candidateRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.2" }));

  await expect(activateCurrentRoot(candidateRoot, fixture.stateDirectory, "0.1.2", {
    replacePointer: async () => { throw new Error("injected_pointer_failure"); },
  })).rejects.toThrow("release_activation_failed");

  expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
});

test("concurrent release updates are rejected while another updater owns the state lock", async () => {
  const stateDirectory = join(sandbox, "update-lock");
  let releaseFirst: (() => void) | undefined;
  let acquired: (() => void) | undefined;
  const firstAcquired = new Promise<void>((resolve) => { acquired = resolve; });
  const waitForRelease = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const first = runWithReleaseUpdateLock(stateDirectory, async () => {
    acquired?.();
    await waitForRelease;
  });
  await firstAcquired;
  await expect(runWithReleaseUpdateLock(stateDirectory, async () => undefined)).rejects.toThrow("release_update_locked");
  releaseFirst?.();
  await first;
  await expect(runWithReleaseUpdateLock(stateDirectory, async () => "ready")).resolves.toBe("ready");
});

test("component refresh stages skills, runtime pins, and integrations before activating their common generation", async () => {
  const fixture = await packageFixture("component-refresh-success");
  const { runner, roots } = refreshRunner();
  const result = await refreshPackageComponents(fixture.activeRoot, fixture.stateDirectory, {}, runner);

  expect(result).toMatchObject({ status: "ready", runtime_refresh: "ready", skills_refresh: "ready", integration_build: "ready", snapshot_verification: "ready" });
  expect(roots.size).toBe(1);
  expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(result.active_root as string);
  expect(await readFile(join(fixture.activeRoot, "integrations", "command-hook.js"), "utf8")).toBe("old-hook\n");
  for (const [path, expected] of [
    ["vendor/upstream-runtimes.json", "new-runtime\n"],
    ["vendor/skills/manifest.json", "new-skill-manifest\n"],
    ["src/routing/catalog.ts", "new-catalog\n"],
    ["src/routing/skill-integrity.ts", "new-integrity\n"],
    ["integrations/command-hook.js", "new-hook\n"],
    ["integrations/dsh/index.js", "new-dsh\n"],
    ["integrations/opencode/index.js", "new-opencode\n"],
  ]) expect(await readFile(join(String(result.active_root), path), "utf8")).toBe(expected);
});

test("runtime, skills, build, or verification failure keeps the active release generation usable", async () => {
  for (const failAt of ["runtime_refresh", "skills_refresh", "integration_build", "snapshot_verification"]) {
    const fixture = await packageFixture(`component-refresh-failure-${failAt}`);
    const { runner } = refreshRunner(failAt);
    const result = await refreshPackageComponents(fixture.activeRoot, fixture.stateDirectory, {}, runner);

    expect(result.status).toBe("ready_with_gaps");
    expect(result.active_root).toBeUndefined();
    expect((await readFile(fixture.currentFile, "utf8")).trim()).toBe(fixture.activeRoot);
    expect(await readFile(join(fixture.activeRoot, "vendor", "upstream-runtimes.json"), "utf8")).toBe("old-runtime\n");
    expect(await readFile(join(fixture.activeRoot, "integrations", "command-hook.js"), "utf8")).toBe("old-hook\n");
    expect((await readdir(fixture.versions)).filter((name) => name.startsWith(".tyrant-refresh-"))).toEqual([]);
  }
});
