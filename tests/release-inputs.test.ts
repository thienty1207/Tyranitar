import { expect, test } from "bun:test";
import { verifyPinnedReleaseInputs } from "../scripts/verify-release-inputs";

test("release input verification validates only committed skill and runtime snapshots", async () => {
  const verified = await verifyPinnedReleaseInputs();
  expect(verified.skill_packages).toHaveLength(3);
  expect(verified.skill_files).toBeGreaterThan(0);
  expect(verified.skill_manifest_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(verified.runtime_manifest_sha256).toMatch(/^[a-f0-9]{64}$/);
});
