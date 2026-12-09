import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";

const START = "# BEGIN TYRANT GRAPHIFY OUTPUT";
const END = "# END TYRANT GRAPHIFY OUTPUT";

async function gitDirectory(projectRoot: string): Promise<string | undefined> {
  const gitPath = resolve(projectRoot, ".git");
  try {
    const info = await lstat(gitPath);
    if (info.isSymbolicLink()) return undefined;
    if (info.isDirectory()) return await realpath(gitPath);
    if (!info.isFile() || info.size > 4_096) return undefined;
    const text = (await readFile(gitPath, "utf8")).trim();
    const match = /^gitdir:\s*(.+)$/i.exec(text);
    if (!match) return undefined;
    const target = resolve(projectRoot, match[1]!);
    if (!isAbsolute(target)) return undefined;
    return await realpath(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function ensureGraphifyOutputExcluded(projectRoot: string): Promise<"updated" | "already_present" | "not_git"> {
  const gitDir = await gitDirectory(resolve(projectRoot));
  if (!gitDir) return "not_git";
  const excludePath = resolve(gitDir, "info", "exclude");
  if (!excludePath.startsWith(`${gitDir}${sep}`)) throw new Error("git_exclude_path_invalid");
  await mkdir(dirname(excludePath), { recursive: true });
  let previous = "";
  try {
    const info = await lstat(excludePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) throw new Error("git_exclude_file_invalid");
    previous = await readFile(excludePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const managed = `${START}\n/graphify-out/\n${END}`;
  const start = previous.indexOf(START);
  const end = previous.indexOf(END);
  if (start >= 0 && end >= start) {
    const current = previous.slice(start, end + END.length);
    if (current === managed) return "already_present";
    previous = `${previous.slice(0, start)}${managed}${previous.slice(end + END.length)}`;
  } else {
    previous = `${previous.replace(/\s*$/, "")}${previous.trim() ? "\n\n" : ""}${managed}\n`;
  }
  await writeFile(excludePath, previous, { encoding: "utf8", mode: 0o600 });
  return "updated";
}
