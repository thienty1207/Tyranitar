import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isTrustedSkillBody } from "../src/routing/skill-integrity";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const gitBlobSha = (bytes: Uint8Array) => createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), Buffer.from(bytes)])).digest("hex");

function safeRelative(value: string): boolean {
  if (!value || value.includes("\0") || isAbsolute(value)) return false;
  const normalized = value.replaceAll("\\", "/");
  return normalized.split("/").every((part) => part && part !== "." && part !== "..");
}

function skillBody(content: string): string {
  const normalized = content.replaceAll("\r\n", "\n").trim();
  const end = normalized.startsWith("---\n") ? normalized.indexOf("\n---", 4) : -1;
  const start = end < 0 ? -1 : normalized.indexOf("\n", end + 4);
  return (start < 0 ? normalized : normalized.slice(start + 1)).trim();
}

export async function verifyPinnedReleaseInputs(repositoryRoot = root) {
  const manifestPath = resolve(repositoryRoot, "vendor", "skills", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, any>;
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.packages) || !Array.isArray(manifest.files)) throw new Error("skill_manifest_invalid");
  const catalog = await readFile(resolve(repositoryRoot, "src", "routing", "catalog.ts"), "utf8");
  for (const pkg of manifest.packages) {
    if (typeof pkg.commit !== "string" || !/^[a-f0-9]{40}$/.test(pkg.commit)
      || typeof pkg.tree_sha !== "string" || !/^[a-f0-9]{40}$/.test(pkg.tree_sha)
      || !catalog.includes(pkg.commit)) throw new Error("skill_source_pin_mismatch");
  }
  const seen = new Set<string>();
  for (const file of manifest.files) {
    if (typeof file.vendor_path !== "string" || !safeRelative(file.vendor_path)
      || !file.vendor_path.startsWith("vendor/skills/") || seen.has(file.vendor_path)
      || !/^[a-f0-9]{40}$/.test(file.git_blob_sha) || !/^[a-f0-9]{64}$/.test(file.sha256)
      || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 2_000_000) throw new Error("skill_manifest_file_invalid");
    seen.add(file.vendor_path);
    const absolute = resolve(repositoryRoot, file.vendor_path);
    const rel = relative(resolve(repositoryRoot), absolute);
    if (rel.startsWith(`..${sep}`) || rel === "..") throw new Error("skill_manifest_path_invalid");
    const bytes = await readFile(absolute);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256 || gitBlobSha(bytes) !== file.git_blob_sha) throw new Error("skill_snapshot_hash_mismatch");
    if (String(file.source_path).endsWith("/SKILL.md")) {
      const skillId = String(file.vendor_path).split("/")[2] ?? "";
      if (!isTrustedSkillBody(skillId, skillBody(bytes.toString("utf8")))) throw new Error("skill_body_pin_mismatch");
    }
  }
  const runtimeManifest = JSON.parse(await readFile(resolve(repositoryRoot, "vendor", "upstream-runtimes.json"), "utf8")) as Record<string, any>;
  if (runtimeManifest.schema_version !== 1) throw new Error("runtime_manifest_invalid");
  const runtimes = [runtimeManifest.ai_memory?.assets?.win32, runtimeManifest.ai_memory?.assets?.linux,
    runtimeManifest.graphify?.wheel, runtimeManifest.uv?.assets?.win32, runtimeManifest.uv?.assets?.linux];
  for (const runtime of runtimes) {
    if (!runtime || typeof runtime.url !== "string" || !/^https:\/\//.test(runtime.url)
      || typeof runtime.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(runtime.sha256)) throw new Error("runtime_pin_invalid");
  }
  return {
    skill_packages: manifest.packages.map((item: any) => ({ repository: item.repository, commit: item.commit, tree_sha: item.tree_sha })),
    skill_files: manifest.files.length,
    skill_manifest_sha256: sha256(await readFile(manifestPath)),
    runtime_manifest_sha256: sha256(await readFile(resolve(repositoryRoot, "vendor", "upstream-runtimes.json"))),
  };
}

async function writeProvenance(path: string, pins: Awaited<ReturnType<typeof verifyPinnedReleaseInputs>>) {
  const lockfileHash = sha256(await readFile(resolve(root, "bun.lock")));
  const commit = process.env.GITHUB_SHA?.trim() || (await Bun.$`git -C ${root} rev-parse HEAD`.text()).trim();
  const version = JSON.parse(await readFile(resolve(root, "package.json"), "utf8")).version as string;
  const value = {
    schema_version: 1,
    tyrant_version: version,
    source_commit: commit,
    bun_version: Bun.version,
    lockfile_sha256: lockfileHash,
    pinned_inputs: pins,
  };
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

if (import.meta.main) {
  const pins = await verifyPinnedReleaseInputs(root);
  const output = process.argv[2] === "--provenance" ? process.argv[3] : undefined;
  if (process.argv[2] === "--provenance" && !output) throw new Error("provenance_output_required");
  if (output) await writeProvenance(resolve(output), pins);
  process.stdout.write(`${JSON.stringify({ status: "verified", ...pins, ...(output ? { provenance: resolve(output) } : {}) }, null, 2)}\n`);
}
