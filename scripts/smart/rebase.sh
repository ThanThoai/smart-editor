#!/usr/bin/env bash
# SMART: move the Smart IDE branch onto a newer upstream stable tag.
# Usage: scripts/smart/rebase.sh <new-tag>      e.g. scripts/smart/rebase.sh 1.151.0
set -euo pipefail
cd "$(dirname "$0")/../.."
NEW="$1"
OLD=$(cat scripts/smart/UPSTREAM)
BRANCH=$(git symbolic-ref --short HEAD)
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "[smart] working tree not clean"; exit 1; }
git fetch --filter=blob:none origin "refs/tags/$NEW:refs/tags/$NEW"
BACKUP="backup/$BRANCH-before-$NEW"
git branch -f "$BACKUP" HEAD
echo "[smart] $BRANCH: $OLD → $NEW (backup: $BACKUP)"
git rebase --onto "$NEW" "$OLD" "$BRANCH"
echo "$NEW" > scripts/smart/UPSTREAM
git commit -q -m "smart: track upstream $NEW" scripts/smart/UPSTREAM
scripts/smart/check-hooks.sh
echo "[smart] next: pnpm install && pnpm run compile-client && node_modules/.bin/tsc -p src/tsconfig.json --noEmit"
