# Smart IDE editor (Code-OSS fork)

This branch (`smart/main`) is `microsoft/vscode` at the stable tag in `UPSTREAM`, plus the Smart IDE UI. The
logic (CLI, daemon, MCP server) lives in the `smart_ide` monorepo, expected at `../smart_ide`.

Full setup, configuration and troubleshooting: `smart_ide/docs/deployment.md`. Architecture:
`smart_ide/docs/architecture.md`.

## Quick build (macOS)

```sh
nvm use                                  # Node from .nvmrc (24.22.3)
corepack enable
corepack pnpm install
scripts/smart/bundle-smartd.sh ../smart_ide   # → resources/smartd (node + server + mermaid)
corepack pnpm run compile-client && ./scripts/code.sh /path/to/repo   # dev run
scripts/smart/build-mac.sh arm64          # → ../VSCode-darwin-arm64/Smart IDE.app (unsigned)
```

## Checks before committing

```sh
node_modules/.bin/tsc -p src/tsconfig.json --noEmit
node build/oxlint.ts src/vs/workbench/contrib/smart
scripts/smart/check-hooks.sh             # 7 SMART: markers, nothing else changed upstream
```

## Where Smart code lives

| Path | Content |
|---|---|
| `src/vs/platform/smart/` | shared-process service that runs `smart … --json`, watches files, attaches PTYs |
| `src/vs/workbench/contrib/smart/` | areas, views, terminals, Docs webview, workflow builder, Archify renderer, dashboard |
| `extensions/theme-smart/` | Smart Light / Smart Dark themes |
| `scripts/smart/` | bundle, build, hook audit (`hooks.txt`), rebase |

Upstream files are touched only at `SMART:` markers listed in `hooks.txt`. Strings bundled into the workbench
must stay Latin-1: use `\uXXXX` escapes in `String.raw` webview scripts.

## Files

| Script | Does |
|---|---|
| `bundle-smartd.sh [monorepo]` | builds the monorepo and copies smartd with its own Node into `resources/smartd` |
| `build-mac.sh [arm64|x64]` | bundles smartd if missing, runs `check-hooks.sh`, packages the app |
| `check-hooks.sh` | compares `SMART:` markers with `hooks.txt`; checks `product.json` |
| `rebase.sh <tag>` | moves `smart/main` onto a newer upstream stable tag (with a backup branch) |
