#!/usr/bin/env bash
# Builds the Chrome Web Store upload (manifest.json at the zip's root, no source maps) from a git ref.
# Default: the current commit. Usage: scripts/store-zip.sh [ref] [out.zip]
set -euo pipefail
ROOT=$(git rev-parse --show-toplevel)
REF=${1:-HEAD}
OUT=$(realpath -m "${2:-$ROOT/navi-store.zip}")
TMP=$(mktemp -d)
trap 'git -C "$ROOT" worktree remove --force "$TMP/src" 2>/dev/null || true; rm -rf "$TMP"' EXIT
git -C "$ROOT" worktree add -q --detach "$TMP/src" "$REF"
ln -s "$ROOT/node_modules" "$TMP/src/node_modules"
(cd "$TMP/src" && npm run build > "$TMP/build.log" 2>&1) || { cat "$TMP/build.log"; exit 1; }
find "$TMP/src/dist" -name '*.map' -delete
rm -f "$OUT"
(cd "$TMP/src/dist" && zip -qr -9 "$OUT" .)
echo "$OUT from $(git -C "$ROOT" rev-parse --short "$REF"), version $(node -p "require('$TMP/src/dist/manifest.json').version"): $(du -h "$OUT" | cut -f1)"
