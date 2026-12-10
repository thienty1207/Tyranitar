import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { recoverAtomicSnapshot, runAtomicSnapshot } from "../src/state/snapshot-transaction";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await recoverAtomicSnapshot(root);
const vendorRoot = join(root, "vendor", "skills");
const packageSpecs = [
  { repo: "mattpocock/skills", license: "MIT", skill_ids: ["ask-matt", "tdd", "diagnosing-bugs", "code-review"], selected: (path: string) => /^skills\/engineering\/(ask-matt|tdd|diagnosing-bugs|code-review)\//.test(path) },
  { repo: "Leonxlnx/taste-skill", license: "MIT", skill_ids: ["design-taste-frontend"], selected: (path: string) => path.startsWith("skills/taste-skill/") },
  { repo: "cloudflare/security-audit-skill", license: "MIT", skill_ids: ["security-audit"], selected: (path: string) => path.startsWith("skills/security-audit/") },
] as const;

function gitBlobHash(bytes: Uint8Array): string {
  const header = Buffer.from(`blob ${bytes.length}\0`);
  return createHash("sha1").update(Buffer.concat([header, Buffer.from(bytes)])).digest("hex");
}

function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }

async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      output[index] = await mapper(items[index]!);
    }
  }));
  return output;
}

function targetPaths(repository: string, sourcePath: string) {
  if (sourcePath === "LICENSE") return { vendor_path: `vendor/skills/_licenses/${repository.replaceAll("/", "-")}-LICENSE`, project_path: `.tyrant/skills/_licenses/${repository.replaceAll("/", "-")}-LICENSE` };
  if (repository === "mattpocock/skills") {
    const tail = sourcePath.replace(/^skills\/engineering\//, "");
    return { vendor_path: `vendor/skills/${tail}`, project_path: `.tyrant/skills/${tail}` };
  }
  const tail = sourcePath.slice(repository === "Leonxlnx/taste-skill" ? "skills/taste-skill/".length : "skills/security-audit/".length);
  const folder = repository === "Leonxlnx/taste-skill" ? "design-taste-frontend" : "security-audit";
  return { vendor_path: `vendor/skills/${folder}/${tail}`, project_path: `.tyrant/skills/${folder}/${tail}` };
}

async function json(url: string): Promise<any> {
  const response = await fetch(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": "Tyrant-Engine" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`skill_metadata_fetch_failed:${response.status}`);
  return await response.json();
}

const manifestPackages: Array<Record<string, unknown>> = [];
const manifestFiles: Array<Record<string, unknown>> = [];
const selectedBodies = new Map<string, string>();
const downloads: Array<{ path: string; bytes: Uint8Array }> = [];
for (const pkg of packageSpecs) {
  const commitInfo = await json(`https://api.github.com/repos/${pkg.repo}/commits/main`);
  const commit = String(commitInfo.sha ?? "");
  const treeSha = String(commitInfo.commit?.tree?.sha ?? "");
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^[a-f0-9]{40}$/.test(treeSha)) throw new Error(`skill_commit_metadata_invalid:${pkg.repo}`);
  const tree = await json(`https://api.github.com/repos/${pkg.repo}/git/trees/${treeSha}?recursive=1`);
  if (tree.sha !== treeSha || tree.truncated || !Array.isArray(tree.tree)) throw new Error(`skill_tree_invalid:${pkg.repo}`);
  // Upstream test suites are not part of a skill's runtime payload, and Bun's
  // test discovery can execute them when scanning a Windows checkout.
  const selected = tree.tree.filter((item: any) => item?.type === "blob"
    && !/\.test\.[^/]+$/.test(String(item.path))
    && (item.path === "LICENSE" || pkg.selected(String(item.path))));
  if (!selected.length || selected.length > 2_048) throw new Error(`skill_file_count_invalid:${pkg.repo}`);
  const selectedFiles = await mapLimit(selected, 24, async (item: any) => {
    const sourcePath = String(item.path);
    const expectedGitSha = String(item.sha ?? "");
    const size = Number(item.size);
    if (!/^[a-f0-9]{40}$/.test(expectedGitSha) || !Number.isSafeInteger(size) || size < 0 || size > 2_000_000) throw new Error(`skill_tree_entry_invalid:${pkg.repo}`);
    const response = await fetch(`https://raw.githubusercontent.com/${pkg.repo}/${commit}/${sourcePath}`, { headers: { "User-Agent": "Tyrant-Engine" }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`skill_file_fetch_failed:${pkg.repo}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== size || gitBlobHash(bytes) !== expectedGitSha) throw new Error(`skill_file_hash_mismatch:${pkg.repo}:${sourcePath}`);
    const target = targetPaths(pkg.repo, sourcePath);
    const record = { source_path: sourcePath, ...target, git_blob_sha: expectedGitSha, sha256: sha256(bytes), size: bytes.length };
    return { record, targetPath: join(root, target.vendor_path), bytes, sourcePath, skillId: target.vendor_path.split("/")[2]! };
  });
  for (const item of selectedFiles) {
    manifestFiles.push(item.record);
    downloads.push({ path: item.targetPath, bytes: item.bytes });
    if (item.sourcePath.endsWith("/SKILL.md")) {
      const text = Buffer.from(item.bytes).toString("utf8").replaceAll("\r\n", "\n");
      const closing = text.startsWith("---\n") ? text.indexOf("\n---", 4) : -1;
      const end = closing < 0 ? -1 : text.indexOf("\n", closing + 1);
      selectedBodies.set(item.skillId, (end < 0 ? text : text.slice(end + 1)).trim());
    }
  }
  manifestPackages.push({ repository: `https://github.com/${pkg.repo}`, commit, tree_sha: treeSha, license: pkg.license, skill_ids: pkg.skill_ids });
}

const catalogPath = join(root, "src", "routing", "catalog.ts");
let catalog = await readFile(catalogPath, "utf8");
const replacements = [
  { repository: "https://github.com/mattpocock/skills", constant: "MATT_COMMIT", version: "MATT_VERSION" },
  { repository: "https://github.com/Leonxlnx/taste-skill", constant: "TASTE_COMMIT", version: "TASTE_VERSION" },
  { repository: "https://github.com/cloudflare/security-audit-skill", constant: "SECURITY_COMMIT", version: "SECURITY_VERSION" },
];
for (const replacement of replacements) {
  const pkg = manifestPackages.find((item) => item.repository === replacement.repository)!;
  const commit = String(pkg.commit);
  catalog = catalog.replace(new RegExp(`const ${replacement.constant} = "[a-f0-9]{40}";`), `const ${replacement.constant} = "${commit}";`);
  catalog = catalog.replace(new RegExp(`const ${replacement.version} = "[^"]*";`), `const ${replacement.version} = "main";`);
  const sourcePattern = new RegExp(`${replacement.repository.replaceAll("/", "\\/")}/tree/[a-f0-9]{40}`, "g");
  catalog = catalog.replace(sourcePattern, `${replacement.repository}/tree/${commit}`);
}

const integrityPath = join(root, "src", "routing", "skill-integrity.ts");
let integrity = await readFile(integrityPath, "utf8");
for (const [skillId, body] of selectedBodies) {
  const bodySha = sha256(Buffer.from(body.replaceAll("\r\n", "\n").trim()));
  const line = new RegExp(`("${skillId}": ")[a-f0-9]{64}(")`);
  if (!line.test(integrity)) throw new Error(`skill_hash_pin_missing:${skillId}`);
  integrity = integrity.replace(line, `$1${bodySha}$2`);
}

const snapshotTargets = [
  "vendor/skills",
  "src/routing/catalog.ts",
  "src/routing/skill-integrity.ts",
  "integrations/command-hook.js",
  "integrations/dsh/index.js",
  "integrations/opencode/index.js",
];
await runAtomicSnapshot(root, snapshotTargets, async () => {
  for (const directory of ["ask-matt", "tdd", "diagnosing-bugs", "code-review", "design-taste-frontend", "security-audit", "_licenses"]) {
    await rm(join(vendorRoot, directory), { recursive: true, force: true });
  }
  for (const download of downloads) {
    await mkdir(dirname(download.path), { recursive: true });
    await writeFile(download.path, download.bytes);
  }
  await writeFile(join(vendorRoot, "manifest.json"), `${JSON.stringify({ schema_version: 1, packages: manifestPackages, files: manifestFiles }, null, 2)}\n`);
  await writeFile(catalogPath, catalog);
  await writeFile(integrityPath, integrity);
  const bunPath = Bun.which("bun") ?? process.execPath;
  const build = Bun.spawn([bunPath, "run", "build:integrations"], {
    cwd: root, stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  if (await build.exited !== 0) throw new Error("skill_snapshot_integration_build_failed");
});

console.log(JSON.stringify({ packages: manifestPackages.map(({ repository, commit, tree_sha }) => ({ repository, commit, tree_sha })), files: manifestFiles.length, bytes: manifestFiles.reduce((sum, item) => sum + Number(item.size), 0) }, null, 2));
