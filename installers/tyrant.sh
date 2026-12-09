#!/usr/bin/env bash
set -euo pipefail

TYRANT_HOME="${TYRANT_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/tyrant}"
TYRANT_ROOT="$(cat "$TYRANT_HOME/current.txt" 2>/dev/null || true)"
if [[ -z "$TYRANT_ROOT" || ! -f "$TYRANT_ROOT/src/cli.ts" ]]; then
  echo "Tyrant is not installed for this user." >&2
  exit 2
fi
TYRANT_BUN_PATH="${TYRANT_BUN_PATH:-$TYRANT_HOME/tools/bun/bin/bun}"
if [[ ! -x "$TYRANT_BUN_PATH" ]]; then TYRANT_BUN_PATH="$(command -v bun || true)"; fi
if [[ -z "$TYRANT_BUN_PATH" || ! -x "$TYRANT_BUN_PATH" ]]; then
  echo "Bun runtime is missing. Reinstall Tyrant or restore Bun under $TYRANT_HOME/tools/bun." >&2
  exit 2
fi
export TYRANT_STATE_DIR="$TYRANT_HOME"
export TYRANT_ROOT
export TYRANT_BUN_PATH
exec "$TYRANT_BUN_PATH" run "$TYRANT_ROOT/src/cli.ts" "$@"
