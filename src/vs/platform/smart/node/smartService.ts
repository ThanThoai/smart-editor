/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

import * as cp from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import { join } from '../../../base/common/path.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { INativeEnvironmentService } from '../../environment/common/environment.js';
import { ILogService } from '../../log/common/log.js';
import { ISmartConfig, ISmartService, ISmartStatus, ISmartTerminalData, ISmartTerminalExit } from '../common/smart.js';

const MAX_BUFFER = 64 * 1024 * 1024;

async function exists(path: string): Promise<boolean> {
	try {
		await fs.promises.access(path);
		return true;
	} catch {
		return false;
	}
}

export class SmartService extends Disposable implements ISmartService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeSessions = this._register(new Emitter<string>());
	readonly onDidChangeSessions = this._onDidChangeSessions.event;
	private readonly _onTerminalData = this._register(new Emitter<ISmartTerminalData>());
	readonly onTerminalData = this._onTerminalData.event;
	private readonly _onTerminalExit = this._register(new Emitter<ISmartTerminalExit>());
	readonly onTerminalExit = this._onTerminalExit.event;

	private _node = 'node';
	private _cli = '';
	private _env: NodeJS.ProcessEnv = process.env;
	private readonly _watchers = new Map<string, fs.FSWatcher>();
	private readonly _terms = new Map<string, net.Socket>();

	constructor(
		@INativeEnvironmentService private readonly _environmentService: INativeEnvironmentService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => {
			this._watchers.forEach(w => w.close());
			this._terms.forEach(s => s.destroy());
		}));
	}

	async configure(config: ISmartConfig): Promise<ISmartStatus> {
		const bundled = join(this._environmentService.appRoot, 'resources', 'smartd');
		const bundledNode = join(bundled, 'node');
		this._node = config.node || (await exists(bundledNode) ? bundledNode : 'node');
		this._cli = config.cli || join(bundled, 'server', 'dist', 'bin.js');
		// UI assets: bundled next to smartd, or node_modules of the smart_ide monorepo when smart.cliPath points there.
		const assetCandidates = [join(bundled, 'assets'), join(this._cli, '..', '..', '..', '..', 'node_modules', 'mermaid', 'dist')];
		let assets: string | undefined;
		for (const c of assetCandidates) {
			if (await exists(join(c, 'mermaid.min.js'))) {
				assets = c;
				break;
			}
		}
		// Drop markers that would make nested CLIs (Claude Code) think they run inside another agent.
		const env: NodeJS.ProcessEnv = { ...process.env, ...config.env, ELECTRON_RUN_AS_NODE: undefined };
		delete env.ELECTRON_RUN_AS_NODE;
		this._env = env;
		if (!await exists(this._cli)) {
			return { ok: false, node: this._node, cli: this._cli, assets, error: `smart CLI not found: ${this._cli}` };
		}
		try {
			await this._exec(this._node, [this._cli, '--help']);
			return { ok: true, node: this._node, cli: this._cli, assets };
		} catch (e) {
			return { ok: false, node: this._node, cli: this._cli, assets, error: (e as Error).message };
		}
	}

	private _exec(file: string, args: string[], cwd?: string): Promise<string> {
		return new Promise((resolve, reject) => {
			cp.execFile(file, args, { cwd, env: this._env, encoding: 'utf8', maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
				if (err) {
					// Some commands (doc check, playbook validate) exit 1 with a JSON report on stdout.
					reject(new Error([(stderr || (stdout ? '' : err.message)).trim(), stdout.trim()].filter(Boolean).join('\n')));
				} else {
					resolve(stdout);
				}
			});
		});
	}

	run(root: string, args: string[]): Promise<string> {
		this._logService.trace(`[smart] smart ${args.join(' ')} (root ${root})`);
		return this._exec(this._node, [this._cli, ...args, ...(root ? ['--root', root] : [])], root || undefined);
	}

	async watch(root: string): Promise<void> {
		if (this._watchers.has(root)) {
			return;
		}
		const smartDir = join(root, '.smart');
		await fs.promises.mkdir(join(smartDir, '.runs'), { recursive: true });
		let timer: ReturnType<typeof setTimeout> | undefined;
		// Sessions, playbook runs (.runs/playbooks/) and proposals; the index and sources are not watched.
		const watcher = fs.watch(smartDir, { recursive: true }, (_e, file) => {
			const f = String(file ?? '');
			if (!/^(\.runs|proposals)([\\/]|$)/.test(f)) {
				return;
			}
			clearTimeout(timer);
			timer = setTimeout(() => this._onDidChangeSessions.fire(root), 150);
		});
		watcher.on('error', e => this._logService.warn('[smart] watch failed', e));
		this._watchers.set(root, watcher);
	}

	async attach(id: string, cols: number, rows: number): Promise<void> {
		this._terms.get(id)?.destroy();
		const socketPath = (await this._exec(this._node, [this._cli, 'daemon', 'socket'])).trim();
		await new Promise<void>((resolve, reject) => {
			const sock = net.connect(socketPath);
			let buf = '';
			let ready = false;
			sock.setEncoding('utf8');
			sock.on('connect', () => sock.write(JSON.stringify({ op: 'attach', id, cols, rows }) + '\n'));
			sock.on('error', e => {
				if (!ready) {
					reject(e);
				}
				this._terms.delete(id);
			});
			sock.on('close', () => {
				if (this._terms.get(id) === sock) {
					this._terms.delete(id);
				}
			});
			sock.on('data', (chunk: string) => {
				buf += chunk;
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, nl);
					buf = buf.slice(nl + 1);
					let m: { ok?: boolean; error?: string; t?: string; d?: string; code?: number };
					try {
						m = JSON.parse(line);
					} catch {
						continue;
					}
					if (!ready) {
						ready = true;
						if (m.ok) {
							this._terms.set(id, sock);
							resolve();
						} else {
							sock.destroy();
							reject(new Error(m.error ?? 'attach failed'));
						}
					} else if (m.t === 'out' && m.d !== undefined) {
						this._onTerminalData.fire({ id, data: m.d });
					} else if (m.t === 'exit') {
						this._onTerminalExit.fire({ id, code: m.code });
						sock.end();
					}
				}
			});
		});
	}

	async input(id: string, data: string): Promise<void> {
		this._terms.get(id)?.write(JSON.stringify({ t: 'in', d: data }) + '\n');
	}

	async resize(id: string, cols: number, rows: number): Promise<void> {
		this._terms.get(id)?.write(JSON.stringify({ t: 'resize', cols, rows }) + '\n');
	}

	async detach(id: string): Promise<void> {
		this._terms.get(id)?.end();
		this._terms.delete(id);
	}

	async readBase(repo: string, commit: string, path: string): Promise<string> {
		try {
			return await this._exec('git', ['show', `${commit}:${path}`], repo);
		} catch {
			return '';
		}
	}

	async readEvents(root: string, id: string): Promise<string> {
		if (!/^[\w.-]+$/.test(id)) {
			return '';
		}
		try {
			return await fs.promises.readFile(join(root, '.smart', '.runs', `${id}.events.jsonl`), 'utf8');
		} catch {
			return '';
		}
	}
}
