/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Session terminals (design.md §7.4, P1): the PTY lives in smartd; the workbench terminal
 * is only a view, so closing it or the window never stops the agent.
 */

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISmartService, ISmartSession } from '../../../../platform/smart/common/smart.js';
import { ITerminalChildProcess, ITerminalLaunchError, ITerminalLaunchResult, TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { BasePty } from '../../terminal/common/basePty.js';
import { ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';
import { ISmartWorkbenchService } from './smartWorkbenchService.js';

class SmartPty extends BasePty implements ITerminalChildProcess {
	private _started = false;

	constructor(
		id: number,
		private readonly _sessionId: string,
		private readonly _cwd: string,
		private _cols: number,
		private _rows: number,
		private readonly _smart: ISmartService,
	) {
		super(id, false);
		this._register(this._smart.onTerminalData(e => {
			if (e.id === this._sessionId) {
				this.handleData(e.data);
			}
		}));
		this._register(this._smart.onTerminalExit(e => {
			if (e.id === this._sessionId) {
				this.handleData(`\r\n${localize('smart.cliExited', "[Smart] CLI đã thoát ({0}). Mở lại terminal của session để resume.", e.code ?? '?')}\r\n`);
				this.handleExit(e.code);
			}
		}));
	}

	async start(): Promise<ITerminalLaunchError | ITerminalLaunchResult | undefined> {
		this._properties.cwd = this._properties.initialCwd = this._cwd;
		try {
			await this._smart.attach(this._sessionId, this._cols > 0 ? this._cols : 120, this._rows > 0 ? this._rows : 32);
		} catch (e) {
			return { message: (e as Error).message };
		}
		this._started = true;
		this.handleReady({ pid: -1, cwd: this._cwd, windowsPty: undefined });
		return undefined;
	}

	shutdown(): void {
		// Detach only: the CLI keeps running in smartd (`smart attach` works from any terminal).
		this._smart.detach(this._sessionId);
	}

	input(data: string): void {
		if (this._started) {
			this._smart.input(this._sessionId, data);
		}
	}

	resize(cols: number, rows: number): void {
		this._cols = cols;
		this._rows = rows;
		if (this._started) {
			this._smart.resize(this._sessionId, cols, rows);
		}
	}

	sendSignal(): void { }
	async processBinary(): Promise<void> { }
	clearBuffer(): void { }
	acknowledgeDataEvent(): void { }
	async setUnicodeVersion(): Promise<void> { }
	async refreshProperty<T>(): Promise<T> { return undefined as T; }
	async updateProperty(): Promise<void> { }
}

export const ISmartTerminals = createDecorator<ISmartTerminals>('smartTerminals');

export interface ISmartTerminals {
	readonly _serviceBrand: undefined;
	/** Opens (or reveals) the terminal of a terminal-mode session; resumes the CLI if it stopped. */
	open(session: ISmartSession, focus?: boolean): Promise<ITerminalInstance | undefined>;
	close(sessionId: string): void;
	sessionOf(instance: ITerminalInstance | undefined): string | undefined;
}

export class SmartTerminals extends Disposable implements ISmartTerminals {
	declare readonly _serviceBrand: undefined;
	private readonly _instances = this._register(new DisposableMap<string, ITerminalInstance>());

	constructor(
		@ITerminalService private readonly _terminalService: ITerminalService,
		@ISmartService private readonly _smart: ISmartService,
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
	) {
		super();
		this._register(this._terminalService.onDidDisposeInstance(i => {
			for (const [id, inst] of this._instances) {
				if (inst === i) {
					this._instances.deleteAndLeak(id);
				}
			}
		}));
		this._register(this._terminalService.onDidChangeActiveInstance(i => {
			const id = this.sessionOf(i);
			if (id) {
				this._model.select(id);
			}
		}));
	}

	sessionOf(instance: ITerminalInstance | undefined): string | undefined {
		for (const [id, inst] of this._instances) {
			if (inst === instance) {
				return id;
			}
		}
		return undefined;
	}

	async open(session: ISmartSession, focus = true): Promise<ITerminalInstance | undefined> {
		if (session.mode !== 'terminal') {
			return undefined;
		}
		const existing = this._instances.get(session.id);
		if (existing && session.terminal?.alive) {
			this._terminalService.setActiveInstance(existing);
			await this._terminalService.revealTerminal(existing, !focus);
			if (focus) {
				await this._terminalService.focusInstance(existing);
			}
			return existing;
		}
		this._instances.deleteAndDispose(session.id);
		await this._model.ensureTerminal(session.id);
		const name = `${session.cli === 'codex' ? 'codex' : session.cli === 'claude-code' ? 'claude' : session.cli} · ${session.title}`.slice(0, 60);
		const instance = await this._terminalService.createTerminal({
			config: {
				name,
				icon: session.cli === 'codex' ? Codicon.hubot : Codicon.sparkle,
				customPtyImplementation: (id, cols, rows) => new SmartPty(id, session.id, session.cwd, cols, rows, this._smart),
				isFeatureTerminal: false,
			},
			location: TerminalLocation.Panel,
		});
		this._instances.set(session.id, instance);
		this._terminalService.setActiveInstance(instance);
		await this._terminalService.revealTerminal(instance, !focus);
		if (focus) {
			await this._terminalService.focusInstance(instance);
		}
		this._model.select(session.id);
		return instance;
	}

	close(sessionId: string): void {
		this._instances.deleteAndDispose(sessionId);
	}
}

export const sessionIcon = (s: Pick<ISmartSession, 'cli'>): ThemeIcon => (s.cli === 'codex' ? Codicon.hubot : Codicon.sparkle);
