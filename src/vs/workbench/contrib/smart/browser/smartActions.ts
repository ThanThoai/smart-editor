/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Commands of the Work area (design.md §7.5, §10). Each one mirrors a `smart …` CLI command.
 */

import { Codicon } from '../../../../base/common/codicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ISmartSession } from '../../../../platform/smart/common/smart.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ISmartWorkbenchService, SmartFinish } from './smartWorkbenchService.js';
import { ISmartTerminals } from './smartTerminal.js';
import { ISmartDocViews } from './smartDocs.js';
import { isCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { SMART_RAIL_VIEW, SMART_SOURCES_VIEW, SMART_WORK_VIEW, stateLabel } from './smartViews.js';

export const SMART_BASE_SCHEME = 'smart-base';
const category = localize2('smart.category', "Smart");
const IN_SMART_WORKSPACE = ContextKeyExpr.has('smart.workspace');

/** `smart-base:/<path>?repo=…&commit=…` → file content at the session's base commit. */
export function baseUri(repo: string, commit: string, path: string): URI {
	return URI.from({ scheme: SMART_BASE_SCHEME, path: '/' + path, query: new URLSearchParams({ repo, commit, path }).toString() });
}

async function pickSession(accessor: ServicesAccessor, arg: unknown, filter: (s: ISmartSession) => boolean = () => true): Promise<ISmartSession | undefined> {
	const model = accessor.get(ISmartWorkbenchService);
	const quickInput = accessor.get(IQuickInputService);
	if (typeof arg === 'string') {
		return model.get(arg);
	}
	if (model.selected && filter(model.selected)) {
		return model.selected;
	}
	const items = model.sessions.filter(filter).map(s => ({ label: s.title, description: `${stateLabel(s.state)} · ${s.agent} · ${s.cli}`, id: s.id }));
	const pick = await quickInput.pick(items, { placeHolder: localize('smart.pickSession', "Chọn session") });
	return pick ? model.get(pick.id) : undefined;
}

/** G1 Terminal trung tâm (design.md §10.3): Work area on the left, rail on the right, terminal panel taking most of the height. */
export async function applyG1Layout(accessor: ServicesAccessor): Promise<void> {
	const views = accessor.get(IViewsService);
	const layout = accessor.get(IWorkbenchLayoutService);
	await views.openView(SMART_WORK_VIEW, false);
	await views.openView(SMART_RAIL_VIEW, false);
	layout.setPartHidden(false, Parts.PANEL_PART);
	const total = layout.mainContainerDimension.height;
	if (total > 0) {
		const panel = layout.getSize(Parts.PANEL_PART);
		layout.setSize(Parts.PANEL_PART, { width: panel.width, height: Math.round(total * 0.62) });
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.newSession', title: localize2('smart.newSession', "Session mới…"), category, f1: true, icon: Codicon.add, precondition: IN_SMART_WORKSPACE,
			menu: [{ id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', SMART_WORK_VIEW), group: 'navigation', order: 1 }] });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const progress = accessor.get(IProgressService);
		const terminals = accessor.get(ISmartTerminals);
		const notifications = accessor.get(INotificationService);
		const agents = model.resources.filter(r => r.type === 'agent');
		if (!agents.length) {
			notifications.warn(localize('smart.noAgents', "Chưa có agent nào trong .smart/agents/."));
			return;
		}
		const agent = await quickInput.pick(agents.map(a => ({ label: a.id, description: `${a.runtime?.cli ?? 'claude-code'} · ${a.runtime?.mode ?? 'terminal'}`, detail: a.description })),
			{ title: localize('smart.newSession.agent', "Session mới · chọn agent") });
		if (!agent) {
			return;
		}
		const prompt = await quickInput.input({ title: localize('smart.newSession.promptTitle', "Session mới · {0}", agent.label), prompt: localize('smart.newSession.prompt', "Việc cần làm (bỏ trống để tự gõ trong terminal)"), ignoreFocusLost: true });
		if (prompt === undefined) {
			return;
		}
		try {
			const s = await progress.withProgress({ location: ProgressLocation.Notification, title: localize('smart.creating', "Đang tạo session và worktree…") },
				() => model.createSession(agent.label, prompt.trim() || undefined));
			const fresh = model.get(s.id) ?? s;
			if (fresh.mode === 'terminal') {
				await terminals.open(fresh);
			}
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.openTerminal', title: localize2('smart.openTerminal', "Mở terminal của session"), category, f1: true, icon: Codicon.terminal, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const terminals = accessor.get(ISmartTerminals);
		const notifications = accessor.get(INotificationService);
		const s = await pickSession(accessor, arg, x => x.mode === 'terminal');
		if (!s) {
			return;
		}
		try {
			await terminals.open(s);
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.review', title: localize2('smart.review', "Review diff của session"), category, f1: true, icon: Codicon.diff, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const editors = accessor.get(IEditorService);
		const notifications = accessor.get(INotificationService);
		const s = await pickSession(accessor, arg, x => x.isolation === 'worktree');
		if (!s) {
			return;
		}
		model.select(s.id);
		try {
			const r = await model.review(s.id);
			if (!r.files.length) {
				notifications.info(localize('smart.noChanges', "{0}: chưa có thay đổi.", s.title));
				return;
			}
			const repo = s.repoRoot ?? s.cwd;
			const commit = s.baseCommit ?? 'HEAD';
			await editors.openEditor({
				multiDiffSource: URI.from({ scheme: 'smart-review', path: '/' + s.id, query: String(Date.now()) }),
				label: localize('smart.reviewTitle', "Review · {0} ({1} ← {2})", s.title, s.branch ?? '', s.baseBranch ?? ''),
				resources: r.files.map(f => {
					const modified = URI.file(`${s.cwd}/${f.path}`);
					return {
						original: { resource: f.status === 'A' ? baseUri(repo, '__none__', f.path) : baseUri(repo, commit, f.path) },
						modified: { resource: f.status === 'D' ? baseUri(repo, '__none__', f.path) : modified },
						goToFileResource: f.status === 'D' ? undefined : modified,
					};
				}),
				isTransient: true,
			});
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.requestChanges', title: localize2('smart.requestChanges', "Yêu cầu sửa…"), category, f1: true, icon: Codicon.commentDiscussion, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const terminals = accessor.get(ISmartTerminals);
		const notifications = accessor.get(INotificationService);
		const s = await pickSession(accessor, arg);
		if (!s) {
			return;
		}
		const text = await quickInput.input({
			title: localize('smart.requestChanges.title', "Yêu cầu sửa · {0}", s.title),
			prompt: localize('smart.requestChanges.prompt', "Mỗi ý cách nhau bằng ' ;; '. Nội dung được gửi lại cho agent trong session."),
			ignoreFocusLost: true,
		});
		const comments = (text ?? '').split(';;').map(c => c.trim()).filter(Boolean);
		if (!comments.length) {
			return;
		}
		try {
			await model.sendFeedback(s.id, comments);
			const fresh = model.get(s.id);
			if (fresh?.mode === 'terminal') {
				await terminals.open(fresh);
			}
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.done', title: localize2('smart.done', "Kết thúc session…"), category, f1: true, icon: Codicon.check, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const terminals = accessor.get(ISmartTerminals);
		const notifications = accessor.get(INotificationService);
		const s = await pickSession(accessor, arg);
		if (!s) {
			return;
		}
		let def: SmartFinish | null = null;
		try {
			def = (await model.review(s.id)).defaultFinish;
		} catch { /* no worktree */ }
		let items: (IQuickPickItem & { how: SmartFinish })[] = s.isolation === 'worktree' ? [
			{ label: `$(git-merge) ${localize('smart.finish.merge', "Merge vào {0}", s.baseBranch ?? localize('smart.baseBranch', "nhánh gốc"))}`, how: 'merge' },
			{ label: `$(git-pull-request) ${localize('smart.finish.pr', "Đẩy nhánh và tạo PR")}`, how: 'pr' },
			{ label: `$(trash) ${localize('smart.finish.discard', "Bỏ thay đổi")}`, how: 'discard' },
		] : [{ label: `$(check) ${localize('smart.finish.end', "Kết thúc")}`, how: 'merge' }];
		items = [...items.filter(i => i.how === def), ...items.filter(i => i.how !== def)];
		if (def) {
			items[0] = { ...items[0], description: localize('smart.finish.default', "mặc định cho repo này") };
		}
		const pick = await quickInput.pick(items, { title: localize('smart.finish.title', "Kết thúc · {0}", s.title), placeHolder: localize('smart.finish.placeholder', "Worktree được dọn sau khi kết thúc; nhánh được giữ khi merge hoặc tạo PR") });
		if (!pick) {
			return;
		}
		if (pick.how === 'discard') {
			const ok = await dialogs.confirm({ message: localize('smart.finish.confirmDiscard', "Bỏ toàn bộ thay đổi của \"{0}\" và xoá nhánh {1}?", s.title, s.branch ?? ''), primaryButton: localize('smart.finish.discardButton', "Bỏ") });
			if (!ok.confirmed) {
				return;
			}
		}
		try {
			const out = await model.finish(s.id, pick.how);
			terminals.close(s.id);
			notifications.info(out);
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.search', title: localize2('smart.search', "Tìm trong nguồn tri thức…"), category, f1: true, icon: Codicon.search, precondition: IN_SMART_WORKSPACE,
			menu: [{ id: MenuId.ViewTitle, when: ContextKeyExpr.equals('view', SMART_SOURCES_VIEW), group: 'navigation', order: 1 }] });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const editors = accessor.get(IEditorService);
		type Item = IQuickPickItem & { path: string; line: number };
		const qp = quickInput.createQuickPick<Item>();
		qp.title = localize('smart.search.title', "Tìm trong nguồn tri thức");
		qp.placeholder = localize('smart.search.placeholder', "vd: refresh token sống bao lâu");
		qp.matchOnDescription = qp.matchOnDetail = true;
		let seq = 0;
		qp.onDidChangeValue(async q => {
			const my = ++seq;
			if (q.trim().length < 2) {
				return;
			}
			qp.busy = true;
			try {
				const rs = await model.search(q, 10);
				if (my === seq) {
					qp.items = rs.map(r => ({ label: r.heading_path, description: `${r.citation} · ${r.source}`, detail: r.text.replace(/\s+/g, ' ').slice(0, 160), path: r.path, line: r.start_line, alwaysShow: true }));
				}
			} finally {
				if (my === seq) {
					qp.busy = false;
				}
			}
		});
		qp.onDidAccept(() => {
			const it = qp.selectedItems[0];
			qp.hide();
			if (it) {
				editors.openEditor({ resource: URI.file(it.path), options: { selection: { startLineNumber: it.line, startColumn: 1 } } });
			}
		});
		qp.onDidHide(() => qp.dispose());
		qp.show();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.refresh', title: localize2('smart.refresh', "Làm mới"), category, f1: true, icon: Codicon.refresh, precondition: IN_SMART_WORKSPACE,
			menu: [{ id: MenuId.ViewTitle, when: ContextKeyExpr.or(ContextKeyExpr.equals('view', SMART_WORK_VIEW), ContextKeyExpr.equals('view', SMART_SOURCES_VIEW)), group: 'navigation', order: 9 }] });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		await Promise.all([model.reload(), model.reloadResources()]);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.layout.terminal', title: localize2('smart.layout.g1', "Bố cục G1: Terminal trung tâm"), category, f1: true, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return applyG1Layout(accessor);
	}
});

// ---- M4: playbooks, design docs, proposals ----

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.runPlaybook', title: localize2('smart.runPlaybook', "Chạy playbook…"), category, f1: true, icon: Codicon.play, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id?: unknown): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const progress = accessor.get(IProgressService);
		const playbooks = model.resources.filter(r => r.type === 'playbook');
		const pb = typeof id === 'string' ? playbooks.find(p => p.id === id) : (await quickInput.pick(playbooks.map(p => ({ label: p.id, detail: p.description, p })), { title: localize('smart.runPlaybook.pick', "Chạy playbook") }))?.p;
		if (!pb) {
			return;
		}
		const inputs: Record<string, string> = {};
		for (const [name, spec] of Object.entries(pb.inputs ?? {})) {
			const v = await quickInput.input({ title: localize('smart.runPlaybook.input', "{0} · {1}", pb.id, name), prompt: spec.description ?? (spec.required ? localize('smart.required', "bắt buộc") : localize('smart.optional', "tùy chọn")), ignoreFocusLost: true });
			if (v === undefined) {
				return;
			}
			if (v.trim()) {
				inputs[name] = v.trim();
			}
		}
		// Steps run in the background; the Playbook view follows the run record as it changes.
		progress.withProgress({ location: ProgressLocation.Window, title: localize('smart.runPlaybook.progress', "Playbook {0}", pb.id) }, async () => {
			try {
				const r = await model.runPlaybook(pb.id, inputs);
				if (r.state === 'awaiting_approval') {
					const step = r.steps.find(s => s.state === 'awaiting_approval');
					notifications.info(localize('smart.runPlaybook.waiting', "{0}: bước \"{1}\" chờ bạn duyệt (khu Làm việc › Playbook).", pb.id, step?.id ?? ''));
				} else if (r.state === 'failed') {
					notifications.error(localize('smart.runPlaybook.failed', "{0}: lần chạy lỗi ở một bước; xem khu Làm việc › Playbook.", pb.id));
				}
			} catch (e) {
				notifications.error((e as Error).message);
			}
		});
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.decideRun', title: localize2('smart.decideRun', "Duyệt bước playbook"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id: string, decision: 'approve' | 'reject' | 'resume'): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const progress = accessor.get(IProgressService);
		let note: string | undefined;
		if (decision === 'reject') {
			note = await quickInput.input({ title: localize('smart.reject.title', "Từ chối bước"), prompt: localize('smart.reject.prompt', "Lý do (các bước có when: \"{{steps.<bước>.approved}}\" sẽ bị bỏ qua)"), ignoreFocusLost: true });
			if (note === undefined) {
				return;
			}
		}
		progress.withProgress({ location: ProgressLocation.Window, title: localize('smart.decideRun.progress', "Playbook: tiếp tục") }, async () => {
			try {
				const r = await model.decideRun(id, decision, note);
				if (r.state === 'done') {
					notifications.info(localize('smart.run.done', "Playbook {0} đã xong.{1}", r.playbook, r.worktreeSession ? localize('smart.run.review', " Review và kết thúc session {0} để merge thay đổi.", r.worktreeSession) : ''));
				}
			} catch (e) {
				notifications.error((e as Error).message);
			}
		});
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.openDoc', title: localize2('smart.openDoc', "Mở tài liệu thiết kế"), category, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, rel: string): Promise<void> {
		return accessor.get(ISmartDocViews).openDoc(rel);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.showProposal', title: localize2('smart.showProposal', "Xem đề xuất"), category, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, id: string): Promise<void> {
		return accessor.get(ISmartDocViews).showProposal(id);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.decideProposal', title: localize2('smart.decideProposal', "Chấp nhận hoặc bỏ đề xuất"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id: string, decision: 'accept' | 'reject'): Promise<void> {
		const notifications = accessor.get(INotificationService);
		try {
			notifications.info(await accessor.get(ISmartWorkbenchService).decideProposal(id, decision));
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.showText', title: localize2('smart.showText', "Xem kết quả"), category, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, title: string, text: string): Promise<void> {
		return accessor.get(ISmartDocViews).showText(title, text);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'smart.askSelection', title: localize2('smart.askSelection', "Hỏi agent về vùng chọn…"), category, f1: true, precondition: IN_SMART_WORKSPACE,
			menu: [{ id: MenuId.EditorContext, when: ContextKeyExpr.and(IN_SMART_WORKSPACE, ContextKeyExpr.equals('resourceScheme', 'file')), group: 'smart', order: 1 }],
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const editors = accessor.get(IEditorService);
		const model = accessor.get(ISmartWorkbenchService);
		const docs = accessor.get(ISmartDocViews);
		const notifications = accessor.get(INotificationService);
		const control = editors.activeTextEditorControl;
		const resource = editors.activeEditor?.resource;
		const sel = isCodeEditor(control) ? control.getSelection() : null;
		if (!resource || resource.scheme !== 'file' || !sel || !model.root) {
			notifications.info(localize('smart.askSelection.none', "Chọn một vùng trong file của workspace để hỏi agent."));
			return;
		}
		const root = model.root.endsWith('/') ? model.root : model.root + '/';
		if (!resource.fsPath.startsWith(root)) {
			notifications.info(localize('smart.askSelection.outside', "File nằm ngoài workspace."));
			return;
		}
		await docs.ask(resource.fsPath.slice(root.length), sel.startLineNumber, sel.endLineNumber);
	}
});
