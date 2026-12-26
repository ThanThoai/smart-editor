/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Smart IDE contributors. All rights reserved.
 *  Licensed under the Apache License 2.0. See LICENSE in the smart_ide repository.
 *--------------------------------------------------------------------------------------------*/

/**
 * Registrations of the Smart workbench contribution (design.md §2.2, F1).
 */

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ISmartService } from '../../../../platform/smart/common/smart.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { ITextModelService, ITextModelContentProvider } from '../../../../editor/common/services/resolverService.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { ISmartWorkbenchService, SmartWorkbenchService } from './smartWorkbenchService.js';
import { ISmartTerminals, SmartTerminals } from './smartTerminal.js';
import { SMART_DOCS_VIEW, SMART_RAIL_VIEW, SMART_SOURCES_VIEW, SMART_TEMPLATES_VIEW, SMART_WORK_VIEW, SmartDocsView, SmartPlaybookView, SmartProposalsView, SmartRailView, SmartSourcesView, SmartTemplatesView, SmartWorkView } from './smartViews.js';
import { ISmartWorkflowBuilder, SmartWorkflowBuilder } from './smartWorkflowBuilder.js';
import { ISmartDashboard, SmartDashboard } from './smartDashboard.js';
import { SmartDocsEditorIntegration } from './smartDocsArea.js';
import { ISmartDocViews, SMART_ANSWER_SCHEME, SMART_PROPOSAL_SCHEME, SmartDocViews } from './smartDocs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { SMART_BASE_SCHEME } from './smartActions.js';
import './smartActions.js';
import './smartDocsArea.js';

registerSingleton(ISmartWorkbenchService, SmartWorkbenchService, InstantiationType.Delayed);
registerSingleton(ISmartTerminals, SmartTerminals, InstantiationType.Delayed);
registerSingleton(ISmartDocViews, SmartDocViews, InstantiationType.Delayed);
registerSingleton(ISmartWorkflowBuilder, SmartWorkflowBuilder, InstantiationType.Delayed);
registerSingleton(ISmartDashboard, SmartDashboard, InstantiationType.Delayed);

// ---- configuration ----

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'smart',
	title: localize('smart.config', "Smart IDE"),
	type: 'object',
	properties: {
		'smart.nodePath': { type: 'string', default: '', description: localize('smart.config.node', "Node.js dùng để chạy smartd. Bỏ trống: bản Node đóng gói kèm app, nếu không có thì `node` trên PATH.") },
		'smart.cliPath': { type: 'string', default: '', description: localize('smart.config.cli', "Đường dẫn tới bin.js của @smart-ide/server. Bỏ trống: bản đóng gói kèm app (resources/smartd).") },
		'smart.layout': { type: 'string', enum: ['terminal', 'none'], default: 'terminal', description: localize('smart.config.layout', "Bố cục khi mở workspace có .smart/: terminal = G1 Terminal trung tâm; none = giữ bố cục hiện tại.") },
	},
});

// ---- product defaults: Smart themes following the OS light/dark setting; upstream AI off ----
// Smart IDE's agents are the CLIs in the terminal (Claude Code, Codex, Antigravity), so the
// built-in Copilot chat, its sign-in and the terminal's "Type copilot" hint are disabled by
// default. Users can still turn them back on in Settings.

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		'workbench.colorTheme': 'Smart Dark',
		'workbench.preferredDarkColorTheme': 'Smart Dark',
		'workbench.preferredLightColorTheme': 'Smart Light',
		'window.autoDetectColorScheme': true,
		'chat.disableAIFeatures': true,
		'chat.copilotCliCommand.enabled': false,
		'terminal.integrated.initialHint': false,
	},
}]);

// ---- three areas on the activity bar + the session rail (design.md §10) ----

const containers = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
const views = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

function area(id: string, title: string, icon: ThemeIcon, order: number, location = ViewContainerLocation.Sidebar) {
	const themeIcon = registerIcon(`${id}-icon`, icon, localize('smart.areaIcon', "Icon of the {0} area.", title));
	return {
		icon: themeIcon,
		container: containers.registerViewContainer({
			id: `workbench.view.${id}`,
			title: { value: title, original: title },
			icon: themeIcon,
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [`workbench.view.${id}`, { mergeViewWithContainerWhenSingleView: true }]),
			storageId: `workbench.view.${id}`,
			order,
		}, location),
	};
}

const work = area('smart-work', localize('smart.area.work', "Làm việc"), Codicon.terminal, -3);
const docs = area('smart-docs', localize('smart.area.docs', "Tài liệu"), Codicon.notebook, -2);
const sources = area('smart-sources', localize('smart.area.sources', "Nguồn tri thức"), Codicon.library, -1);
const rail = area('smart-rail', localize('smart.area.rail', "Session"), Codicon.layoutSidebarRight, 0, ViewContainerLocation.AuxiliaryBar);

views.registerViews([{ id: SMART_WORK_VIEW, name: localize2('smart.view.work', "Session"), ctorDescriptor: new SyncDescriptor(SmartWorkView), containerIcon: work.icon, canMoveView: true }], work.container);
views.registerViews([{ id: SMART_DOCS_VIEW, name: localize2('smart.view.docs', "Tài liệu"), ctorDescriptor: new SyncDescriptor(SmartDocsView), containerIcon: docs.icon, canMoveView: true }], docs.container);
views.registerViews([{ id: SMART_TEMPLATES_VIEW, name: localize2('smart.view.templates', "Template"), ctorDescriptor: new SyncDescriptor(SmartTemplatesView), containerIcon: docs.icon, canMoveView: true, canToggleVisibility: true }], docs.container);
views.registerViews([{ id: SMART_SOURCES_VIEW, name: localize2('smart.view.sources', "Nguồn"), ctorDescriptor: new SyncDescriptor(SmartSourcesView), containerIcon: sources.icon, canMoveView: true }], sources.container);
views.registerViews([{ id: 'smart.playbooks', name: localize2('smart.view.playbooks', "Playbook"), ctorDescriptor: new SyncDescriptor(SmartPlaybookView), containerIcon: work.icon, canMoveView: true, canToggleVisibility: true }], work.container);
views.registerViews([{ id: 'smart.proposals', name: localize2('smart.view.proposals', "Đề xuất chờ duyệt"), ctorDescriptor: new SyncDescriptor(SmartProposalsView), containerIcon: sources.icon, canMoveView: true, canToggleVisibility: true }], sources.container);
views.registerViews([{ id: SMART_RAIL_VIEW, name: localize2('smart.view.rail', "Session"), ctorDescriptor: new SyncDescriptor(SmartRailView), containerIcon: rail.icon, canMoveView: true }], rail.container);

// ---- base side of the review diff ----

class SmartBaseContentProvider extends Disposable implements IWorkbenchContribution, ITextModelContentProvider {
	static readonly ID = 'workbench.contrib.smartBaseContent';

	constructor(
		@ITextModelService textModelService: ITextModelService,
		@IModelService private readonly _models: IModelService,
		@ILanguageService private readonly _languages: ILanguageService,
		@ISmartService private readonly _smart: ISmartService,
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(SMART_BASE_SCHEME, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		const existing = this._models.getModel(resource);
		if (existing) {
			return existing;
		}
		const q = new URLSearchParams(resource.query);
		const commit = q.get('commit') ?? '';
		const text = commit === '__none__' ? '' : await this._smart.readBase(q.get('repo') ?? '', commit, q.get('path') ?? '');
		return this._models.createModel(text, this._languages.createByFilepathOrFirstLine(URI.file(q.get('path') ?? '')), resource);
	}
}
registerWorkbenchContribution2(SmartBaseContentProvider.ID, SmartBaseContentProvider, WorkbenchPhase.AfterRestored);

// ---- proposal before/after and agent answers (read-only, in memory) ----

class SmartTextContentProvider extends Disposable implements IWorkbenchContribution, ITextModelContentProvider {
	static readonly ID = 'workbench.contrib.smartTextContent';

	constructor(
		@ITextModelService textModelService: ITextModelService,
		@IModelService private readonly _models: IModelService,
		@ILanguageService private readonly _languages: ILanguageService,
		@ISmartDocViews private readonly _docs: ISmartDocViews,
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(SMART_PROPOSAL_SCHEME, this));
		this._register(textModelService.registerTextModelContentProvider(SMART_ANSWER_SCHEME, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		const text = this._docs.textFor(resource);
		if (text === undefined) {
			return null;
		}
		return this._models.getModel(resource) ?? this._models.createModel(text, this._languages.createByFilepathOrFirstLine(URI.file(resource.path)), resource);
	}
}
registerWorkbenchContribution2(SmartTextContentProvider.ID, SmartTextContentProvider, WorkbenchPhase.AfterRestored);

// ---- design docs list follows file changes in the workspace ----

class SmartDocsWatcher extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.smartDocsWatcher';

	constructor(@ISmartWorkbenchService model: ISmartWorkbenchService, @IFileService files: IFileService) {
		super();
		const reload = this._register(new RunOnceScheduler(() => model.reloadDocs(), 500));
		model.ready.then(ok => {
			if (ok) {
				model.reloadDocs();
			}
		});
		this._register(files.onDidFilesChange(e => {
			if (model.root && e.rawAdded.concat(e.rawDeleted, e.rawUpdated).some(u => u.fsPath.startsWith(model.root!) && (u.path.includes('/.smart/threads/') || (/\.(md|mmd|puml|html|png|svg|ya?ml|proto)$/.test(u.path) && !u.path.includes('/.smart/'))))) {
				reload.schedule();
			}
		}));
	}
}
registerWorkbenchContribution2(SmartDocsWatcher.ID, SmartDocsWatcher, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SmartDocsEditorIntegration.ID, SmartDocsEditorIntegration, WorkbenchPhase.AfterRestored);

// ---- status bar: sessions waiting / to review ----

class SmartStatus extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.smartStatus';
	private readonly _entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@ISmartWorkbenchService private readonly _model: ISmartWorkbenchService,
		@IStatusbarService private readonly _statusbar: IStatusbarService,
	) {
		super();
		this._register(this._model.onDidChange(() => this._update()));
	}

	private _update(): void {
		if (!this._model.root) {
			this._entry.clear();
			return;
		}
		const ss = this._model.sessions;
		const waiting = ss.filter(s => s.state === 'blocked').length;
		const review = ss.filter(s => s.state === 'review').length;
		const ok = this._model.status?.ok;
		const entry = {
			name: localize('smart.status', "Smart IDE"),
			text: ok ? `$(terminal) ${ss.length}${waiting ? ` $(bell-dot) ${waiting}` : ''}${review ? ` $(diff) ${review}` : ''}` : '$(warning) smartd',
			ariaLabel: localize('smart.status.aria', "Smart IDE: {0} session, {1} chờ bạn, {2} cần review", ss.length, waiting, review),
			tooltip: ok ? localize('smart.status.tooltip', "smartd · {0} session · {1} chờ bạn · {2} cần review", ss.length, waiting, review) : (this._model.status?.error ?? ''),
			command: 'workbench.view.smart-work',
		};
		if (this._entry.value) {
			this._entry.value.update(entry);
		} else {
			this._entry.value = this._statusbar.addEntry(entry, 'smart.status', StatusbarAlignment.LEFT, 50);
		}
	}
}
registerWorkbenchContribution2(SmartStatus.ID, SmartStatus, WorkbenchPhase.AfterRestored);
