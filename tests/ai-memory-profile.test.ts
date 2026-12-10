import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { VaultProfile } from "../src/setup/profiles";

const profilesApi = await import("../src/setup/profiles").catch(() => undefined);
const runtimeApi = await import("../src/setup/ai-memory-runtime").catch(() => undefined);
const providerApi = await import("../src/providers/ai-memory").catch(() => undefined);
const pinnedMemoryVersion = runtimeApi?.AI_MEMORY_PINNED_VERSION ?? "3.4.7";

test("Linux AI-Memory archives allow the upstream dot-slash prefix without allowing traversal", () => {
  expect(runtimeApi?.isSafeAiMemoryTarEntry("./")).toBe(true);
  expect(runtimeApi?.isSafeAiMemoryTarEntry("./ai-memory")).toBe(true);
  expect(runtimeApi?.isSafeAiMemoryTarEntry("./docs/install.md")).toBe(true);
  for (const entry of ["../escape", "./../escape", "./docs/../escape", "/absolute", "C:/escape", "./a\\..\\escape", "./docs/./file"]) {
    expect(runtimeApi?.isSafeAiMemoryTarEntry(entry)).toBe(false);
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "tyrant-ai-memory-profile-"));
  const stateDirectory = join(root, "user-state");
  const vaultA = join(root, "vault-a");
  const vaultB = join(root, "vault-b");
  const projectRoot = join(root, "project");
  await Promise.all([mkdir(vaultA), mkdir(vaultB), mkdir(projectRoot)]);
  return { root, stateDirectory, vaultA, vaultB, projectRoot };
}

async function writeAiMemoryConfig(vault: string, tokenPath = "auth-tokens/default", token = "profile-token") {
  const configPath = join(vault, "config.toml");
  const absoluteTokenPath = join(vault, tokenPath);
  await mkdir(join(absoluteTokenPath, ".."), { recursive: true });
  await writeFile(configPath, `[auth]\nbearer_token_file = "${tokenPath.replaceAll("\\", "/")}"\n`);
  await writeFile(absoluteTokenPath, token);
  return { configPath, tokenFile: absoluteTokenPath };
}

async function activateProfile(f: Awaited<ReturnType<typeof fixture>>, vault: string, name: string, port: number) {
  const config = await writeAiMemoryConfig(vault, "auth-tokens/default", `${name}-secret`);
  return profilesApi!.activateVaultProfile({
    vaultPath: vault,
    name,
    endpoint: `http://127.0.0.1:${port}/mcp`,
    configPath: config.configPath,
    tokenFile: config.tokenFile,
  }, { stateDirectory: f.stateDirectory });
}

test("a bound project keeps its saved AI-Memory profile when the user default changes", async () => {
  expect(profilesApi?.activateVaultProfile).toBeDefined();
  expect(providerApi?.getAiMemoryConfig).toBeDefined();
  if (!profilesApi || !providerApi) return;
  const f = await fixture();
  try {
    const profileA = await activateProfile(f, f.vaultA, "Profile A", 49375);
    const binding = await profilesApi.bindProjectProfile({ projectRoot: f.projectRoot, profile: profileA });
    await activateProfile(f, f.vaultB, "Profile B", 49376);

    const config = providerApi.getAiMemoryConfig(f.projectRoot, { TYRANT_STATE_DIR: f.stateDirectory });
    expect(config.url).toBe(profileA.endpoint);
    expect(config.authToken).toBe("Profile A-secret");
    expect(config.scope).toEqual(binding.scope);
    expect(config.profile?.id).toBe(profileA.id);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("configured custom bearer_token_file and fresh auth-tokens/default paths are read from config.toml", async () => {
  expect(runtimeApi?.readAiMemoryProfileConfig).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    const custom = await writeAiMemoryConfig(f.vaultA, "secrets/custom-token", "custom-token-value");
    const customProfile: VaultProfile = {
      id: "custom-profile", name: "Custom", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: custom.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const customConfig = runtimeApi.readAiMemoryProfileConfig(customProfile);
    expect(customConfig.tokenFile).toBe(custom.tokenFile);
    expect(customConfig.authToken).toBe("custom-token-value");

    const fresh = await writeAiMemoryConfig(f.vaultB, "auth-tokens/default", "generated-root-token");
    const freshProfile: VaultProfile = {
      id: "fresh-profile", name: "Fresh", vaultPath: f.vaultB,
      endpoint: "http://127.0.0.1:49376/mcp", configPath: fresh.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    expect(runtimeApi.readAiMemoryProfileConfig(freshProfile).authToken).toBe("generated-root-token");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("missing configured credentials fail with a safe code and no guessed token path", async () => {
  expect(runtimeApi?.readAiMemoryProfileConfig).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    const configPath = join(f.vaultA, "config.toml");
    await writeFile(configPath, '[auth]\nbearer_token_file = "custom/missing"\n');
    const profile: VaultProfile = {
      id: "missing-profile", name: "Missing", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    expect(() => runtimeApi.readAiMemoryProfileConfig(profile)).toThrow("token_file_missing");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("AI-Memory runtime starts only the selected profile and rejects endpoint identity mismatch", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    const config = await writeAiMemoryConfig(f.vaultA, "auth-tokens/default", "runtime-secret");
    const profile: VaultProfile = {
      id: "profile-runtime", name: "Runtime", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: config.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const expectedVaultHash = String(runtimeApi.aiMemoryProfileIdentityMarker(profile).body.match(/vault_sha256: ([a-f0-9]{64})/)?.[1]);
    const calls: Array<{ executable: string; args: string[] }> = [];
    let probes = 0;
    const dependencies = {
      executable: "ai-memory.exe",
      runCommand: async (executable: string, args: string[]) => {
        calls.push({ executable, args });
        return { exitCode: 0, stdout: `ai-memory ${pinnedMemoryVersion}` };
      },
      probe: async () => {
        probes += 1;
        if (probes === 1) throw new Error("ai_memory_endpoint_unreachable");
        return { serverName: "ai-memory", version: pinnedMemoryVersion, profileId: profile.id, vaultHash: expectedVaultHash };
      },
      startServer: async (executable: string, args: string[]) => {
        calls.push({ executable, args });
        return 41;
      },
      inspectEndpointOwner: async (_config: unknown, expectedProcessId?: number) => expectedProcessId ? "owned" : "absent",
      wait: async () => undefined,
      retries: 2,
    };
    const ensured = await runtimeApi.ensureAiMemoryProfile(profile, dependencies);
    expect(ensured.endpoint).toBe(profile.endpoint);
    expect(ensured.authStatus).toBe("ready");
    expect(ensured.version).toBe(pinnedMemoryVersion);
    expect(calls.some((call) => call.args.includes("--data-dir") && call.args.includes(f.vaultA))).toBe(true);
    expect(calls.some((call) => call.args.includes("runtime-secret"))).toBe(false);

    await expect(runtimeApi.ensureAiMemoryProfile(profile, {
      ...dependencies,
      inspectEndpointOwner: async () => "owned",
      probe: async () => ({ serverName: "ai-memory", version: pinnedMemoryVersion, profileId: "other-profile", vaultHash: expectedVaultHash }),
      startServer: async () => { throw new Error("must_not_start_after_identity_mismatch"); },
    })).rejects.toThrow("ai_memory_identity_mismatch");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("AI-Memory setup refuses an endpoint owned by another vault before sending the bearer", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    const config = await writeAiMemoryConfig(f.vaultA, "auth-tokens/default", "shared-root-token");
    const profile: VaultProfile = {
      id: "profile-a", name: "Profile A", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: config.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    let probeCalls = 0;
    await expect(runtimeApi.ensureAiMemoryProfile(profile, {
      executable: "ai-memory.exe",
      runCommand: async () => ({ exitCode: 0, stdout: `ai-memory ${pinnedMemoryVersion}` }),
      inspectEndpointOwner: async () => "foreign",
      probe: async () => { probeCalls += 1; return { serverName: "ai-memory", version: pinnedMemoryVersion, profileId: profile.id, vaultHash: "not-relevant" }; },
      startServer: async () => { throw new Error("must_not_start_when_port_is_owned"); },
    } as any)).rejects.toThrow("ai_memory_endpoint_owner_mismatch");
    expect(probeCalls).toBe(0);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("setup privately provisions the pinned AI-Memory binary when no system executable exists", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    const config = await writeAiMemoryConfig(f.vaultA, "auth-tokens/default", "runtime-secret");
    const profile: VaultProfile = {
      id: "profile-private-install", name: "Private install", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: config.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const expectedVaultHash = String(runtimeApi.aiMemoryProfileIdentityMarker(profile).body.match(/vault_sha256: ([a-f0-9]{64})/)?.[1]);
    const installedPaths: string[] = [];
    const result = await runtimeApi.ensureAiMemoryProfile(profile, {
      stateDirectory: f.stateDirectory,
      platform: "win32",
      arch: "x64",
      resolveSystemExecutable: () => undefined,
      installRuntime: async (stateDirectory: string) => {
        installedPaths.push(stateDirectory);
        return join(stateDirectory, "runtimes", "ai-memory", pinnedMemoryVersion, "ai-memory.exe");
      },
      runCommand: async (_executable: string, args: string[]) => ({
        exitCode: 0,
        stdout: args[0] === "--version" ? `ai-memory ${pinnedMemoryVersion}` : "initialized",
      }),
      inspectEndpointOwner: async () => "owned",
      probe: async () => ({ serverName: "ai-memory", version: pinnedMemoryVersion, profileId: profile.id, vaultHash: expectedVaultHash }),
    });

    expect(installedPaths).toEqual([f.stateDirectory]);
    expect(result).toMatchObject({ authStatus: "ready", version: pinnedMemoryVersion });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("cancels AI-Memory runtime provisioning when the preflight signal aborts", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  const controller = new AbortController();
  let resolveSignalSeen!: () => void;
  const signalSeen = new Promise<void>((resolve) => { resolveSignalSeen = resolve; });
  let commandsStarted = false;
  try {
    const profile: VaultProfile = {
      id: "profile-cancel-install", name: "Cancel install", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: join(f.vaultA, "config.toml"),
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const operation = runtimeApi.ensureAiMemoryProfile(profile, {
      stateDirectory: f.stateDirectory,
      platform: "win32",
      arch: "x64",
      resolveSystemExecutable: () => undefined,
      signal: controller.signal,
      installRuntime: async (_directory: string, _platform: NodeJS.Platform, _arch: string, signal?: AbortSignal) => {
        expect(signal).toBe(controller.signal);
        resolveSignalSeen();
        return await new Promise<string>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("ai_memory_cancelled")), { once: true });
        });
      },
      runCommand: async () => { commandsStarted = true; return { exitCode: 0, stdout: `ai-memory ${pinnedMemoryVersion}` }; },
    });
    await signalSeen;
    controller.abort();
    await expect(operation).rejects.toThrow("ai_memory_cancelled");
    expect(commandsStarted).toBe(false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("stops a newly started AI-Memory server when preflight is cancelled", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  const controller = new AbortController();
  let resolveStarted!: () => void;
  const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
  const stopped: number[] = [];
  try {
    const config = await writeAiMemoryConfig(f.vaultA, "auth-tokens/default", "runtime-secret");
    const profile: VaultProfile = {
      id: "profile-cancel-server", name: "Cancel server", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: config.configPath,
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const operation = runtimeApi.ensureAiMemoryProfile(profile, {
      stateDirectory: f.stateDirectory,
      executable: "ai-memory.exe",
      platform: "win32",
      arch: "x64",
      signal: controller.signal,
      runCommand: async (_executable: string, args: string[]) => ({
        exitCode: 0, stdout: args[0] === "--version" ? `ai-memory ${pinnedMemoryVersion}` : "initialized",
      }),
      inspectEndpointOwner: async () => "absent",
      startServer: async () => { resolveStarted(); return 43210; },
      stopServer: (processId: number) => { stopped.push(processId); },
      wait: async (_milliseconds: number, signal?: AbortSignal) => await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("ai_memory_cancelled")), { once: true });
      }),
    });
    await started;
    controller.abort();
    await expect(operation).rejects.toThrow("ai_memory_cancelled");
    expect(stopped).toEqual([43210]);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("cancellation terminates an active AI-Memory setup subprocess", async () => {
  expect(runtimeApi?.ensureAiMemoryProfile).toBeDefined();
  if (!runtimeApi) return;
  if (process.platform === "win32") return;
  const f = await fixture();
  const executable = join(f.root, "slow-ai-memory");
  const pidPath = join(f.root, "ai-memory.pid");
  await writeFile(executable, `#!/bin/sh\nprintf '%s' "$$" > '${pidPath}'\nexec sleep 30\n`, { mode: 0o700 });
  const controller = new AbortController();
  try {
    const profile: VaultProfile = {
      id: "profile-cancel-command", name: "Cancel command", vaultPath: f.vaultA,
      endpoint: "http://127.0.0.1:49375/mcp", configPath: join(f.vaultA, "config.toml"),
      createdAt: "2026-11-19T00:00:00.000Z", updatedAt: "2026-11-19T00:00:00.000Z",
    };
    const operation = runtimeApi.ensureAiMemoryProfile(profile, {
      stateDirectory: f.stateDirectory,
      executable,
      platform: "linux",
      arch: "x64",
      signal: controller.signal,
    });
    const deadline = Date.now() + 2_000;
    while (!existsSync(pidPath) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(existsSync(pidPath)).toBe(true);
    const pid = Number(await readFile(pidPath, "utf8"));
    controller.abort();
    await expect(operation).rejects.toThrow("ai_memory_cancelled");
    const exitDeadline = Date.now() + 1_000;
    let stillRunning = true;
    while (stillRunning && Date.now() < exitDeadline) {
      try { process.kill(pid, 0); await new Promise((resolve) => setTimeout(resolve, 10)); }
      catch { stillRunning = false; }
    }
    try { process.kill(pid, "SIGKILL"); } catch { /* The setup command may already have exited. */ }
    expect(stillRunning).toBe(false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("pinned AI-Memory downloader rejects an archive that does not match the release checksum", async () => {
  expect(runtimeApi?.installPinnedAiMemoryRuntime).toBeDefined();
  if (!runtimeApi) return;
  const f = await fixture();
  try {
    await expect(runtimeApi.installPinnedAiMemoryRuntime(f.stateDirectory, {
      platform: "win32", arch: "x64", fetcher: async () => new Response("not-a-release-archive"),
    })).rejects.toThrow("ai_memory_checksum_mismatch");
    expect(await Bun.file(join(f.stateDirectory, "runtimes", "ai-memory", pinnedMemoryVersion, "ai-memory.exe")).exists()).toBe(false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

test("AI-Memory retries interrupted download bodies and reports persistent failures safely", async () => {
  if (!runtimeApi) throw new Error("runtime_module_missing");
  const f = await fixture();
  let attempts = 0;
  try {
    const failingBody = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error("synthetic private detail")); } }));
    await expect(runtimeApi.installPinnedAiMemoryRuntime(f.stateDirectory, {
      platform: "win32", arch: "x64", fetcher: async () => { attempts += 1; return failingBody(); },
    })).rejects.toThrow("ai_memory_download_failed");
    expect(attempts).toBe(3);
    attempts = 0;
    await expect(runtimeApi.installPinnedAiMemoryRuntime(f.stateDirectory, {
      platform: "win32", arch: "x64", fetcher: async () => {
        attempts += 1;
        return attempts === 1 ? failingBody() : new Response("downloaded but wrong checksum");
      },
    })).rejects.toThrow("ai_memory_checksum_mismatch");
    expect(attempts).toBe(2);
    attempts = 0;
    await expect(runtimeApi.installPinnedAiMemoryRuntime(f.stateDirectory, {
      platform: "win32", arch: "x64", fetcher: async () => { attempts += 1; return new Response("denied", { status: 403 }); },
    })).rejects.toThrow("ai_memory_download_http_403");
    expect(attempts).toBe(1);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("Windows retries with PowerShell and still checks the archive digest", async () => {
  if (!runtimeApi) throw new Error("runtime_module_missing");
  const f = await fixture();
  let attempts = 0;
  let fallbackCalls = 0;
  try {
    await expect(runtimeApi.installPinnedAiMemoryRuntime(f.stateDirectory, {
      platform: "win32", arch: "x64",
      fetcher: async () => { attempts += 1; throw new Error("synthetic network error"); },
      runCommand: async (command, args, env) => {
        fallbackCalls += 1;
        expect(command).toBe("powershell.exe");
        expect(args.join(" ")).toContain("Invoke-WebRequest");
        expect(env?.TYRANT_AI_MEMORY_DOWNLOAD_URL).toStartWith("https://github.com/akitaonrails/ai-memory/releases/");
        await writeFile(env!.TYRANT_AI_MEMORY_DOWNLOAD_PATH!, "tampered archive");
        return { exitCode: 0, stdout: "" };
      },
    })).rejects.toThrow("ai_memory_checksum_mismatch");
    expect(attempts).toBe(3);
    expect(fallbackCalls).toBe(1);
    expect(await Bun.file(join(f.stateDirectory, "runtimes", "ai-memory", pinnedMemoryVersion, "ai-memory.exe")).exists()).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("AI-Memory extraction command expands and copies only the expected executable", () => {
  expect(runtimeApi?.buildAiMemoryExtractionCommand).toBeDefined();
  if (!runtimeApi) return;
  const command = runtimeApi.buildAiMemoryExtractionCommand();
  expect(command).toContain("ZipFile");
  expect(command).toContain("TYRANT_AI_MEMORY_ARCHIVE");
  expect(command).toContain("Get-ChildItem");
  expect(command).toContain("ai-memory.exe");
  expect(command).toContain("Copy-Item");
});
