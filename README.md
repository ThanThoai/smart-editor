# Smart IDE

Smart IDE is a code editor for working with coding agents (Claude Code, Codex) alongside a team's own knowledge, skills and playbooks. It is built on top of [Visual Studio Code - Open Source ("Code - OSS")](https://github.com/microsoft/vscode) and adds a native Smart workbench: areas for agent sessions, design documents and knowledge sources, a visual workflow builder, Archify diagrams, and a usage dashboard.

This repository is a standalone snapshot of the Code - OSS source (stable `1.151.0`, see [scripts/smart/UPSTREAM](scripts/smart/UPSTREAM)) plus the Smart changes. It does not include VS Code's commit history. The Smart UI is currently in Vietnamese.

![Workflow builder: a playbook drawn as an Archify workflow, with its steps and the playbook file](docs/images/workflow-builder.png)

## Features

- **Làm việc (Work)**: start agent sessions, each in its own worktree, and follow them grouped by state (waiting for you, running, needs review, idle). Run playbooks step by step, and approve or reject a step, or review its diff, before the next one starts.
- **Workflow builder**: create and edit playbooks visually. Each step has an agent, CLI, skills, outputs, a run condition, retries and an optional approval checkpoint. The flow is drawn as an Archify workflow, validated as you edit, and can be saved, run or exported as `.archify.json`.
- **Tài liệu (Docs)**: design documents, diagrams (Mermaid, PlantUML), OpenAPI/IDP specs, UI sketches and reports, with spec checks, discussion threads anchored to a passage or a region of a UI, and templates for documents, reports and agent answers.
- **Archify diagrams**: render sequence and workflow diagrams with the Archify renderer next to Mermaid. Click a message to ask an agent about it.
- **Nguồn tri thức (Knowledge sources)**: browse and search the workspace's knowledge, skills, playbooks and agents from `.smart/`, and review the knowledge and document edits that agents propose.
- **Usage dashboard**: see how sessions use knowledge and skills (usage, `[kb:]` citations, coverage, answers that follow templates) over 7, 30 or 90 days. The data stays local to the workspace.
- **Smart Light / Smart Dark** themes. Upstream AI features are off by default.

<table>
<tr>
<td><img src="docs/images/docs-diagram.png" alt="Docs area with a Mermaid sequence diagram, its message list and document templates"></td>
<td><img src="docs/images/archify.png" alt="The same sequence diagram rendered with Archify"></td>
</tr>
<tr>
<td align="center">Docs area: a sequence diagram with its messages and the template library</td>
<td align="center">The same diagram rendered with Archify</td>
</tr>
</table>

![Usage dashboard in the knowledge sources area (demo workspace without recorded sessions)](docs/images/usage-dashboard.png)

## How it fits together

The editor is the UI. The logic (the `smart` CLI, the `smartd` daemon and the MCP server that agents use) lives in the separate `smart_ide` monorepo, expected at `../smart_ide`. The editor runs `smart … --json` through a shared-process service, watches `.smart/` for changes and attaches terminals to agent sessions. A workspace opts in by having a `.smart/` folder (agents, knowledge, skills, playbooks, config).

## Build and run (macOS)

Requirements: Node `24.22.3` (from `.nvmrc`), corepack, and a checkout of `smart_ide` next to this repository.

```sh
nvm use                                         # Node from .nvmrc
corepack enable
corepack pnpm install
scripts/smart/bundle-smartd.sh ../smart_ide     # builds smartd into resources/smartd
corepack pnpm run compile-client
./scripts/code.sh /path/to/workspace            # dev run on a folder with .smart/
scripts/smart/build-mac.sh arm64                # packages ../VSCode-darwin-arm64/Smart IDE.app (unsigned)
```

Checks before committing:

```sh
node_modules/.bin/tsc -p src/tsconfig.json --noEmit
node build/oxlint.ts src/vs/workbench/contrib/smart
scripts/smart/check-hooks.sh                    # SMART: markers match hooks.txt
```

More detail: [scripts/smart/README.md](scripts/smart/README.md).

## Project layout

| Path | Content |
|---|---|
| `src/vs/platform/smart/` | Shared-process service that runs `smart … --json`, watches files and attaches PTYs |
| `src/vs/workbench/contrib/smart/` | Areas, views, terminals, Docs webview, workflow builder, Archify renderer, dashboard |
| `extensions/theme-smart/` | Smart Light / Smart Dark themes |
| `scripts/smart/` | smartd bundling, macOS packaging, hook audit (`hooks.txt`), rebase onto a new upstream tag |
| `product.json` | Smart IDE branding and product settings |

Everything else is Code - OSS. Upstream files are changed only at `SMART:` markers listed in [scripts/smart/hooks.txt](scripts/smart/hooks.txt), which keeps moving to a newer upstream release manageable.

## License and credits

Smart IDE is built on [Code - OSS](https://github.com/microsoft/vscode), Copyright (c) Microsoft Corporation, licensed under the MIT License (see [LICENSE.txt](LICENSE.txt)). Third-party notices are in [ThirdPartyNotices.txt](ThirdPartyNotices.txt).

Smart IDE is not affiliated with or endorsed by Microsoft. Visual Studio Code is a trademark of Microsoft Corporation.
