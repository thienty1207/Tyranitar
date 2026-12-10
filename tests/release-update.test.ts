import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterAll } from "bun:test";
import { activateVaultProfile, bindProjectProfile, resolveProjectProfile } from "../src/setup/profiles";
import { registerInstalledProject } from "../src/setup/install-state";
import { installProjectAdapters, VerifiedPinnedSkillBundle } from "../src/adapters/project-setup";

const releaseUpdateApi = await import("../src/setup/release-update").catch(() => undefined);
const fixtures = await mkdtemp(join(tmpdir(), "tyrant-release-update-"));
afterAll(async () => { await rm(fixtures, { recursive: true, force: true }); });

function releaseFixture(sha256: string, platform: "windows" | "linux" = "windows") {
  const assetName = platform === "windows" ? "tyrant-engine-0.1.1-windows-x64.zip" : "tyrant-engine-0.1.1-linux-x64.tar.gz";
  return {
    tag_name: "v0.1.1",
    draft: false,
    prerelease: false,
    assets: [{
      name: assetName,
      browser_download_url: `https://github.com/thienty1207/Tyranitar/releases/download/v0.1.1/${assetName}`,
      digest: `sha256:${sha256}`,
      state: "uploaded",
    }],
  };
}

function gitBlobSha(content: string): string {
  const bytes = Buffer.from(content);
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest("hex");
}

async function engineFixture(root: string, hookBody: string): Promise<void> {
  const packages = [
    { repository: "https://github.com/mattpocock/skills", commit: "d1478fcb140db0b93c0c8df17bcfd311844749d0", tree_sha: "42b57b23ac2979fce601ce1d4b4d6c1d46471bbe", license: "MIT", skill_ids: ["ask-matt", "tdd", "diagnosing-bugs", "code-review"] },
    { repository: "https://github.com/Leonxlnx/taste-skill", commit: "f6b76575f949707b4e3c37cd86cb44b0b98643e8", tree_sha: "8684feda2c345302dab976ae4c42ae62e04e1263", license: "MIT", skill_ids: ["design-taste-frontend"] },
    { repository: "https://github.com/cloudflare/security-audit-skill", commit: "c1c8a8c1471069fb0e188eeaff69b8e8db6564a8", tree_sha: "8cd03bb3941496e441d6248aaae2429a35b93cc3", license: "MIT", skill_ids: ["security-audit"] },
  ];
  const files = [
    "ask-matt/SKILL.md", "tdd/SKILL.md", "diagnosing-bugs/SKILL.md", "code-review/SKILL.md",
    "design-taste-frontend/SKILL.md", "security-audit/SKILL.md",
    "_licenses/mattpocock-skills-LICENSE", "_licenses/Leonxlnx-taste-skill-LICENSE", "_licenses/cloudflare-security-audit-skill-LICENSE",
  ];
  const records: Array<Record<string, unknown>> = [];
  for (const file of files) {
    const content = `Pinned release-update fixture: ${file}\n`;
    const vendorPath = `vendor/skills/${file}`;
    const target = join(root, vendorPath);
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content);
    const sourcePath = file.startsWith("_licenses/") ? "LICENSE"
      : file.startsWith("design-taste-frontend/") ? `skills/taste-skill/${file.slice("design-taste-frontend/".length)}`
        : file.startsWith("security-audit/") ? `skills/security-audit/${file.slice("security-audit/".length)}`
          : `skills/engineering/${file}`;
    records.push({ source_path: sourcePath, vendor_path: vendorPath, project_path: `.tyrant/skills/${file}`, git_blob_sha: gitBlobSha(content), sha256: createHash("sha256").update(content).digest("hex"), size: Buffer.byteLength(content) });
  }
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "integrations"), { recursive: true });
  await writeFile(join(root, "src", "index.ts"), "// Tyrant MCP entry\n");
  await writeFile(join(root, "integrations", "command-hook.js"), hookBody);
  await writeFile(join(root, "vendor", "skills", "manifest.json"), JSON.stringify({ schema_version: 1, packages, files: records }));
}

test("release updater exposes strict release, digest, and archive path validators", () => {
  expect(releaseUpdateApi?.selectWindowsReleaseAsset).toBeDefined();
  expect(releaseUpdateApi?.verifyReleaseDigest).toBeDefined();
  expect(releaseUpdateApi?.isSafeArchiveEntry).toBeDefined();
});

test("selects only a published stable Windows asset whose tag, name, and GitHub URL agree", () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const digest = "a".repeat(64);
  expect(releaseUpdateApi.selectWindowsReleaseAsset(releaseFixture(digest))).toEqual({
    version: "0.1.1",
    url: "https://github.com/thienty1207/Tyranitar/releases/download/v0.1.1/tyrant-engine-0.1.1-windows-x64.zip",
    sha256: digest,
    name: "tyrant-engine-0.1.1-windows-x64.zip",
    platform: "win32",
  });
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({ ...releaseFixture(digest), draft: true })).toThrow("release_not_published");
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({ ...releaseFixture(digest), prerelease: true })).toThrow("release_prerelease_unsupported");
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({ ...releaseFixture(digest), tag_name: "latest" })).toThrow("release_tag_invalid");
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({ ...releaseFixture(digest), assets: [] })).toThrow("release_asset_missing");
});

test("selects the Linux x64 archive with the matching release digest", () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const digest = "b".repeat(64);
  expect(releaseUpdateApi.selectReleaseAsset(releaseFixture(digest, "linux"), "linux")).toEqual({
    version: "0.1.1",
    url: "https://github.com/thienty1207/Tyranitar/releases/download/v0.1.1/tyrant-engine-0.1.1-linux-x64.tar.gz",
    sha256: digest,
    name: "tyrant-engine-0.1.1-linux-x64.tar.gz",
    platform: "linux",
  });
});

test("requires the GitHub asset SHA-256 digest and rejects tampered or untrusted package metadata", () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const bytes = new TextEncoder().encode("tyrant release archive fixture");
  const digest = createHash("sha256").update(bytes).digest("hex");
  expect(releaseUpdateApi.verifyReleaseDigest(bytes, `sha256:${digest}`)).toBe(true);
  expect(releaseUpdateApi.verifyReleaseDigest(bytes, `sha256:${"0".repeat(64)}`)).toBe(false);
  expect(() => releaseUpdateApi.verifyReleaseDigest(bytes, digest)).toThrow("release_digest_invalid");
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({
    ...releaseFixture(digest),
    assets: [{ ...releaseFixture(digest).assets[0], browser_download_url: "https://example.com/tyrant.zip" }],
  })).toThrow("release_asset_url_untrusted");
  expect(() => releaseUpdateApi.selectWindowsReleaseAsset({
    ...releaseFixture(digest),
    assets: [{ ...releaseFixture(digest).assets[0], digest: null }],
  })).toThrow("release_digest_missing");
});

test("rejects ZIP entry paths that escape the staged package directory", () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  expect(releaseUpdateApi.isSafeArchiveEntry("src/index.ts")).toBe(true);
  expect(releaseUpdateApi.isSafeArchiveEntry("vendor/skills/manifest.json")).toBe(true);
  expect(releaseUpdateApi.isSafeArchiveEntry("../outside.txt")).toBe(false);
  expect(releaseUpdateApi.isSafeArchiveEntry("src/../../outside.txt")).toBe(false);
  expect(releaseUpdateApi.isSafeArchiveEntry("C:/Windows/system.ini")).toBe(false);
  expect(releaseUpdateApi.isSafeArchiveEntry("\\server\share\file")).toBe(false);
});

test("downloads, verifies, stages, activates, and refreshes a newer stable Windows release", async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const bytes = new TextEncoder().encode("verified 0.1.1 archive");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const requests: string[] = [];
  const calls: string[] = [];
  const result = await releaseUpdateApi.updateTyrant({
    platform: "win32",
    currentVersion: "0.1.0",
    currentRoot: "C:\\Tyrant\\versions\\0.1.0",
    stateDirectory: "C:\\Users\\tester\\AppData\\Local\\Tyrant",
    fetch: async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.includes("api.github.com")) return new Response(JSON.stringify(releaseFixture(digest)), { status: 200 });
      return new Response(bytes, { status: 200 });
    },
    installArchive: async (asset, archiveBytes) => {
      expect(asset.version).toBe("0.1.1");
      expect(archiveBytes).toEqual(bytes);
      calls.push("install");
      return "C:\\Users\\tester\\AppData\\Local\\Tyrant\\versions\\0.1.1";
    },
    activateVersion: async (version) => { calls.push(`activate:${version}`); },
    refreshDsh: async () => { calls.push("dsh"); return { status: "installed", profile: "desktop" }; },
    refreshProjects: async () => { calls.push("projects"); return [{ project_root: "D:\\project", status: "updated" }]; },
    refreshComponents: async () => { calls.push("components"); return { status: "ready" }; },
  });
  expect(requests).toHaveLength(2);
  expect(calls).toEqual(["install", "activate:0.1.1", "components", "dsh", "projects"]);
  expect(result).toMatchObject({ status: "updated", previous_version: "0.1.0", version: "0.1.1", components: { status: "ready" } });
});

test("does not install or activate a release when its downloaded bytes fail the published digest", async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const bytes = new TextEncoder().encode("modified archive");
  const calls: string[] = [];
  await expect(releaseUpdateApi.updateTyrant({
    platform: "win32",
    currentVersion: "0.1.0",
    currentRoot: "C:\\Tyrant\\versions\\0.1.0",
    stateDirectory: "C:\\Users\\tester\\AppData\\Local\\Tyrant",
    fetch: async (input) => String(input).includes("api.github.com")
      ? new Response(JSON.stringify(releaseFixture("a".repeat(64))), { status: 200 })
      : new Response(bytes, { status: 200 }),
    installArchive: async () => { calls.push("install"); return "unused"; },
    activateVersion: async () => { calls.push("activate"); },
  })).rejects.toThrow("release_digest_mismatch");
  expect(calls).toEqual([]);
});

test("a newer release becomes active only after its complete refreshed generation is ready", async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const stateDirectory = join(fixtures, "staged-release-activation-state");
  const versions = join(stateDirectory, "versions");
  const priorRoot = join(versions, "0.1.0");
  const packageRoot = join(versions, "0.1.1");
  const generationRoot = join(versions, "0.1.1-generation-test");
  await Promise.all([priorRoot, packageRoot].map((root) => mkdir(root, { recursive: true })));
  await writeFile(join(priorRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.0" }));
  await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.1" }));
  const currentFile = join(stateDirectory, "current.txt");
  await writeFile(currentFile, `${priorRoot}\n`);
  const bytes = new TextEncoder().encode("verified 0.1.1 archive");
  const digest = createHash("sha256").update(bytes).digest("hex");
  let pointerDuringRefresh = "";
  let projectsRoot = "";
  const result = await releaseUpdateApi.updateTyrant({
    platform: "linux", currentVersion: "0.1.0", currentRoot: priorRoot, stateDirectory, env: {},
    fetch: async (input) => String(input).includes("api.github.com")
      ? new Response(JSON.stringify(releaseFixture(digest, "linux")), { status: 200 })
      : new Response(bytes, { status: 200 }),
    installArchive: async () => packageRoot,
    refreshComponents: async (root) => {
      pointerDuringRefresh = (await readFile(currentFile, "utf8")).trim();
      expect(root).toBe(packageRoot);
      await mkdir(generationRoot, { recursive: true });
      await writeFile(join(generationRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.1" }));
      const pointerTemp = `${currentFile}.tmp`;
      await writeFile(pointerTemp, `${generationRoot}\n`);
      await rename(pointerTemp, currentFile);
      return { status: "ready", active_root: generationRoot };
    },
    refreshDsh: async (root) => { expect(root).toBe(generationRoot); return { status: "installed", profile: "desktop" }; },
    refreshProjects: async (root) => { projectsRoot = root; return []; },
  });

  expect(pointerDuringRefresh).toBe(priorRoot);
  expect((await readFile(currentFile, "utf8")).trim()).toBe(generationRoot);
  expect(projectsRoot).toBe(generationRoot);
  expect(result).toMatchObject({ status: "updated", previous_version: "0.1.0", version: "0.1.1" });
});

test("a failed new-release refresh keeps the prior release active and reconciles from it", async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const stateDirectory = join(fixtures, "failed-release-activation-state");
  const versions = join(stateDirectory, "versions");
  const priorRoot = join(versions, "0.1.0");
  const packageRoot = join(versions, "0.1.1");
  await Promise.all([priorRoot, packageRoot].map((root) => mkdir(root, { recursive: true })));
  await writeFile(join(priorRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.0" }));
  await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "tyrant-engine", version: "0.1.1" }));
  const currentFile = join(stateDirectory, "current.txt");
  await writeFile(currentFile, `${priorRoot}\n`);
  const bytes = new TextEncoder().encode("verified 0.1.1 archive");
  const digest = createHash("sha256").update(bytes).digest("hex");
  let projectsRoot = "";
  const result = await releaseUpdateApi.updateTyrant({
    platform: "linux", currentVersion: "0.1.0", currentRoot: priorRoot, stateDirectory, env: {},
    fetch: async (input) => String(input).includes("api.github.com")
      ? new Response(JSON.stringify(releaseFixture(digest, "linux")), { status: 200 })
      : new Response(bytes, { status: 200 }),
    installArchive: async () => packageRoot,
    refreshComponents: async () => ({ status: "ready_with_gaps", error: "component_snapshot_validation_failed" }),
    refreshDsh: async (root) => { expect(root).toBe(priorRoot); return { status: "installed", profile: "desktop" }; },
    refreshProjects: async (root) => { projectsRoot = root; return []; },
  });

  expect((await readFile(currentFile, "utf8")).trim()).toBe(priorRoot);
  expect(projectsRoot).toBe(priorRoot);
  expect(result).toMatchObject({ status: "updated_with_gaps", previous_version: "0.1.0", version: "0.1.0" });
});

test("reconciles DSH and registered projects for an already-current release without downloading", async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const bytes = new TextEncoder().encode("unused");
  const digest = createHash("sha256").update(bytes).digest("hex");
  let requestCount = 0;
  const refreshes: string[] = [];
  const result = await releaseUpdateApi.updateTyrant({
    platform: "win32",
    currentVersion: "0.1.1",
    currentRoot: "C:\\Tyrant\\versions\\0.1.1",
    stateDirectory: "C:\\Users\\tester\\AppData\\Local\\Tyrant",
    fetch: async () => { requestCount += 1; return new Response(JSON.stringify(releaseFixture(digest)), { status: 200 }); },
    installArchive: async () => { throw new Error("must_not_install"); },
    activateVersion: async () => { throw new Error("must_not_activate"); },
    refreshComponents: async () => { refreshes.push("components"); return { status: "ready" }; },
    refreshDsh: async () => { refreshes.push("dsh"); return { status: "installed", profile: "desktop" }; },
    refreshProjects: async () => { refreshes.push("projects"); return [{ project_root: "C:/project", status: "updated" }]; },
  });
  expect(result).toMatchObject({
    status: "up_to_date", previous_version: "0.1.1", version: "0.1.1", components: { status: "ready" },
    dsh_plugin: { status: "installed" }, projects: [{ project_root: "C:/project", status: "updated" }],
  });
  expect(refreshes).toEqual(["components", "dsh", "projects"]);
  expect(requestCount).toBe(1);
});

test("default update refreshes registered projects while preserving their vault binding", { timeout: 30_000 }, async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const stateDirectory = join(fixtures, "state");
  const projectRoot = join(fixtures, "registered-project");
  const vaultPath = join(fixtures, "vault");
  const firstEngineRoot = join(fixtures, "engine-0.1.0");
  const nextEngineRoot = join(fixtures, "engine-0.1.1");
  await Promise.all([mkdir(projectRoot, { recursive: true }), mkdir(vaultPath, { recursive: true })]);
  await engineFixture(firstEngineRoot, "// Tyrant 0.1.0 hook\n");
  await engineFixture(nextEngineRoot, "// Tyrant 0.1.1 hook\n");
  const verifiedBundle = await VerifiedPinnedSkillBundle.load(nextEngineRoot);
  expect(verifiedBundle.filesFor(nextEngineRoot)).toHaveLength(10);
  const profile = await activateVaultProfile({ vaultPath, name: "Project vault", endpoint: "http://127.0.0.1:49375/mcp", configPath: join(vaultPath, "config.toml") }, { stateDirectory });
  const binding = await bindProjectProfile({ projectRoot, profile }, { stateDirectory });
  const guidance = { profileId: profile.id, profileName: profile.name, ...binding.scope };
  expect((await installProjectAdapters({ projectRoot, tyrantRoot: firstEngineRoot, hosts: ["codex"], profileGuidance: guidance })).status).toBe("installed");
  await registerInstalledProject(projectRoot, ["codex"], { stateDirectory });

  const bytes = new TextEncoder().encode("verified 0.1.1 archive");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const result = await releaseUpdateApi.updateTyrant({
    platform: "win32",
    currentVersion: "0.1.0",
    currentRoot: "C:\\Tyrant\\versions\\0.1.0",
    stateDirectory,
    env: {},
    fetch: async (input) => String(input).includes("api.github.com")
      ? new Response(JSON.stringify(releaseFixture(digest)), { status: 200 })
      : new Response(bytes, { status: 200 }),
    installArchive: async () => nextEngineRoot,
    activateVersion: async () => undefined,
    refreshDsh: async () => ({ status: "ready", profile: "workstation" }),
    refreshComponents: async () => ({ status: "ready" }),
  });

  expect(result.projects).toEqual([{ project_root: realpathSync.native(projectRoot), status: "updated" }]);
  expect(await readFile(join(projectRoot, ".tyrant", "adapters", "command-hook.js"), "utf8")).toBe("// Tyrant 0.1.1 hook\n");
  const codexConfig = Bun.TOML.parse(await readFile(join(projectRoot, ".codex", "config.toml"), "utf8")) as { mcp_servers: { tyrant: { args: string[] } } };
  expect(codexConfig.mcp_servers.tyrant.args).toEqual(["run", join(nextEngineRoot, "src", "index.ts")]);
  const after = await resolveProjectProfile(projectRoot, { stateDirectory });
  expect(after?.binding.profileId).toBe(profile.id);
  expect(after?.binding.scope).toEqual(binding.scope);
});

test("release update reconciles projects in a fresh process against the active skill snapshot", { timeout: 30_000 }, async () => {
  if (!releaseUpdateApi) throw new Error("release_update_module_missing");
  const stateDirectory = join(fixtures, "fresh-process-state");
  const projectRoot = join(fixtures, "fresh-process-project");
  const vaultPath = join(fixtures, "fresh-process-vault");
  const tyrantRoot = resolve(import.meta.dir, "..");
  await Promise.all([mkdir(projectRoot, { recursive: true }), mkdir(vaultPath, { recursive: true })]);
  const profile = await activateVaultProfile({
    vaultPath, name: "Fresh process vault", endpoint: "http://127.0.0.1:49375/mcp", configPath: join(vaultPath, "config.toml"),
  }, { stateDirectory });
  const binding = await bindProjectProfile({ projectRoot, profile }, { stateDirectory });
  const profileGuidance = { profileId: profile.id, profileName: profile.name, ...binding.scope };
  expect((await installProjectAdapters({ projectRoot, tyrantRoot, hosts: ["codex"], profileGuidance })).status).toBe("installed");
  await registerInstalledProject(projectRoot, ["codex"], { stateDirectory });

  const bytes = new TextEncoder().encode("same-version fresh-process fixture");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const result = await releaseUpdateApi.updateTyrant({
    platform: "linux",
    currentVersion: "0.1.2",
    currentRoot: tyrantRoot,
    stateDirectory,
    env: {},
    fetch: async () => new Response(JSON.stringify(releaseFixture(digest, "linux")), { status: 200 }),
    refreshComponents: async () => ({ status: "ready" }),
    refreshDsh: async () => ({ status: "installed", profile: "desktop" }),
  });

  expect(result).toMatchObject({
    status: "up_to_date",
    projects: [{ project_root: realpathSync.native(projectRoot), status: "already_current" }],
  });
  expect(await resolveProjectProfile(projectRoot, { stateDirectory })).toMatchObject({
    binding: { profileId: profile.id, scope: binding.scope },
  });
});
