#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
RELEASE_TAG="${1:-}"
BUN_PATH="${TYRANT_BUN_PATH:-$(command -v bun || true)}"
[[ -n "$BUN_PATH" ]] || { echo "bun_not_detected" >&2; exit 2; }
VERSION="$(TYRANT_PACKAGE_MANIFEST="$ROOT/package.json" "$BUN_PATH" -e 'const manifest = await Bun.file(process.env.TYRANT_PACKAGE_MANIFEST).json(); if (manifest.name !== "tyrant-engine" || !/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("package_manifest_invalid"); console.log(manifest.version);')"
EXPECTED_TAG="v$VERSION"
if [[ -z "$RELEASE_TAG" ]]; then RELEASE_TAG="$EXPECTED_TAG"; fi
if [[ "$RELEASE_TAG" != "$EXPECTED_TAG" ]]; then echo "release_tag_version_mismatch" >&2; exit 2; fi

for required in package.json bun.lock README.md LICENSE src/cli.ts src/index.ts integrations/command-hook.js integrations/dsh/index.js integrations/opencode/index.js vendor/skills/manifest.json vendor/upstream-runtimes.json scripts/refresh-runtime-manifest.ts scripts/refresh-vendored-skills.ts scripts/verify-release-inputs.ts scripts/benchmark-graphify.ts installers/tyrant.sh; do
  [[ -f "$ROOT/$required" ]] || { echo "release_payload_missing:$required" >&2; exit 2; }
done
"$BUN_PATH" run "$ROOT/scripts/verify-release-inputs.ts"

DIST="$ROOT/dist"
ARCHIVE="$DIST/tyrant-engine-$VERSION-linux-x64.tar.gz"
[[ ! -e "$ARCHIVE" ]] || { echo "release_archive_already_exists" >&2; exit 2; }
mkdir -p "$DIST"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/tyrant-package.XXXXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT
STAGE="$TMP_ROOT/package"
TMP_ARCHIVE="$TMP_ROOT/tyrant-engine-$VERSION-linux-x64.tar.gz"
mkdir -p "$STAGE/src" "$STAGE/integrations" "$STAGE/vendor" "$STAGE/scripts" "$STAGE/installers"
cp -R "$ROOT/src/." "$STAGE/src/"
cp -R "$ROOT/integrations/." "$STAGE/integrations/"
cp -R "$ROOT/vendor/." "$STAGE/vendor/"
cp "$ROOT/package.json" "$ROOT/bun.lock" "$ROOT/README.md" "$ROOT/LICENSE" "$STAGE/"
cp "$ROOT/scripts/refresh-runtime-manifest.ts" "$ROOT/scripts/refresh-vendored-skills.ts" "$ROOT/scripts/verify-release-inputs.ts" "$ROOT/scripts/benchmark-graphify.ts" "$STAGE/scripts/"
"$BUN_PATH" run "$ROOT/scripts/verify-release-inputs.ts" --provenance "$STAGE/provenance.json"
cp "$ROOT/installers/tyrant.sh" "$STAGE/installers/tyrant.sh"
chmod 700 "$STAGE/installers/tyrant.sh"

if find "$STAGE" \( -name node_modules -o -name .git -o -name '*.sqlite3' \) -print -quit | grep -q . || [[ -d "$STAGE/tests" ]]; then
  echo "release_archive_contains_development_files" >&2
  exit 2
fi
(cd "$STAGE" && tar -czf "$TMP_ARCHIVE" package.json bun.lock README.md LICENSE provenance.json src integrations vendor scripts installers/tyrant.sh)
tar -tzf "$TMP_ARCHIVE" | while IFS= read -r entry; do
  [[ -n "$entry" ]] || continue
  if [[ "$entry" == /* || "$entry" == *"/../"* || "$entry" == ".." || "$entry" == "./"* ]]; then
    echo "release_archive_path_invalid" >&2
    exit 2
  fi
done
mv "$TMP_ARCHIVE" "$ARCHIVE"
BYTES="$(stat -c '%s' "$ARCHIVE")"
SHA256="$(sha256sum "$ARCHIVE" | cut -d ' ' -f1)"
printf '{"path":"%s","version":"%s","tag":"%s","bytes":%s,"sha256":"%s"}\n' "$ARCHIVE" "$VERSION" "$RELEASE_TAG" "$BYTES" "$SHA256"
