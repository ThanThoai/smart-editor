/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Archify-style diagrams (github.com/tt-a1i/archify, Apache-2.0): Archify describes a diagram as
 * a JSON IR (`schema_version`, `diagram_type`, `meta`, then participants/messages for
 * `sequence` or lanes/nodes/edges for `workflow`). This module renders the `sequence` and
 * `workflow` subset of that IR to inline SVG for the Docs area and the workflow builder:
 * - no external renderer: the SVG takes every color from the workbench theme (light, dark,
 *   high contrast), and node/message elements carry `data-*` attributes so they are clickable;
 * - converters build the IR from a Mermaid/PlantUML sequence diagram and from a playbook, so
 *   the same file can also be finalized by the Archify CLI (`archify finalize <type> <json>`).
 */

import { ISmartPlaybookModel, ISmartSequenceMessage } from '../../../../platform/smart/common/smart.js';

export type ArchifyType = 'frontend' | 'backend' | 'database' | 'cloud' | 'security' | 'messagebus' | 'external';
export type ArchifyVariant = 'default' | 'emphasis' | 'security' | 'dashed' | 'return';

export interface IArchifyParticipant { id: string; type: ArchifyType; label: string; sublabel?: string }
export interface IArchifyMessage { id?: string; from: string; to: string; y: number; label: string; variant?: ArchifyVariant; note?: string }
export interface IArchifySegment { from: number; to: number; label: string }
export interface IArchifyLane { id: string; label: string; variant?: 'normal' | 'exception' }
export interface IArchifyNode { id: string; lane: string; col: number; type: ArchifyType; label: string; sublabel?: string; tag?: string; emphasis?: boolean }
export interface IArchifyEdge { id?: string; from: string; to: string; label?: string; variant?: Exclude<ArchifyVariant, 'return'>; role?: 'main' | 'branch' | 'async' | 'return' | 'error' }
export interface IArchifyPhase { id?: string; label: string; fromCol: number; toCol: number }

export interface IArchifyDoc {
	schema_version: number;
	diagram_type: string;
	meta: { title: string; subtitle?: string; output?: string;[k: string]: unknown };
	participants?: IArchifyParticipant[];
	messages?: IArchifyMessage[];
	segments?: IArchifySegment[];
	lanes?: IArchifyLane[];
	nodes?: IArchifyNode[];
	edges?: IArchifyEdge[];
	phases?: IArchifyPhase[];
	mainPath?: string[];
}

const TYPES: ArchifyType[] = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'external'];
const VARIANTS: ArchifyVariant[] = ['default', 'emphasis', 'security', 'dashed', 'return'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/** Structural checks of the subset Smart IDE renders (the Archify CLI validates the full schema). */
export function validateArchify(raw: unknown): { errors: string[]; warnings: string[] } {
	const errors: string[] = [];
	const warnings: string[] = [];
	const d = raw as Partial<IArchifyDoc>;
	if (!d || typeof d !== 'object') {
		return { errors: ['Không phải object JSON.'], warnings };
	}
	if (typeof d.schema_version !== 'number') { errors.push('Thiếu schema_version.'); }
	if (!d.meta || typeof d.meta.title !== 'string' || !d.meta.title) { errors.push('Thiếu meta.title.'); }
	if (d.meta && !d.meta.output) { warnings.push('Thiếu meta.output (Archify CLI cần đường dẫn .html).'); }
	const typeOk = (t: unknown, where: string) => { if (!TYPES.includes(t as ArchifyType)) { errors.push(`${where}: type "${String(t)}" không hợp lệ (${TYPES.join(', ')}).`); } };
	if (d.diagram_type === 'sequence') {
		const ids = new Set<string>();
		for (const p of d.participants ?? []) {
			if (!p.id || !p.label) { errors.push('participant thiếu id hoặc label.'); }
			if (ids.has(p.id)) { errors.push(`participant trùng id "${p.id}".`); }
			ids.add(p.id);
			typeOk(p.type, `participant "${p.id}"`);
		}
		if (!d.participants?.length) { errors.push('Cần ít nhất một participant.'); }
		if (!d.messages?.length) { errors.push('Cần ít nhất một message.'); }
		for (const [i, m] of (d.messages ?? []).entries()) {
			const at = `message ${m.id ?? i + 1}`;
			if (!ids.has(m.from) || !ids.has(m.to)) { errors.push(`${at}: from/to không phải participant.`); }
			if (typeof m.y !== 'number' || m.y < 160) { errors.push(`${at}: y phải là số ≥ 160.`); }
			if (!m.label) { errors.push(`${at}: thiếu label.`); }
			if (m.variant && !VARIANTS.includes(m.variant)) { errors.push(`${at}: variant "${m.variant}" không hợp lệ.`); }
		}
		if (d.schema_version !== 1) { warnings.push('Archify sequence dùng schema_version 1.'); }
	} else if (d.diagram_type === 'workflow') {
		const lanes = new Set((d.lanes ?? []).map(l => l.id));
		if (!lanes.size) { errors.push('Cần ít nhất một lane.'); }
		const nodes = new Set<string>();
		for (const n of d.nodes ?? []) {
			if (!n.id || !n.label) { errors.push('node thiếu id hoặc label.'); }
			if (nodes.has(n.id)) { errors.push(`node trùng id "${n.id}".`); }
			nodes.add(n.id);
			if (!lanes.has(n.lane)) { errors.push(`node "${n.id}": lane "${n.lane}" không tồn tại.`); }
			if (!Number.isInteger(n.col) || n.col < 0) { errors.push(`node "${n.id}": col phải là số nguyên ≥ 0.`); } else if (n.col > 5) { warnings.push(`node "${n.id}": col ${n.col} > 5, Archify CLI chỉ nhận 0–5.`); }
			typeOk(n.type, `node "${n.id}"`);
		}
		for (const e of d.edges ?? []) {
			if (!nodes.has(e.from) || !nodes.has(e.to)) { errors.push(`edge ${e.id ?? `${e.from}→${e.to}`}: from/to không phải node.`); }
		}
	} else {
		errors.push(`diagram_type "${String(d.diagram_type)}": Smart IDE hiển thị sequence và workflow; loại khác hãy xuất bằng Archify CLI.`);
	}
	return { errors, warnings };
}

const STYLE = `
.ax text { font-family: var(--vscode-font-family); fill: var(--vscode-foreground); }
.ax .sub { fill: var(--vscode-descriptionForeground); font-size: 11px; }
.ax .title { font-size: 15px; font-weight: 600; }
.ax .lane-bg { fill: var(--vscode-editorWidget-background, transparent); stroke: var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
.ax .lane-bg.exception { fill: color-mix(in srgb, var(--ax-security) 7%, var(--vscode-editor-background)); }
.ax .lane-label { font-size: 11px; font-weight: 600; letter-spacing: .04em; fill: var(--vscode-descriptionForeground); text-transform: uppercase; }
.ax .phase { fill: color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent); }
.ax .phase-label, .ax .seg-label { font-size: 11px; fill: var(--vscode-descriptionForeground); }
.ax .seg { fill: color-mix(in srgb, var(--vscode-foreground) 4%, transparent); }
.ax .life { stroke: var(--vscode-descriptionForeground); stroke-dasharray: 4 4; opacity: .6; }
.ax .box { stroke-width: 1.5; }
.ax .tag { font-size: 10px; }
.ax .tag-bg { opacity: .9; }
.ax .edge { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1.4; }
.ax .edge.emphasis, .ax .edge.main { stroke: var(--vscode-textLink-foreground); stroke-width: 2.2; }
.ax .edge.security { stroke: var(--ax-security); }
.ax .edge.dashed, .ax .edge.return { stroke-dasharray: 6 4; }
.ax .edge.return { opacity: .75; }
.ax .elabel { font-size: 11px; }
.ax .elabel-bg { fill: var(--vscode-editor-background); opacity: .85; }
.ax .hit { stroke: transparent; stroke-width: 14; fill: none; }
.ax [data-index], .ax [data-id] { cursor: pointer; }
.ax .smart-selected .box, .ax .smart-selected .edge { stroke: var(--vscode-charts-orange) !important; stroke-width: 2.6; }
.ax .smart-selected text.elabel { fill: var(--vscode-charts-orange); font-weight: 700; }
.ax { --ax-frontend: #3b82f6; --ax-backend: #10b981; --ax-database: #f59e0b; --ax-cloud: #8b5cf6; --ax-security: #ef4444; --ax-messagebus: #06b6d4; --ax-external: #94a3b8; }
`;

function fillOf(t: ArchifyType): string {
	return `color-mix(in srgb, var(--ax-${t}) 16%, var(--vscode-editor-background))`;
}

function markers(): string {
	const m = (id: string, color: string) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:${color}"/></marker>`;
	return `<defs>${m('ax-arrow', 'var(--vscode-descriptionForeground)')}${m('ax-arrow-em', 'var(--vscode-textLink-foreground)')}${m('ax-arrow-sec', 'var(--ax-security)')}</defs>`;
}

function arrowFor(cls: string): string {
	return cls.includes('security') ? 'ax-arrow-sec' : cls.includes('emphasis') || cls.includes('main') ? 'ax-arrow-em' : 'ax-arrow';
}

function box(x: number, y: number, w: number, h: number, t: ArchifyType, label: string, sublabel?: string, tag?: string): string {
	let out = `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}" rx="9" style="fill:${fillOf(t)};stroke:var(--ax-${t})"/>`;
	out += `<rect x="${x}" y="${y + 9}" width="3" height="${h - 18}" rx="1.5" style="fill:var(--ax-${t})"/>`;
	const cy = sublabel ? y + h / 2 - 3 : y + h / 2 + 4;
	out += `<text x="${x + w / 2}" y="${cy}" text-anchor="middle" font-size="13" font-weight="600">${esc(clip(label, 22))}</text>`;
	if (sublabel) {
		out += `<text class="sub" x="${x + w / 2}" y="${cy + 15}" text-anchor="middle">${esc(clip(sublabel, 26))}</text>`;
	}
	if (tag) {
		const tw = Math.min(w - 16, 8 + tag.length * 6);
		out += `<rect class="tag-bg" x="${x + w - tw - 6}" y="${y - 9}" width="${tw}" height="17" rx="8.5" style="fill:var(--ax-${t})"/>`;
		out += `<text class="tag" x="${x + w - tw / 2 - 6}" y="${y + 3}" text-anchor="middle" style="fill:var(--vscode-editor-background)">${esc(clip(tag, 24))}</text>`;
	}
	return out;
}

function edgeLabel(x: number, y: number, text: string): string {
	const w = Math.min(220, 10 + text.length * 6.2);
	return `<rect class="elabel-bg" x="${x - w / 2}" y="${y - 12}" width="${w}" height="16" rx="3"/><text class="elabel" x="${x}" y="${y}" text-anchor="middle">${esc(clip(text, 36))}</text>`;
}

function renderSequence(d: IArchifyDoc): string {
	const ps = d.participants ?? [];
	const ms = d.messages ?? [];
	const colW = Math.max(150, Math.min(220, 900 / Math.max(1, ps.length)));
	// Segment labels sit in a left gutter so they never cover message labels.
	const left = d.segments?.length ? 150 : 24;
	const top = d.meta.subtitle ? 54 : 40;
	const boxH = 56;
	const xOf = new Map(ps.map((p, i) => [p.id, left + colW / 2 + i * colW] as const));
	const minY = Math.min(160, ...ms.map(m => m.y));
	const yOf = (y: number) => top + boxH + 34 + (y - minY);
	const maxY = Math.max(yOf(minY), ...ms.map(m => yOf(m.y)));
	const width = left + 24 + colW * ps.length;
	const height = maxY + 50;
	let svg = `<svg class="ax" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><style>${STYLE}</style>${markers()}`;
	svg += `<text class="title" x="${left}" y="22">${esc(d.meta.title)}</text>`;
	if (d.meta.subtitle) {
		svg += `<text class="sub" x="${left}" y="40">${esc(d.meta.subtitle)}</text>`;
	}
	for (const s of d.segments ?? []) {
		const y1 = yOf(s.from) - 18;
		const y2 = yOf(s.to) + 12;
		svg += `<rect class="seg" x="4" y="${y1}" width="${width - 8}" height="${Math.max(10, y2 - y1)}" rx="6"/><text class="seg-label" x="12" y="${y1 + 15}">${esc(clip(s.label, 24))}</text>`;
	}
	for (const p of ps) {
		const x = xOf.get(p.id)!;
		svg += `<line class="life" x1="${x}" y1="${top + boxH}" x2="${x}" y2="${height - 16}"/>`;
		svg += `<g data-id="${esc(p.id)}">${box(x - colW / 2 + 12, top, colW - 24, boxH, TYPES.includes(p.type) ? p.type : 'backend', p.label, p.sublabel)}</g>`;
	}
	ms.forEach((m, i) => {
		const x1 = xOf.get(m.from);
		const x2 = xOf.get(m.to);
		if (x1 === undefined || x2 === undefined) {
			return;
		}
		const y = yOf(m.y);
		const cls = `edge ${m.variant ?? 'default'}`;
		let path: string;
		let lx: number;
		if (x1 === x2) {
			path = `M${x1},${y - 8} h36 v16 h-34`;
			lx = x1 + 44 + Math.min(110, m.label.length * 3.1);
		} else {
			const dir = x2 > x1 ? 1 : -1;
			path = `M${x1 + dir * 4},${y} L${x2 - dir * 6},${y}`;
			lx = (x1 + x2) / 2;
		}
		svg += `<g data-index="${i}"><path class="hit" d="${path}"/><path class="${cls}" d="${path}" marker-end="url(#${arrowFor(cls)})"/>${edgeLabel(lx, y - 7, m.label)}</g>`;
	});
	return svg + '</svg>';
}

function renderWorkflow(d: IArchifyDoc): string {
	const lanes = d.lanes ?? [];
	const nodes = d.nodes ?? [];
	const laneW = 112;
	const colW = 172;
	const nodeW = 140;
	const nodeH = 52;
	const laneH = 86;
	const phaseH = d.phases?.length ? 26 : 0;
	const top = (d.meta.subtitle ? 54 : 40) + phaseH;
	const cols = Math.max(1, ...nodes.map(n => n.col + 1));
	const width = laneW + cols * colW + 24;
	const laneIndex = new Map(lanes.map((l, i) => [l.id, i] as const));
	const height = top + lanes.length * laneH + 46;
	const pos = new Map<string, { x: number; y: number; col: number; lane: number }>();
	for (const n of nodes) {
		const li = laneIndex.get(n.lane) ?? 0;
		pos.set(n.id, { x: laneW + n.col * colW + (colW - nodeW) / 2, y: top + li * laneH + (laneH - nodeH) / 2, col: n.col, lane: li });
	}
	const main = new Set<string>();
	(d.mainPath ?? []).forEach((id, i, a) => { if (i) { main.add(`${a[i - 1]}>${id}`); } });
	let svg = `<svg class="ax" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><style>${STYLE}</style>${markers()}`;
	svg += `<text class="title" x="8" y="22">${esc(d.meta.title)}</text>`;
	if (d.meta.subtitle) {
		svg += `<text class="sub" x="8" y="40">${esc(d.meta.subtitle)}</text>`;
	}
	for (const ph of d.phases ?? []) {
		const x = laneW + ph.fromCol * colW + 4;
		const w = (ph.toCol - ph.fromCol + 1) * colW - 8;
		svg += `<rect class="phase" x="${x}" y="${top - phaseH}" width="${w}" height="${phaseH - 4}" rx="4"/><text class="phase-label" x="${x + w / 2}" y="${top - phaseH + 15}" text-anchor="middle">${esc(ph.label)}</text>`;
	}
	lanes.forEach((l, i) => {
		const y = top + i * laneH;
		svg += `<rect class="lane-bg${l.variant === 'exception' ? ' exception' : ''}" x="4" y="${y + 3}" width="${width - 8}" height="${laneH - 6}" rx="8"/>`;
		svg += `<text class="lane-label" x="16" y="${y + laneH / 2 + 4}">${esc(clip(l.label, 16))}</text>`;
	});
	const channelY = top + lanes.length * laneH + 18;
	for (const [i, e] of (d.edges ?? []).entries()) {
		const a = pos.get(e.from);
		const b = pos.get(e.to);
		if (!a || !b) {
			continue;
		}
		let path: string;
		let lx: number;
		let ly: number;
		if (b.col > a.col) {
			const x1 = a.x + nodeW;
			const y1 = a.y + nodeH / 2;
			const x2 = b.x - 2;
			const y2 = b.y + nodeH / 2;
			const xm = x1 + (colW - nodeW) / 2;
			path = y1 === y2 ? `M${x1},${y1} L${x2},${y2}` : `M${x1},${y1} H${xm} V${y2} H${x2}`;
			lx = y1 === y2 ? (x1 + x2) / 2 : xm + (x2 - xm) / 2;
			ly = y2 - 7;
		} else if (b.col === a.col) {
			const x = a.x + nodeW / 2;
			const down = b.lane > a.lane;
			const y1 = down ? a.y + nodeH : a.y;
			const y2 = down ? b.y - 2 : b.y + nodeH + 2;
			path = `M${x},${y1} L${x},${y2}`;
			lx = x + 4 + Math.min(80, (e.label ?? '').length * 3.1);
			ly = (y1 + y2) / 2;
		} else {
			// Backward edge (loop): out of the bottom, along the channel under the lanes, back up.
			const x1 = a.x + nodeW / 2;
			const x2 = b.x + nodeW / 2;
			path = `M${x1},${a.y + nodeH} V${channelY} H${x2} V${b.y + nodeH + 2}`;
			lx = (x1 + x2) / 2;
			ly = channelY - 4;
		}
		const isMain = main.has(`${e.from}>${e.to}`) || e.role === 'main';
		const cls = `edge ${e.variant ?? 'default'}${isMain ? ' main' : ''}${e.role === 'return' ? ' return' : ''}`;
		svg += `<g data-edge="${i}"><path class="${cls}" d="${path}" marker-end="url(#${arrowFor(cls)})"/>${e.label ? edgeLabel(lx, ly, e.label) : ''}</g>`;
	}
	for (const n of nodes) {
		const p = pos.get(n.id)!;
		svg += `<g data-id="${esc(n.id)}">${box(p.x, p.y, nodeW, nodeH, TYPES.includes(n.type) ? n.type : 'backend', n.label, n.sublabel, n.tag)}</g>`;
	}
	return svg + '</svg>';
}

/** Inline SVG for a valid `sequence` or `workflow` IR. */
export function renderArchify(d: IArchifyDoc): string {
	return d.diagram_type === 'workflow' ? renderWorkflow(d) : renderSequence(d);
}

// ---------------------------------------------------------------- converters

/** Lower case without diacritics (Vietnamese labels: "Người dùng" -> "nguoi dung"). */
function fold(s: string): string {
	return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D').toLowerCase();
}

function guessType(label: string, keyword?: string): ArchifyType {
	const s = fold(`${keyword ?? ''} ${label}`);
	if (/database|redis|postgres|mysql|mongo|cache|\bdb\b|sqlite|elastic/.test(s)) { return 'database'; }
	if (/actor|user|nguoi dung|khach|client|browser/.test(s)) { return 'external'; }
	if (/auth|jwt|oauth|iam|security|bao mat/.test(s)) { return 'security'; }
	if (/queue|kafka|rabbit|nats|pub\/?sub|event|collections/.test(s)) { return 'messagebus'; }
	if (/gateway|payment|thanh toan|stripe|s3|cdn|cloud|external|ben ngoai/.test(s)) { return 'cloud'; }
	if (/\bui\b|web|app|frontend|mobile|giao dien/.test(s)) { return 'frontend'; }
	return 'backend';
}

/** Participant declarations of a Mermaid (`participant A as API`) or PlantUML (`database "Pg" as DB`) source. */
function declaredParticipants(source: string): Map<string, { label: string; keyword?: string }> {
	const out = new Map<string, { label: string; keyword?: string }>();
	for (const line of source.split(/\r?\n/)) {
		const mm = /^\s*(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?\s*$/.exec(line);
		if (mm && !line.includes('"')) {
			out.set(mm[2], { label: (mm[3] ?? mm[2]).trim(), keyword: mm[1] });
			continue;
		}
		const pu = /^\s*(participant|actor|boundary|control|entity|database|collections|queue)\s+(?:"([^"]+)"|(\S+))(?:\s+as\s+(\S+))?/.exec(line);
		if (pu) {
			const label = pu[2] ?? pu[3]!;
			out.set(pu[4] ?? label, { label, keyword: pu[1] });
		}
	}
	return out;
}

/** Archify `sequence` IR for a Mermaid/PlantUML sequence diagram (same message order and indices). */
export function sequenceToArchify(title: string, rel: string, source: string, messages: readonly ISmartSequenceMessage[]): IArchifyDoc {
	const declared = declaredParticipants(source);
	const order: string[] = [...declared.keys()];
	for (const m of messages) {
		for (const id of [m.from, m.to]) {
			if (!order.includes(id)) {
				order.push(id);
			}
		}
	}
	const participants = order.filter(id => messages.some(m => m.from === id || m.to === id)).map(id => {
		const d = declared.get(id);
		const label = d?.label ?? id;
		return { id, type: guessType(label, d?.keyword), label, ...(label !== id ? { sublabel: id } : {}) };
	});
	return {
		schema_version: 1,
		diagram_type: 'sequence',
		meta: { title, subtitle: rel, output: rel.replace(/\.[^.]+$/, '.archify.html') },
		participants,
		messages: messages.map((m, i) => ({
			id: `m${i + 1}`, from: m.from, to: m.to, y: 160 + i * 34, label: m.text,
			variant: (/--/.test(m.arrow) ? 'return' : /x$/.test(m.arrow) ? 'security' : 'default') as ArchifyVariant,
		})),
	};
}

const INPUT_LANE = '__inputs';

/**
 * Archify `workflow` IR for a playbook: one lane per agent, one column per step (Archify's own
 * renderer stops at 6 columns), checkpoints as approval gates, `when` as dashed branches, and
 * `{{steps.x.y}}` references to earlier steps as dashed data edges.
 */
export function playbookToArchify(m: ISmartPlaybookModel, labels: { start: string; end: string; gate: string; retry: string; when: string; inputs: string }): IArchifyDoc {
	const steps = m.steps;
	const agents: string[] = [];
	for (const s of steps) {
		if (s.config.agent && !agents.includes(s.config.agent)) {
			agents.push(s.config.agent);
		}
	}
	const lanes: IArchifyLane[] = [{ id: INPUT_LANE, label: labels.inputs }, ...agents.map(a => ({ id: `agent:${a}`, label: a }))];
	const nodes: IArchifyNode[] = [{ id: '__start', lane: INPUT_LANE, col: 0, type: 'external', label: labels.start, sublabel: Object.keys(m.inputs ?? {}).join(', ') || undefined }];
	const edges: IArchifyEdge[] = [];
	steps.forEach((s, i) => {
		const tags = [s.config.checkpoint ? labels.gate : '', s.config.retry?.max ? `${labels.retry} ×${s.config.retry.max}` : ''].filter(Boolean);
		nodes.push({
			id: s.id || `step${i + 1}`,
			lane: s.config.agent ? `agent:${s.config.agent}` : INPUT_LANE,
			col: i + 1,
			type: s.config.checkpoint ? 'security' : s.config.runtime?.cli === 'codex' ? 'cloud' : 'backend',
			label: s.id || `#${i + 1}`,
			sublabel: [s.config.agent, s.config.runtime?.cli, s.config.outputs?.length ? `→ ${s.config.outputs.join(', ')}` : ''].filter(Boolean).join(' · ') || undefined,
			tag: tags.join(' ') || undefined,
		});
	});
	nodes.push({ id: '__end', lane: INPUT_LANE, col: steps.length + 1, type: 'external', label: labels.end });
	const ids = nodes.map(n => n.id);
	for (let i = 0; i + 1 < ids.length; i++) {
		const from = steps[i - 1];
		const to = steps[i];
		edges.push({
			id: `seq-${i}`, from: ids[i], to: ids[i + 1],
			label: to?.config.when ? `${labels.when} ${clip(to.config.when.replace(/[{}]/g, ''), 28)}` : from?.config.checkpoint ? labels.gate : undefined,
			variant: to?.config.when ? 'dashed' : from?.config.checkpoint ? 'security' : 'emphasis',
			role: to?.config.when ? 'branch' : 'main',
		});
	}
	steps.forEach((s, i) => {
		const refs = new Set([...`${s.prompt} ${s.config.when ?? ''}`.matchAll(/\{\{\s*steps\.([\w-]+)\.([\w-]+)/g)].map(r => `${r[1]}|${r[2]}`));
		for (const r of refs) {
			const [src, key] = r.split('|');
			const j = steps.findIndex(x => x.id === src);
			if (j >= 0 && j < i - 1) {
				edges.push({ id: `data-${src}-${s.id}-${key}`, from: src, to: s.id, label: key, variant: 'dashed', role: 'async' });
			}
		}
	});
	return {
		schema_version: 2,
		diagram_type: 'workflow',
		meta: { title: m.id || '…', subtitle: m.description || undefined, output: `${m.id || 'workflow'}.archify.html` },
		lanes,
		nodes,
		edges,
		mainPath: ids,
	};
}
