/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Ollys Desk contributors.
 *  Licensed under the MIT License. See LICENSE in the repository root.
 *--------------------------------------------------------------------------------------------*/

import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { asCssVariableName } from '../../../../platform/theme/common/colorUtils.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';

/**
 * The setting is contributed by the built-in `devdesk` extension, which also owns the slider.
 */
const windowOpacitySetting = 'devdesk.window.opacity';

/**
 * The surfaces that become see-through. Text, icons and borders keep their theme colors.
 */
const glassColors = [
	'editor.background',
	'editorGutter.background',
	'editorPane.background',
	'editorGroupHeader.tabsBackground',
	'editorGroupHeader.noTabsBackground',
	'tab.activeBackground',
	'tab.inactiveBackground',
	'tab.unfocusedActiveBackground',
	'tab.unfocusedInactiveBackground',
	'breadcrumb.background',
	'sideBar.background',
	'sideBarTitle.background',
	'sideBarSectionHeader.background',
	'activityBar.background',
	'panel.background',
	'statusBar.background',
	'statusBar.noFolderBackground',
	'titleBar.activeBackground',
	'titleBar.inactiveBackground',
	'terminal.background',
];

/**
 * The workbench parts and the theme color each one is tinted with.
 */
const glassParts: readonly (readonly [part: string, color: string])[] = [
	['titlebar', 'titleBar.activeBackground'],
	['activitybar', 'activityBar.background'],
	['sidebar', 'sideBar.background'],
	['auxiliarybar', 'sideBar.background'],
	['panel', 'panel.background'],
	['statusbar', 'statusBar.background'],
	['editor', 'editor.background'],
];

/**
 * Surfaces inside the parts that would otherwise paint a second layer on top of the part's own.
 */
const glassNested = [
	'.part > .content',
	'.part > .title',
	'.part .pane',
	'.part .pane-header',
	'.part .monaco-list-rows',
	'.part.editor .editor-group-container',
	'.part.editor .editor-group-container > .title',
	'.part.editor .tabs-and-actions-container',
	'.part.editor .tabs-container',
	'.part.editor .tab',
	'.part.editor .editor-container',
	'.part.editor .monaco-editor',
	'.part.editor .monaco-editor-background',
	'.part.editor .monaco-editor .margin',
	'.part.panel .terminal-outer-container',
	'.part.panel .xterm-viewport',
];

/**
 * Makes the backgrounds of the workbench see-through, so that the blurred window material
 * (see `backgroundMaterial` in the window options) shows behind them. The amount follows the
 * `devdesk.window.opacity` setting: `1` is the normal opaque look.
 */
class DevDeskWindowGlass extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.devdeskWindowGlass';

	private readonly styleElement = createStyleSheet(mainWindow.document.head, undefined, this._store);

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();

		if (!isWindows) {
			return; // the window material is only set up on Windows
		}

		this.apply();
		this._register(this.themeService.onDidColorThemeChange(() => this.apply()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(windowOpacitySetting)) {
				this.apply();
			}
		}));
	}

	private apply(): void {
		const value = this.configurationService.getValue<number | undefined>(windowOpacitySetting);
		const opacity = Math.min(1, Math.max(0.3, typeof value === 'number' && !Number.isNaN(value) ? value : 1));
		if (opacity >= 1) {
			this.styleElement.textContent = '';
			return;
		}

		const theme = this.themeService.getColorTheme();
		const variables: string[] = [];
		for (const id of glassColors) {
			const color = theme.getColor(id);
			if (color) {
				variables.push(`${asCssVariableName(id)}: ${color.transparent(opacity).toString()};`);
			}
		}

		// The parts set their background as an inline style or through `!important` rules of the
		// modern UI, so only an `!important` rule with a higher specificity gets through. Each
		// part paints its own see-through color once; everything nested inside is cleared, so
		// that stacked layers do not add up to an opaque surface again.
		const root = 'body .monaco-workbench.monaco-workbench.monaco-workbench.monaco-workbench';
		const rules: string[] = [
			'body, body .monaco-workbench, body .monaco-workbench > .monaco-grid-view { background-color: transparent !important; }',
			`body .monaco-workbench { ${variables.join(' ')} }`, // outranks the theme's own `.monaco-workbench` variable rule
		];
		for (const [part, id] of glassParts) {
			const color = theme.getColor(id) ?? theme.getColor('editor.background');
			if (color) {
				rules.push(`${root} .part.${part} { background-color: ${color.transparent(opacity).toString()} !important; }`);
			}
		}
		rules.push(`${glassNested.map(selector => `${root} ${selector}`).join(',\n')} { background-color: transparent !important; }`);
		this.styleElement.textContent = rules.join('\n');
	}
}

registerWorkbenchContribution2(DevDeskWindowGlass.ID, DevDeskWindowGlass, WorkbenchPhase.AfterRestored);
