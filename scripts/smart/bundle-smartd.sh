#!/usr/bin/env bash
# SMART: build smartd from the smart_ide monorepo and place it in resources/smartd
#   resources/smartd/node                 Node.js binary (same ABI as the native modules)
#   resources/smartd/server/dist/bin.js   the `smart` / `smartd` CLI
# Usage: scripts/smart/bundle-smartd.sh [path/to/smart_ide]   (default: ../smart_ide)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MONO="$(cd "${1:-$ROOT/../smart_ide}" && pwd)"
NODE_BIN="${SMART_NODE:-$(command -v node)}"
OUT="$ROOT/resources/smartd"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "[smart] monorepo: $MONO"
echo "[smart] node:     $NODE_BIN ($("$NODE_BIN" -v))"
(cd "$MONO" && PATH="$(dirname "$NODE_BIN"):$PATH" corepack pnpm build >/dev/null)
(cd "$MONO" && PATH="$(dirname "$NODE_BIN"):$PATH" corepack pnpm --filter @smart-ide/server deploy --prod --legacy --config.node-linker=hoisted "$TMP/server" >/dev/null)

rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$TMP/server" "$OUT/server"          # hoisted layout: real files, no pnpm symlinks
rm -rf "$OUT/server/node_modules/.bin"
cp "$NODE_BIN" "$OUT/node"
chmod 755 "$OUT/node"
find "$OUT/server" -name spawn-helper -exec chmod 755 {} +   # node-pty 1.1.0 ships it without +x
cp "$MONO/LICENSE" "$OUT/LICENSE"
mkdir -p "$OUT/assets" && cp "$MONO/node_modules/mermaid/dist/mermaid.min.js" "$OUT/assets/"   # Mermaid renderer for the Docs area (M4)

# Smoke test with the bundled node: native modules (better-sqlite3, node-pty) must load.
"$OUT/node" "$OUT/server/dist/bin.js" --help >/dev/null
"$OUT/node" -e "require('$OUT/server/node_modules/better-sqlite3')(':memory:').close(); require('$OUT/server/node_modules/node-pty')"
echo "[smart] bundled smartd → $OUT ($(du -sh "$OUT" | cut -f1))"
