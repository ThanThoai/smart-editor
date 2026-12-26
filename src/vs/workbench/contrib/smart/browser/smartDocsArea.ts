/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Docs area commands and editor integration (design.md §4.7, §10):
 * - new docs and reports from templates; template management (user scope ~/.smart/templates)
 * - threads: open, "Chốt", "Mở trong terminal"
 * - IDP specs: check, problems markers (errors and breaking changes vs HEAD)
 * - CodeLens/hover on code files with related knowledge (`applies_to`) or design docs (`related`),
 *   and on thread anchors inside design docs
 * - the workflow builder (visual playbook editor)
 */

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { match } from '../../../../base/common/glob.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { CodeLens, CodeLensList, CodeLensProvider, Hover, HoverProvider } from '../../../../editor/common/languages.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { localize, localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarkerData, IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ISmartRelatedEntry, ISmartTemplate, ISmartThread } from '../../../../platform/smart/common/smart.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ISmartDocViews } from './smartDocs.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';
import { ISmartWorkflowBuilder } from './smartWorkflowBuilder.js';
import { ISmartDashboard } from './smartDashboard.js';
import { DOC_TYPE_LABEL } from './smartViews.js';

const category = localize2('smart.category', "Smart");
const IN_SMART_WORKSPACE = ContextKeyExpr.has('smart.workspace');
const DOC_TYPES = ['system-design', 'sequence', 'idp', 'ui', 'adr'];

function relOf(model: ISmartWorkbenchService, uri: URI): string | undefined {
	if (!model.root || uri.scheme !== 'file') {
		return undefined;
	}
	const root = model.root.endsWith('/') ? model.root : model.root + '/';
	return uri.fsPath.startsWith(root) ? uri.fsPath.slice(root.length) : undefined;
}

export function relatedFor(model: ISmartWorkbenchService, rel: string): ISmartRelatedEntry[] {
	return model.related.filter(e => e.id !== rel && e.globs.some(g => match(g, rel)));
}

// ---------------------------------------------------------------- new docs and reports

async function pickTitle(quickInput: IQuickInputService, title: string): Promise<string | undefined> {
	const v = await quickInput.input({ title, prompt: localize('smart.newDoc.titlePrompt', "Tiêu đề (dùng làm tên file)"), ignoreFocusLost: true });
	return v?.trim() || undefined;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.newDoc', title: localize2('smart.newDoc', "Tài liệu thiết kế mới…"), category, f1: true, icon: Codicon.add, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, type?: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const docs = accessor.get(ISmartDocViews);
		const t = type ?? (await quickInput.pick(DOC_TYPES.map(id => ({ label: DOC_TYPE_LABEL[id] ?? id, description: id, id })), { title: localize('smart.newDoc.type', "Loại tài liệu") }))?.id;
		if (!t) {
			return;
		}
		const title = await pickTitle(quickInput, localize('smart.newDoc.title', "{0} mới", DOC_TYPE_LABEL[t] ?? t));
		if (!title) {
			return;
		}
		try {
			const r = await model.createDoc(t, title);
			await docs.openDoc(r.rel);
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.newReport', title: localize2('smart.newReport', "Báo cáo mới…"), category, f1: true, icon: Codicon.graphLine, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, templateId?: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const editors = accessor.get(IEditorService);
		let name = templateId?.replace(/^reports\//, '');
		if (!name) {
			const list = (await model.templates()).filter(t => t.category === 'reports');
			name = (await quickInput.pick(list.map(t => ({ label: t.name, description: t.description, detail: t.path, name: t.name })), { title: localize('smart.newReport.template', "Template báo cáo") }))?.name;
		}
		if (!name) {
			return;
		}
		const title = await pickTitle(quickInput, localize('smart.newReport.title', "Báo cáo mới · {0}", name));
		if (!title) {
			return;
		}
		try {
			const r = await model.createReport(name, title);
			await editors.openEditor({ resource: URI.file(`${model.root}/${r.rel}`), options: { pinned: true } });
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

// ---------------------------------------------------------------- templates

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.template.new', title: localize2('smart.template.new', "Template mới…"), category, f1: true, icon: Codicon.add, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const editors = accessor.get(IEditorService);
		const cat = (await quickInput.pick([
			{ label: localize('smart.template.reports', "Báo cáo"), detail: localize('smart.template.reportsDetail', "Khung báo cáo dùng lại cho mọi repo (tuần, sự cố, review…)"), id: 'reports' },
			{ label: localize('smart.template.docs', "Tài liệu"), detail: localize('smart.template.docsDetail', "Template của một loại tài liệu thiết kế, thay bản có sẵn"), id: 'docs' },
			{ label: localize('smart.template.answers', "Mẫu trả lời của agent"), detail: localize('smart.template.answersDetail', "Các mục \"## …\" agent phải trả lời và giới hạn số từ (hỏi tài liệu, bước playbook)"), id: 'answers' },
		], { title: localize('smart.template.newTitle', "Template mới") }))?.id;
		if (!cat) {
			return;
		}
		let name: string | undefined;
		if (cat === 'docs') {
			name = (await quickInput.pick(DOC_TYPES.map(id => ({ label: DOC_TYPE_LABEL[id] ?? id, description: id, id })), { title: localize('smart.newDoc.type', "Loại tài liệu") }))?.id;
		} else {
			name = (await quickInput.input({
				title: cat === 'answers' ? localize('smart.template.answerName', "Tên mẫu trả lời (dùng trong format: của bước playbook)") : localize('smart.template.name', "Tên template báo cáo"),
				prompt: localize('smart.template.namePrompt', "Chữ thường, số, - hoặc _ (vd. sprint-review)"),
				validateInput: async v => /^[\w.-]+$/.test(v.trim()) ? undefined : localize('smart.template.nameInvalid', "Chỉ dùng chữ, số, - hoặc _"),
				ignoreFocusLost: true,
			}))?.trim();
		}
		if (!name) {
			return;
		}
		const id = `${cat}/${name}`;
		const existing = (await model.templates()).filter(t => t.category === cat);
		const blank: IQuickPickItem & { from?: string } = { label: localize('smart.template.blank', "Trống"), from: undefined };
		const from = await quickInput.pick([blank, ...existing.map(t => ({ label: localize('smart.template.copyOf', "Sao chép từ {0}", t.name), description: t.scope, from: t.id }))], { title: localize('smart.template.from', "Bắt đầu từ") });
		if (!from) {
			return;
		}
		try {
			const path = await model.newTemplate(id, from.from, from.from ? undefined : 'md');
			await editors.openEditor({ resource: URI.file(path), options: { pinned: true } });
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.template.edit', title: localize2('smart.template.edit', "Sửa template"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const notifications = accessor.get(INotificationService);
		const editors = accessor.get(IEditorService);
		try {
			// Built-ins are copied to ~/.smart/templates first; the repo copy is edited in place.
			const t = (await model.templates()).find(x => x.id === id);
			const path = t?.scope === 'workspace' && t.path ? t.path : await model.editTemplate(id);
			await editors.openEditor({ resource: URI.file(path), options: { pinned: true } });
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.template.view', title: localize2('smart.template.view', "Xem template"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		try {
			await accessor.get(ISmartDocViews).showText(localize('smart.template.viewTitle', "Template {0} (có sẵn)", id), await model.templateBody(id));
		} catch (e) {
			accessor.get(INotificationService).error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.template.delete', title: localize2('smart.template.delete', "Xóa template"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, id: string, scope?: ISmartTemplate['scope']): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const notifications = accessor.get(INotificationService);
		const s = scope === 'workspace' ? 'workspace' : 'user';
		const yes = localize('smart.template.deleteYes', "Xóa {0}", id);
		const pick = await quickInput.pick([{ label: yes }, { label: localize('smart.cancel', "Hủy") }], { title: localize('smart.template.deleteTitle', "Xóa template {0} ({1})?", id, s === 'user' ? '~/.smart/templates' : '.smart/templates') });
		if (pick?.label !== yes) {
			return;
		}
		try {
			const path = await model.deleteTemplate(id, s);
			notifications.info(localize('smart.template.deleted', "Đã xóa {0}", path));
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.template.use', title: localize2('smart.template.use', "Tạo từ template"), category, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, id: string): Promise<unknown> {
		const commands = accessor.get(ICommandService);
		return id.startsWith('reports/') ? commands.executeCommand('smart.newReport', id) : commands.executeCommand('smart.newDoc', id.replace(/^docs\//, ''));
	}
});

// ---------------------------------------------------------------- threads, specs, related

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.openThreads', title: localize2('smart.openThreads', "Xem thread của tài liệu"), category, f1: true, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, rel?: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const editors = accessor.get(IEditorService);
		const docs = accessor.get(ISmartDocViews);
		const target = rel ?? (editors.activeEditor?.resource ? relOf(model, editors.activeEditor.resource) : undefined);
		if (target) {
			await docs.openThreads(target);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.checkSpecs', title: localize2('smart.checkSpecs', "Kiểm tra đặc tả IDP"), category, f1: true, icon: Codicon.checklist, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, rel?: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const notifications = accessor.get(INotificationService);
		try {
			const res = await model.checkSpecs(rel);
			const errors = res.reduce((n, r) => n + r.issues.filter(i => i.severity === 'error').length, 0);
			const warnings = res.reduce((n, r) => n + r.issues.filter(i => i.severity === 'warning').length, 0);
			const breaking = res.reduce((n, r) => n + r.breaking.length, 0);
			notifications.info(localize('smart.checkSpecs.done', "{0} đặc tả: {1} lỗi, {2} cảnh báo, {3} thay đổi phá vỡ tương thích so với {4}. Chi tiết trong Problems.", res.length, errors, warnings, breaking, res[0]?.base ?? 'HEAD'));
		} catch (e) {
			notifications.error((e as Error).message);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.related', title: localize2('smart.related', "Tài liệu liên quan"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, rel: string): Promise<void> {
		const model = accessor.get(ISmartWorkbenchService);
		const quickInput = accessor.get(IQuickInputService);
		const editors = accessor.get(IEditorService);
		const docs = accessor.get(ISmartDocViews);
		const items = relatedFor(model, rel).map(e => ({ label: e.title, description: e.kind === 'knowledge' ? localize('smart.related.knowledge', "tri thức") : localize('smart.related.doc', "tài liệu thiết kế"), detail: e.globs.join(', '), e }));
		const pick = items.length === 1 ? items[0] : await quickInput.pick(items, { title: localize('smart.related.title', "Liên quan tới {0}", rel) });
		if (!pick) {
			return;
		}
		if (pick.e.kind === 'doc') {
			await docs.openDoc(pick.e.id);
		} else {
			await editors.openEditor({ resource: URI.file(pick.e.path), options: { pinned: true } });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.openPath', title: localize2('smart.openPath', "Mở"), category, precondition: IN_SMART_WORKSPACE });
	}
	async run(accessor: ServicesAccessor, path: string, rel?: string): Promise<void> {
		if (rel) {
			await accessor.get(ISmartDocViews).openDoc(rel);
		} else {
			await accessor.get(IEditorService).openEditor({ resource: URI.file(path), options: { pinned: true } });
		}
	}
});

// ---------------------------------------------------------------- workflow builder

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.workflow.edit', title: localize2('smart.workflow.builder', "Trình dựng quy trình"), category, f1: true, icon: Codicon.listOrdered, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, id?: string): Promise<void> {
		return accessor.get(ISmartWorkflowBuilder).open(typeof id === 'string' ? id : undefined);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'smart.dashboard', title: localize2('smart.dashboard', "Thống kê sử dụng skill và tri thức"), category, f1: true, icon: Codicon.graph, precondition: IN_SMART_WORKSPACE });
	}
	run(accessor: ServicesAccessor, tab?: string): Promise<void> {
		return accessor.get(ISmartDashboard).open(tab === 'skills' || tab === 'knowledge' || tab === 'agents' ? tab : undefined);
	}
});

// ---------------------------------------------------------------- CodeLens, hover, problems

/** CodeLens/hover for related docs and threads, and IDP problems markers. */
export class SmartDocsEditorIntegration extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.smartDocsEditor';
	private readonly _onDidChangeLenses = this._register(new Emitter<CodeLensProvider>());
	private readonly _threads = new Map<string, Promise<ISmartThread[]>>();
	private _markedSpecs: URI[] = [];

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@IMarkerService private readonly _markers: IMarkerService,
	) {
		super();
		const lenses: CodeLensProvider = {
			onDidChange: this._onDidChangeLenses.event,
			provideCodeLenses: (model, token) => this._lenses(model, token),
		};
		const hover: HoverProvider = { provideHover: (model, position) => this._hover(model, position) };
		this._register(languageFeatures.codeLensProvider.register({ scheme: 'file' }, lenses));
		this._register(languageFeatures.hoverProvider.register({ scheme: 'file' }, hover));
		this._register(this._model.onDidChangeDocs(() => {
			this._threads.clear();
			this._onDidChangeLenses.fire(lenses);
			this._updateMarkers();
		}));
	}

	private _threadsOf(rel: string): Promise<ISmartThread[]> {
		let p = this._threads.get(rel);
		if (!p) {
			p = this._model.threads(rel).catch(() => []);
			this._threads.set(rel, p);
		}
		return p;
	}

	private async _lenses(model: ITextModel, token: CancellationToken): Promise<CodeLensList | undefined> {
		const rel = relOf(this._model, model.uri);
		if (!rel) {
			return undefined;
		}
		const out: CodeLens[] = [];
		const top = new Range(1, 1, 1, 1);
		const related = relatedFor(this._model, rel);
		if (related.length) {
			out.push({ range: top, command: { id: 'smart.related', title: `$(book) ${localize('smart.lens.related', "{0} tài liệu liên quan", related.length)}`, tooltip: related.map(e => e.title).join('\n'), arguments: [rel] } });
		}
		const doc = this._model.docs.find(d => d.rel === rel);
		if (doc?.threads && (doc.threads.open || doc.threads.resolved)) {
			const threads = await this._threadsOf(rel);
			if (token.isCancellationRequested) {
				return undefined;
			}
			for (const t of threads.filter(x => !x.resolved && !x.anchor.rect)) {
				const line = Math.min(Math.max(1, t.anchor.line_start), model.getLineCount());
				const q = t.question.length > 60 ? t.question.slice(0, 57) + '…' : t.question;
				out.push({ range: new Range(line, 1, line, 1), command: { id: 'smart.openThreads', title: `$(comment-discussion) ${t.agent}: ${q}`, tooltip: t.answer.slice(0, 400), arguments: [rel] } });
			}
			if (doc.threads.resolved && !out.some(l => l.range.startLineNumber === 1 && l.command?.id === 'smart.openThreads')) {
				out.push({ range: top, command: { id: 'smart.openThreads', title: `$(pass) ${localize('smart.lens.resolved', "{0} thread đã chốt", doc.threads.resolved)}`, arguments: [rel] } });
			}
		}
		return out.length ? { lenses: out, dispose: () => { } } : undefined;
	}

	private _hover(model: ITextModel, position: Position): Hover | undefined {
		if (position.lineNumber !== 1) {
			return undefined;
		}
		const rel = relOf(this._model, model.uri);
		const related = rel ? relatedFor(this._model, rel) : [];
		if (!related.length) {
			return undefined;
		}
		const md = new MarkdownString('', { isTrusted: { enabledCommands: ['smart.openPath'] }, supportThemeIcons: true });
		md.appendMarkdown(`**${localize('smart.hover.title', "Tài liệu liên quan tới file này")}**\n\n`);
		for (const e of related) {
			const args = encodeURIComponent(JSON.stringify(e.kind === 'doc' ? [e.path, e.id] : [e.path]));
			md.appendMarkdown(`- $(${e.kind === 'doc' ? 'notebook' : 'book'}) [${e.title.replace(/[[\]]/g, '')}](command:smart.openPath?${args}) — \`${e.globs.join('`, `')}\`\n`);
		}
		return { contents: [md], range: new Range(1, 1, 1, model.getLineMaxColumn(1)) };
	}

	private _updateMarkers(): void {
		const root = this._model.root;
		if (!root) {
			return;
		}
		const next: URI[] = [];
		for (const [rel, r] of this._model.specs) {
			const uri = URI.file(`${root}/${rel}`);
			const markers: IMarkerData[] = [
				...r.issues.map(i => ({ severity: i.severity === 'error' ? MarkerSeverity.Error : MarkerSeverity.Warning, message: i.message, line: i.line })),
				...r.breaking.map(i => ({ severity: MarkerSeverity.Warning, message: localize('smart.marker.breaking', "Phá vỡ tương thích so với {0}: {1}", r.base, i.message), line: i.line })),
			].map(m => ({ severity: m.severity, message: m.message, source: 'Smart IDP', startLineNumber: m.line ?? 1, startColumn: 1, endLineNumber: m.line ?? 1, endColumn: 1000 }));
			this._markers.changeOne('smart.idp', uri, markers);
			next.push(uri);
		}
		for (const old of this._markedSpecs) {
			if (!next.some(u => u.toString() === old.toString())) {
				this._markers.changeOne('smart.idp', old, []);
			}
		}
		this._markedSpecs = next;
	}
}
