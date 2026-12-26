/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Bridge between the workbench and smartd (docs/design.md §2.2 of the smart_ide repo).
 */

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const ISmartService = createDecorator<ISmartService>('smartService');

/** IPC channel name; the service lives in the shared process (node). */
export const SMART_CHANNEL = 'smart';

export interface ISmartConfig {
	/** Node.js used to run the `smart` CLI. Default: bundled `resources/smartd/node`, else `node` on PATH. */
	readonly node?: string;
	/** Path to `bin.js` of @smart-ide/server. Default: bundled `resources/smartd/server/dist/bin.js`. */
	readonly cli?: string;
	/** Resolved login-shell environment from the window, so `git`, `claude`, `codex` are found. */
	readonly env?: Record<string, string>;
}

export interface ISmartStatus {
	readonly ok: boolean;
	readonly node: string;
	readonly cli: string;
	readonly error?: string;
	/** Folder with UI assets (mermaid.min.js) shipped with smartd, if found. */
	readonly assets?: string;
}

export interface ISmartTerminalData {
	readonly id: string;
	readonly data: string;
}

export interface ISmartTerminalExit {
	readonly id: string;
	readonly code?: number;
}

/**
 * Thin node-side bridge. Business logic stays in smartd / the `smart` CLI so the
 * terminal workflow and the editor always see the same state.
 */
export interface ISmartService {
	readonly _serviceBrand: undefined;

	/** Fires the workspace root whose `.smart/.runs/` or `.smart/proposals/` changed. */
	readonly onDidChangeSessions: Event<string>;
	readonly onTerminalData: Event<ISmartTerminalData>;
	readonly onTerminalExit: Event<ISmartTerminalExit>;

	configure(config: ISmartConfig): Promise<ISmartStatus>;
	/** Runs `smart <args> --root <root>` and returns stdout; rejects with stderr. */
	run(root: string, args: string[]): Promise<string>;
	/** Starts watching `<root>/.smart/.runs/` for session changes. */
	watch(root: string): Promise<void>;

	/** Attaches to the session PTY held by smartd; scrollback is replayed through `onTerminalData`. */
	attach(id: string, cols: number, rows: number): Promise<void>;
	input(id: string, data: string): Promise<void>;
	resize(id: string, cols: number, rows: number): Promise<void>;
	/** Detaches only; the CLI keeps running in smartd. */
	detach(id: string): Promise<void>;

	/** `git show <commit>:<path>` in `repo`; empty string when the file does not exist there. */
	readBase(repo: string, commit: string, path: string): Promise<string>;
	/** Raw text of a session's event log (`.smart/.runs/<id>.events.jsonl`), or ''. */
	readEvents(root: string, id: string): Promise<string>;
}

// ---- data shapes returned by the `smart` CLI (--json) ----

export type SmartSessionState = 'running' | 'blocked' | 'idle' | 'review' | 'sleeping' | 'done' | 'failed';

export interface ISmartSession {
	readonly id: string;
	readonly title: string;
	readonly agent: string;
	readonly cli: string;
	readonly mode: 'terminal' | 'headless';
	readonly isolation: 'worktree' | 'none';
	readonly state: SmartSessionState;
	readonly root: string;
	readonly cwd: string;
	readonly repoRoot?: string;
	readonly branch?: string;
	readonly baseBranch?: string;
	readonly baseCommit?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly usage?: { input: number; output: number; costUsd?: number };
	readonly terminal: { readonly alive: boolean } | null;
}

export interface ISmartResource {
	readonly type: 'agent' | 'skill' | 'playbook' | 'knowledge';
	readonly id: string;
	readonly fullId: string;
	readonly scope: string;
	readonly source: string;
	readonly title: string;
	readonly tags: string[];
	readonly path: string;
	readonly description?: string;
	readonly status?: string;
	readonly runtime?: { readonly cli?: string; readonly mode?: string } | null;
	readonly inputs?: Record<string, { type?: string; required?: boolean; description?: string }>;
}

export interface ISmartChangedFile {
	readonly status: string;
	readonly path: string;
}

export interface ISmartReview {
	readonly session: ISmartSession;
	readonly files: ISmartChangedFile[];
	readonly defaultFinish: 'merge' | 'pr' | null;
}

export interface ISmartSearchResult {
	readonly citation: string;
	readonly heading_path: string;
	readonly path: string;
	readonly start_line: number;
	readonly text: string;
	readonly source: string;
}

// ---- M4/M5 shapes ----

export type SmartStepState = 'pending' | 'running' | 'awaiting_approval' | 'done' | 'failed' | 'skipped';

export interface ISmartStepRun {
	readonly id: string;
	readonly agent: string;
	readonly cli?: string;
	readonly state: SmartStepState;
	readonly attempts: number;
	readonly sessionIds: string[];
	readonly outputs: Record<string, unknown>;
	readonly text?: string;
	readonly approved?: boolean;
	readonly note?: string;
	readonly error?: string;
}

export interface ISmartRun {
	readonly id: string;
	readonly playbook: string;
	readonly inputs: Record<string, unknown>;
	readonly state: 'running' | 'awaiting_approval' | 'done' | 'failed';
	readonly steps: ISmartStepRun[];
	readonly worktreeSession?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface ISmartDesignDoc {
	readonly type: string;
	readonly path: string;
	readonly rel: string;
	readonly title: string;
	readonly status?: string;
	readonly owner?: string;
	readonly related?: string[];
	readonly threads?: { readonly open: number; readonly resolved: number };
}

export interface ISmartSequenceMessage {
	readonly index: number;
	readonly line: number;
	readonly from: string;
	readonly to: string;
	readonly arrow: string;
	readonly text: string;
}

export interface ISmartProposal {
	readonly id: string;
	readonly kind: 'doc' | 'knowledge';
	readonly state: 'open' | 'accepted' | 'rejected';
	readonly path: string;
	readonly createdAt: string;
	readonly session?: string;
	readonly agent?: string;
	readonly rationale?: string;
	readonly knowledgeId?: string;
	readonly anchor?: ISmartAnchor;
}

export interface ISmartAnchor {
	readonly line_start: number;
	readonly line_end?: number;
	readonly quote?: string;
	/** Fractions (0–1) of the rendered image/UI. */
	readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
	readonly image?: string;
}

export interface ISmartProposalPreview {
	readonly proposal: ISmartProposal;
	readonly path: string;
	readonly before: string;
	readonly after: string;
	readonly diff: string;
	/** Breaking changes for IDP specs (OpenAPI, AsyncAPI, protobuf). */
	readonly warnings?: ISmartSpecIssue[];
}

export interface ISmartAskResult {
	readonly session: string;
	readonly thread?: string;
	readonly state: string;
	readonly answer: string;
	readonly proposals: ISmartProposal[];
	readonly costUsd?: number;
	readonly format?: ISmartAnswerCheck;
}

/** Whether an answer followed its answer format (`answers/<name>` template). */
export interface ISmartAnswerCheck {
	readonly format: string;
	readonly missing: string[];
	readonly words: number;
	readonly maxWords?: number;
	readonly tooLong: boolean;
	readonly ok: boolean;
	readonly repaired?: boolean;
}

// ---- docs area: threads, templates, specs, related docs, workflow builder ----

export interface ISmartThread {
	readonly id: string;
	readonly at: string;
	readonly path: string;
	readonly anchor: ISmartAnchor;
	readonly agent: string;
	readonly question: string;
	readonly answer: string;
	readonly session: string;
	readonly proposals: string[];
	readonly format?: ISmartAnswerCheck;
	readonly resolved?: { readonly at: string; readonly to: 'doc' | 'adr'; readonly path: string; readonly text: string };
}

export interface ISmartTemplate {
	/** `docs/<type>` or `reports/<name>`. */
	readonly id: string;
	readonly category: 'docs' | 'reports' | 'answers';
	readonly name: string;
	readonly ext: string;
	readonly scope: 'workspace' | 'user' | 'builtin';
	readonly path?: string;
	readonly description?: string;
	readonly shadows: string[];
}

export interface ISmartSpecIssue {
	readonly severity: 'error' | 'warning';
	readonly message: string;
	readonly line?: number;
}

export interface ISmartSpecResult {
	readonly path: string;
	readonly kind: 'openapi' | 'asyncapi' | 'proto' | null;
	readonly issues: ISmartSpecIssue[];
	readonly breaking: ISmartSpecIssue[];
	readonly base: string;
}

export interface ISmartRelatedEntry {
	readonly kind: 'knowledge' | 'doc';
	readonly id: string;
	readonly title: string;
	readonly path: string;
	readonly globs: string[];
}

export interface ISmartStepConfig {
	agent: string;
	checkpoint?: 'approve';
	outputs?: string[];
	skills?: string[];
	/** Answer format: `answers/<name>` template the step's answer must follow. */
	format?: string;
	when?: string;
	retry?: { max: number };
	runtime?: { cli?: string; model?: string };
}

export interface ISmartPlaybookModel {
	id: string;
	description: string;
	inputs: Record<string, { type?: string; required?: boolean; description?: string }>;
	context: string;
	steps: { id: string; config: ISmartStepConfig; prompt: string }[];
}

// ---- usage dashboard (`smart stats --json`) ----

export interface ISmartRate { readonly n: number; readonly of: number; readonly rate: number }

export interface ISmartStatsFilter { days?: number; agent?: string; cli?: string; playbook?: string }

export interface ISmartGroupStat {
	readonly key: string;
	readonly cli?: string;
	readonly sessions: number;
	readonly skill: ISmartRate;
	readonly knowledge: ISmartRate;
	readonly citation: ISmartRate;
	readonly format: ISmartRate;
	readonly costUsd: number;
}

export interface ISmartUsageStats {
	readonly range: { readonly from?: string; readonly to: string; readonly days: number };
	readonly options: { readonly agents: string[]; readonly clis: string[]; readonly playbooks: string[] };
	readonly overview: {
		readonly sessions: number; readonly costUsd: number;
		readonly skill: ISmartRate; readonly knowledge: ISmartRate; readonly citation: ISmartRate; readonly format: ISmartRate;
		readonly skillsUsed: ISmartRate; readonly knowledgeUsed: ISmartRate; readonly usageLog: boolean;
	};
	readonly daily: { readonly date: string; readonly sessions: number; readonly skill: number; readonly knowledge: number; readonly cited: number }[];
	readonly skills: { readonly id: string; readonly description?: string; readonly scope?: string; readonly path?: string; readonly loads: number; readonly sessions: number; readonly declared: number; readonly agents: string[]; readonly lastUsed?: string; readonly known: boolean }[];
	readonly knowledge: { readonly id: string; readonly title?: string; readonly status?: string; readonly updated?: string; readonly path?: string; readonly retrieved: number; readonly injected: number; readonly read: number; readonly cited: number; readonly sessions: number; readonly lastUsed?: string; readonly known: boolean }[];
	readonly agents: ISmartGroupStat[];
	readonly playbooks: ISmartGroupStat[];
}
