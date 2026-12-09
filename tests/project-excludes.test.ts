import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureGraphifyOutputExcluded } from "../src/setup/project-excludes";

test("Graphify output is ignored in Git metadata without changing the user's .gitignore", async () => {
  const root = await mkdtemp(join(tmpdir(), "tyrant-project-excludes-"));
  const originalIgnore = "dist/\n# user rule\n";
  try {
    await mkdir(join(root, ".git", "info"), { recursive: true });
    await writeFile(join(root, ".git", "info", "exclude"), "private-local-file\n");
    await writeFile(join(root, ".gitignore"), originalIgnore);
    expect(await ensureGraphifyOutputExcluded(root)).toBe("updated");
    expect(await ensureGraphifyOutputExcluded(root)).toBe("already_present");
    expect(await readFile(join(root, ".gitignore"), "utf8")).toBe(originalIgnore);
    expect(await readFile(join(root, ".git", "info", "exclude"), "utf8")).toContain("private-local-file\n");
    expect(await readFile(join(root, ".git", "info", "exclude"), "utf8")).toContain("/graphify-out/");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Graphify ignore setup leaves non-Git folders alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "tyrant-non-git-excludes-"));
  try { expect(await ensureGraphifyOutputExcluded(root)).toBe("not_git"); }
  finally { await rm(root, { recursive: true, force: true }); }
});
