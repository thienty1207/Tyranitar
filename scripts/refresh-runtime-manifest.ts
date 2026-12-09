import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const headers = { Accept: "application/vnd.github+json", "User-Agent": "Tyrant-Engine" };

async function readJson(url: string, github = false): Promise<any> {
  const response = await fetch(url, { headers: github ? headers : { "User-Agent": "Tyrant-Engine" }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`runtime_metadata_fetch_failed:${response.status}`);
  return await response.json();
}

function sha(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) throw new Error("runtime_digest_missing");
  return value.toLowerCase();
}

const [aiMemoryRelease, graphifyPackage, uvRelease] = await Promise.all([
  readJson("https://api.github.com/repos/akitaonrails/ai-memory/releases/latest", true),
  readJson("https://pypi.org/pypi/graphifyy/json"),
  readJson("https://api.github.com/repos/astral-sh/uv/releases/latest", true),
]);

if (aiMemoryRelease.draft || aiMemoryRelease.prerelease || !/^v\d+\.\d+\.\d+$/.test(aiMemoryRelease.tag_name)) throw new Error("ai_memory_release_invalid");
const aiMemoryVersion = aiMemoryRelease.tag_name.slice(1);
const aiMemoryAsset = (platform: "win32" | "linux") => {
  const name = platform === "win32" ? "ai-memory-windows-x86_64.zip" : "ai-memory-linux-x86_64.tar.gz";
  const matches = aiMemoryRelease.assets.filter((asset: any) => asset.name === name && asset.state === "uploaded");
  if (matches.length !== 1) throw new Error(`ai_memory_asset_missing:${platform}`);
  const asset = matches[0];
  const url = new URL(asset.browser_download_url);
  if (url.protocol !== "https:" || url.hostname !== "github.com" || !url.pathname.endsWith(`/releases/download/v${aiMemoryVersion}/${name}`)) throw new Error("ai_memory_asset_url_invalid");
  return { name, url: url.toString(), sha256: sha(asset.digest?.replace(/^sha256:/, "")) };
};

const graphifyVersion = String(graphifyPackage.info?.version ?? "");
if (!/^\d+\.\d+\.\d+$/.test(graphifyVersion)) throw new Error("graphify_version_invalid");
const graphifyWheel = (graphifyPackage.releases?.[graphifyVersion] ?? []).filter((file: any) => file.filename.endsWith(".whl") && /py3-none-any\.whl$/.test(file.filename));
if (graphifyWheel.length !== 1) throw new Error("graphify_wheel_missing");
const graphifyFile = graphifyWheel[0];
const graphifyUrl = new URL(graphifyFile.url);
if (graphifyUrl.protocol !== "https:" || graphifyUrl.hostname !== "files.pythonhosted.org") throw new Error("graphify_wheel_url_invalid");

const uvVersion = String(uvRelease.tag_name ?? "").replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(uvVersion)) throw new Error("uv_version_invalid");
const uvAsset = (platform: "win32" | "linux") => {
  const name = platform === "win32" ? "uv-x86_64-pc-windows-msvc.zip" : "uv-x86_64-unknown-linux-gnu.tar.gz";
  const matches = uvRelease.assets.filter((asset: any) => asset.name === name && asset.state === "uploaded");
  if (matches.length !== 1) throw new Error(`uv_asset_missing:${platform}`);
  const asset = matches[0];
  const url = new URL(asset.browser_download_url);
  if (url.protocol !== "https:" || url.hostname !== "github.com" || !url.pathname.endsWith(`/releases/download/${uvRelease.tag_name}/${name}`)) throw new Error("uv_asset_url_invalid");
  return { name, url: url.toString(), sha256: sha(asset.digest?.replace(/^sha256:/, "")) };
};

const manifest = {
  schema_version: 1,
  generated_at: new Date().toISOString(),
  ai_memory: { version: aiMemoryVersion, assets: { win32: aiMemoryAsset("win32"), linux: aiMemoryAsset("linux") } },
  graphify: { version: graphifyVersion, wheel: { name: graphifyFile.filename, url: graphifyUrl.toString(), sha256: sha(graphifyFile.digests?.sha256) } },
  uv: { version: uvVersion, assets: { win32: uvAsset("win32"), linux: uvAsset("linux") } },
};
const path = join(root, "vendor", "upstream-runtimes.json");
await mkdir(dirname(path), { recursive: true });
await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ ai_memory: aiMemoryVersion, graphify: graphifyVersion, uv: uvVersion }, null, 2));
