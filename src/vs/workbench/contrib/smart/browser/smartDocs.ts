/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Khu Tài liệu (design.md §4.7): Mermaid and PlantUML diagrams rendered in a webview where each
 * sequence message is selectable (the `element` anchor maps to its source line), images and UI
 * mocks with a drawn `rect` selection, questions to an agent on a selection, threads with
 * "Chốt" (fold the conclusion into the doc or an ADR) and "Mở trong terminal", and review of
 * agent proposals with before/after renders. Markdown and knowledge proposals use the native
 * diff editor. Webviews take every color from the current theme and re-render on theme change.
 */

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ISmartAnchor, ISmartAskResult, ISmartProposalPreview, ISmartThread } from '../../../../platform/smart/common/smart.js';
import { asWebviewUri } from '../../webview/common/webview.js';
import { IWebviewWorkbenchService } from '../../webviewPanel/browser/webviewWorkbenchService.js';
import { WebviewInput } from '../../webviewPanel/browser/webviewEditorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';
import { IArchifyDoc, renderArchify, sequenceToArchify, validateArchify } from './smartArchify.js';

export const SMART_PROPOSAL_SCHEME = 'smart-proposal';
export const SMART_ANSWER_SCHEME = 'smart-answer';

export const ISmartDocViews = createDecorator<ISmartDocViews>('smartDocViews');

export interface ISmartDocViews {
	readonly _serviceBrand: undefined;
	openDoc(rel: string): Promise<void>;
	openDiagram(rel: string): Promise<void>;
	/** Image or HTML UI mock with a drawn selection (`rect` anchor). */
	openUi(rel: string): Promise<void>;
	/** Threads of a document, for docs without their own viewer (Markdown, specs). */
	openThreads(rel: string): Promise<void>;
	/** Ask an agent about lines of a document; shows the answer and any proposal. */
	ask(rel: string, lineStart: number, lineEnd: number, quote?: string): Promise<boolean>;
	showProposal(id: string): Promise<void>;
	showText(title: string, text: string): Promise<void>;
	/** "Chốt": fold a thread's conclusion into the document or a new ADR. */
	resolveThread(thread: ISmartThread, to: 'doc' | 'adr'): Promise<boolean>;
	/** "Mở trong terminal": continue a thread in a terminal session of the same agent. */
	continueInTerminal(thread: ISmartThread): Promise<void>;
	/** Text served for `smart-proposal:` and `smart-answer:` URIs. */
	textFor(uri: URI): string | undefined;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };

/** A title from a question: first sentence, cut at a word boundary. */
function shortTitle(q: string, max = 70): string {
	const first = q.trim().split(/(?<=[.?!])\s/)[0] ?? q;
	if (first.length <= max) {
		return first.replace(/[.?!]$/, '');
	}
	const cut = first.slice(0, max);
	return cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).replace(/[,;:]$/, '') + '…';
}

/** Same rule as the core (`conclusionOf`): the answer section of a formatted answer, else the first paragraph. */
function conclusionOf(t: ISmartThread): string {
	const lines = t.answer.split('\n');
	const head = (l: string) => /^\s{0,3}#{1,4}\s+(.+?)\s*$/.exec(l)?.[1].replace(/[*_`:]/g, '').trim().toLowerCase();
	for (const want of ['trả lời', 'kết luận', 'nhận xét']) {
		const i = lines.findIndex(l => head(l) === want);
		if (i < 0) {
			continue;
		}
		const end = lines.findIndex((l, j) => j > i && head(l) !== undefined);
		const body = lines.slice(i + 1, end < 0 ? undefined : end).join(' ').replace(/\s+/g, ' ').trim();
		if (body && !/^(không có|không)\.?$/i.test(body)) {
			return body.slice(0, 600);
		}
	}
	return (t.answer.trim().split(/\n\s*\n/)[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
}

const STYLE = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 12px 20px 40px; margin: 0; }
h2 { font-size: 15px; margin: 4px 0 2px; } h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--vscode-descriptionForeground); margin: 16px 0 6px; font-weight: 600; }
.hint { color: var(--vscode-descriptionForeground); margin-bottom: 10px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 16px; align-items: start; }
@media (max-width: 640px) { .layout { grid-template-columns: 1fr; } }
.diagram, .stage { background: var(--vscode-editorWidget-background, transparent); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-radius: 6px; padding: 10px; overflow: auto; }
.diagram svg { max-width: 100%; height: auto; }
.diagram svg.ax { width: 100%; max-width: none; height: auto; }
.toggle { margin: 0 0 10px; }
[hidden] { display: none !important; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
text.messageText { cursor: pointer; }
text.messageText.smart-selected { fill: var(--vscode-charts-orange) !important; font-weight: 700; }
.side { position: sticky; top: 8px; }
.list { display: flex; flex-direction: column; gap: 2px; }
.msg { display: flex; gap: 6px; align-items: baseline; padding: 4px 6px; border-radius: 4px; cursor: pointer; line-height: 1.35; }
.msg:hover { background: var(--vscode-list-hoverBackground); }
.msg.sel { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
.msg .ln { color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; min-width: 2.2em; font-size: 11px; }
.msg .who { color: var(--vscode-textLink-foreground); white-space: nowrap; font-size: 12px; }
.msg .badge { margin-left: auto; font-size: 11px; color: var(--vscode-charts-orange); white-space: nowrap; }
.thread { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-left: 3px solid var(--vscode-charts-orange); border-radius: 4px; padding: 8px 10px; margin-bottom: 8px; background: var(--vscode-editorWidget-background, transparent); }
.thread.resolved { border-left-color: var(--vscode-charts-green); opacity: .85; }
.thread .q { font-weight: 600; margin-bottom: 2px; }
.thread .meta { color: var(--vscode-descriptionForeground); font-size: 11px; margin-bottom: 6px; }
.thread .a { line-height: 1.45; max-height: 9em; overflow: hidden; cursor: pointer; }
.thread .fmt { margin-left: 6px; } .thread .fmt.ok { color: var(--vscode-charts-green); } .thread .fmt.bad { color: var(--vscode-charts-orange); }
.md > :first-child { margin-top: 0; } .md > :last-child { margin-bottom: 0; }
.md .h { font-weight: 600; margin: 8px 0 2px; color: var(--vscode-textLink-foreground); font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
.md p { margin: 2px 0; } .md ul, .md ol { margin: 2px 0; padding-left: 20px; }
.md code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
.md pre { background: var(--vscode-textCodeBlock-background); padding: 6px 8px; border-radius: 4px; overflow: auto; white-space: pre; }
.md table { border-collapse: collapse; margin: 4px 0; } .md th, .md td { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); padding: 2px 6px; text-align: left; vertical-align: top; }
.thread .a.open { max-height: none; }
.thread .done { color: var(--vscode-charts-green); font-size: 12px; margin-top: 6px; }
.answer { line-height: 1.5; border-left: 3px solid var(--vscode-textLink-foreground); padding: 6px 12px; background: var(--vscode-textBlockQuote-background); }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
button { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 3px; border: 1px solid var(--vscode-button-border, transparent); cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, .msg:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.status { margin-top: 10px; color: var(--vscode-descriptionForeground); }
.error { color: var(--vscode-errorForeground); white-space: pre-wrap; }
.warn { color: var(--vscode-editorWarning-foreground); }
pre.diff { font-family: var(--vscode-editor-font-family); font-size: 12px; background: var(--vscode-textCodeBlock-background); padding: 8px 10px; border-radius: 4px; overflow: auto; }
pre.diff .add { color: var(--vscode-gitDecoration-addedResourceForeground); } pre.diff .del { color: var(--vscode-gitDecoration-deletedResourceForeground); }
.stage { position: relative; padding: 0; display: inline-block; max-width: 100%; line-height: 0; user-select: none; }
.stage img { max-width: 100%; display: block; }
.stage iframe { border: 0; width: 900px; max-width: 100%; height: 640px; background: #fff; display: block; }
.overlay { position: absolute; inset: 0; cursor: crosshair; }
.sel-rect { position: absolute; border: 2px solid var(--vscode-charts-orange); background: color-mix(in srgb, var(--vscode-charts-orange) 15%, transparent); pointer-events: none; }
.empty { color: var(--vscode-descriptionForeground); font-size: 12px; }
`;

/** Small, escaping Markdown renderer for agent answers (headings, lists, tables, code). */
const MD_SCRIPT = String.raw`
function mdEsc(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
function mdInline(s) {
	return mdEsc(s).replace(/\x60([^\x60]+)\x60/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
}
function md(text) {
	const lines = String(text).replace(/\r/g, '').split('\n'); const out = []; let i = 0;
	const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => mdInline(c.trim()));
	while (i < lines.length) {
		const l = lines[i];
		if (/^\s*\x60\x60\x60/.test(l)) { const b = []; i++; while (i < lines.length && !/^\s*\x60\x60\x60/.test(lines[i])) b.push(lines[i++]); i++; out.push('<pre><code>' + mdEsc(b.join('\n')) + '</code></pre>'); continue; }
		const h = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l) || /^\s*\*\*([^*]+)\*\*\s*:?\s*$/.exec(l);
		if (h) { out.push('<div class="h">' + mdInline(h[1]) + '</div>'); i++; continue; }
		if (/^\s*\|/.test(l)) {
			const rows = []; while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
			const body = rows.filter(r => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r));
			out.push('<table>' + body.map((r, k) => '<tr>' + cells(r).map(c => k === 0 ? '<th>' + c + '</th>' : '<td>' + c + '</td>').join('') + '</tr>').join('') + '</table>');
			continue;
		}
		const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(l);
		if (li) {
			const ordered = /\d/.test(li[1]); const items = [];
			while (i < lines.length) { const x = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]); if (!x) { if (/^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1] += ' ' + lines[i].trim(); i++; continue; } break; } items.push(x[2]); i++; }
			out.push((ordered ? '<ol>' : '<ul>') + items.map(x => '<li>' + mdInline(x) + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
			continue;
		}
		if (!l.trim()) { i++; continue; }
		const p = []; while (i < lines.length && lines[i].trim() && !/^\s*(\x60\x60\x60|#|\||[-*+]\s|\d+[.)]\s)/.test(lines[i])) p.push(lines[i++]);
		if (!p.length) { p.push(lines[i++]); }
		out.push('<p>' + p.map(mdInline).join('<br>') + '</p>');
	}
	return out.join('');
}
`;

/** Thread cards shared by all Docs webviews (posts `toggle`, `resolve`, `terminal`). */
const THREADS_SCRIPT = MD_SCRIPT + `
function renderThreads(el, threads) {
	el.innerHTML = '';
	if (!threads.length) { const p = document.createElement('div'); p.className = 'empty'; p.textContent = L.noThreads; el.appendChild(p); return; }
	for (const t of threads.slice().reverse()) {
		const c = document.createElement('div'); c.className = 'thread' + (t.resolved ? ' resolved' : '');
		const q = document.createElement('div'); q.className = 'q'; q.textContent = t.question; c.appendChild(q);
		const m = document.createElement('div'); m.className = 'meta';
		m.textContent = t.agent + ' · ' + t.at.slice(0, 16).replace('T', ' ') + (t.anchor.rect ? ' · ' + L.region : ' · ' + L.line + ' ' + t.anchor.line_start);
		c.appendChild(m);
		if (t.format) {
			const f = document.createElement('span'); const f0 = t.format;
			f.className = 'fmt ' + (f0.ok ? 'ok' : 'bad');
			f.textContent = f0.ok ? (f0.repaired ? L.fmtRepaired : L.fmtOk) : (f0.missing.length ? L.fmtMissing + ' ' + f0.missing.join(', ') : L.fmtLong + ' (' + f0.words + '/' + f0.maxWords + ')');
			f.title = f0.format + ' · ' + f0.words + ' ' + L.words;
			m.appendChild(f);
		}
		const a = document.createElement('div'); a.className = 'a md'; a.innerHTML = md(t.answer || '…'); a.title = L.expand;
		a.addEventListener('click', () => a.classList.toggle('open')); c.appendChild(a);
		if (t.resolved) {
			const d = document.createElement('div'); d.className = 'done'; d.textContent = L.resolvedInto + ' ' + t.resolved.path; c.appendChild(d);
		} else {
			const acts = document.createElement('div'); acts.className = 'actions';
			for (const [label, type, to, cls] of [[L.toDoc, 'resolve', 'doc', ''], [L.toAdr, 'resolve', 'adr', 'secondary'], [L.terminal, 'terminal', '', 'secondary']]) {
				if (to === 'doc' && !CAN_WRITE_DOC) continue;
				const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
				b.addEventListener('click', () => vscode.postMessage({ type, id: t.id, to }));
				acts.appendChild(b);
			}
			c.appendChild(acts);
		}
		el.appendChild(c);
	}
}`;

function labels(): string {
	return JSON.stringify({
		noThreads: localize('smart.threads.none', "Chưa có thread. Chọn một phần của tài liệu rồi hỏi agent."),
		region: localize('smart.threads.region', "vùng chọn"),
		line: localize('smart.threads.line', "dòng"),
		expand: localize('smart.threads.expand', "Bấm để mở rộng"),
		resolvedInto: localize('smart.threads.resolvedInto', "Đã chốt vào"),
		toDoc: localize('smart.threads.toDoc', "Chốt vào tài liệu"),
		toAdr: localize('smart.threads.toAdr', "Chốt thành ADR"),
		terminal: localize('smart.threads.terminal', "Mở trong terminal"),
		fmtOk: localize('smart.threads.fmtOk', "· đúng mẫu"),
		fmtRepaired: localize('smart.threads.fmtRepaired', "· đúng mẫu (đã yêu cầu viết lại)"),
		fmtMissing: localize('smart.threads.fmtMissing', "· thiếu mục:"),
		fmtLong: localize('smart.threads.fmtLong', "· quá dài"),
		words: localize('smart.threads.words', "từ"),
	});
}

function page(nonce: string, mermaidUri: string | undefined, body: string, script: string, canWriteDoc = true): string {
	return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' https://*.vscode-cdn.net; style-src 'unsafe-inline' https://*.vscode-cdn.net; img-src data: https://*.vscode-cdn.net; font-src https://*.vscode-cdn.net; frame-src 'self' about: data:;">
<style>${STYLE}</style></head><body>${body}
${mermaidUri ? `<script nonce="${nonce}" src="${mermaidUri}"></script>` : ''}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const L = ${labels()};
const CAN_WRITE_DOC = ${canWriteDoc};
const isDark = () => document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
const renders = [];
let seq = 0;
function initMermaid() { if (window.mermaid) mermaid.initialize({ startOnLoad: false, theme: isDark() ? 'dark' : 'default', securityLevel: 'strict' }); }
initMermaid();
async function draw(r) {
	try {
		const { svg } = await mermaid.render('smart-m' + (++seq), r.source);
		r.el.innerHTML = svg;
		if (r.onRendered) r.onRendered(r.el);
	} catch (e) {
		r.el.innerHTML = '';
		const p = document.createElement('div'); p.className = 'error'; p.textContent = String(e && e.message || e); r.el.appendChild(p);
	}
}
function render(el, source, onRendered) { const r = { el, source, onRendered }; renders.push(r); return draw(r); }
// Follow the workbench theme (light, dark, high contrast) without reopening the tab.
new MutationObserver(() => { initMermaid(); renders.forEach(draw); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
${THREADS_SCRIPT}
${script}
</script></body></html>`;
}

interface IThreadMessage { type: string; id: string; to?: 'doc' | 'adr' }

export class SmartDocViews extends Disposable implements ISmartDocViews {
	declare readonly _serviceBrand: undefined;
	private readonly _texts = new Map<string, string>();
	/** One tab per file and kind: reopening reveals and re-renders it. */
	private readonly _tabs = new Map<string, { input: WebviewInput; reload: () => Promise<unknown> }>();

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@IWebviewWorkbenchService private readonly _webviews: IWebviewWorkbenchService,
		@IEditorService private readonly _editors: IEditorService,
		@IQuickInputService private readonly _quickInput: IQuickInputService,
		@IProgressService private readonly _progress: IProgressService,
		@INotificationService private readonly _notifications: INotificationService,
		@IFileService private readonly _files: IFileService,
		@ICommandService private readonly _commands: ICommandService,
	) {
		super();
	}

	textFor(uri: URI): string | undefined {
		return this._texts.get(uri.toString());
	}

	private _abs(rel: string): URI {
		return URI.file(`${this._model.root}/${rel}`);
	}

	private _mermaidUri(): string | undefined {
		const assets = this._model.status?.assets;
		return assets ? asWebviewUri(URI.file(`${assets}/mermaid.min.js`)).toString(true) : undefined;
	}

	private _open(title: string, viewType: string): WebviewInput {
		const assets = this._model.status?.assets;
		return this._webviews.openWebview(
			{
				title,
				options: { enableFindWidget: true, retainContextWhenHidden: true },
				contentOptions: { allowScripts: true, localResourceRoots: assets ? [URI.file(assets)] : [] },
				extension: undefined,
			},
			viewType,
			title,
			undefined,
			{ preserveFocus: false },
		);
	}

	/** Reuse the tab of `key` if it is still open; otherwise create it with `create`. */
	private async _tab(key: string, create: () => Promise<{ input: WebviewInput; reload: () => Promise<unknown> }>): Promise<void> {
		const existing = this._tabs.get(key);
		if (existing && !existing.input.isDisposed()) {
			await existing.reload();
			await this._editors.openEditor(existing.input, { pinned: true });
			return;
		}
		const tab = await create();
		this._tabs.set(key, tab);
		this._register(tab.input.onWillDispose(() => this._tabs.delete(key)));
	}

	/** Re-render open tabs of a document (after an answer, a "Chốt" or a proposal). */
	private async _reloadTabs(rel: string): Promise<void> {
		for (const [key, tab] of this._tabs) {
			if (key.endsWith(`:${rel}`) && !tab.input.isDisposed()) {
				await tab.reload();
			}
		}
	}

	async openDoc(rel: string): Promise<void> {
		if (/\.(mmd|puml|plantuml)$/.test(rel) || rel.endsWith('.archify.json')) {
			return this.openDiagram(rel);
		}
		if (IMAGE.test(rel) || /\.html?$/.test(rel)) {
			return this.openUi(rel);
		}
		await this._editors.openEditor({ resource: this._abs(rel), options: { pinned: true } });
	}

	private async _read(rel: string): Promise<string> {
		return (await this._files.readFile(this._abs(rel))).value.toString();
	}

	/** Thread buttons posted from any Docs webview. */
	private async _onThreadMessage(rel: string, m: IThreadMessage, threads: () => readonly ISmartThread[]): Promise<void> {
		const t = threads().find(x => x.id === m.id);
		if (!t) {
			return;
		}
		if (m.type === 'resolve' && (m.to === 'doc' || m.to === 'adr')) {
			if (await this.resolveThread(t, m.to)) {
				await this._reloadTabs(rel);
			}
		} else if (m.type === 'terminal') {
			await this.continueInTerminal(t);
		}
	}

	// ---------------------------------------------------------------- diagrams (Mermaid, PlantUML)

	async openDiagram(rel: string): Promise<void> {
		const plant = /\.(puml|plantuml)$/.test(rel);
		const archFile = rel.endsWith('.archify.json');
		const mermaid = this._mermaidUri();
		if (!plant && !archFile && !mermaid) {
			this._notifications.warn(localize('smart.noMermaid', "Không tìm thấy mermaid.min.js trong resources/smartd/assets; mở bản nguồn."));
			await this._editors.openEditor({ resource: this._abs(rel) });
			return;
		}
		await this._tab(`diagram:${rel}`, async () => {
			const input = this._open(rel.split('/').pop()!, 'smart.diagram');
			/** Selectable elements: sequence messages, or the nodes of an Archify workflow. */
			let items: { line: number; who: string; text: string; quote?: string }[] = [];
			let threads: ISmartThread[] = [];
			let lines: string[] = [];
			let arch: IArchifyDoc | undefined;
			const load = async () => {
				const [source, msgs, ths] = await Promise.all([this._read(rel), this._model.docMessages(rel), this._model.threads(rel)]);
				threads = ths;
				lines = source.split('\n');
				let svg = '';
				let renderError = '';
				let archSvg = '';
				const archNotes: string[] = [];
				items = msgs.map(m => ({ line: m.line, who: `${m.from} → ${m.to}`, text: m.text, quote: (lines[m.line - 1] ?? '').trim() || `${m.from} ${m.arrow} ${m.to}: ${m.text}` }));
				if (archFile) {
					try {
						const doc = JSON.parse(source) as IArchifyDoc;
						const v = validateArchify(doc);
						archNotes.push(...v.errors, ...v.warnings);
						if (!v.errors.length) {
							arch = doc;
							archSvg = renderArchify(doc);
						}
						if (doc.diagram_type === 'workflow') {
							const lanes = new Map((doc.lanes ?? []).map(l => [l.id, l.label] as const));
							items = (doc.nodes ?? []).map(n => {
								const i = lines.findIndex(l => l.includes(`"${n.id}"`));
								return { line: i + 1 || 1, who: lanes.get(n.lane) ?? n.lane, text: n.label, quote: (lines[i] ?? '').trim() };
							});
						}
					} catch (e) {
						renderError = localize('smart.archify.badJson', "JSON lỗi: {0}", (e as Error).message);
					}
				} else {
					const title = this._model.docs.find(d => d.rel === rel)?.title ?? rel.split('/').pop()!;
					arch = sequenceToArchify(title, rel, source, msgs);
					archSvg = renderArchify(arch);
				}
				if (plant) {
					try {
						svg = (await this._model.renderPlantUml(rel)).replace(/^<\?xml[^>]*>/, '');
					} catch (e) {
						renderError = (e as Error).message;
					}
				}
				const counts: Record<number, number> = {};
				for (const t of threads) {
					if (!t.resolved) {
						counts[t.anchor.line_start] = (counts[t.anchor.line_start] ?? 0) + 1;
					}
				}
				const native = plant ? 'PlantUML' : 'Mermaid';
				input.webview.setHtml(page(generateUuid(), plant || archFile ? undefined : mermaid, `
<h2>${esc(rel)}</h2>
<div class="hint">${esc(archFile && arch?.diagram_type === 'workflow'
					? localize('smart.diagram.hintNodes', "Bấm vào một node (trên sơ đồ hoặc trong danh sách) để hỏi agent về nó. {0} node.", items.length)
					: localize('smart.diagram.hint', "Bấm vào một message (trên sơ đồ hoặc trong danh sách) để hỏi agent về nó. {0} message.", items.length))}</div>
${archFile ? '' : `<div class="actions toggle"><button id="v-native" class="secondary">${native}</button><button id="v-arch" class="secondary">Archify</button><button id="export" class="secondary" title="${esc(localize('smart.archify.exportTip', "Lưu JSON IR của Archify cạnh sơ đồ; chạy archify finalize sequence <file> để có HTML gốc của Archify"))}">${esc(localize('smart.archify.export', "Xuất .archify.json"))}</button></div>`}
<div class="layout">
	<div>
		${archFile ? '' : `<div class="diagram" id="d">${plant ? svg : ''}</div>`}
		<div class="diagram" id="a"${archFile ? '' : ' hidden'}>${archSvg}</div>
		${archNotes.length ? `<div class="${arch ? 'warn' : 'error'}">${archNotes.map(esc).join('<br>')}</div>` : ''}
		${renderError ? `<div class="error">${esc(renderError)}</div>` : ''}<div id="out"></div>
	</div>
	<div class="side">
		<h3>${esc(archFile && arch?.diagram_type === 'workflow' ? localize('smart.diagram.nodes', "Node") : localize('smart.diagram.messages', "Message"))}</h3><div class="list" id="msgs"></div>
		<h3>${esc(localize('smart.diagram.threads', "Thread"))}</h3><div id="threads"></div>
	</div>
</div>`, `
const MSGS = ${JSON.stringify(items.map(m => ({ line: m.line, who: m.who, text: m.text, threads: counts[m.line] ?? 0 })))};
const NODE_IDS = ${JSON.stringify(arch?.diagram_type === 'workflow' ? (arch.nodes ?? []).map(n => n.id) : [])};
function select(i) {
	document.querySelectorAll('.msg').forEach((x, j) => x.classList.toggle('sel', j === i));
	document.querySelectorAll('.smart-selected').forEach(x => x.classList.remove('smart-selected'));
	const t = document.querySelectorAll('#d text.messageText')[i]; if (t) t.classList.add('smart-selected');
	const g = NODE_IDS.length ? document.querySelector('#a g[data-id="' + CSS.escape(NODE_IDS[i]) + '"]') : document.querySelector('#a g[data-index="' + i + '"]');
	if (g) g.classList.add('smart-selected');
	vscode.postMessage({ type: 'select', index: i });
}
const list = document.getElementById('msgs');
MSGS.forEach((m, i) => {
	const r = document.createElement('div'); r.className = 'msg'; r.tabIndex = 0; r.title = m.who + ': ' + m.text;
	r.innerHTML = '<span class="ln"></span><span class="who"></span><span class="tx"></span><span class="badge"></span>';
	r.querySelector('.ln').textContent = m.line; r.querySelector('.who').textContent = m.who; r.querySelector('.tx').textContent = m.text;
	r.querySelector('.badge').textContent = m.threads ? '💬 ' + m.threads : '';
	r.addEventListener('click', () => select(i)); r.addEventListener('keydown', e => { if (e.key === 'Enter') select(i); });
	list.appendChild(r);
});
document.querySelectorAll('#a g[data-index]').forEach(g => g.addEventListener('click', () => select(Number(g.dataset.index))));
document.querySelectorAll('#a g[data-id]').forEach(g => g.addEventListener('click', () => { const i = NODE_IDS.indexOf(g.dataset.id); if (i >= 0) select(i); }));
${plant || archFile ? '' : `render(document.getElementById('d'), ${JSON.stringify(source)}, el => el.querySelectorAll('text.messageText').forEach((t, i) => t.addEventListener('click', () => select(i))));`}
// Display: the native renderer (Mermaid/PlantUML) or the Archify view of the same messages; remembered per tab.
function view(v) {
	const d = document.getElementById('d'), a = document.getElementById('a'); if (!d || !a) return;
	d.hidden = v === 'arch'; a.hidden = v !== 'arch';
	document.getElementById('v-native').className = v === 'arch' ? 'secondary' : '';
	document.getElementById('v-arch').className = v === 'arch' ? '' : 'secondary';
	vscode.setState({ ...(vscode.getState() || {}), view: v });
}
if (document.getElementById('v-native')) {
	document.getElementById('v-native').addEventListener('click', () => view('native'));
	document.getElementById('v-arch').addEventListener('click', () => view('arch'));
	document.getElementById('export').addEventListener('click', () => vscode.postMessage({ type: 'exportArchify' }));
	view((vscode.getState() || {}).view || 'native');
}
renderThreads(document.getElementById('threads'), ${JSON.stringify(threads)});
window.addEventListener('message', ev => {
	const m = ev.data, out = document.getElementById('out');
	if (m.type === 'busy') { out.innerHTML = ''; const s = document.createElement('div'); s.className = 'status'; s.textContent = m.text; out.appendChild(s); }
	if (m.type === 'answer') { out.innerHTML = '<h3></h3><div class="answer"></div>'; out.querySelector('h3').textContent = m.title; out.querySelector('.answer').classList.add('md'); out.querySelector('.answer').innerHTML = md(m.text); }
});`));
			};
			await load();
			const store = this._register(new DisposableStore());
			store.add(input.onWillDispose(() => store.dispose()));
			store.add(input.webview.onMessage(async e => {
				const m = e.message as { index: number } & IThreadMessage;
				if (m.type === 'exportArchify') {
					return this._exportArchify(rel, arch);
				}
				if (m.type !== 'select') {
					return this._onThreadMessage(rel, m, () => threads);
				}
				const item = items[m.index];
				if (!item) {
					return;
				}
				const quote = item.quote || `${item.who}: ${item.text}`;
				let answer: { title: string; text: string } | undefined;
				const asked = await this._ask(rel, { line_start: item.line, line_end: item.line, quote }, quote,
					text => input.webview.postMessage({ type: 'busy', text }),
					(title, text) => { answer = { title, text }; input.webview.postMessage({ type: 'answer', title, text }); });
				if (asked) {
					// Reloading shows the new thread; the answer stays under the diagram.
					await load();
					if (answer) {
						input.webview.postMessage({ type: 'answer', ...answer });
					}
				}
			}));
			return { input, reload: load };
		});
	}

	/** Save the Archify IR of a diagram next to it (`<name>.archify.json`) and open it. */
	private async _exportArchify(rel: string, doc: IArchifyDoc | undefined): Promise<void> {
		if (!doc) {
			return;
		}
		const target = rel.replace(/\.[^./]+$/, '.archify.json');
		const uri = this._abs(target);
		if (await this._files.exists(uri)) {
			this._notifications.warn(localize('smart.archify.exists', "Đã có {0}; mở file đó thay vì ghi đè.", target));
		} else {
			const { subtitle: _subtitle, ...meta } = doc.meta;
			await this._files.writeFile(uri, VSBuffer.fromString(JSON.stringify({ ...doc, meta: { ...meta, output: target.replace(/\.json$/, '.html') } }, null, 2) + '\n'));
			this._notifications.info(localize('smart.archify.saved', "Đã lưu {0}. Có Archify CLI thì chạy: archify finalize {1} {0} {2}", target, doc.diagram_type, target.replace(/\.json$/, '.html')));
		}
		await this.openDiagram(target);
	}

	// ---------------------------------------------------------------- images and UI mocks (`rect` anchors)

	async openUi(rel: string): Promise<void> {
		await this._tab(`ui:${rel}`, async () => {
			const input = this._open(rel.split('/').pop()!, 'smart.ui');
			let threads: ISmartThread[] = [];
			const html = /\.html?$/.test(rel);
			const load = async () => {
				const [content, ths] = await Promise.all([this._files.readFile(this._abs(rel)), this._model.threads(rel)]);
				threads = ths;
				const ext = rel.split('.').pop()!.toLowerCase();
				// Data URLs keep the canvas untainted, so the selection can be cropped in the webview.
				const media = html
					? `<iframe id="frame" sandbox="allow-same-origin" srcdoc="${esc(content.value.toString())}"></iframe>`
					: `<img id="img" alt="" src="data:${MIME[ext] ?? 'image/png'};base64,${encodeBase64(content.value)}">`;
				input.webview.setHtml(page(generateUuid(), undefined, `
<h2>${esc(rel)}</h2>
<div class="hint">${esc(localize('smart.ui.hint', "Kéo chuột trên {0} để chọn một vùng, rồi hỏi agent về vùng đó.", html ? localize('smart.ui.mock', "giao diện") : localize('smart.ui.image', "hình")))}</div>
<div class="layout">
	<div><div class="stage" id="stage">${media}<div class="overlay" id="ov"></div></div><div id="out"></div></div>
	<div class="side">
		<h3>${esc(localize('smart.ui.selection', "Vùng chọn"))}</h3>
		<div class="empty" id="selinfo">${esc(localize('smart.ui.noSelection', "Chưa chọn vùng nào."))}</div>
		<div class="actions"><button id="ask" disabled>${esc(localize('smart.ui.ask', "Hỏi agent về vùng này…"))}</button></div>
		<h3>${esc(localize('smart.diagram.threads', "Thread"))}</h3><div id="threads"></div>
	</div>
</div>`, `
const ov = document.getElementById('ov'), stage = document.getElementById('stage');
let start = null, rect = null, box = null;
const clamp = v => Math.max(0, Math.min(1, v));
function pos(e) { const b = ov.getBoundingClientRect(); return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) }; }
function show(r) {
	if (!box) { box = document.createElement('div'); box.className = 'sel-rect'; stage.appendChild(box); }
	box.style.left = (r.x * 100) + '%'; box.style.top = (r.y * 100) + '%'; box.style.width = (r.w * 100) + '%'; box.style.height = (r.h * 100) + '%';
}
ov.addEventListener('mousedown', e => { start = pos(e); e.preventDefault(); });
window.addEventListener('mousemove', e => { if (!start) return; const p = pos(e); rect = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; show(rect); });
window.addEventListener('mouseup', () => {
	if (!start) return; start = null;
	const ok = rect && rect.w > 0.01 && rect.h > 0.01;
	document.getElementById('ask').disabled = !ok;
	document.getElementById('selinfo').textContent = ok ? 'x ' + Math.round(rect.x * 100) + '%, y ' + Math.round(rect.y * 100) + '%, ' + Math.round(rect.w * 100) + '% × ' + Math.round(rect.h * 100) + '%' : '';
});
function crop() {
	const img = document.getElementById('img'); if (!img) return null;
	try {
		const w = Math.max(1, Math.round(rect.w * img.naturalWidth)), h = Math.max(1, Math.round(rect.h * img.naturalHeight));
		const c = document.createElement('canvas'); c.width = w; c.height = h;
		c.getContext('2d').drawImage(img, rect.x * img.naturalWidth, rect.y * img.naturalHeight, w, h, 0, 0, w, h);
		return c.toDataURL('image/png');
	} catch { return null; }
}
/** HTML mocks: the outermost elements fully inside the selection (or the one under its center). */
function quote() {
	const f = document.getElementById('frame'); if (!f || !f.contentDocument) return null;
	const fb = f.getBoundingClientRect(), d = f.contentDocument;
	const R = { l: rect.x * fb.width, t: rect.y * fb.height, r: (rect.x + rect.w) * fb.width, b: (rect.y + rect.h) * fb.height };
	const inside = el => { const b = el.getBoundingClientRect(); return b.width > 0 && b.left >= R.l - 2 && b.top >= R.t - 2 && b.right <= R.r + 2 && b.bottom <= R.b + 2; };
	const hits = [...d.body.querySelectorAll('*')].filter(el => inside(el) && !(el.parentElement && el.parentElement !== d.body && inside(el.parentElement)));
	const els = hits.length ? hits : [d.elementFromPoint((R.l + R.r) / 2, (R.t + R.b) / 2)].filter(Boolean);
	return els.map(el => el.outerHTML).join('\\n').slice(0, 4000) || null;
}
document.getElementById('ask').addEventListener('click', () => { if (rect) vscode.postMessage({ type: 'askRect', rect, crop: crop(), quote: quote() }); });
renderThreads(document.getElementById('threads'), ${JSON.stringify(threads)});
window.addEventListener('message', ev => {
	const m = ev.data, out = document.getElementById('out');
	if (m.type === 'busy') { out.innerHTML = ''; const s = document.createElement('div'); s.className = 'status'; s.textContent = m.text; out.appendChild(s); }
	if (m.type === 'answer') { out.innerHTML = '<h3></h3><div class="answer"></div>'; out.querySelector('h3').textContent = m.title; out.querySelector('.answer').classList.add('md'); out.querySelector('.answer').innerHTML = md(m.text); }
});`, html));
			};
			await load();
			const store = this._register(new DisposableStore());
			store.add(input.onWillDispose(() => store.dispose()));
			store.add(input.webview.onMessage(async e => {
				const m = e.message as { rect: { x: number; y: number; w: number; h: number }; crop: string | null; quote: string | null } & IThreadMessage;
				if (m.type !== 'askRect') {
					return this._onThreadMessage(rel, m, () => threads);
				}
				let image: string | undefined;
				if (m.crop?.startsWith('data:image/png;base64,')) {
					image = `.smart/tmp/crops/${generateUuid()}.png`;
					await this._files.writeFile(this._abs(image), decodeBase64(m.crop.slice('data:image/png;base64,'.length)));
				}
				const anchor: ISmartAnchor = { line_start: 1, rect: m.rect, image, quote: m.quote ?? undefined };
				let answer: { title: string; text: string } | undefined;
				const asked = await this._ask(rel, anchor, m.quote?.slice(0, 120) ?? localize('smart.ui.region', "vùng đã chọn"),
					text => input.webview.postMessage({ type: 'busy', text }),
					(title, text) => { answer = { title, text }; input.webview.postMessage({ type: 'answer', title, text }); });
				if (asked) {
					await load();
					if (answer) {
						input.webview.postMessage({ type: 'answer', ...answer });
					}
				}
			}));
			return { input, reload: load };
		});
	}

	// ---------------------------------------------------------------- threads of any document

	async openThreads(rel: string): Promise<void> {
		await this._tab(`threads:${rel}`, async () => {
			const input = this._open(localize('smart.threads.title', "Thread · {0}", rel.split('/').pop()!), 'smart.threads');
			let threads: ISmartThread[] = [];
			const load = async () => {
				threads = await this._model.threads(rel);
				input.webview.setHtml(page(generateUuid(), undefined, `
<h2>${esc(rel)}</h2>
<div class="hint">${esc(localize('smart.threads.hint', "Hỏi đáp gắn với vùng chọn trong tài liệu. Chốt để đưa kết luận vào tài liệu hoặc ADR; git chỉ giữ kết quả."))}</div>
<div class="actions"><button id="open" class="secondary">${esc(localize('smart.threads.openDoc', "Mở tài liệu"))}</button></div>
<h3>${esc(localize('smart.diagram.threads', "Thread"))}</h3><div id="threads"></div>`, `
document.getElementById('open').addEventListener('click', () => vscode.postMessage({ type: 'open' }));
renderThreads(document.getElementById('threads'), ${JSON.stringify(threads)});`, !IMAGE.test(rel)));
			};
			await load();
			const store = this._register(new DisposableStore());
			store.add(input.onWillDispose(() => store.dispose()));
			store.add(input.webview.onMessage(async e => {
				const m = e.message as IThreadMessage;
				if (m.type === 'open') {
					await this._editors.openEditor({ resource: this._abs(rel), options: { pinned: true } });
					return;
				}
				return this._onThreadMessage(rel, m, () => threads);
			}));
			return { input, reload: load };
		});
	}

	async resolveThread(t: ISmartThread, to: 'doc' | 'adr'): Promise<boolean> {
		const text = await this._quickInput.input({
			title: to === 'doc' ? localize('smart.resolve.doc', "Chốt vào {0}", t.path) : localize('smart.resolve.adr', "Chốt thành ADR"),
			prompt: localize('smart.resolve.prompt', "Kết luận sẽ được ghi lại (sửa nếu cần). Thread: {0}", t.question),
			value: conclusionOf(t),
			ignoreFocusLost: true,
		});
		if (!text?.trim()) {
			return false;
		}
		let title: string | undefined;
		if (to === 'adr') {
			title = await this._quickInput.input({ title: localize('smart.resolve.adrTitle', "Tiêu đề ADR"), value: shortTitle(t.question), ignoreFocusLost: true });
			if (!title?.trim()) {
				return false;
			}
		}
		try {
			const r = await this._model.resolveThread(t.id, to, text.trim(), title?.trim());
			this._notifications.info(localize('smart.resolve.done', "Đã chốt vào {0}.", r.path));
			if (to === 'adr') {
				await this._editors.openEditor({ resource: this._abs(r.path), options: { pinned: true } });
			}
			return true;
		} catch (e) {
			this._notifications.error((e as Error).message);
			return false;
		}
	}

	async continueInTerminal(t: ISmartThread): Promise<void> {
		try {
			const { agent, prompt } = await this._model.threadPrompt(t.id);
			const s = await this._model.createSession(agent, prompt);
			await this._commands.executeCommand('smart.openTerminal', s.id);
		} catch (e) {
			this._notifications.error((e as Error).message);
		}
	}

	// ---------------------------------------------------------------- asking

	ask(rel: string, lineStart: number, lineEnd: number, quote?: string): Promise<boolean> {
		return this._ask(rel, { line_start: lineStart, line_end: lineEnd, quote }, quote);
	}

	private async _ask(rel: string, anchor: ISmartAnchor, label: string | undefined, onBusy?: (t: string) => void, onAnswer?: (title: string, text: string) => void): Promise<boolean> {
		const agents = this._model.resources.filter(r => r.type === 'agent');
		const preferred = ['architect', 'reviewer', 'analyst'];
		agents.sort((a, b) => (preferred.indexOf(a.id) + 99) % 99 - (preferred.indexOf(b.id) + 99) % 99);
		const where = anchor.rect ? localize('smart.ask.region', "{0} (vùng chọn)", rel) : `${rel}:${anchor.line_start}`;
		const agent = await this._quickInput.pick(agents.map(a => ({ label: a.id, description: a.runtime?.cli ?? 'claude-code', detail: a.description })), {
			title: localize('smart.ask.agent', "Hỏi agent · {0}", where),
			placeHolder: label,
		});
		if (!agent) {
			return false;
		}
		const question = await this._quickInput.input({
			title: localize('smart.ask.title', "Hỏi {0} về: {1}", agent.label, label ?? where),
			prompt: localize('smart.ask.prompt', "Câu hỏi. Agent chỉ đọc; nếu cần sửa, nó gửi đề xuất để bạn duyệt."),
			ignoreFocusLost: true,
		});
		if (!question?.trim()) {
			return false;
		}
		onBusy?.(localize('smart.ask.busy', "{0} đang trả lời…", agent.label));
		try {
			const r: ISmartAskResult = await this._progress.withProgress({ location: ProgressLocation.Notification, title: localize('smart.ask.progress', "Đang hỏi {0}…", agent.label) },
				() => anchor.rect ? this._model.askRegion(rel, anchor, agent.label, question.trim()) : this._model.askDoc(rel, anchor.line_start, anchor.line_end ?? anchor.line_start, agent.label, question.trim()));
			const fmt = r.format;
			const cost = (r.costUsd !== undefined ? ` · $${r.costUsd.toFixed(4)}` : '')
				+ (fmt ? ` · ${fmt.format.replace(/^answers\//, '')}${fmt.ok
					? (fmt.repaired ? localize('smart.ask.fmtRepaired', " (đã viết lại cho đúng mẫu)") : '')
					: localize('smart.ask.fmtBad', " (chưa đúng mẫu: {0})", fmt.missing.join(', ') || localize('smart.ask.fmtLong', "quá dài"))}` : '');
			if (onAnswer) {
				onAnswer(`${agent.label}${cost}`, r.answer);
			} else {
				await this.showText(`${agent.label}: ${where}`, `> ${question.trim()}\n\n${r.answer}`);
			}
			for (const p of r.proposals) {
				await this.showProposal(p.id);
			}
			if (!r.proposals.length && r.state === 'failed') {
				this._notifications.error(localize('smart.ask.failed', "Agent lỗi khi trả lời."));
			}
			return true;
		} catch (e) {
			this._notifications.error((e as Error).message);
			return false;
		}
	}

	async showText(title: string, text: string): Promise<void> {
		const uri = URI.from({ scheme: SMART_ANSWER_SCHEME, path: `/${generateUuid()}/${title.replace(/[\\/]/g, '-')}.md` });
		this._texts.set(uri.toString(), text);
		await this._editors.openEditor({ resource: uri, options: { pinned: true } });
	}

	// ---------------------------------------------------------------- proposals

	async showProposal(id: string): Promise<void> {
		const pv = await this._model.proposalPreview(id);
		const mermaid = this._mermaidUri();
		if (pv.path.endsWith('.mmd') && mermaid) {
			return this._showDiagramProposal(pv, mermaid);
		}
		if (pv.path.endsWith('.archify.json')) {
			return this._showArchifyProposal(pv);
		}
		const before = URI.from({ scheme: SMART_PROPOSAL_SCHEME, path: `/${id}/before/${pv.path}` });
		const after = URI.from({ scheme: SMART_PROPOSAL_SCHEME, path: `/${id}/after/${pv.path}` });
		this._texts.set(before.toString(), pv.before);
		this._texts.set(after.toString(), pv.after);
		await this._editors.openEditor({ original: { resource: before }, modified: { resource: after }, label: localize('smart.proposal.label', "Đề xuất · {0}", pv.path), options: { pinned: true } });
		if (pv.warnings?.length) {
			this._notifications.notify({
				severity: Severity.Warning,
				message: localize('smart.proposal.breaking', "Đề xuất sửa {0} có thay đổi phá vỡ tương thích: {1}", pv.path, pv.warnings.map(w => w.message).join(' · ')),
			});
		}
		this._notifications.prompt(Severity.Info, localize('smart.proposal.prompt', "{0} đề xuất sửa {1}{2}", pv.proposal.agent ?? 'Agent', pv.path, pv.proposal.rationale ? `: ${pv.proposal.rationale}` : ''), [
			{ label: localize('smart.proposal.accept', "Chấp nhận"), run: () => this._decide(id, 'accept', pv.path) },
			{ label: localize('smart.proposal.reject', "Bỏ"), run: () => this._decide(id, 'reject', pv.path) },
		], { sticky: true });
	}

	private async _decide(id: string, decision: 'accept' | 'reject', rel: string): Promise<void> {
		try {
			this._notifications.info(await this._model.decideProposal(id, decision));
			await this._reloadTabs(rel);
		} catch (e) {
			this._notifications.error((e as Error).message);
		}
	}

	/** Archify proposals (new or edited `.archify.json`): rendered before/after, the JSON diff, accept/reject. */
	private _showArchifyProposal(pv: ISmartProposalPreview): void {
		const p = pv.proposal;
		const draw = (text: string) => {
			if (!text.trim()) {
				return `<div class="empty">${esc(localize('smart.archify.new', "(tài liệu mới)"))}</div>`;
			}
			try {
				const doc = JSON.parse(text) as IArchifyDoc;
				const v = validateArchify(doc);
				return (v.errors.length ? '' : renderArchify(doc)) + (v.errors.length || v.warnings.length ? `<div class="${v.errors.length ? 'error' : 'warn'}">${[...v.errors, ...v.warnings].map(esc).join('<br>')}</div>` : '');
			} catch (e) {
				return `<div class="error">${esc((e as Error).message)}</div>`;
			}
		};
		const input = this._open(localize('smart.proposal.title', "Đề xuất · {0}", pv.path.split('/').pop()!), 'smart.proposal');
		const diff = pv.diff.split('\n').filter(l => !l.startsWith('  ')).map(l => `<span class="${l.startsWith('+') ? 'add' : 'del'}">${esc(l)}</span>`).join('\n');
		input.webview.setHtml(page(generateUuid(), undefined, `
<h2>${esc(localize('smart.proposal.headArchify', "{0} đề xuất sơ đồ Archify {1}", p.agent ?? 'Agent', pv.path))}</h2>
${p.rationale ? `<div class="answer">${esc(p.rationale)}</div>` : ''}
${pv.before.trim() ? `<div class="cols"><section><h3>${esc(localize('smart.before', "Trước"))}</h3><div class="diagram">${draw(pv.before)}</div></section><section><h3>${esc(localize('smart.after', "Sau"))}</h3><div class="diagram">${draw(pv.after)}</div></section></div>` : `<h3>${esc(localize('smart.after', "Sau"))}</h3><div class="diagram">${draw(pv.after)}</div>`}
<div class="actions"><button id="accept">${esc(localize('smart.proposal.accept', "Chấp nhận"))}</button><button id="reject" class="secondary">${esc(localize('smart.proposal.reject', "Bỏ"))}</button></div>
<div class="status" id="st">${esc(p.state === 'open' ? '' : p.state)}</div>
<h3>JSON</h3><pre class="diff">${diff}</pre>`, `
for (const id of ['accept', 'reject']) document.getElementById(id).addEventListener('click', () => { document.querySelectorAll('button').forEach(b => b.disabled = true); vscode.postMessage({ type: id }); });
window.addEventListener('message', ev => { document.getElementById('st').textContent = ev.data.text; });`));
		const store = this._register(new DisposableStore());
		store.add(input.onWillDispose(() => store.dispose()));
		store.add(input.webview.onMessage(async e => {
			const t = (e.message as { type: string }).type;
			if (t !== 'accept' && t !== 'reject') {
				return;
			}
			try {
				input.webview.postMessage({ text: await this._model.decideProposal(p.id, t) });
				if (t === 'accept') {
					await this.openDiagram(pv.path);
				}
			} catch (err) {
				input.webview.postMessage({ text: (err as Error).message });
			}
		}));
	}

	private _showDiagramProposal(pv: ISmartProposalPreview, mermaid: string): void {
		const p = pv.proposal;
		const input = this._open(localize('smart.proposal.title', "Đề xuất · {0}", pv.path.split('/').pop()!), 'smart.proposal');
		const diff = pv.diff.split('\n').filter(l => !l.startsWith('  ')).map(l => `<span class="${l.startsWith('+') ? 'add' : 'del'}">${esc(l)}</span>`).join('\n');
		input.webview.setHtml(page(generateUuid(), mermaid, `
<h2>${esc(localize('smart.proposal.head', "{0} đề xuất sửa {1}", p.agent ?? 'Agent', pv.path))}</h2>
${p.rationale ? `<div class="answer">${esc(p.rationale)}</div>` : ''}
<div class="cols"><section><h3>${esc(localize('smart.before', "Trước"))}</h3><div class="diagram" id="before"></div></section>
<section><h3>${esc(localize('smart.after', "Sau"))}</h3><div class="diagram" id="after"></div></section></div>
<h3>Diff</h3><pre class="diff">${diff}</pre>
<div class="actions"><button id="accept">${esc(localize('smart.proposal.accept', "Chấp nhận"))}</button><button id="reject" class="secondary">${esc(localize('smart.proposal.reject', "Bỏ"))}</button></div>
<div class="status" id="st">${esc(p.state === 'open' ? '' : p.state)}</div>`, `
render(document.getElementById('before'), ${JSON.stringify(pv.before)});
render(document.getElementById('after'), ${JSON.stringify(pv.after)});
for (const id of ['accept', 'reject']) document.getElementById(id).addEventListener('click', () => { document.querySelectorAll('button').forEach(b => b.disabled = true); vscode.postMessage({ type: id }); });
window.addEventListener('message', ev => { document.getElementById('st').textContent = ev.data.text; });`));
		const store = this._register(new DisposableStore());
		store.add(input.onWillDispose(() => store.dispose()));
		store.add(input.webview.onMessage(async e => {
			const t = (e.message as { type: string }).type;
			if (t !== 'accept' && t !== 'reject') {
				return;
			}
			try {
				const out = await this._model.decideProposal(p.id, t);
				input.webview.postMessage({ text: out });
				if (t === 'accept') {
					await this.openDiagram(pv.path);
				}
			} catch (err) {
				input.webview.postMessage({ text: (err as Error).message });
			}
		}));
	}
}
