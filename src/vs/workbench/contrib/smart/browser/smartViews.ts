/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Native views (design.md §10, U3): Work, Sources, Docs (M4 placeholder) and the session rail.
 */

import * as dom from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { ISmartResource, ISmartSession, ISmartTemplate, SmartSessionState } from '../../../../platform/smart/common/smart.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';
import { sessionIcon } from './smartTerminal.js';
import './media/smart.css';

export const SMART_WORK_VIEW = 'smart.work';
export const SMART_SOURCES_VIEW = 'smart.sources';
export const SMART_DOCS_VIEW = 'smart.docs';
export const SMART_RAIL_VIEW = 'smart.rail';
export const SMART_TEMPLATES_VIEW = 'smart.templates';

export const STATE_GROUPS: { label: string; states: SmartSessionState[]; icon: ThemeIcon; cls: string }[] = [
	{ label: localize('smart.group.blocked', "Chờ bạn"), states: ['blocked'], icon: Codicon.bellDot, cls: 'blocked' },
	{ label: localize('smart.group.running', "Đang chạy"), states: ['running'], icon: Codicon.play, cls: 'running' },
	{ label: localize('smart.group.review', "Cần review"), states: ['review'], icon: Codicon.diff, cls: 'review' },
	{ label: localize('smart.group.idle', "Rảnh"), states: ['idle', 'sleeping', 'failed'], icon: Codicon.debugPause, cls: 'idle' },
];

export function stateLabel(state: SmartSessionState): string {
	switch (state) {
		case 'blocked': return localize('smart.state.blocked', "Chờ bạn");
		case 'running': return localize('smart.state.running', "Đang chạy");
		case 'review': return localize('smart.state.review', "Cần review");
		case 'idle': return localize('smart.state.idle', "Rảnh");
		case 'sleeping': return localize('smart.state.sleeping', "Đang ngủ");
		case 'failed': return localize('smart.state.failed', "Lỗi");
		case 'done': return localize('smart.state.done', "Đã xong");
	}
}

abstract class SmartViewPane extends ViewPane {
	protected smartBody!: HTMLElement;
	protected readonly renderStore = this._register(new DisposableStore());

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ISmartWorkbenchService protected readonly model: ISmartWorkbenchService,
		@ICommandService protected readonly commands: ICommandService,
		@IEditorService protected readonly editors: IEditorService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(this.model.onDidChange(() => this.refresh()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.smartBody = dom.append(container, dom.$('.smart-view'));
		this.refresh();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.smartBody.style.height = `${height}px`;
	}

	protected refresh(): void {
		if (!this.smartBody) {
			return;
		}
		this.renderStore.clear();
		dom.clearNode(this.smartBody);
		if (!this.model.root) {
			this.message(localize('smart.noWorkspace', "Mở một thư mục có .smart/ để dùng Smart IDE."));
			return;
		}
		if (this.model.status && !this.model.status.ok) {
			this.message(localize('smart.bridgeError', "Không chạy được smartd: {0}", this.model.status.error ?? ''));
			return;
		}
		this.renderContent(this.smartBody);
	}

	protected message(text: string): HTMLElement {
		return dom.append(this.smartBody, dom.$('.smart-message', undefined, text));
	}

	protected button(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => unknown, primary = false): HTMLElement {
		const b = dom.append(parent, dom.$(`a.smart-button${primary ? '.primary' : ''}`, { role: 'button', tabIndex: 0, title: label }));
		dom.append(b, renderIcon(icon));
		dom.append(b, dom.$('span', undefined, label));
		this.renderStore.add(dom.addDisposableListener(b, dom.EventType.CLICK, e => { dom.EventHelper.stop(e); run(); }));
		this.renderStore.add(dom.addDisposableListener(b, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { dom.EventHelper.stop(e); run(); } }));
		return b;
	}

	protected row(parent: HTMLElement, icon: ThemeIcon, label: string, description: string | undefined, onClick: () => unknown, title?: string): HTMLElement {
		const r = dom.append(parent, dom.$('.smart-row', { role: 'button', tabIndex: 0, title: title ?? label }));
		dom.append(r, renderIcon(icon));
		dom.append(r, dom.$('span.label', undefined, label));
		if (description) {
			dom.append(r, dom.$('span.description', undefined, description));
		}
		this.renderStore.add(dom.addDisposableListener(r, dom.EventType.CLICK, () => onClick()));
		this.renderStore.add(dom.addDisposableListener(r, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => { if (e.key === 'Enter') { onClick(); } }));
		return r;
	}

	/** Small icon buttons at the end of a row, shown on hover/focus. */
	protected rowActions(row: HTMLElement, actions: { icon: ThemeIcon; title: string; run: () => unknown }[]): void {
		const bar = dom.append(row, dom.$('span.row-actions'));
		for (const a of actions) {
			const b = dom.append(bar, dom.$('a.row-action', { role: 'button', tabIndex: 0, title: a.title, 'aria-label': a.title }));
			dom.append(b, renderIcon(a.icon));
			this.renderStore.add(dom.addDisposableListener(b, dom.EventType.CLICK, e => { dom.EventHelper.stop(e, true); a.run(); }));
			this.renderStore.add(dom.addDisposableListener(b, dom.EventType.KEY_DOWN, (e: KeyboardEvent) => { if (e.key === 'Enter') { dom.EventHelper.stop(e, true); a.run(); } }));
		}
	}

	protected abstract renderContent(body: HTMLElement): void;
}

/** Khu Làm việc: sessions grouped by state (design.md §10). */
export class SmartWorkView extends SmartViewPane {
	protected renderContent(body: HTMLElement): void {
		const sessions = this.model.sessions;
		const toolbar = dom.append(body, dom.$('.smart-toolbar'));
		this.button(toolbar, Codicon.add, localize('smart.newSession', "Session mới…"), () => this.commands.executeCommand('smart.newSession'), true);
		if (!sessions.length) {
			this.message(localize('smart.noSessions', "Chưa có session. Tạo session để mở Claude Code hoặc Codex trong một worktree riêng."));
			return;
		}
		for (const g of STATE_GROUPS) {
			const items = sessions.filter(s => g.states.includes(s.state));
			if (!items.length) {
				continue;
			}
			const header = dom.append(body, dom.$(`.smart-group.${g.cls}`));
			dom.append(header, renderIcon(g.icon));
			dom.append(header, dom.$('span', undefined, `${g.label} · ${items.length}`));
			for (const s of items) {
				const desc = `${s.agent} · ${s.cli}${s.mode === 'headless' ? ' · headless' : s.terminal?.alive ? '' : ` · ${localize('smart.stopped', "đã dừng")}`}`;
				const r = this.row(body, sessionIcon(s), s.title, desc, () => this.open(s), `${s.title}\n${s.id}${s.branch ? `\n${s.branch} ← ${s.baseBranch}` : ''}`);
				r.classList.toggle('selected', this.model.selected?.id === s.id);
				r.classList.add(`state-${s.state}`);
			}
		}
	}

	private open(s: ISmartSession): void {
		this.model.select(s.id);
		this.refresh();
		if (s.mode === 'terminal') {
			this.commands.executeCommand('smart.openTerminal', s.id);
		} else if (s.isolation === 'worktree') {
			this.commands.executeCommand('smart.review', s.id);
		}
	}
}

/** Khu Nguồn tri thức (N2: Knowledge, Skills, Playbooks; agents listed for their access). */
export class SmartSourcesView extends SmartViewPane {
	private readonly collapsed = new Set<string>(['agent']);

	protected renderContent(body: HTMLElement): void {
		const toolbar = dom.append(body, dom.$('.smart-toolbar'));
		this.button(toolbar, Codicon.search, localize('smart.searchSources', "Tìm trong nguồn…"), () => this.commands.executeCommand('smart.search'), true);
		this.button(toolbar, Codicon.graph, localize('smart.dashboardButton', "Thống kê sử dụng"), () => this.commands.executeCommand('smart.dashboard'));
		const sections: [ISmartResource['type'], string, ThemeIcon][] = [
			['knowledge', localize('smart.knowledge', "Knowledge"), Codicon.book],
			['skill', localize('smart.skills', "Skills"), Codicon.tools],
			['playbook', localize('smart.playbooks', "Playbooks"), Codicon.listOrdered],
			['agent', localize('smart.agents', "Agents"), Codicon.person],
		];
		for (const [type, label, icon] of sections) {
			const items = this.model.resources.filter(r => r.type === type);
			const open = !this.collapsed.has(type);
			const header = dom.append(body, dom.$('.smart-group.clickable', { role: 'button', tabIndex: 0 }));
			dom.append(header, renderIcon(open ? Codicon.chevronDown : Codicon.chevronRight));
			dom.append(header, dom.$('span', undefined, `${label} · ${items.length}`));
			this.renderStore.add(dom.addDisposableListener(header, dom.EventType.CLICK, () => {
				if (open) { this.collapsed.add(type); } else { this.collapsed.delete(type); }
				this.refresh();
			}));
			if (!open) {
				continue;
			}
			for (const r of items) {
				const desc = [r.type === 'agent' ? r.runtime?.cli ?? 'claude-code' : '', r.source !== 'workspace' ? r.source : '', r.status && r.status !== 'current' ? r.status : '', r.tags.slice(0, 3).map(t => `#${t}`).join(' ')].filter(Boolean).join(' · ');
				this.row(body, icon, r.type === 'knowledge' ? r.id : r.title || r.id, desc, () => this.editors.openEditor({ resource: URI.file(r.path) }), `${r.fullId}${r.description ? `\n${r.description}` : ''}`);
			}
		}
	}
}

export const DOC_TYPE_LABEL: Record<string, string> = {
	'system-design': localize('smart.doc.system', "Thiết kế hệ thống"),
	idp: localize('smart.doc.idp', "IDP · API và contract"),
	sequence: localize('smart.doc.sequence', "Sơ đồ"),
	ui: localize('smart.doc.ui', "UI"),
	adr: localize('smart.doc.adr', "ADR"),
	report: localize('smart.doc.report', "Báo cáo"),
};

const DOC_TYPE_ICON: Record<string, ThemeIcon> = {
	sequence: Codicon.typeHierarchySub, ui: Codicon.layout, adr: Codicon.law, idp: Codicon.plug, report: Codicon.graphLine,
};

function docIcon(rel: string): ThemeIcon {
	if (/\.(mmd|puml|plantuml)$|\.archify\.json$/.test(rel)) { return Codicon.typeHierarchySub; }
	if (/\.(png|jpe?g|gif|webp|svg|html?)$/.test(rel)) { return Codicon.fileMedia; }
	if (/\.(ya?ml|json|proto)$/.test(rel)) { return Codicon.json; }
	return Codicon.markdown;
}

/** Khu Tài liệu (design.md §4.7): design docs grouped by `design_docs.types`, threads, IDP checks. */
export class SmartDocsView extends SmartViewPane {
	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this._register(this.model.onDidChangeDocs(() => this.refresh()));
	}

	protected renderContent(body: HTMLElement): void {
		const docs = this.model.docs;
		const toolbar = dom.append(body, dom.$('.smart-toolbar'));
		this.button(toolbar, Codicon.add, localize('smart.newDoc', "Tài liệu mới…"), () => this.commands.executeCommand('smart.newDoc'), true);
		this.button(toolbar, Codicon.graphLine, localize('smart.newReport', "Báo cáo mới…"), () => this.commands.executeCommand('smart.newReport'));
		if (docs.some(d => this.model.specs.has(d.rel))) {
			this.button(toolbar, Codicon.checklist, localize('smart.checkSpecs', "Kiểm tra đặc tả"), () => this.commands.executeCommand('smart.checkSpecs'));
		}
		if (!docs.length) {
			this.message(localize('smart.noDocs', "Chưa có tài liệu khớp design_docs.types trong .smart/config.yaml (mặc định docs/design, docs/idp, docs/diagrams, docs/ui, docs/adr, docs/reports)."));
			return;
		}
		const types = [...new Set(docs.map(d => d.type))];
		for (const t of types) {
			const items = docs.filter(d => d.type === t);
			const header = dom.append(body, dom.$('.smart-group'));
			dom.append(header, renderIcon(DOC_TYPE_ICON[t] ?? Codicon.notebook));
			dom.append(header, dom.$('span', undefined, `${DOC_TYPE_LABEL[t] ?? t} · ${items.length}`));
			for (const d of items) {
				const spec = this.model.specs.get(d.rel);
				const errors = spec?.issues.filter(i => i.severity === 'error').length ?? 0;
				const breaking = spec?.breaking.length ?? 0;
				const open = d.threads?.open ?? 0;
				const desc = [d.status, d.rel.split('/').slice(0, -1).join('/')].filter(Boolean).join(' · ');
				const tip = [d.rel, d.owner, spec ? localize('smart.spec.summary', "Đặc tả: {0} lỗi, {1} thay đổi phá vỡ so với {2}", errors, breaking, spec.base) : '', d.threads ? localize('smart.threads.summary', "{0} thread mở, {1} đã chốt", open, d.threads.resolved) : ''].filter(Boolean).join('\n');
				const row = this.row(body, docIcon(d.rel), d.title, desc, () => this.commands.executeCommand('smart.openDoc', d.rel), tip);
				if (errors || breaking) {
					const badge = dom.append(row, dom.$(`span.smart-badge${errors ? '.error' : '.warning'}`, { title: tip }));
					dom.append(badge, renderIcon(errors ? Codicon.error : Codicon.warning));
					dom.append(badge, dom.$('span', undefined, String(errors || breaking)));
				}
				if (open) {
					const badge = dom.append(row, dom.$('span.smart-badge.thread', { title: tip }));
					dom.append(badge, renderIcon(Codicon.commentDiscussion));
					dom.append(badge, dom.$('span', undefined, String(open)));
				}
				const actions: { icon: ThemeIcon; title: string; run: () => unknown }[] = [];
				if (d.threads && (d.threads.open || d.threads.resolved)) {
					actions.push({ icon: Codicon.commentDiscussion, title: localize('smart.openThreads', "Xem thread"), run: () => this.commands.executeCommand('smart.openThreads', d.rel) });
				}
				if (!/\.(md)$/.test(d.rel) || /\.(mmd|puml)$/.test(d.rel)) {
					actions.push({ icon: Codicon.goToFile, title: localize('smart.openSource', "Mở file nguồn"), run: () => this.editors.openEditor({ resource: URI.file(d.path), options: { pinned: true } }) });
				}
				if (spec) {
					actions.push({ icon: Codicon.checklist, title: localize('smart.checkSpec', "Kiểm tra đặc tả"), run: () => this.commands.executeCommand('smart.checkSpecs', d.rel) });
				}
				if (actions.length) {
					this.rowActions(row, actions);
				}
			}
		}
	}
}

/** Template management (docs and reports): user scope ~/.smart/templates, repo can override. */
export class SmartTemplatesView extends SmartViewPane {
	private _templates: ISmartTemplate[] | undefined;
	private _loading = false;

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this._register(this.model.onDidChangeTemplates(() => this._load()));
	}

	private async _load(): Promise<void> {
		if (this._loading || !this.model.root || !this.model.status?.ok) {
			return;
		}
		this._loading = true;
		try {
			this._templates = await this.model.templates();
		} catch {
			this._templates = [];
		} finally {
			this._loading = false;
		}
		this.refresh();
	}

	protected renderContent(body: HTMLElement): void {
		const toolbar = dom.append(body, dom.$('.smart-toolbar'));
		this.button(toolbar, Codicon.add, localize('smart.template.new', "Template mới…"), () => this.commands.executeCommand('smart.template.new'), true);
		this.button(toolbar, Codicon.refresh, localize('smart.refresh', "Làm mới"), () => this._load());
		if (!this._templates) {
			this.message(localize('smart.template.loading', "Đang tải template…"));
			this._load();
			return;
		}
		const scopeLabel: Record<string, string> = {
			user: localize('smart.template.user', "của bạn"),
			workspace: localize('smart.template.workspace', "repo"),
			builtin: localize('smart.template.builtin', "có sẵn"),
		};
		for (const [cat, label, icon] of [['reports', localize('smart.template.reports', "Báo cáo"), Codicon.graphLine], ['docs', localize('smart.template.docs', "Tài liệu"), Codicon.notebook], ['answers', localize('smart.template.answers', "Mẫu trả lời của agent"), Codicon.commentDiscussion]] as const) {
			const items = this._templates.filter(t => t.category === cat);
			const header = dom.append(body, dom.$('.smart-group'));
			dom.append(header, renderIcon(icon));
			dom.append(header, dom.$('span', undefined, `${label} · ${items.length}`));
			for (const t of items) {
				const name = cat === 'docs' ? (DOC_TYPE_LABEL[t.name] ?? t.name) : t.name;
				const desc = [scopeLabel[t.scope], `.${t.ext}`, t.description].filter(Boolean).join(' · ');
				const tip = [t.id, t.path ?? localize('smart.template.builtinTip', "Template có sẵn; sửa sẽ tạo bản riêng trong ~/.smart/templates"), t.shadows.length ? localize('smart.template.shadows', "Ghi đè: {0}", t.shadows.map(x => scopeLabel[x] ?? x).join(', ')) : ''].filter(Boolean).join('\n');
				const row = this.row(body, t.scope === 'builtin' ? Codicon.lock : t.scope === 'workspace' ? Codicon.repo : Codicon.account, name, desc, () => this.commands.executeCommand(t.scope === 'builtin' ? 'smart.template.view' : 'smart.template.edit', t.id), tip);
				const actions: { icon: ThemeIcon; title: string; run: () => unknown }[] = [];
				if (cat !== 'answers') {
					actions.push({ icon: Codicon.newFile, title: cat === 'reports' ? localize('smart.template.useReport', "Tạo báo cáo từ template này") : localize('smart.template.useDoc', "Tạo tài liệu từ template này"), run: () => this.commands.executeCommand('smart.template.use', t.id) });
				}
				actions.push(
					{ icon: Codicon.edit, title: t.scope === 'builtin' ? localize('smart.template.copyEdit', "Sửa (tạo bản của bạn)") : localize('smart.template.edit', "Sửa"), run: () => this.commands.executeCommand('smart.template.edit', t.id) },
				);
				if (t.scope !== 'builtin') {
					actions.push({ icon: Codicon.trash, title: localize('smart.template.delete', "Xóa"), run: () => this.commands.executeCommand('smart.template.delete', t.id, t.scope) });
				}
				this.rowActions(row, actions);
			}
		}
	}
}

const STEP_ICON: Record<string, ThemeIcon> = {
	pending: Codicon.circleOutline, running: Codicon.loading, awaiting_approval: Codicon.debugPause,
	done: Codicon.pass, failed: Codicon.error, skipped: Codicon.debugStepOver,
};

/** Playbook runs (design.md §8): steps, checkpoints, resume. */
export class SmartPlaybookView extends SmartViewPane {
	protected renderContent(body: HTMLElement): void {
		const playbooks = this.model.resources.filter(r => r.type === 'playbook');
		const toolbar = dom.append(body, dom.$('.smart-toolbar'));
		this.button(toolbar, Codicon.play, localize('smart.runPlaybook', "Chạy playbook…"), () => this.commands.executeCommand('smart.runPlaybook'), true);
		this.button(toolbar, Codicon.add, localize('smart.workflow.new', "Quy trình mới…"), () => this.commands.executeCommand('smart.workflow.edit'));
		if (!playbooks.length) {
			this.message(localize('smart.noPlaybooks', "Chưa có playbook trong .smart/playbooks/."));
		} else {
			const header = dom.append(body, dom.$('.smart-group'));
			dom.append(header, renderIcon(Codicon.listOrdered));
			dom.append(header, dom.$('span', undefined, `${localize('smart.workflows', "Quy trình")} · ${playbooks.length}`));
			for (const p of playbooks) {
				const row = this.row(body, Codicon.listOrdered, p.id, p.source !== 'workspace' ? p.source : undefined, () => this.commands.executeCommand('smart.workflow.edit', p.id), `${p.description ?? ''}\n${p.path}`);
				this.rowActions(row, [
					{ icon: Codicon.play, title: localize('smart.workflow.run', "Chạy"), run: () => this.commands.executeCommand('smart.runPlaybook', p.id) },
					{ icon: Codicon.edit, title: localize('smart.workflow.edit', "Sửa trong trình dựng"), run: () => this.commands.executeCommand('smart.workflow.edit', p.id) },
					{ icon: Codicon.goToFile, title: localize('smart.openSource', "Mở file nguồn"), run: () => this.editors.openEditor({ resource: URI.file(p.path) }) },
				]);
			}
		}
		const runs = this.model.runs.slice(0, 8);
		if (!runs.length) {
			this.message(localize('smart.noRuns', "Chưa có lần chạy nào."));
			return;
		}
		for (const r of runs) {
			const header = dom.append(body, dom.$(`.smart-group.${r.state === 'awaiting_approval' ? 'blocked' : r.state === 'running' ? 'running' : r.state === 'done' ? 'review' : 'idle'}`));
			dom.append(header, renderIcon(r.state === 'awaiting_approval' ? Codicon.bellDot : r.state === 'failed' ? Codicon.error : r.state === 'done' ? Codicon.pass : Codicon.play));
			dom.append(header, dom.$('span', undefined, `${r.playbook} · ${r.createdAt.slice(5, 16).replace('T', ' ')}`));
			for (const st of r.steps) {
				const desc = [st.agent, st.cli, st.attempts > 1 ? localize('smart.attempts', "{0} lần", st.attempts) : '', st.approved === false ? localize('smart.rejected', "từ chối") : ''].filter(Boolean).join(' · ');
				const row = this.row(body, STEP_ICON[st.state] ?? Codicon.circleOutline, st.id, desc, () => st.text && this.commands.executeCommand('smart.showText', `${r.playbook} · ${st.id}`, st.text), st.error ?? st.text?.slice(0, 400));
				row.classList.add(`state-${st.state === 'awaiting_approval' ? 'blocked' : st.state}`);
			}
			const actions = dom.append(body, dom.$('.smart-actions'));
			if (r.state === 'awaiting_approval') {
				this.button(actions, Codicon.check, localize('smart.approve', "Duyệt"), () => this.commands.executeCommand('smart.decideRun', r.id, 'approve'), true);
				this.button(actions, Codicon.close, localize('smart.reject', "Từ chối…"), () => this.commands.executeCommand('smart.decideRun', r.id, 'reject'));
			}
			if (r.state === 'failed') {
				this.button(actions, Codicon.debugRestart, localize('smart.resume', "Chạy lại bước lỗi"), () => this.commands.executeCommand('smart.decideRun', r.id, 'resume'), true);
			}
			if (r.worktreeSession && this.model.get(r.worktreeSession)) {
				this.button(actions, Codicon.diff, localize('smart.reviewRun', "Review diff"), () => this.commands.executeCommand('smart.review', r.worktreeSession));
			}
		}
	}
}

/** Proposals waiting for the user (design.md §4.7, §6.4): knowledge and doc edits by agents. */
export class SmartProposalsView extends SmartViewPane {
	protected renderContent(body: HTMLElement): void {
		const open = this.model.proposals.filter(p => p.state === 'open');
		if (!open.length) {
			this.message(localize('smart.noProposals', "Không có đề xuất nào chờ duyệt. Agent đề xuất tri thức qua propose_knowledge_edit / write_knowledge, đề xuất sửa tài liệu qua propose_doc_edit."));
			return;
		}
		for (const p of open) {
			const row = this.row(body, p.kind === 'knowledge' ? Codicon.book : Codicon.notebook, p.knowledgeId ?? p.path, [p.agent, p.kind === 'knowledge' ? localize('smart.kind.knowledge', "tri thức") : localize('smart.kind.doc', "tài liệu")].filter(Boolean).join(' · '), () => this.commands.executeCommand('smart.showProposal', p.id), p.rationale);
			row.classList.add('state-review');
			const actions = dom.append(body, dom.$('.smart-actions.inline'));
			this.button(actions, Codicon.check, localize('smart.proposal.accept', "Chấp nhận"), () => this.commands.executeCommand('smart.decideProposal', p.id, 'accept'), true);
			this.button(actions, Codicon.close, localize('smart.proposal.reject', "Bỏ"), () => this.commands.executeCommand('smart.decideProposal', p.id, 'reject'));
		}
	}
}

/** Rail of the selected session (design.md §10.1). */
export class SmartRailView extends SmartViewPane {
	private loadSeq = 0;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ISmartWorkbenchService model: ISmartWorkbenchService,
		@ICommandService commands: ICommandService,
		@IEditorService editors: IEditorService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService, model, commands, editors);
		this._register(this.model.onDidChangeSelection(() => this.refresh()));
	}

	protected renderContent(body: HTMLElement): void {
		const s = this.model.selected;
		if (!s) {
			this.message(localize('smart.railEmpty', "Chọn một session trong khu Làm việc hoặc bấm vào terminal của nó."));
			return;
		}
		const head = dom.append(body, dom.$('.smart-rail-head'));
		dom.append(head, dom.$(`span.smart-dot.state-${s.state}`));
		dom.append(head, dom.$('span.title', undefined, s.title));
		const meta = dom.append(body, dom.$('.smart-meta'));
		const line = (k: string, v: string) => {
			const r = dom.append(meta, dom.$('.kv'));
			dom.append(r, dom.$('span.k', undefined, k));
			dom.append(r, dom.$('span.v', undefined, v));
		};
		line(localize('smart.rail.state', "Trạng thái"), stateLabel(s.state));
		line(localize('smart.rail.agent', "Agent"), `${s.agent} · ${s.cli} · ${s.mode}`);
		line(localize('smart.rail.branch', "Nhánh"), s.branch ? `${s.branch} ← ${s.baseBranch ?? '?'}` : localize('smart.rail.noWorktree', "chạy trên workspace"));
		if (s.usage?.costUsd) {
			line(localize('smart.rail.cost', "Chi phí"), `$${s.usage.costUsd.toFixed(4)} · ${s.usage.input} in / ${s.usage.output} out`);
		}
		line('ID', s.id);

		const actions = dom.append(body, dom.$('.smart-actions'));
		if (s.mode === 'terminal') {
			this.button(actions, Codicon.terminal, localize('smart.rail.terminal', "Terminal"), () => this.commands.executeCommand('smart.openTerminal', s.id));
		}
		if (s.isolation === 'worktree') {
			this.button(actions, Codicon.diff, localize('smart.rail.review', "Review diff"), () => this.commands.executeCommand('smart.review', s.id), s.state === 'review');
			this.button(actions, Codicon.commentDiscussion, localize('smart.rail.request', "Yêu cầu sửa…"), () => this.commands.executeCommand('smart.requestChanges', s.id));
		}
		this.button(actions, Codicon.check, localize('smart.rail.done', "Kết thúc…"), () => this.commands.executeCommand('smart.done', s.id));

		const changes = dom.append(body, dom.$('.smart-section'));
		const sources = dom.append(body, dom.$('.smart-section'));
		const seq = ++this.loadSeq;
		const store = this.renderStore;
		if (s.isolation === 'worktree') {
			dom.append(changes, dom.$('.smart-section-title', undefined, localize('smart.rail.changes', "Thay đổi")));
			this.model.review(s.id).then(r => {
				if (seq !== this.loadSeq || store.isDisposed) {
					return;
				}
				if (!r.files.length) {
					dom.append(changes, dom.$('.smart-muted', undefined, localize('smart.rail.noChanges', "Chưa có thay đổi.")));
				}
				for (const f of r.files) {
					this.row(changes, f.status === 'A' ? Codicon.diffAdded : f.status === 'D' ? Codicon.diffRemoved : Codicon.diffModified, f.path, f.status, () => this.commands.executeCommand('smart.review', s.id));
				}
			}, () => { /* worktree gone */ });
		}
		dom.append(sources, dom.$('.smart-section-title', undefined, localize('smart.rail.sources', "Nguồn đã dùng")));
		this.model.sourcesUsed(s.id).then(list => {
			if (seq !== this.loadSeq || store.isDisposed) {
				return;
			}
			if (!list.length) {
				dom.append(sources, dom.$('.smart-muted', undefined, s.mode === 'terminal'
					? localize('smart.rail.sourcesTerminal', "Session terminal chưa ghi lại lượt tra nguồn (có ở bản sau).")
					: localize('smart.rail.noSources', "Chưa tra nguồn nào.")));
			}
			for (const q of list) {
				dom.append(sources, dom.$('.smart-source', undefined, q));
			}
		});
	}
}
