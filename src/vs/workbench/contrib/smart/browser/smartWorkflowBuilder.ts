/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Trình dựng quy trình: a visual editor for playbooks (design.md §4.4, §8). A workflow is a
 * playbook: an ordered chain of steps, each run by an agent, with approval checkpoints,
 * conditions, outputs and retries. The builder edits the model, validates it live through
 * `smart playbook validate`, previews the Markdown, and saves `.smart/playbooks/<id>.md`, so
 * the result runs like any hand-written playbook.
 */

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISmartPlaybookModel } from '../../../../platform/smart/common/smart.js';
import { IWebviewWorkbenchService } from '../../webviewPanel/browser/webviewWorkbenchService.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';
import { playbookToArchify, renderArchify } from './smartArchify.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const ISmartWorkflowBuilder = createDecorator<ISmartWorkflowBuilder>('smartWorkflowBuilder');

export interface ISmartWorkflowBuilder {
	readonly _serviceBrand: undefined;
	/** Open the builder on an existing playbook, or on a new workflow when `id` is undefined. */
	open(id?: string): Promise<void>;
}

const STYLE = `
:root { color-scheme: light dark; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 12px 20px 60px; }
h2 { font-size: 15px; margin: 4px 0 10px; }
h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--vscode-descriptionForeground); margin: 18px 0 8px; font-weight: 600; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 20px; align-items: start; }
@media (max-width: 720px) { .layout { grid-template-columns: 1fr; } }
.flow svg { display: block; width: max(100%, 860px); height: auto; }
label { display: block; font-size: 12px; color: var(--vscode-descriptionForeground); margin: 8px 0 3px; }
input[type=text], input[type=number], textarea, select { width: 100%; box-sizing: border-box; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius: 3px; padding: 4px 6px; }
textarea { min-height: 64px; resize: vertical; font-family: var(--vscode-editor-font-family); font-size: 12px; line-height: 1.45; }
input:focus, textarea:focus, select:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.row3 { display: grid; grid-template-columns: 1fr 1fr 110px; gap: 10px; }
.check { display: flex; align-items: center; gap: 6px; margin-top: 26px; font-size: 12px; color: var(--vscode-foreground); }
.flow { overflow-x: auto; padding: 8px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-radius: 6px; background: var(--vscode-editorWidget-background, transparent); }
.chip { padding: 4px 10px; border-radius: 12px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 12px; cursor: pointer; white-space: nowrap; }
.chip.gate { box-shadow: 0 0 0 2px var(--vscode-charts-orange); }
.chip .ag { opacity: .8; font-size: 11px; }
.arrow { color: var(--vscode-descriptionForeground); }
.step { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-left: 3px solid var(--vscode-textLink-foreground); border-radius: 6px; padding: 10px 12px 12px; margin-bottom: 12px; background: var(--vscode-editorWidget-background, transparent); }
.step.gate { border-left-color: var(--vscode-charts-orange); }
.step-head { display: flex; align-items: center; gap: 8px; }
.step-head .num { font-weight: 700; color: var(--vscode-descriptionForeground); min-width: 1.6em; }
.step-head .grow { flex: 1; }
.inputs-row { display: grid; grid-template-columns: 1fr 90px 2fr 28px; gap: 8px; align-items: center; margin-bottom: 6px; }
.tokens { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.token { font-size: 11px; font-family: var(--vscode-editor-font-family); padding: 1px 6px; border-radius: 3px; cursor: pointer; background: var(--vscode-textCodeBlock-background); color: var(--vscode-textLink-foreground); }
button { font: inherit; font-size: 12px; padding: 4px 12px; border-radius: 3px; border: 1px solid var(--vscode-button-border, transparent); cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.icon { padding: 2px 7px; }
button:disabled { opacity: .5; cursor: default; }
.side { position: sticky; top: 8px; }
.errors { margin: 0; padding-left: 18px; color: var(--vscode-errorForeground); font-size: 12px; line-height: 1.5; }
.ok { color: var(--vscode-charts-green); font-size: 12px; }
pre.preview { font-family: var(--vscode-editor-font-family); font-size: 11px; background: var(--vscode-textCodeBlock-background); padding: 8px 10px; border-radius: 4px; overflow: auto; max-height: 420px; white-space: pre-wrap; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
.status { margin-top: 8px; font-size: 12px; color: var(--vscode-descriptionForeground); }
`;

const SCRIPT = `
let M = DATA.model;
const AGENTS = DATA.agents, SKILLS = DATA.skills, FORMATS = DATA.formats;
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v === null || v === undefined) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = v; else e.setAttribute(k, v); } for (const c of kids) e.append(c); return e; };
const list = s => s.split(',').map(x => x.trim()).filter(Boolean);
let timer;
function changed(redraw) { if (redraw) draw(); else drawFlow(); clearTimeout(timer); timer = setTimeout(() => vscode.postMessage({ type: 'validate', model: clean() }), 350); }
function clean() {
	return { ...M, steps: M.steps.map(s => {
		const c = { agent: s.config.agent };
		if (s.config.checkpoint) c.checkpoint = 'approve';
		if (s.config.outputs && s.config.outputs.length) c.outputs = s.config.outputs;
		if (s.config.skills && s.config.skills.length) c.skills = s.config.skills;
		if (s.config.when) c.when = s.config.when;
		if (s.config.format) c.format = s.config.format;
		if (s.config.retry && s.config.retry.max > 0) c.retry = { max: s.config.retry.max };
		if (s.config.runtime && s.config.runtime.cli) c.runtime = { cli: s.config.runtime.cli };
		return { id: s.id, config: c, prompt: s.prompt };
	}) };
}
function drawFlow() { /* the flow is the Archify workflow SVG sent back with each validation */ }
function showFlow(svg) {
	const f = $('#flow'); f.innerHTML = svg;
	f.querySelectorAll('g[data-id]').forEach(g => g.addEventListener('click', () => {
		const i = M.steps.findIndex(s => s.id === g.dataset.id);
		if (i >= 0) document.getElementById('step-' + i).scrollIntoView({ behavior: 'smooth' });
	}));
}
function field(label, input) { return h('div', {}, h('label', {}, label), input); }
function tokens(i, target) {
	const t = h('div', { class: 'tokens' });
	const add = text => t.append(h('span', { class: 'token', title: L.insert, onclick: () => { const ta = target(); const p = ta.selectionStart ?? ta.value.length; ta.value = ta.value.slice(0, p) + text + ta.value.slice(ta.selectionEnd ?? p); ta.dispatchEvent(new Event('input')); ta.focus(); } }, text));
	Object.keys(M.inputs || {}).forEach(k => add('{{inputs.' + k + '}}'));
	M.steps.slice(0, i).forEach(s => { (s.config.outputs || []).forEach(o => add('{{steps.' + s.id + '.' + o + '}}')); if (s.config.checkpoint) add('{{steps.' + s.id + '.approved}}'); if (!(s.config.outputs || []).length) add('{{steps.' + s.id + '.text}}'); });
	return t;
}
function draw() {
	$('#id').value = M.id; $('#desc').value = M.description; $('#ctx').value = M.context || '';
	const ins = $('#inputs'); ins.innerHTML = '';
	for (const [name, spec] of Object.entries(M.inputs || {})) {
		ins.append(h('div', { class: 'inputs-row' },
			h('input', { type: 'text', value: name, 'aria-label': L.inputName, onchange: e => { const v = e.target.value.trim(); if (!v || v === name) return; const o = {}; for (const [k, x] of Object.entries(M.inputs)) o[k === name ? v : k] = x; M.inputs = o; changed(true); } }),
			h('label', { class: 'check', style: 'margin:0' }, h('input', { type: 'checkbox', checked: !!spec.required, onchange: e => { spec.required = e.target.checked || undefined; changed(); } }), L.required),
			h('input', { type: 'text', value: spec.description || '', placeholder: L.inputDesc, oninput: e => { spec.description = e.target.value || undefined; changed(); } }),
			h('button', { class: 'secondary icon', title: L.remove, onclick: () => { delete M.inputs[name]; changed(true); } }, '✕')));
	}
	const steps = $('#steps'); steps.innerHTML = '';
	M.steps.forEach((s, i) => {
		s.config = s.config || { agent: '' };
		const prompt = h('textarea', { value: s.prompt || '', placeholder: L.promptHint, oninput: e => { s.prompt = e.target.value; changed(); } });
		const agentSel = h('select', { onchange: e => { s.config.agent = e.target.value; changed(); } }, h('option', { value: '' }, L.pickAgent), ...AGENTS.map(a => h('option', { value: a.id }, a.id + (a.cli ? ' · ' + a.cli : ''))));
		agentSel.value = s.config.agent || '';
		const cliSel = h('select', { onchange: e => { s.config.runtime = e.target.value ? { cli: e.target.value } : undefined; changed(); } }, h('option', { value: '' }, L.agentCli), ...['claude-code', 'codex', 'antigravity'].map(c => h('option', { value: c }, c)));
		cliSel.value = (s.config.runtime && s.config.runtime.cli) || '';
		const fmtName = (s.config.format || '').replace(/^answers\\//, '');
		const fmtSel = h('select', { title: L.formatTip, onchange: e => { s.config.format = e.target.value || undefined; changed(); } }, h('option', { value: '' }, L.formatNone), ...FORMATS.map(f => h('option', { value: f.name }, f.name + (f.description ? ' · ' + f.description : ''))));
		if (fmtName && !FORMATS.some(f => f.name === fmtName)) fmtSel.append(h('option', { value: fmtName }, fmtName));
		fmtSel.value = fmtName;
		steps.append(h('div', { class: 'step' + (s.config.checkpoint ? ' gate' : ''), id: 'step-' + i },
			h('div', { class: 'step-head' },
				h('span', { class: 'num' }, String(i + 1)),
				h('input', { type: 'text', class: 'grow', value: s.id, placeholder: L.stepId, 'aria-label': L.stepId, oninput: e => { s.id = e.target.value.trim(); changed(); }, onchange: () => draw() }),
				h('button', { class: 'secondary icon', title: L.up, disabled: i === 0 ? '' : null, onclick: () => { M.steps.splice(i - 1, 0, M.steps.splice(i, 1)[0]); changed(true); } }, '↑'),
				h('button', { class: 'secondary icon', title: L.down, onclick: () => { if (i < M.steps.length - 1) { M.steps.splice(i + 1, 0, M.steps.splice(i, 1)[0]); changed(true); } } }, '↓'),
				h('button', { class: 'secondary icon', title: L.remove, onclick: () => { M.steps.splice(i, 1); changed(true); } }, '✕')),
			h('div', { class: 'row3' },
				field(L.agent, agentSel),
				field(L.cli, cliSel),
				h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s.config.checkpoint, onchange: e => { s.config.checkpoint = e.target.checked ? 'approve' : undefined; changed(true); } }), L.checkpoint)),
			h('div', { class: 'row' },
				field(L.outputs, h('input', { type: 'text', value: (s.config.outputs || []).join(', '), placeholder: 'summary, files', oninput: e => { s.config.outputs = list(e.target.value); changed(); }, onchange: () => draw() })),
				field(L.skills, h('input', { type: 'text', value: (s.config.skills || []).join(', '), placeholder: SKILLS.slice(0, 2).join(', '), list: 'skills', oninput: e => { s.config.skills = list(e.target.value); changed(); } }))),
			h('div', { class: 'row' },
				field(L.when, h('input', { type: 'text', value: s.config.when || '', placeholder: '{{steps.design.approved}}', oninput: e => { s.config.when = e.target.value.trim() || undefined; changed(); } })),
				field(L.retry, h('input', { type: 'number', min: '0', max: '10', value: s.config.retry ? String(s.config.retry.max) : '0', oninput: e => { const n = Number(e.target.value); s.config.retry = n > 0 ? { max: n } : undefined; changed(); } }))),
			field(L.format, fmtSel),
			field(L.prompt, prompt),
			tokens(i, () => prompt)));
	});
	drawFlow();
}
$('#id').addEventListener('input', e => { M.id = e.target.value.trim(); changed(); });
$('#desc').addEventListener('input', e => { M.description = e.target.value; changed(); });
$('#ctx').addEventListener('input', e => { M.context = e.target.value; changed(); });
$('#addInput').addEventListener('click', () => { M.inputs = M.inputs || {}; let n = 'input', k = 1; while (M.inputs[n]) n = 'input' + (++k); M.inputs[n] = { type: 'string', required: true }; changed(true); });
$('#addStep').addEventListener('click', () => { const prev = M.steps[M.steps.length - 1]; M.steps.push({ id: 'step' + (M.steps.length + 1), config: { agent: prev ? prev.config.agent : (AGENTS[0] ? AGENTS[0].id : '') }, prompt: '' }); changed(true); setTimeout(() => document.getElementById('step-' + (M.steps.length - 1)).scrollIntoView({ behavior: 'smooth' }), 50); });
$('#save').addEventListener('click', () => vscode.postMessage({ type: 'save', model: clean(), run: false }));
$('#saveRun').addEventListener('click', () => vscode.postMessage({ type: 'save', model: clean(), run: true }));
$('#exportArch').addEventListener('click', () => vscode.postMessage({ type: 'exportArchify', model: clean() }));
window.addEventListener('message', ev => {
	const m = ev.data;
	if (m.type === 'validation') {
		const e = $('#errors'); e.innerHTML = '';
		if (m.errors.length) { const ul = h('ul', { class: 'errors' }); m.errors.forEach(x => ul.append(h('li', {}, x))); e.append(ul); } else e.append(h('div', { class: 'ok' }, L.valid));
		$('#preview').textContent = m.text; $('#save').disabled = $('#saveRun').disabled = m.errors.length > 0;
		if (m.svg) showFlow(m.svg);
	}
	if (m.type === 'status') $('#status').textContent = m.text;
});
draw();
vscode.postMessage({ type: 'validate', model: clean() });
`;

export class SmartWorkflowBuilder extends Disposable implements ISmartWorkflowBuilder {
	declare readonly _serviceBrand: undefined;

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@IWebviewWorkbenchService private readonly _webviews: IWebviewWorkbenchService,
		@INotificationService private readonly _notifications: INotificationService,
		@ICommandService private readonly _commands: ICommandService,
		@IFileService private readonly _files: IFileService,
	) {
		super();
	}

	async open(id?: string): Promise<void> {
		let model: ISmartPlaybookModel;
		try {
			model = (await this._model.playbookModel(id)).model;
		} catch (e) {
			this._notifications.error((e as Error).message);
			return;
		}
		if (!id) {
			const agent = this._model.resources.find(r => r.type === 'agent')?.id ?? '';
			model = { id: '', description: '', inputs: { ticket: { type: 'string', required: true } }, context: '', steps: [{ id: 'analyze', config: { agent }, prompt: 'Phân tích yêu cầu: {{inputs.ticket}}' }] };
		}
		const title = id ? localize('smart.builder.titleEdit', "Quy trình · {0}", id) : localize('smart.builder.titleNew', "Quy trình mới");
		const input = this._webviews.openWebview(
			{ title, options: { retainContextWhenHidden: true }, contentOptions: { allowScripts: true, localResourceRoots: [] }, extension: undefined },
			'smart.workflow', title, undefined, { preserveFocus: false },
		);
		const agents = this._model.resources.filter(r => r.type === 'agent').map(a => ({ id: a.id, cli: a.runtime?.cli ?? 'claude-code' }));
		const skills = this._model.resources.filter(r => r.type === 'skill').map(s => s.id);
		const formats = (await this._model.templates().catch(() => [])).filter(t => t.category === 'answers').map(t => ({ name: t.name, description: t.description ?? '' }));
		const nonce = generateUuid();
		const flowLabels = {
			start: localize('smart.flow.start', "Bắt đầu"), end: localize('smart.flow.end', "Xong"), gate: localize('smart.flow.gate', "⏸ chờ duyệt"),
			retry: localize('smart.flow.retry', "↻"), when: localize('smart.flow.when', "khi"), inputs: localize('smart.flow.inputs', "Input / kết quả"),
		};
		const L = {
			start: localize('smart.builder.start', "Bắt đầu"), end: localize('smart.builder.end', "Xong"),
			when: localize('smart.builder.when', "Chỉ chạy khi"), checkpoint: localize('smart.builder.checkpoint', "Chờ duyệt"),
			insert: localize('smart.builder.insert', "Chèn vào prompt"), inputName: localize('smart.builder.inputName', "Tên input"),
			required: localize('smart.builder.required', "Bắt buộc"), inputDesc: localize('smart.builder.inputDesc', "Mô tả"),
			remove: localize('smart.builder.remove', "Xóa"), promptHint: localize('smart.builder.promptHint', "Việc agent cần làm ở bước này. Dùng {{inputs.x}} và {{steps.<bước>.<output>}}."),
			pickAgent: localize('smart.builder.pickAgent', "Chọn agent"), agentCli: localize('smart.builder.agentCli', "CLI của agent"),
			stepId: localize('smart.builder.stepId', "Id bước"), up: localize('smart.builder.up', "Lên"), down: localize('smart.builder.down', "Xuống"),
			agent: localize('smart.builder.agent', "Agent"), cli: localize('smart.builder.cli', "CLI"),
			outputs: localize('smart.builder.outputs', "Output (phân cách bằng dấu phẩy)"), skills: localize('smart.builder.skills', "Skill"),
			retry: localize('smart.builder.retry', "Thử lại tối đa"), prompt: localize('smart.builder.prompt', "Prompt"),
			valid: localize('smart.builder.valid', "Hợp lệ: lưu được và chạy được."),
			format: localize('smart.builder.format', "Mẫu trả lời"), formatNone: localize('smart.builder.formatNone', "Tự do (không ép mẫu)"),
			formatTip: localize('smart.builder.formatTip', "Agent phải trả lời đúng các mục của mẫu answers/<tên>; sai mẫu thì được yêu cầu viết lại một lần. Quản lý mẫu trong view Template."),
		};
		input.webview.setHtml(`<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>${STYLE}</style></head><body>
<h2>${esc(title)}</h2>
<div class="layout"><div>
	<h3>${localize('smart.builder.flow', "Luồng (kiểu Archify workflow: mỗi làn một agent)")}</h3><div class="flow" id="flow"></div>
	<div class="row">
		<div><label for="id">${localize('smart.builder.id', "Id (tên file playbook)")}</label><input type="text" id="id" placeholder="hotfix"></div>
		<div><label for="desc">${localize('smart.builder.desc', "Mô tả")}</label><input type="text" id="desc"></div>
	</div>
	<label for="ctx">${localize('smart.builder.context', "Ngữ cảnh chung (chèn vào mọi bước)")}</label><textarea id="ctx"></textarea>
	<h3>${localize('smart.builder.inputs', "Input")}</h3><div id="inputs"></div>
	<button class="secondary" id="addInput">${localize('smart.builder.addInput', "+ Thêm input")}</button>
	<h3>${localize('smart.builder.steps', "Các bước")}</h3><div id="steps"></div>
	<button id="addStep">${localize('smart.builder.addStep', "+ Thêm bước")}</button>
	<datalist id="skills">${skills.map(s => `<option value="${esc(s)}">`).join('')}</datalist>
</div><div class="side">
	<h3>${localize('smart.builder.check', "Kiểm tra")}</h3><div id="errors"></div>
	<div class="actions"><button id="save">${localize('smart.builder.save', "Lưu")}</button><button id="saveRun" class="secondary">${localize('smart.builder.saveRun', "Lưu và chạy…")}</button><button id="exportArch" class="secondary" title="${localize('smart.builder.exportTip', "JSON IR Archify workflow; Archify CLI nhận tối đa 6 cột")}">${localize('smart.builder.export', "Xuất .archify.json")}</button></div>
	<div class="status" id="status"></div>
	<h3>${localize('smart.builder.preview', "File playbook")}</h3><pre class="preview" id="preview"></pre>
</div></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const L = ${JSON.stringify(L)};
const DATA = ${JSON.stringify({ model, agents, skills, formats }).replace(/</g, '\\u003c')};
${SCRIPT}
</script></body></html>`);
		const store = this._register(new DisposableStore());
		store.add(input.onWillDispose(() => store.dispose()));
		store.add(input.webview.onMessage(async e => {
			const m = e.message as { type: string; model: ISmartPlaybookModel; run?: boolean };
			try {
				if (m.type === 'validate') {
					const r = await this._model.validatePlaybook(m.model);
					input.webview.postMessage({ type: 'validation', errors: r.errors, text: r.text, svg: renderArchify(playbookToArchify(m.model, flowLabels)) });
				} else if (m.type === 'exportArchify') {
					const doc = playbookToArchify(m.model, flowLabels);
					const rel = `docs/diagrams/${m.model.id || 'workflow'}.workflow.archify.json`;
					const uri = URI.file(`${this._model.root}/${rel}`);
					const wide = (doc.nodes ?? []).some(n => n.col > 5);
					if (!(await this._files.exists(uri))) {
						const { subtitle: _s, ...meta } = doc.meta;
						await this._files.writeFile(uri, VSBuffer.fromString(JSON.stringify({ ...doc, meta: { ...meta, output: rel.replace(/\.json$/, '.html') } }, null, 2) + '\n'));
					}
					input.webview.postMessage({ type: 'status', text: localize('smart.builder.exported', "Đã lưu {0}.{1}", rel, wide ? localize('smart.builder.wide', " Quy trình dài hơn 6 cột: Archify CLI sẽ báo lỗi col > 5, xem trong Smart IDE thì không sao.") : '') });
					await this._commands.executeCommand('smart.openDoc', rel);
				} else if (m.type === 'save') {
					const r = await this._model.savePlaybook(m.model);
					if (!r.ok) {
						input.webview.postMessage({ type: 'validation', errors: r.errors, text: '' });
						return;
					}
					input.webview.postMessage({ type: 'status', text: localize('smart.builder.saved', "Đã lưu {0}", r.path ?? '') });
					if (m.run) {
						await this._commands.executeCommand('smart.runPlaybook', m.model.id);
					}
				}
			} catch (err) {
				input.webview.postMessage({ type: 'status', text: (err as Error).message });
			}
		}));
	}
}
