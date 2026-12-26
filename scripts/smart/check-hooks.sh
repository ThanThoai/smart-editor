#!/usr/bin/env bash
# SMART: list every place where Smart IDE touches upstream files and check it against hooks.txt.
# Smart code lives in src/vs/platform/smart and src/vs/workbench/contrib/smart; everything else
# must be a marked hook point (`SMART:`) or a known product.json key, so monthly rebases stay small.
set -euo pipefail
cd "$(dirname "$0")/../.."
EXPECTED=scripts/smart/hooks.txt
# Smart-owned paths: never conflict on rebase, so they are not hook points.
OWNED=(':!src/vs/platform/smart' ':!src/vs/workbench/contrib/smart' ':!scripts/smart' ':!extensions/smart-ide' ':!extensions/theme-smart')
# Checks the committed tree (HEAD), so uncommitted work does not hide or fake a hook point.
ACTUAL=$(git grep -n "SMART:" HEAD -- . "${OWNED[@]}" \
	| sed -E 's/^HEAD://; s/^([^:]+):[0-9]+:.*SMART: */\1 | /' | sort)
status=0
if ! diff <(grep -v '^#' "$EXPECTED" | sed '/^$/d' | sort) <(echo "$ACTUAL") >/tmp/smart-hooks.diff; then
	echo "[smart] hook points differ from $EXPECTED (< expected, > actual):"
	cat /tmp/smart-hooks.diff
	status=1
fi
# Upstream files changed relative to the upstream base, outside the Smart folders.
BASE=$(cat scripts/smart/UPSTREAM)
CHANGED=$(git diff --name-only "$BASE"...HEAD -- . "${OWNED[@]}" | sort)
UNMARKED=""
for f in $CHANGED; do
	case "$f" in product.json|.gitignore|build/lib/i18n.resources.json) continue;; esac
	git grep -q "SMART:" HEAD -- "$f" || UNMARKED="$UNMARKED $f"
done
if [ -n "$UNMARKED" ]; then
	echo "[smart] upstream files changed without a SMART: marker:$UNMARKED"
	status=1
fi
git show HEAD:product.json | node -e '
const p = JSON.parse(require("fs").readFileSync(0, "utf8"));
const want = { nameShort: "Smart IDE", applicationName: "smart-ide", dataFolderName: ".smart-ide" };
for (const [k, v] of Object.entries(want)) if (p[k] !== v) { console.log(`[smart] product.json ${k} = ${p[k]} (expected ${v})`); process.exitCode = 1; }
if (!String(p.extensionsGallery?.serviceUrl).includes("open-vsx.org")) { console.log("[smart] product.json: gallery is not Open VSX"); process.exitCode = 1; }
' || status=1
[ $status = 0 ] && echo "[smart] hooks OK ($(echo "$ACTUAL" | sed '/^$/d' | wc -l | tr -d ' ') markers, base $BASE)"
exit $status
