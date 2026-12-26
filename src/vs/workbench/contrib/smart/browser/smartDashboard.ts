/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Thống kê sử dụng: how much agents use the project's skills and knowledge base, in the spirit
 * of Devin's usage dashboards. Numbers come from `smart stats --json` (local session records,
 * tool calls, `[kb:]` citations and smartd's usage log); nothing leaves the machine.
 * Screens: Tổng quan, Skill, Tri thức, Agent & playbook; filters: time range, agent, CLI, playbook.
 */

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISmartStatsFilter } from '../../../../platform/smart/common/smart.js';
import { ACTIVE_GROUP, IEditorService } from '../../../services/editor/common/editorService.js';
import { IWebviewWorkbenchService } from '../../webviewPanel/browser/webviewWorkbenchService.js';
import { WebviewInput } from '../../webviewPanel/browser/webviewEditorInput.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';

export const ISmartDashboard = createDecorator<ISmartDashboard>('smartDashboard');

export interface ISmartDashboard {
	readonly _serviceBrand: undefined;
	/** Open (or reveal) the usage dashboard, optionally on one tab. */
	open(tab?: 'overview' | 'skills' | 'knowledge' | 'agents'): Promise<void>;
}

/*
 * Chart colours: the validated categorical slots 1-3 of the dataviz reference palette
 * (blue, orange, aqua; light and dark steps), plus a neutral for the session total.
 * Text never takes a series colour.
 */
const STYLE = `
:root { color-scheme: light dark; --s-kb: #2a78d6; --s-skill: #eb6834; --s-cite: #1baf7a; --s-total: #8b8b86; --good: #0ca30c; --warn: #fab219; }
body.vscode-dark, body.vscode-high-contrast { --s-kb: #3987e5; --s-skill: #d95926; --s-cite: #199e70; --s-total: #6f6f6a; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 14px 20px 48px; }
h2 { font-size: 16px; margin: 0; } .sub { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 2px 0 12px; }
h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--vscode-descriptionForeground); margin: 22px 0 8px; font-weight: 600; }
.filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 0 10px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); }
.seg { display: inline-flex; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 4px; overflow: hidden; }
.seg button { border: 0; border-radius: 0; background: transparent; color: var(--vscode-foreground); padding: 3px 10px; }
.seg button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
select { font: inherit; font-size: 12px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius: 3px; padding: 3px 6px; }
button { font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 3px; border: 1px solid var(--vscode-button-border, transparent); cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button:focus-visible, select:focus-visible, .tab:focus-visible, a:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.tabs { display: flex; gap: 2px; margin: 12px 0 4px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); }
.tab { background: transparent; border: 0; border-bottom: 2px solid transparent; border-radius: 0; color: var(--vscode-descriptionForeground); padding: 6px 12px; font-size: 13px; }
.tab.on { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); }
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin-top: 14px; }
.tile { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-radius: 6px; padding: 10px 12px; background: var(--vscode-editorWidget-background, transparent); }
.tile .k { font-size: 12px; color: var(--vscode-descriptionForeground); display: flex; align-items: center; gap: 6px; }
.tile .v { font-size: 26px; font-weight: 600; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
.tile .d { font-size: 11px; color: var(--vscode-descriptionForeground); }
.key { display: inline-block; width: 10px; height: 3px; border-radius: 2px; }
.chart { position: relative; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent)); border-radius: 6px; padding: 10px 12px 6px; background: var(--vscode-editorWidget-background, transparent); }
.chart svg { display: block; width: 100%; height: 220px; overflow: visible; }
.chart .grid { stroke: var(--vscode-widget-border, rgba(128,128,128,.25)); stroke-width: 1; }
.chart .axis { fill: var(--vscode-descriptionForeground); font-size: 10px; }
.legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.tip { position: absolute; pointer-events: none; background: var(--vscode-editorHoverWidget-background); border: 1px solid var(--vscode-editorHoverWidget-border); color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground)); border-radius: 4px; padding: 6px 8px; font-size: 12px; display: none; min-width: 150px; z-index: 2; }
.tip .t { color: var(--vscode-descriptionForeground); margin-bottom: 3px; } .tip .r { display: flex; align-items: center; gap: 6px; } .tip b { font-variant-numeric: tabular-nums; min-width: 22px; text-align: right; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; } @media (max-width: 760px) { .cols { grid-template-columns: 1fr; } }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th { text-align: left; font-weight: 600; color: var(--vscode-descriptionForeground); padding: 4px 8px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); white-space: nowrap; cursor: pointer; user-select: none; }
th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
td { padding: 4px 8px; border-bottom: 1px solid color-mix(in srgb, var(--vscode-widget-border, #888) 40%, transparent); vertical-align: middle; }
tr.unused td { color: var(--vscode-descriptionForeground); }
a { color: var(--vscode-textLink-foreground); text-decoration: none; cursor: pointer; } a:hover { text-decoration: underline; }
.bar { display: flex; align-items: center; gap: 6px; min-width: 120px; }
.bar i { display: block; height: 8px; border-radius: 0 4px 4px 0; min-width: 2px; }
.bar span { font-variant-numeric: tabular-nums; min-width: 24px; text-align: right; }
.meter { display: flex; align-items: center; gap: 6px; min-width: 110px; }
.meter .track { flex: 1; height: 6px; border-radius: 3px; background: color-mix(in srgb, var(--vscode-foreground) 12%, transparent); overflow: hidden; }
.meter .fill { height: 100%; border-radius: 0 3px 3px 0; }
.meter span { font-variant-numeric: tabular-nums; min-width: 34px; text-align: right; }
.pill { font-size: 11px; padding: 0 6px; border-radius: 8px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); color: var(--vscode-descriptionForeground); white-space: nowrap; }
.pill.warn::before { content: "\\26A0  "; color: var(--warn); }
.note { font-size: 12px; color: var(--vscode-descriptionForeground); margin-top: 8px; }
.toolbar { display: flex; gap: 8px; align-items: center; margin: 6px 0; font-size: 12px; color: var(--vscode-descriptionForeground); }
.defs { font-size: 12px; color: var(--vscode-descriptionForeground); line-height: 1.6; } .defs b { color: var(--vscode-foreground); font-weight: 600; }
.empty { color: var(--vscode-descriptionForeground); padding: 16px 0; }
.err { color: var(--vscode-errorForeground); margin-top: 10px; }
`;

const SCRIPT = String.raw`
const $ = s => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v === null || v === undefined || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v; else e.setAttribute(k, v); } for (const c of kids) if (c !== null && c !== undefined) e.append(c); return e; };
const svg = (tag, attrs = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const pct = r => r.of ? Math.round(r.rate * 100) + '%' : '\u2014';
const fmtDate = s => s ? s.slice(0, 10) : '\u2014';
let S = null, tab = INIT.tab || 'overview', F = { days: 30 }, sort = {}, onlyUnused = { skills: false, knowledge: false };

function filters() {
	const f = $('#filters'); f.innerHTML = '';
	const seg = h('div', { class: 'seg', role: 'group', 'aria-label': L.range });
	for (const [d, label] of [[7, L.d7], [30, L.d30], [90, L.d90], [0, L.all]]) seg.append(h('button', { class: F.days === d ? 'on' : '', 'aria-pressed': String(F.days === d), onclick: () => { F.days = d; load(); } }, label));
	f.append(seg);
	const sel = (key, label, values) => {
		const s = h('select', { 'aria-label': label, onchange: e => { F[key] = e.target.value || undefined; load(); } }, h('option', { value: '' }, label + ': ' + L.any));
		for (const v of values) s.append(h('option', { value: v }, label + ': ' + v));
		s.value = F[key] || ''; return s;
	};
	if (S) { f.append(sel('agent', L.agent, S.options.agents), sel('cli', 'CLI', S.options.clis)); if (S.options.playbooks.length) f.append(sel('playbook', L.playbook, S.options.playbooks)); }
	f.append(h('button', { onclick: () => load(), title: L.refresh }, '\u21bb ' + L.refresh));
}

function tabs() {
	const t = $('#tabs'); t.innerHTML = '';
	for (const [id, label] of [['overview', L.tOverview], ['skills', L.tSkills], ['knowledge', L.tKnowledge], ['agents', L.tAgents]]) {
		t.append(h('button', { class: 'tab' + (tab === id ? ' on' : ''), role: 'tab', 'aria-selected': String(tab === id), onclick: () => { tab = id; render(); vscode.setState({ tab }); } }, label));
	}
}

function tile(k, v, d, color) {
	return h('div', { class: 'tile' }, h('div', { class: 'k' }, color ? h('span', { class: 'key', style: 'background:' + color }) : null, k), h('div', { class: 'v' }, v), h('div', { class: 'd' }, d));
}

function meter(r, color) {
	return h('div', { class: 'meter', title: r.n + '/' + r.of }, h('div', { class: 'track' }, h('div', { class: 'fill', style: 'width:' + Math.round(r.rate * 100) + '%;background:' + color })), h('span', {}, pct(r)));
}

function bar(n, max, color) {
	return h('div', { class: 'bar' }, h('span', {}, String(n)), h('i', { style: 'width:' + (max && n ? Math.max(2, Math.round(n / max * 100)) : 0) + 'px;background:' + color }));
}

function lineChart(days) {
	const series = [['sessions', L.sTotal, 'var(--s-total)', '4 3'], ['knowledge', L.sKb, 'var(--s-kb)', ''], ['skill', L.sSkill, 'var(--s-skill)', ''], ['cited', L.sCite, 'var(--s-cite)', '']];
	const box = h('div', { class: 'chart' });
	const legend = h('div', { class: 'legend' });
	for (const [, label, color, dash] of series) legend.append(h('span', {}, h('span', { class: 'key', style: 'background:' + color + (dash ? ';opacity:.8' : '') }), label));
	box.append(legend);
	if (!days.length) { box.append(h('div', { class: 'empty' }, L.noData)); return box; }
	const W = 800, H = 220, pl = 30, pr = 12, pt = 10, pb = 22;
	const max = Math.max(1, ...days.map(d => d.sessions));
	const step = max <= 4 ? 1 : Math.ceil(max / 4);
	const top = Math.ceil(max / step) * step;
	const x = i => pl + (days.length === 1 ? (W - pl - pr) / 2 : i * (W - pl - pr) / (days.length - 1));
	const y = v => pt + (H - pt - pb) * (1 - v / top);
	const s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', role: 'img', 'aria-label': L.chartLabel });
	for (let v = 0; v <= top; v += step) {
		s.append(svg('line', { class: 'grid', x1: pl, x2: W - pr, y1: y(v), y2: y(v) }));
		const t = svg('text', { class: 'axis', x: pl - 6, y: y(v) + 3, 'text-anchor': 'end' }); t.textContent = String(v); s.append(t);
	}
	const every = Math.max(1, Math.ceil(days.length / 8));
	days.forEach((d, i) => { if ((i % every === 0 && days.length - 1 - i >= every / 2) || i === days.length - 1) { const t = svg('text', { class: 'axis', x: x(i), y: H - 6, 'text-anchor': 'middle' }); t.textContent = d.date.slice(5); s.append(t); } });
	for (const [key, , color, dash] of series) {
		s.append(svg('polyline', { points: days.map((d, i) => x(i) + ',' + y(d[key])).join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-dasharray': dash, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }));
	}
	const hair = svg('line', { x1: 0, x2: 0, y1: pt, y2: H - pb, stroke: 'var(--vscode-descriptionForeground)', 'stroke-width': 1, visibility: 'hidden', 'vector-effect': 'non-scaling-stroke' });
	s.append(hair);
	const tip = h('div', { class: 'tip' });
	const show = i => {
		const d = days[i];
		hair.setAttribute('x1', x(i)); hair.setAttribute('x2', x(i)); hair.setAttribute('visibility', 'visible');
		tip.innerHTML = ''; tip.append(h('div', { class: 't' }, d.date));
		for (const [key, label, color] of series) tip.append(h('div', { class: 'r' }, h('span', { class: 'key', style: 'background:' + color }), h('b', {}, String(d[key])), label));
		tip.style.display = 'block';
		const rect = s.getBoundingClientRect(); const px = x(i) / W * rect.width;
		tip.style.left = Math.min(Math.max(px + 14, 0), rect.width - 170) + 'px'; tip.style.top = '36px';
	};
	s.addEventListener('pointermove', e => { const r = s.getBoundingClientRect(); const fx = (e.clientX - r.left) / r.width * W; let best = 0, bd = Infinity; days.forEach((_, i) => { const dd = Math.abs(x(i) - fx); if (dd < bd) { bd = dd; best = i; } }); show(best); });
	s.addEventListener('pointerleave', () => { tip.style.display = 'none'; hair.setAttribute('visibility', 'hidden'); });
	s.setAttribute('tabindex', '0');
	let kf = days.length - 1;
	s.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') kf = Math.max(0, kf - 1); else if (e.key === 'ArrowRight') kf = Math.min(days.length - 1, kf + 1); else return; e.preventDefault(); show(kf); });
	s.addEventListener('blur', () => { tip.style.display = 'none'; hair.setAttribute('visibility', 'hidden'); });
	box.append(s, tip);
	return box;
}

function table(key, cols, rows, opts = {}) {
	const st = sort[key] || opts.sort || { col: cols.find(c => c.sort)?.id, dir: -1 };
	const col = cols.find(c => c.id === st.col);
	const sorted = col && col.sort ? rows.slice().sort((a, b) => { const va = col.sort(a), vb = col.sort(b); return (va > vb ? 1 : va < vb ? -1 : 0) * st.dir; }) : rows;
	const head = h('tr', {}, ...cols.map(c => h('th', { class: c.num ? 'num' : '', scope: 'col', 'aria-sort': st.col === c.id ? (st.dir > 0 ? 'ascending' : 'descending') : null, title: c.tip || null, onclick: () => { if (!c.sort) return; sort[key] = { col: c.id, dir: st.col === c.id ? -st.dir : -1 }; render(); } }, c.label + (st.col === c.id ? (st.dir > 0 ? ' \u25b2' : ' \u25bc') : ''))));
	const body = sorted.map(r => h('tr', { class: opts.muted && opts.muted(r) ? 'unused' : '' }, ...cols.map(c => h('td', { class: c.num ? 'num' : '' }, c.cell(r)))));
	return h('table', {}, h('thead', {}, head), h('tbody', {}, ...body));
}

const open = (path) => path ? h('a', { onclick: () => vscode.postMessage({ type: 'open', path }), title: path }) : h('span');
function nameCell(r, label) { const a = open(r.path); a.textContent = label; return h('span', {}, a, r.known ? null : h('span', { class: 'pill', style: 'margin-left:6px' }, L.deleted)); }

function overview() {
	const o = S.overview; const out = [];
	out.push(h('div', { class: 'tiles' },
		tile(L.kSessions, String(o.sessions), '$' + o.costUsd.toFixed(4) + ' · ' + L.cost),
		tile(L.kKb, pct(o.knowledge), o.knowledge.n + '/' + o.knowledge.of + ' ' + L.sessionsWord, 'var(--s-kb)'),
		tile(L.kCite, pct(o.citation), o.citation.n + '/' + o.citation.of + ' ' + L.ofKbSessions, 'var(--s-cite)'),
		tile(L.kSkill, pct(o.skill), o.skill.n + '/' + o.skill.of + ' ' + L.sessionsWord, 'var(--s-skill)'),
		tile(L.kCoverage, o.knowledgeUsed.n + '/' + o.knowledgeUsed.of + ' · ' + o.skillsUsed.n + '/' + o.skillsUsed.of, L.coverageDesc),
		tile(L.kFormat, pct(o.format), o.format.of ? o.format.n + '/' + o.format.of + ' ' + L.answersWord : L.noFormat)));
	out.push(h('h3', {}, L.daily), lineChart(S.daily));
	if (!o.usageLog) out.push(h('div', { class: 'note' }, L.noLog));
	const topK = S.knowledge.filter(k => k.sessions).slice(0, 6), topS = S.skills.filter(k => k.sessions).slice(0, 6);
	const maxK = Math.max(0, ...topK.map(k => k.sessions)), maxS = Math.max(0, ...topS.map(k => k.sessions));
	const list = (rows, max, color, label) => rows.length ? table('top-' + label, [
		{ id: 'n', label: label, cell: r => nameCell(r, r.title || r.id) },
		{ id: 's', label: L.cSessions, num: true, cell: r => bar(r.sessions, max, color) },
	], rows) : h('div', { class: 'empty' }, L.noneUsed);
	out.push(h('div', { class: 'cols' },
		h('div', {}, h('h3', {}, L.topKb), list(topK, maxK, 'var(--s-kb)', L.cKnowledge), unusedNote(S.knowledge, 'knowledge')),
		h('div', {}, h('h3', {}, L.topSkills), list(topS, maxS, 'var(--s-skill)', L.cSkill), unusedNote(S.skills, 'skills'))));
	return out;
}

function unusedNote(rows, t) {
	const n = rows.filter(r => r.known && !r.sessions).length;
	if (!n) return null;
	const a = h('a', { onclick: () => { tab = t; onlyUnused[t] = true; render(); } }, L.unusedLink.replace('{0}', n));
	return h('div', { class: 'note' }, a);
}

function toggleUnused(t) {
	const id = 'u-' + t;
	const c = h('input', { type: 'checkbox', id, onchange: e => { onlyUnused[t] = e.target.checked; render(); } }); c.checked = onlyUnused[t];
	return h('div', { class: 'toolbar' }, c, h('label', { for: id }, L.onlyUnused));
}

function skills() {
	const rows = S.skills.filter(r => !onlyUnused.skills || (r.known && !r.sessions));
	const max = Math.max(0, ...S.skills.map(r => r.sessions));
	return [toggleUnused('skills'), rows.length ? table('skills', [
		{ id: 'id', label: L.cSkill, sort: r => r.id, cell: r => h('span', {}, nameCell(r, r.id), r.description ? h('div', { class: 'note', style: 'margin:0' }, r.description) : null) },
		{ id: 'sessions', label: L.cSessions, num: true, sort: r => r.sessions, cell: r => bar(r.sessions, max, 'var(--s-skill)'), tip: L.tipSkillSessions },
		{ id: 'loads', label: L.cLoads, num: true, sort: r => r.loads, cell: r => String(r.loads), tip: L.tipLoads },
		{ id: 'declared', label: L.cDeclared, num: true, sort: r => r.declared, cell: r => String(r.declared), tip: L.tipDeclared },
		{ id: 'agents', label: L.cAgents, cell: r => r.agents.join(', ') || '\u2014' },
		{ id: 'last', label: L.cLast, sort: r => r.lastUsed || '', cell: r => r.sessions ? fmtDate(r.lastUsed) : h('span', { class: 'pill' }, L.unused) },
	], rows, { sort: { col: 'sessions', dir: -1 }, muted: r => !r.sessions }) : h('div', { class: 'empty' }, L.noRows)];
}

function knowledge() {
	const rows = S.knowledge.filter(r => !onlyUnused.knowledge || (r.known && !r.sessions));
	const max = Math.max(0, ...S.knowledge.map(r => r.sessions));
	return [toggleUnused('knowledge'), rows.length ? table('knowledge', [
		{ id: 'id', label: L.cKnowledge, sort: r => r.id, cell: r => h('span', {}, nameCell(r, r.title || r.id), h('div', { class: 'note', style: 'margin:0' }, 'kb:' + r.id)) },
		{ id: 'status', label: L.cStatus, sort: r => r.status || '', cell: r => r.status ? h('span', { class: 'pill' + (r.status === 'deprecated' && r.sessions ? ' warn' : ''), title: r.status === 'deprecated' && r.sessions ? L.deprecatedUsed : null }, r.status) : '\u2014' },
		{ id: 'sessions', label: L.cSessions, num: true, sort: r => r.sessions, cell: r => bar(r.sessions, max, 'var(--s-kb)'), tip: L.tipKbSessions },
		{ id: 'retrieved', label: L.cRetrieved, num: true, sort: r => r.retrieved, cell: r => String(r.retrieved), tip: L.tipRetrieved },
		{ id: 'injected', label: L.cInjected, num: true, sort: r => r.injected, cell: r => String(r.injected), tip: L.tipInjected },
		{ id: 'read', label: L.cRead, num: true, sort: r => r.read, cell: r => String(r.read) },
		{ id: 'cited', label: L.cCited, num: true, sort: r => r.cited, cell: r => String(r.cited), tip: L.tipCited },
		{ id: 'last', label: L.cLast, sort: r => r.lastUsed || '', cell: r => r.sessions ? fmtDate(r.lastUsed) : h('span', { class: 'pill' }, L.unused) },
	], rows, { sort: { col: 'sessions', dir: -1 }, muted: r => !r.sessions }) : h('div', { class: 'empty' }, L.noRows)];
}

function groups(key, rows, label) {
	return rows.length ? table(key, [
		{ id: 'key', label, sort: r => r.key, cell: r => h('span', {}, r.key, r.cli ? h('div', { class: 'note', style: 'margin:0' }, r.cli) : null) },
		{ id: 'sessions', label: L.cSessions, num: true, sort: r => r.sessions, cell: r => String(r.sessions) },
		{ id: 'kb', label: L.kKb, sort: r => r.knowledge.rate, cell: r => meter(r.knowledge, 'var(--s-kb)') },
		{ id: 'cite', label: L.kCite, sort: r => r.citation.rate, cell: r => meter(r.citation, 'var(--s-cite)') },
		{ id: 'skill', label: L.kSkill, sort: r => r.skill.rate, cell: r => meter(r.skill, 'var(--s-skill)') },
		{ id: 'format', label: L.kFormat, sort: r => r.format.rate, cell: r => r.format.of ? r.format.n + '/' + r.format.of : '\u2014' },
		{ id: 'cost', label: L.cost, num: true, sort: r => r.costUsd, cell: r => '$' + r.costUsd.toFixed(4) },
	], rows, { sort: { col: 'sessions', dir: -1 } }) : h('div', { class: 'empty' }, L.noRows);
}

function agents() {
	return [h('h3', {}, L.byAgent), groups('agents', S.agents, L.agent), h('h3', {}, L.byPlaybook), groups('playbooks', S.playbooks, L.playbook)];
}

function render() {
	filters(); tabs();
	const m = $('#main'); m.innerHTML = '';
	if (!S) { m.append(h('div', { class: 'empty' }, L.loading)); return; }
	$('#sub').textContent = (S.range.days ? L.rangeDays.replace('{0}', S.range.days) : L.rangeAll) + ' · ' + L.local;
	const parts = tab === 'skills' ? skills() : tab === 'knowledge' ? knowledge() : tab === 'agents' ? agents() : overview();
	for (const p of parts) if (p) m.append(p);
	m.append(h('h3', {}, L.defsTitle));
	const defs = h('div', { class: 'defs' }); defs.innerHTML = L.defs; m.append(defs);
}

function load() { $('#err').textContent = ''; vscode.postMessage({ type: 'load', filter: F }); }
window.addEventListener('message', e => {
	const m = e.data;
	if (m.type === 'stats') { S = m.stats; render(); }
	if (m.type === 'error') { $('#err').textContent = m.text; }
	if (m.type === 'tab') { tab = m.tab; render(); }
});
render(); load();
`;

export class SmartDashboard extends Disposable implements ISmartDashboard {
	declare readonly _serviceBrand: undefined;
	private _input: WebviewInput | undefined;

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@IWebviewWorkbenchService private readonly _webviews: IWebviewWorkbenchService,
		@IEditorService private readonly _editors: IEditorService,
	) {
		super();
	}

	async open(tab?: 'overview' | 'skills' | 'knowledge' | 'agents'): Promise<void> {
		if (this._input && !this._input.isDisposed()) {
			this._webviews.revealWebview(this._input, this._input.group ?? ACTIVE_GROUP, false);
			if (tab) {
				this._input.webview.postMessage({ type: 'tab', tab });
			}
			return;
		}
		const title = localize('smart.dashboard.title', "Thống kê sử dụng");
		const input = this._input = this._webviews.openWebview(
			{ title, options: { retainContextWhenHidden: true }, contentOptions: { allowScripts: true, localResourceRoots: [] }, extension: undefined },
			'smart.dashboard', title, undefined, { preserveFocus: false },
		);
		const nonce = generateUuid();
		const L = {
			range: localize('smart.dash.range', "Khoảng thời gian"), d7: localize('smart.dash.d7', "7 ngày"), d30: localize('smart.dash.d30', "30 ngày"), d90: localize('smart.dash.d90', "90 ngày"), all: localize('smart.dash.all', "Tất cả"),
			agent: localize('smart.dash.agent', "Agent"), playbook: localize('smart.dash.playbook', "Playbook"), any: localize('smart.dash.any', "tất cả"), refresh: localize('smart.dash.refresh', "Làm mới"),
			tOverview: localize('smart.dash.tOverview', "Tổng quan"), tSkills: localize('smart.dash.tSkills', "Skill"), tKnowledge: localize('smart.dash.tKnowledge', "Tri thức"), tAgents: localize('smart.dash.tAgents', "Agent & playbook"),
			kSessions: localize('smart.dash.kSessions', "Session"), kKb: localize('smart.dash.kKb', "Dùng tri thức"), kCite: localize('smart.dash.kCite', "Trích dẫn [kb:]"), kSkill: localize('smart.dash.kSkill', "Dùng skill"),
			kCoverage: localize('smart.dash.kCoverage', "Độ phủ (tri thức · skill)"), coverageDesc: localize('smart.dash.coverageDesc', "mục đã được dùng / tổng số mục"),
			kFormat: localize('smart.dash.kFormat', "Trả lời đúng mẫu"), noFormat: localize('smart.dash.noFormat', "chưa có câu trả lời theo mẫu"),
			cost: localize('smart.dash.cost', "chi phí"), sessionsWord: localize('smart.dash.sessionsWord', "session"), ofKbSessions: localize('smart.dash.ofKbSessions', "session có dùng tri thức"), answersWord: localize('smart.dash.answersWord', "câu trả lời"),
			daily: localize('smart.dash.daily', "Theo ngày (số session)"), chartLabel: localize('smart.dash.chartLabel', "Số session mỗi ngày: tổng, dùng tri thức, dùng skill, có trích dẫn"),
			sTotal: localize('smart.dash.sTotal', "Tổng session"), sKb: localize('smart.dash.sKb', "Dùng tri thức"), sSkill: localize('smart.dash.sSkill', "Dùng skill"), sCite: localize('smart.dash.sCite', "Có trích dẫn"),
			noData: localize('smart.dash.noData', "Chưa có session nào trong khoảng này."), noneUsed: localize('smart.dash.noneUsed', "Chưa có mục nào được dùng."), noRows: localize('smart.dash.noRows', "Không có dòng nào."),
			topKb: localize('smart.dash.topKb', "Tri thức dùng nhiều nhất"), topSkills: localize('smart.dash.topSkills', "Skill dùng nhiều nhất"),
			unusedLink: localize('smart.dash.unusedLink', "{0} mục chưa được dùng trong khoảng này →"), onlyUnused: localize('smart.dash.onlyUnused', "Chỉ hiện mục chưa được dùng"),
			cSkill: localize('smart.dash.cSkill', "Skill"), cKnowledge: localize('smart.dash.cKnowledge', "Tri thức"), cSessions: localize('smart.dash.cSessions', "Session"), cLoads: localize('smart.dash.cLoads', "Lần nạp"),
			cDeclared: localize('smart.dash.cDeclared', "Khai báo trong playbook"), cAgents: localize('smart.dash.cAgents', "Agent"), cLast: localize('smart.dash.cLast', "Dùng lần cuối"), cStatus: localize('smart.dash.cStatus', "Trạng thái"),
			cRetrieved: localize('smart.dash.cRetrieved', "Tìm ra"), cInjected: localize('smart.dash.cInjected', "Tự chèn"), cRead: localize('smart.dash.cRead', "Đọc"), cCited: localize('smart.dash.cCited', "Trích dẫn"),
			unused: localize('smart.dash.unused', "chưa dùng"), deleted: localize('smart.dash.deleted', "đã xóa"), deprecatedUsed: localize('smart.dash.deprecatedUsed', "Mục deprecated vẫn đang được dùng"),
			tipSkillSessions: localize('smart.dash.tipSkillSessions', "Session đã nạp skill (load_skill, read_skill_file) hoặc chạy bước playbook khai báo skill này"),
			tipLoads: localize('smart.dash.tipLoads', "Số lời gọi load_skill + read_skill_file"), tipDeclared: localize('smart.dash.tipDeclared', "Số session chạy bước playbook có skills: chứa skill này"),
			tipKbSessions: localize('smart.dash.tipKbSessions', "Session đã tìm ra, được chèn, đọc hoặc trích dẫn mục này"),
			tipRetrieved: localize('smart.dash.tipRetrieved', "Số lần search_knowledge trả về mục này"), tipInjected: localize('smart.dash.tipInjected', "Số lần được tự chèn vào prompt (auto-inject)"), tipCited: localize('smart.dash.tipCited', "Số session có [kb:…] trỏ tới mục này trong câu trả lời"),
			byAgent: localize('smart.dash.byAgent', "Theo agent"), byPlaybook: localize('smart.dash.byPlaybook', "Theo playbook"),
			loading: localize('smart.dash.loading', "Đang tính…"), rangeDays: localize('smart.dash.rangeDays', "{0} ngày gần nhất"), rangeAll: localize('smart.dash.rangeAll', "Toàn bộ lịch sử"),
			local: localize('smart.dash.local', "dữ liệu cục bộ của workspace, không gửi ra ngoài"),
			noLog: localize('smart.dash.noLog', "Chưa có nhật ký dùng (.smart/.runs/usage.jsonl): số lần tìm ra và tự chèn tri thức chỉ được tính từ các session chạy sau khi cập nhật smartd."),
			defsTitle: localize('smart.dash.defsTitle', "Cách tính"),
			defs: localize('smart.dash.defs', "<b>Dùng tri thức</b>: session đã gọi search_knowledge / read_knowledge, được tự chèn tri thức vào prompt, hoặc trích dẫn [kb:…]. <b>Trích dẫn</b>: session có [kb:…] trong câu trả lời, chia cho số session dùng tri thức. <b>Dùng skill</b>: session đã gọi load_skill / read_skill_file, hoặc chạy bước playbook có skills:. <b>Độ phủ</b>: số mục tri thức / skill được dùng ít nhất một lần trong khoảng đã chọn. <b>Đúng mẫu</b>: câu trả lời (thread, bước playbook) có đủ các mục bắt buộc của mẫu answers/… và không quá dài."),
		};
		const saved = tab ?? 'overview';
		input.webview.setHtml(`<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline';">
<style>${STYLE}</style></head><body>
<h2>${title}</h2><div class="sub" id="sub"></div>
<div class="filters" id="filters"></div>
<div class="tabs" id="tabs" role="tablist"></div>
<div id="err" class="err" role="alert"></div>
<div id="main"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const L = ${JSON.stringify(L).replace(/</g, '\\u003c')};
const INIT = { tab: (vscode.getState() || {}).tab || ${JSON.stringify(saved)} };
${SCRIPT}
</script></body></html>`);
		const paths = new Set<string>();
		const store = this._register(new DisposableStore());
		store.add(input.onWillDispose(() => { store.dispose(); this._input = undefined; }));
		store.add(input.webview.onMessage(async e => {
			const m = e.message as { type: string; filter?: ISmartStatsFilter; path?: string };
			try {
				if (m.type === 'load') {
					const stats = await this._model.stats(m.filter ?? {});
					// Only files listed in the stats can be opened from the page.
					paths.clear();
					for (const r of [...stats.skills, ...stats.knowledge]) {
						if (r.path) {
							paths.add(r.path);
						}
					}
					input.webview.postMessage({ type: 'stats', stats });
				} else if (m.type === 'open' && m.path && paths.has(m.path)) {
					await this._editors.openEditor({ resource: URI.file(m.path), options: { pinned: true } });
				}
			} catch (err) {
				input.webview.postMessage({ type: 'error', text: (err as Error).message });
			}
		}));
	}
}
