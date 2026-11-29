import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

test("bundled command hook loads when copied outside the Tyrant package", async () => {
  const sandbox = await mkdtemp(join(tmpdir(), "tyrant-command-hook-bundle-"));
  try {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, "..", "src", "adapters", "command-hook.ts")],
      outdir: sandbox,
      target: "bun",
      minify: true,
    });
    expect(build.success).toBe(true);
    if (!build.success) return;

    const bundlePath = join(sandbox, "command-hook.js");
    const importUrl = JSON.stringify(pathToFileURL(bundlePath).href);
    const child = Bun.spawn([process.execPath, "-e", `await import(${importUrl})`], {
      cwd: sandbox,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
