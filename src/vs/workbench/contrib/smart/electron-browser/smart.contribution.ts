/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Desktop bootstrap: connects the workbench to the shared-process smartd bridge,
 * applies the G1 layout and reattaches session terminals after a window reload.
 */

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSharedProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { Event } from '../../../../base/common/event.js';
import { ISmartService, SMART_CHANNEL } from '../../../../platform/smart/common/smart.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IShellEnvironmentService } from '../../../services/environment/electron-browser/shellEnvironmentService.js';
import { applyG1Layout } from '../browser/smartActions.js';
import { ISmartTerminals } from '../browser/smartTerminal.js';
import { ISmartWorkbenchService, SmartWorkbenchService } from '../browser/smartWorkbenchService.js';
import '../browser/smart.contribution.js';

registerSharedProcessRemoteService(ISmartService, SMART_CHANNEL);

const SMART_WORKSPACE = new RawContextKey<boolean>('smart.workspace', false);

class SmartBootstrap extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.smartBootstrap';

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@ISmartService private readonly _smart: ISmartService,
		@ISmartTerminals private readonly _terminals: ISmartTerminals,
		@IShellEnvironmentService private readonly _shellEnv: IShellEnvironmentService,
		@IConfigurationService private readonly _config: IConfigurationService,
		@IContextKeyService private readonly _contextKeys: IContextKeyService,
		@IInstantiationService private readonly _instantiation: IInstantiationService,
		@ILogService private readonly _log: ILogService,
		@IWorkspaceTrustManagementService private readonly _trust: IWorkspaceTrustManagementService,
	) {
		super();
		this._start().catch(e => this._log.error('[smart] bootstrap failed', e));
	}

	private async _start(): Promise<void> {
		const root = await (this._model as SmartWorkbenchService).detectRoot();
		if (!root) {
			this._model.setStatus(undefined, undefined);
			return;
		}
		// Smart starts agent CLIs and runs scripts from .smart/: only in a trusted workspace (design.md §12).
		await this._trust.workspaceTrustInitialized;
		if (!this._trust.isWorkspaceTrusted()) {
			this._model.setStatus(root, { ok: false, node: '', cli: '', error: localize('smart.untrusted', "Workspace chưa được tin cậy. Smart IDE chỉ chạy agent và smartd trong workspace đã tin cậy.") });
			await Event.toPromise(Event.filter(this._trust.onDidChangeTrust, trusted => trusted, this._store));
		}
		SMART_WORKSPACE.bindTo(this._contextKeys).set(true);
		const env = await this._shellEnv.getShellEnv();
		const status = await this._smart.configure({
			node: this._config.getValue<string>('smart.nodePath') || undefined,
			cli: this._config.getValue<string>('smart.cliPath') || undefined,
			env: Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string')),
		});
		this._log.info(`[smart] root ${root} · node ${status.node} · cli ${status.cli} · ${status.ok ? 'ok' : status.error}`);
		this._model.setStatus(root, status);
		if (!status.ok) {
			return;
		}
		await this._smart.watch(root);
		await Promise.all([this._model.reload(), this._model.reloadResources()]);

		if (this._config.getValue<string>('smart.layout') !== 'none') {
			await this._instantiation.invokeFunction(applyG1Layout);
		}
		// Terminals are views of PTYs held by smartd: reattach the live ones after a reload or restart.
		for (const s of this._model.sessions) {
			if (s.mode === 'terminal' && s.terminal?.alive) {
				await this._terminals.open(s, false).catch(e => this._log.warn(`[smart] reattach ${s.id} failed`, e));
			}
		}
	}
}

registerWorkbenchContribution2(SmartBootstrap.ID, SmartBootstrap, WorkbenchPhase.AfterRestored);
