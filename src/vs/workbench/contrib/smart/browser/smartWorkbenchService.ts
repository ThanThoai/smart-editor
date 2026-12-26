/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Client-side store of smartd state (design.md §10.1 ST1): smartd is the source of truth,
 * this keeps a copy refreshed from `.smart/.runs/` change events.
 */

import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ISmartAnchor, ISmartAskResult, ISmartDesignDoc, ISmartPlaybookModel, ISmartProposal, ISmartProposalPreview, ISmartRelatedEntry, ISmartResource, ISmartReview, ISmartRun, ISmartSearchResult, ISmartSequenceMessage, ISmartService, ISmartSession, ISmartSpecResult, ISmartStatus, ISmartStatsFilter, ISmartTemplate, ISmartThread, ISmartUsageStats } from '../../../../platform/smart/common/smart.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

export const ISmartWorkbenchService = createDecorator<ISmartWorkbenchService>('smartWorkbenchService');

export type SmartFinish = 'merge' | 'pr' | 'discard';

export interface ISmartWorkbenchService {
	readonly _serviceBrand: undefined;
	/** Workspace folder that contains `.smart/`, once detected. */
	readonly root: string | undefined;
	readonly status: ISmartStatus | undefined;
	readonly sessions: readonly ISmartSession[];
	readonly resources: readonly ISmartResource[];
	/** Session shown in the rail. */
	readonly selected: ISmartSession | undefined;
	readonly onDidChange: Event<void>;
	readonly onDidChangeSelection: Event<ISmartSession | undefined>;
	/** Resolves when the root is detected and the bridge configured (or there is no Smart workspace). */
	readonly ready: Promise<boolean>;

	setStatus(root: string | undefined, status: ISmartStatus | undefined): void;
	reload(): Promise<void>;
	reloadResources(): Promise<void>;
	select(id: string | undefined): void;
	get(id: string): ISmartSession | undefined;

	createSession(agent: string, prompt: string | undefined): Promise<ISmartSession>;
	ensureTerminal(id: string): Promise<void>;
	review(id: string): Promise<ISmartReview>;
	sendFeedback(id: string, comments: string[]): Promise<void>;
	finish(id: string, how: SmartFinish): Promise<string>;
	search(query: string, k?: number): Promise<ISmartSearchResult[]>;
	/** Knowledge queries/reads recorded in the session event log (headless sessions). */
	sourcesUsed(id: string): Promise<string[]>;

	// ---- M4/M5
	readonly runs: readonly ISmartRun[];
	readonly docs: readonly ISmartDesignDoc[];
	readonly proposals: readonly ISmartProposal[];
	reloadDocs(): Promise<void>;
	runPlaybook(id: string, inputs: Record<string, string>): Promise<ISmartRun>;
	decideRun(id: string, decision: 'approve' | 'reject' | 'resume', note?: string): Promise<ISmartRun>;
	docMessages(rel: string): Promise<ISmartSequenceMessage[]>;
	askDoc(rel: string, lineStart: number, lineEnd: number, agent: string, question: string): Promise<ISmartAskResult>;
	proposalPreview(id: string): Promise<ISmartProposalPreview>;
	decideProposal(id: string, decision: 'accept' | 'reject'): Promise<string>;

	// ---- docs area: threads, templates, specs, related docs, workflow builder
	/** Knowledge (`applies_to`) and design docs (`related`) by code glob; refreshed with the docs. */
	readonly related: readonly ISmartRelatedEntry[];
	/** Last `doc check` result per IDP spec (workspace-relative path). */
	readonly specs: ReadonlyMap<string, ISmartSpecResult>;
	readonly onDidChangeDocs: Event<void>;
	/** Fires after a template is created, copied or deleted. */
	readonly onDidChangeTemplates: Event<void>;
	askRegion(rel: string, anchor: ISmartAnchor, agent: string, question: string): Promise<ISmartAskResult>;
	threads(rel: string): Promise<ISmartThread[]>;
	threadPrompt(id: string): Promise<{ agent: string; prompt: string }>;
	resolveThread(id: string, to: 'doc' | 'adr', text: string, title?: string): Promise<{ path: string }>;
	renderPlantUml(rel: string): Promise<string>;
	checkSpecs(rel?: string): Promise<ISmartSpecResult[]>;
	createDoc(type: string, title: string): Promise<{ rel: string }>;
	createReport(template: string, title: string): Promise<{ rel: string }>;
	templates(): Promise<ISmartTemplate[]>;
	/** Skill and knowledge usage for the dashboard (`smart stats --json`). */
	stats(filter: ISmartStatsFilter): Promise<ISmartUsageStats>;
	templateBody(id: string, scope?: string): Promise<string>;
	/** Path of the template's own copy in `scope` (copied from the effective one if needed). */
	editTemplate(id: string, scope?: 'user' | 'workspace'): Promise<string>;
	newTemplate(id: string, from: string | undefined, ext: string | undefined, scope?: 'user' | 'workspace'): Promise<string>;
	deleteTemplate(id: string, scope?: 'user' | 'workspace'): Promise<string>;
	playbookModel(id?: string): Promise<{ model: ISmartPlaybookModel; path?: string }>;
	validatePlaybook(model: ISmartPlaybookModel): Promise<{ ok: boolean; errors: string[]; text: string }>;
	savePlaybook(model: ISmartPlaybookModel): Promise<{ ok: boolean; errors: string[]; path?: string }>;
}

export class SmartWorkbenchService extends Disposable implements ISmartWorkbenchService {
	declare readonly _serviceBrand: undefined;

	private _root: string | undefined;
	private _status: ISmartStatus | undefined;
	private _sessions: ISmartSession[] = [];
	private _resources: ISmartResource[] = [];
	private _selectedId: string | undefined;
	private _runs: ISmartRun[] = [];
	private _docs: ISmartDesignDoc[] = [];
	private _proposals: ISmartProposal[] = [];
	private _related: ISmartRelatedEntry[] = [];
	private readonly _specs = new Map<string, ISmartSpecResult>();
	private readonly _onDidChangeDocs = this._register(new Emitter<void>());
	readonly onDidChangeDocs = this._onDidChangeDocs.event;
	private readonly _onDidChangeTemplates = this._register(new Emitter<void>());
	readonly onDidChangeTemplates = this._onDidChangeTemplates.event;
	private readonly _ready = new DeferredPromise<boolean>();

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly _onDidChangeSelection = this._register(new Emitter<ISmartSession | undefined>());
	readonly onDidChangeSelection = this._onDidChangeSelection.event;

	constructor(
		@ISmartService private readonly _smart: ISmartService,
		@IWorkspaceContextService private readonly _workspace: IWorkspaceContextService,
		@IFileService private readonly _files: IFileService,
		@ILogService private readonly _log: ILogService,
	) {
		super();
		this._register(this._smart.onDidChangeSessions(root => {
			if (root === this._root) {
				this.reload();
			}
		}));
	}

	get root() { return this._root; }
	get status() { return this._status; }
	get sessions() { return this._sessions; }
	get resources() { return this._resources; }
	get selected() { return this._selectedId ? this.get(this._selectedId) : undefined; }
	get ready() { return this._ready.p; }
	get runs() { return this._runs; }
	get docs() { return this._docs; }
	get proposals() { return this._proposals; }
	get related() { return this._related; }
	get specs(): ReadonlyMap<string, ISmartSpecResult> { return this._specs; }

	/** First workspace folder that contains `.smart/`. */
	async detectRoot(): Promise<string | undefined> {
		for (const folder of this._workspace.getWorkspace().folders) {
			if (await this._files.exists(joinPath(folder.uri, '.smart'))) {
				return folder.uri.fsPath;
			}
		}
		return undefined;
	}

	setStatus(root: string | undefined, status: ISmartStatus | undefined): void {
		this._root = root;
		this._status = status;
		if (!this._ready.isSettled && (status?.ok || !root)) {
			this._ready.complete(!!root && !!status?.ok);
		}
		this._onDidChange.fire();
	}

	private async _json<T>(args: string[]): Promise<T> {
		if (!this._root) {
			throw new Error('Not a Smart workspace');
		}
		return JSON.parse(await this._smart.run(this._root, [...args, '--json'])) as T;
	}

	async reload(): Promise<void> {
		if (!this._root || !this._status?.ok) {
			return;
		}
		try {
			[this._sessions, this._runs, this._proposals] = await Promise.all([
				this._json<ISmartSession[]>(['ls']),
				this._json<ISmartRun[]>(['playbook', 'runs']),
				this._json<ISmartProposal[]>(['proposals']),
			]);
		} catch (e) {
			this._log.warn('[smart] reload failed', e);
		}
		this._onDidChange.fire();
		this._onDidChangeSelection.fire(this.selected);
	}

	async reloadResources(): Promise<void> {
		if (!this._root || !this._status?.ok) {
			return;
		}
		try {
			this._resources = await this._json<ISmartResource[]>(['list']);
		} catch (e) {
			this._log.warn('[smart] list failed', e);
		}
		this._onDidChange.fire();
	}

	select(id: string | undefined): void {
		if (id === this._selectedId) {
			return;
		}
		this._selectedId = id;
		this._onDidChangeSelection.fire(this.selected);
	}

	get(id: string): ISmartSession | undefined {
		return this._sessions.find(s => s.id === id);
	}

	async createSession(agent: string, prompt: string | undefined): Promise<ISmartSession> {
		const s = await this._json<ISmartSession>(['new', '--agent', agent, '--no-attach', ...(prompt ? [prompt] : [])]);
		await this.reload();
		this.select(s.id);
		return s;
	}

	async ensureTerminal(id: string): Promise<void> {
		await this._smart.run(this._root!, ['start', id]);
	}

	review(id: string): Promise<ISmartReview> {
		return this._json<ISmartReview>(['review', id]);
	}

	async sendFeedback(id: string, comments: string[]): Promise<void> {
		await this._smart.run(this._root!, ['review', id, ...comments.flatMap(c => ['--send', c])]);
		await this.reload();
	}

	async finish(id: string, how: SmartFinish): Promise<string> {
		const out = await this._smart.run(this._root!, ['done', id, `--${how}`]);
		if (this._selectedId === id) {
			this._selectedId = undefined;
		}
		await this.reload();
		return out.trim();
	}

	search(query: string, k = 10): Promise<ISmartSearchResult[]> {
		return this._json<ISmartSearchResult[]>(['search', query, '-k', String(k)]);
	}

	async sourcesUsed(id: string): Promise<string[]> {
		if (!this._root) {
			return [];
		}
		const raw = await this._smart.readEvents(this._root, id);
		const out: string[] = [];
		for (const line of raw.split('\n')) {
			try {
				const e = JSON.parse(line) as { type?: string; name?: string; args?: { query?: string; id?: string } };
				if (e.type === 'tool_call' && e.name?.startsWith('mcp__smart__')) {
					const tool = e.name.slice('mcp__smart__'.length);
					out.push(e.args?.query ? `${tool}: "${e.args.query}"` : e.args?.id ? `${tool}: ${e.args.id}` : tool);
				}
			} catch {
				// partial line
			}
		}
		return out;
	}

	// ---- M4/M5

	async reloadDocs(): Promise<void> {
		if (!this._root || !this._status?.ok) {
			return;
		}
		try {
			[this._docs, this._related] = await Promise.all([this._json<ISmartDesignDoc[]>(['docs']), this._json<ISmartRelatedEntry[]>(['related'])]);
			if (this._docs.some(d => /\.(openapi|asyncapi)\.(ya?ml|json)$|\.proto$/.test(d.rel))) {
				await this.checkSpecs();
			}
		} catch (e) {
			this._log.warn('[smart] docs failed', e);
		}
		this._onDidChange.fire();
		this._onDidChangeDocs.fire();
	}

	/** The last line of `--json` output is the final record (earlier lines are events). */
	private async _lastJson<T>(args: string[]): Promise<T> {
		const out = (await this._smart.run(this._root!, [...args, '--json'])).trim().split('\n');
		return JSON.parse(out[out.length - 1]!) as T;
	}

	async runPlaybook(id: string, inputs: Record<string, string>): Promise<ISmartRun> {
		const r = await this._lastJson<ISmartRun>(['playbook', 'run', id, ...Object.entries(inputs).flatMap(([k, v]) => ['--input', `${k}=${v}`])]);
		await this.reload();
		return r;
	}

	async decideRun(id: string, decision: 'approve' | 'reject' | 'resume', note?: string): Promise<ISmartRun> {
		const r = await this._lastJson<ISmartRun>(['playbook', decision, id, ...(note ? ['--note', note] : [])]);
		await this.reload();
		return r;
	}

	docMessages(rel: string): Promise<ISmartSequenceMessage[]> {
		return this._json<ISmartSequenceMessage[]>(['doc', 'messages', rel]);
	}

	async askDoc(rel: string, lineStart: number, lineEnd: number, agent: string, question: string): Promise<ISmartAskResult> {
		const r = await this._lastJson<ISmartAskResult>(['doc', 'ask', rel, '--line', String(lineStart), '--line-end', String(lineEnd), '--agent', agent, question]);
		await this.reload();
		return r;
	}

	proposalPreview(id: string): Promise<ISmartProposalPreview> {
		return this._json<ISmartProposalPreview>(['proposal', 'show', id]);
	}

	async decideProposal(id: string, decision: 'accept' | 'reject'): Promise<string> {
		const out = await this._smart.run(this._root!, ['proposal', decision, id]);
		await this.reload();
		return out.trim();
	}

	// ---- docs area

	async askRegion(rel: string, anchor: ISmartAnchor, agent: string, question: string): Promise<ISmartAskResult> {
		const args = ['doc', 'ask', rel, '--agent', agent, '--line', String(anchor.line_start)];
		if (anchor.rect) {
			const r = anchor.rect;
			args.push('--rect', [r.x, r.y, r.w, r.h].map(n => n.toFixed(4)).join(','));
			if (anchor.image) {
				args.push('--image', anchor.image);
			}
			if (anchor.quote) {
				args.push('--quote', anchor.quote);
			}
		} else if (anchor.line_end) {
			args.push('--line-end', String(anchor.line_end));
		}
		const r = await this._lastJson<ISmartAskResult>([...args, question]);
		await this.reload();
		return r;
	}

	threads(rel: string): Promise<ISmartThread[]> {
		return this._json<ISmartThread[]>(['doc', 'threads', rel]);
	}

	threadPrompt(id: string): Promise<{ agent: string; prompt: string }> {
		return this._json(['doc', 'thread', 'prompt', id]);
	}

	async resolveThread(id: string, to: 'doc' | 'adr', text: string, title?: string): Promise<{ path: string }> {
		const r = await this._json<{ path: string }>(['doc', 'thread', 'resolve', id, '--to', to, '--text', text, ...(title ? ['--title', title] : [])]);
		await this.reloadDocs();
		return r;
	}

	async renderPlantUml(rel: string): Promise<string> {
		return (await this._json<{ svg: string }>(['doc', 'render', rel])).svg;
	}

	async checkSpecs(rel?: string): Promise<ISmartSpecResult[]> {
		let out: ISmartSpecResult[];
		try {
			out = await this._json<ISmartSpecResult[]>(['doc', 'check', ...(rel ? [rel] : [])]);
		} catch (e) {
			// `doc check` exits 1 when a spec has errors but still prints the JSON.
			const m = /(\[[\s\S]*\])\s*$/.exec((e as Error).message);
			if (!m) {
				throw e;
			}
			out = JSON.parse(m[1]) as ISmartSpecResult[];
		}
		if (!rel) {
			this._specs.clear();
		}
		for (const r of out) {
			this._specs.set(r.path, r);
		}
		this._onDidChangeDocs.fire();
		return out;
	}

	async createDoc(type: string, title: string): Promise<{ rel: string }> {
		const r = await this._json<{ rel: string }>(['doc', 'new', type, title]);
		await this.reloadDocs();
		return r;
	}

	async createReport(template: string, title: string): Promise<{ rel: string }> {
		const r = await this._json<{ rel: string }>(['report', 'new', template, title]);
		await this.reloadDocs();
		return r;
	}

	stats(f: ISmartStatsFilter): Promise<ISmartUsageStats> {
		const args = ['stats', '--days', String(f.days ?? 30)];
		for (const [k, v] of [['--agent', f.agent], ['--cli', f.cli], ['--playbook', f.playbook]] as const) {
			if (v) {
				args.push(k, v);
			}
		}
		return this._json<ISmartUsageStats>(args);
	}

	templates(): Promise<ISmartTemplate[]> {
		return this._json<ISmartTemplate[]>(['templates']);
	}

	async templateBody(id: string, scope?: string): Promise<string> {
		return (await this._json<{ body: string }>(['template', 'show', id, ...(scope ? ['--scope', scope] : [])])).body;
	}

	async editTemplate(id: string, scope: 'user' | 'workspace' = 'user'): Promise<string> {
		const r = await this._json<{ path: string }>(['template', 'edit', id, '--scope', scope]);
		this._onDidChangeTemplates.fire();
		return r.path;
	}

	async newTemplate(id: string, from: string | undefined, ext: string | undefined, scope: 'user' | 'workspace' = 'user'): Promise<string> {
		const r = await this._json<{ path: string }>(['template', 'new', id, '--scope', scope, ...(from ? ['--from', from] : []), ...(ext ? ['--ext', ext] : [])]);
		this._onDidChangeTemplates.fire();
		return r.path;
	}

	async deleteTemplate(id: string, scope: 'user' | 'workspace' = 'user'): Promise<string> {
		const r = await this._json<{ path: string }>(['template', 'delete', id, '--scope', scope]);
		this._onDidChangeTemplates.fire();
		return r.path;
	}

	playbookModel(id?: string): Promise<{ model: ISmartPlaybookModel; path?: string }> {
		return this._json(['playbook', 'model', ...(id ? [id] : [])]);
	}

	async validatePlaybook(model: ISmartPlaybookModel): Promise<{ ok: boolean; errors: string[]; text: string }> {
		return this._builderCall(['playbook', 'validate', '--data', JSON.stringify(model)]);
	}

	async savePlaybook(model: ISmartPlaybookModel): Promise<{ ok: boolean; errors: string[]; path?: string }> {
		const r = await this._builderCall<{ ok: boolean; errors: string[]; path?: string }>(['playbook', 'save', '--data', JSON.stringify(model)]);
		if (r.ok) {
			await this.reloadResources();
		}
		return r;
	}

	/** validate/save exit 1 with a JSON body when the model has errors. */
	private async _builderCall<T>(args: string[]): Promise<T> {
		try {
			return JSON.parse(await this._smart.run(this._root!, args)) as T;
		} catch (e) {
			const m = /(\{[\s\S]*\})\s*$/.exec((e as Error).message);
			if (m) {
				return JSON.parse(m[1]) as T;
			}
			throw e;
		}
	}
}
