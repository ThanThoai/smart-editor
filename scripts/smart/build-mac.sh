#!/usr/bin/env bash
# SMART: build Smart IDE.app for macOS (unsigned; signing and notarization are M6).
# Usage: scripts/smart/build-mac.sh [arm64|x64]   → ../VSCode-darwin-<arch>/Smart IDE.app
set -euo pipefail
cd "$(dirname "$0")/../.."
ARCH="${1:-arm64}"
[ -x resources/smartd/node ] || scripts/smart/bundle-smartd.sh
scripts/smart/check-hooks.sh
pnpm run gulp "vscode-darwin-$ARCH-min"
echo "[smart] built: $(cd .. && pwd)/VSCode-darwin-$ARCH/Smart IDE.app"
