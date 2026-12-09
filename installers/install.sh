#!/usr/bin/env bash
set -euo pipefail

REPOSITORY="thienty1207/Tyranitar"
INSTALL_ROOT="${TYRANT_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/tyrant}"
BUN_INSTALL_ROOT="$INSTALL_ROOT/tools/bun"
BIN_ROOT="$INSTALL_ROOT/bin"
USER_BIN="$HOME/.local/bin"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/tyrant-install.XXXXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT
mkdir -p "$INSTALL_ROOT"
INSTALL_ROOT="$(cd "$INSTALL_ROOT" && pwd -P)"
BUN_INSTALL_ROOT="$INSTALL_ROOT/tools/bun"
BIN_ROOT="$INSTALL_ROOT/bin"
mkdir -p "$INSTALL_ROOT/versions" "$INSTALL_ROOT/staging" "$BUN_INSTALL_ROOT" "$BIN_ROOT" "$USER_BIN"
if [[ "$(uname -s)" != "Linux" || "$(uname -m)" != "x86_64" && "$(uname -m)" != "amd64" ]]; then
  echo "tyrant_linux_x64_required" >&2
  exit 2
fi

is_supported_bun() {
  [[ "$1" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || return 1
  local major=$((10#${BASH_REMATCH[1]}))
  local minor=$((10#${BASH_REMATCH[2]}))
  (( major > 1 || (major == 1 && minor >= 4) ))
}

BUN_PATH="${TYRANT_BUN_PATH:-$BUN_INSTALL_ROOT/bin/bun}"
BUN_VERSION=""
if [[ -x "$BUN_PATH" ]]; then BUN_VERSION="$("$BUN_PATH" --version 2>/dev/null || true)"; fi
if ! is_supported_bun "$BUN_VERSION"; then
  SYSTEM_BUN="$(command -v bun || true)"
  if [[ -n "$SYSTEM_BUN" ]]; then
    SYSTEM_BUN_VERSION="$("$SYSTEM_BUN" --version 2>/dev/null || true)"
    if is_supported_bun "$SYSTEM_BUN_VERSION"; then BUN_PATH="$SYSTEM_BUN"; BUN_VERSION="$SYSTEM_BUN_VERSION"; fi
  fi
fi
if ! is_supported_bun "$BUN_VERSION"; then
  BUN_SCRIPT="$TMP_ROOT/bun-install.sh"
  if command -v curl >/dev/null 2>&1; then curl -fsSL https://bun.sh/install -o "$BUN_SCRIPT"
  elif command -v wget >/dev/null 2>&1; then wget -qO "$BUN_SCRIPT" https://bun.sh/install
  else echo "Install curl or wget to bootstrap Bun." >&2; exit 2; fi
  BUN_INSTALL="$BUN_INSTALL_ROOT" bash "$BUN_SCRIPT"
  BUN_PATH="$BUN_INSTALL_ROOT/bin/bun"
fi
if [[ ! -x "$BUN_PATH" ]]; then echo "bun_install_failed" >&2; exit 2; fi
BUN_VERSION="$("$BUN_PATH" --version)"
if ! is_supported_bun "$BUN_VERSION"; then echo "bun_version_unsupported" >&2; exit 2; fi

RELEASE_FIELDS="$("$BUN_PATH" -e 'const response = await fetch("https://api.github.com/repos/thienty1207/Tyranitar/releases/latest", { headers: { Accept: "application/vnd.github+json", "User-Agent": "Tyrant-Installer" } }); if (!response.ok) throw new Error("release_metadata_fetch_failed"); const release = await response.json(); if (release.draft || release.prerelease || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.tag_name)) throw new Error("release_tag_invalid"); const version = release.tag_name.slice(1); const name = `tyrant-engine-${version}-linux-x64.tar.gz`; const matches = release.assets.filter((asset) => asset.name === name && asset.state === "uploaded"); if (matches.length !== 1 || !/^sha256:[a-f0-9]{64}$/i.test(matches[0].digest ?? "")) throw new Error("release_asset_missing_or_unverified"); const url = new URL(matches[0].browser_download_url); if (url.protocol !== "https:" || url.hostname !== "github.com" || url.pathname !== `/thienty1207/Tyranitar/releases/download/v${version}/${name}`) throw new Error("release_asset_url_untrusted"); console.log([version, name, url.toString(), matches[0].digest.slice(7).toLowerCase()].join("\t"));')"
IFS=$'\t' read -r VERSION ASSET_NAME ASSET_URL ASSET_SHA256 <<< "$RELEASE_FIELDS"
if [[ -z "$VERSION" || -z "$ASSET_URL" ]]; then echo "release_asset_invalid" >&2; exit 2; fi

ARCHIVE_PATH="$TMP_ROOT/$ASSET_NAME"
if command -v curl >/dev/null 2>&1; then curl -fL --retry 3 --retry-delay 1 "$ASSET_URL" -o "$ARCHIVE_PATH"
elif command -v wget >/dev/null 2>&1; then wget -q "$ASSET_URL" -O "$ARCHIVE_PATH"
else echo "Install curl or wget to download Tyrant." >&2; exit 2; fi
if [[ "$(stat -c '%s' "$ARCHIVE_PATH")" -gt 268435456 ]]; then echo "release_asset_too_large" >&2; exit 2; fi
ACTUAL_SHA256="$(sha256sum "$ARCHIVE_PATH" | cut -d ' ' -f1)"
if [[ "$ACTUAL_SHA256" != "$ASSET_SHA256" ]]; then echo "release_digest_mismatch" >&2; exit 2; fi
ARCHIVE_ENTRIES="$(tar -tzf "$ARCHIVE_PATH")" || { echo "release_archive_invalid" >&2; exit 2; }
while IFS= read -r entry; do
  [[ -n "$entry" ]] || continue
  if [[ "$entry" == /* || "$entry" == ".." || "$entry" == "../"* || "$entry" == *"/.." || "$entry" == *"/../"* || "$entry" == "./"* ]]; then echo "release_archive_path_invalid" >&2; exit 2; fi
done <<< "$ARCHIVE_ENTRIES"

VERSION_ROOT="$INSTALL_ROOT/versions/$VERSION"
STAGE_ROOT="$INSTALL_ROOT/staging/$VERSION-$$"
if [[ -e "$VERSION_ROOT" ]]; then
  RECEIPT_STATUS="$(TYRANT_VERSION_ROOT="$VERSION_ROOT" TYRANT_EXPECTED_SHA="$ASSET_SHA256" "$BUN_PATH" -e 'try { const receipt = await Bun.file(`${process.env.TYRANT_VERSION_ROOT}/.tyrant-release.json`).json(); console.log(receipt.version && receipt.sha256 === process.env.TYRANT_EXPECTED_SHA ? "valid" : "invalid"); } catch { console.log("invalid"); }')"
  if [[ "$RECEIPT_STATUS" != "valid" ]]; then echo "release_version_path_conflict" >&2; exit 2; fi
else
  mkdir -p "$STAGE_ROOT/package"
  tar --no-same-owner -xzf "$ARCHIVE_PATH" -C "$STAGE_ROOT/package"
  PACKAGE_VERSION="$(TYRANT_PACKAGE_ROOT="$STAGE_ROOT/package" "$BUN_PATH" -e 'const manifest = await Bun.file(`${process.env.TYRANT_PACKAGE_ROOT}/package.json`).json(); if (manifest.name !== "tyrant-engine") throw new Error("release_package_invalid"); console.log(manifest.version);')"
  if [[ "$PACKAGE_VERSION" != "$VERSION" ]]; then echo "release_package_version_mismatch" >&2; exit 2; fi
  for required in bun.lock src/cli.ts src/index.ts integrations/command-hook.js integrations/dsh/index.js integrations/opencode/index.js vendor/skills/manifest.json vendor/upstream-runtimes.json scripts/refresh-runtime-manifest.ts scripts/refresh-vendored-skills.ts installers/tyrant.sh; do
    [[ -f "$STAGE_ROOT/package/$required" ]] || { echo "release_package_payload_missing:$required" >&2; exit 2; }
  done
  (
    cd "$STAGE_ROOT/package"
    "$BUN_PATH" install --frozen-lockfile --ignore-scripts
  )
  TYRANT_RECEIPT_PATH="$STAGE_ROOT/package/.tyrant-release.json" TYRANT_VERSION="$VERSION" TYRANT_ASSET_NAME="$ASSET_NAME" TYRANT_ASSET_SHA256="$ASSET_SHA256" "$BUN_PATH" -e 'await Bun.write(process.env.TYRANT_RECEIPT_PATH, JSON.stringify({ schema_version: 1, version: process.env.TYRANT_VERSION, asset_name: process.env.TYRANT_ASSET_NAME, sha256: process.env.TYRANT_ASSET_SHA256 }, null, 2) + "\n");'
  mv "$STAGE_ROOT/package" "$VERSION_ROOT"
  rm -rf "$STAGE_ROOT"
fi

cp "$VERSION_ROOT/installers/tyrant.sh" "$BIN_ROOT/tyrant"
cp "$VERSION_ROOT/installers/tyrant.sh" "$USER_BIN/tyrant"
chmod 700 "$BIN_ROOT/tyrant" "$USER_BIN/tyrant"
CURRENT_TMP="$INSTALL_ROOT/current.txt.$$"
printf '%s\n' "$VERSION_ROOT" > "$CURRENT_TMP"
mv "$CURRENT_TMP" "$INSTALL_ROOT/current.txt"
PATH_START="# BEGIN TYRANT USER PATH"
PATH_END="# END TYRANT USER PATH"
PROFILE_FILE="$HOME/.profile"
PROFILE_TMP="$TMP_ROOT/tyrant-profile"
if [[ -f "$PROFILE_FILE" ]] && grep -Fq "$PATH_START" "$PROFILE_FILE"; then
  awk -v start="$PATH_START" -v end="$PATH_END" '$0 == start { managed=1; next } $0 == end { managed=0; next } !managed { print }' "$PROFILE_FILE" > "$PROFILE_TMP"
elif [[ -f "$PROFILE_FILE" ]]; then
  cat "$PROFILE_FILE" > "$PROFILE_TMP"
fi
{
  printf '\n%s\n' "$PATH_START"
  printf 'export TYRANT_STATE_DIR=%q\n' "$INSTALL_ROOT"
  printf 'export TYRANT_BUN_PATH=%q\n' "$BUN_PATH"
  printf 'export PATH=%q:"$HOME/.local/bin:$PATH"\n' "$(dirname "$BUN_PATH")"
  printf '%s\n' "$PATH_END"
} >> "$PROFILE_TMP"
mv "$PROFILE_TMP" "$PROFILE_FILE"

export TYRANT_STATE_DIR="$INSTALL_ROOT" TYRANT_ROOT="$VERSION_ROOT" TYRANT_BUN_PATH="$BUN_PATH"
for SCRIPT in refresh-runtime-manifest.ts refresh-vendored-skills.ts; do
  if ! "$BUN_PATH" run "$VERSION_ROOT/scripts/$SCRIPT"; then
    echo "Tyrant installed; latest upstream refresh failed for $SCRIPT. Run tyrant update again when network access is available." >&2
  fi
done
if ! (cd "$VERSION_ROOT" && "$BUN_PATH" run build:integrations); then
  echo "Tyrant installed; host integration bundles could not be refreshed. Run tyrant update again when dependencies are available." >&2
fi
if ! "$BUN_PATH" run "$VERSION_ROOT/src/cli.ts" bootstrap; then
  echo "Tyrant installed; provider runtime bootstrap had gaps. Run tyrant bootstrap again when network access is available." >&2
fi
echo "Installed Tyrant $VERSION. Open a new terminal, then run: tyrant --version"
