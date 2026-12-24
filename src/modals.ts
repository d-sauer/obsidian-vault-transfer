import { App, ButtonComponent, FuzzySuggestModal, Modal, Scope, Setting, TAbstractFile, ToggleComponent } from 'obsidian';
import { normalizeFolder, TargetVault, targetName, TransferAction, VaultTransferSettings } from './settings';
import type { PlannedCopy } from './transfer';
import { describePluginCopy, formatUpdated, InstalledPlugin, PluginCopy, PluginRemoval, sortPlugins } from './plugins';
import { listVaultFolders } from './vaults';

/**
 * Obsidian closes a suggest modal before it calls onChooseItem, so a "closed without choosing" answer
 * is deferred one tick to let a real choice win.
 */
abstract class PromiseSuggestModal<T, R> extends FuzzySuggestModal<T> {
	private settled = false;
	private resolve: (value: R | null) => void = () => {};

	ask(): Promise<R | null> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	protected settle(value: R | null) {
		if (this.settled) return;
		this.settled = true;
		this.resolve(value);
	}

	onClose() {
		super.onClose();
		window.setTimeout(() => this.settle(null), 0);
	}
}

function describeItem(item: TAbstractFile): string {
	return `“${item.name}”`;
}

interface FolderChoice {
	folder: string;
	label: string;
	create?: boolean;
}

/** Lets the user pick (or create) a folder in one target vault; the vault root is offered first. */
export class FolderPromptModal extends PromiseSuggestModal<FolderChoice, string> {
	private folders: string[] | null = null;

	constructor(
		app: App,
		private target: TargetVault,
		item: TAbstractFile | null,
	) {
		super(app);
		const what = item ? describeItem(item) : 'it';
		this.setPlaceholder(`Where in ${targetName(target)} should ${what} go? Type to filter or to name a new folder`);
		this.setInstructions([
			{ command: '↑↓', purpose: 'to navigate' },
			{ command: '↵', purpose: 'to choose' },
			{ command: 'esc', purpose: 'to skip this vault' },
		]);
	}

	getItems(): FolderChoice[] {
		const choices: FolderChoice[] = [
			{ folder: '', label: `${targetName(this.target)} (vault root)` },
			...(this.folders ??= listVaultFolders(this.target.path)).map((folder) => ({ folder, label: folder })),
		];
		const typed = normalizeFolder(this.inputEl.value);
		if (typed !== '' && !typed.split('/').includes('..') && !choices.some((choice) => choice.folder.toLowerCase() === typed.toLowerCase())) {
			choices.push({ folder: typed, label: `Create folder “${typed}”`, create: true });
		}
		return choices;
	}

	getItemText(item: FolderChoice): string {
		return item.label;
	}

	onChooseItem(item: FolderChoice): void {
		// A new folder is only created when a file is actually copied into it.
		this.settle(item.folder);
	}
}

/** Picks one target vault, for "Transfer to folder…". */
export class TargetChoiceModal extends PromiseSuggestModal<TargetVault, TargetVault> {
	constructor(
		app: App,
		private targets: TargetVault[],
	) {
		super(app);
		this.setPlaceholder('Choose the vault to transfer to');
	}

	getItems(): TargetVault[] {
		return this.targets;
	}

	getItemText(item: TargetVault): string {
		return targetName(item);
	}

	onChooseItem(item: TargetVault): void {
		this.settle(item);
	}
}

/** Shared promise plumbing for the transfer dialogs: Cancel, Esc and closing all resolve to null. */
abstract class PromiseModal<R> extends Modal {
	private settled = false;
	private resolve: (value: R | null) => void = () => {};

	ask(): Promise<R | null> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	protected settle(value: R | null) {
		if (this.settled) return;
		this.settled = true;
		this.resolve(value);
	}

	onClose() {
		this.contentEl.empty();
		this.settle(null);
	}
}

function tagNote(settings: VaultTransferSettings): string {
	const tag = settings.tagToAssign.trim();
	return tag !== '' ? `, tagged “${tag}”` : '';
}

/** One sentence per action saying what happens to the original, so the buttons never surprise. */
function actionNote(settings: VaultTransferSettings, action: TransferAction): string {
	if (action === 'copy') return `Copy: the original stays here${tagNote(settings)}.`;
	return 'Move: the original goes to the trash once every chosen vault has a copy.';
}

interface Row {
	el: HTMLElement;
	toggle: ToggleComponent;
}

/**
 * Keyboard control for a list of toggle rows: ↑/↓ move the highlight, Space flips the highlighted
 * toggle. Registered on the modal's scope, so it only acts while the modal is open.
 */
class ToggleRows {
	private rows: Row[] = [];
	private index = 0;

	constructor(scope: Scope) {
		scope.register([], 'ArrowDown', () => this.move(1));
		scope.register([], 'ArrowUp', () => this.move(-1));
		// A real click runs the toggle's own change handler, exactly like the mouse would.
		const flip = () => {
			this.rows[this.index]?.toggle.toggleEl.click();
			this.sync();
			return false;
		};
		scope.register([], ' ', flip);
		scope.register([], 'Space', flip);
	}

	add(setting: Setting, toggle: ToggleComponent) {
		const position = this.rows.length;
		setting.settingEl.addClass('vault-transfer-row');
		setting.settingEl.addEventListener('mouseenter', () => this.highlight(position));
		setting.settingEl.addEventListener('click', () => {
			this.highlight(position);
			this.sync();
		});
		this.rows.push({ el: setting.settingEl, toggle });
		if (position === 0) this.highlight(0);
		this.sync();
	}

	/** Marks rows whose toggle is on, so a ticked vault reads as ticked in any theme. */
	sync() {
		for (const row of this.rows) row.el.toggleClass('is-checked', row.toggle.getValue());
	}

	private move(delta: number): false {
		if (this.rows.length > 0) this.highlight((this.index + delta + this.rows.length) % this.rows.length);
		return false;
	}

	private highlight(position: number) {
		this.rows[this.index]?.el.removeClass('is-focused');
		this.index = position;
		const row = this.rows[position];
		row?.el.addClass('is-focused');
		row?.el.scrollIntoView({ block: 'nearest' });
	}
}

type ButtonHandle = { setDisabled: (disabled: boolean) => unknown };

/**
 * Move and Copy buttons (or a single confirm button for `only`). Enter is Move, the usual case;
 * C copies and M moves; Esc and the close button cancel.
 */
function addActionButtons(modal: Modal, settings: VaultTransferSettings, run: (action: TransferAction) => void, only: TransferAction | null): ButtonHandle[] {
	const actions: TransferAction[] = only ? [only] : ['move', 'copy'];
	const preferred = only ?? 'move';
	const buttons: ButtonComponent[] = [];
	const enabled = () => buttons.length > 0 && !buttons[0]?.buttonEl.disabled;
	const row = new Setting(modal.contentEl).setClass('vault-transfer-buttons');
	if (only) row.addButton((button) => button.setButtonText('Cancel').onClick(() => modal.close()));
	for (const action of actions) {
		row.addButton((button) => {
			buttons.push(button);
			button.setButtonText(action === 'copy' ? 'Copy' : 'Move').onClick(() => run(action));
			if (action === preferred) button.setCta();
		});
	}
	const hint = modal.contentEl.createDiv({ cls: 'vault-transfer-keys' });
	const keys: [string, string][] = [
		['↑↓', 'navigate'],
		['space', 'toggle'],
		['↵', preferred === 'copy' ? 'copy' : 'move'],
	];
	if (!only) keys.push([preferred === 'copy' ? 'M' : 'C', preferred === 'copy' ? 'move' : 'copy']);
	keys.push(['esc', 'cancel']);
	for (const [key, purpose] of keys) {
		const item = hint.createSpan({ cls: 'vault-transfer-key' });
		item.createEl('kbd', { text: key });
		item.appendText(` ${purpose}`);
	}

	modal.scope.register([], 'Enter', () => {
		if (enabled()) run(preferred);
		return false;
	});
	if (!only) {
		modal.scope.register([], 'c', () => {
			if (enabled()) run('copy');
			return false;
		});
		modal.scope.register([], 'C', () => {
			if (enabled()) run('copy');
			return false;
		});
		modal.scope.register([], 'm', () => {
			if (enabled()) run('move');
			return false;
		});
		modal.scope.register([], 'M', () => {
			if (enabled()) run('move');
			return false;
		});
	}
	return buttons;
}

export interface TargetChoice {
	targets: TargetVault[];
	action: TransferAction;
}

/** Checklist of target vaults for one transfer; starts with the vaults chosen last time. */
export class TargetPickerModal extends PromiseModal<TargetChoice> {
	private chosen: Set<string>;

	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private items: TAbstractFile[],
		private purpose: 'transfer' | 'link' = 'transfer',
	) {
		super(app);
		const known = new Set(settings.targets.map((target) => target.path));
		const remembered = settings.lastSelected.filter((selected) => known.has(selected));
		this.chosen = new Set(settings.targets.length === 1 ? [...known] : remembered);
	}

	onOpen() {
		const { contentEl, settings } = this;
		this.modalEl.addClass('vault-transfer-picker');
		const subject = this.items.length === 1 && this.items[0] ? describeItem(this.items[0]) : `${this.items.length} items`;
		this.setTitle(this.purpose === 'link' ? `Link ${subject} to…` : `Transfer ${subject} to…`);

		const rows = new ToggleRows(this.scope);
		const list = contentEl.createDiv({ cls: 'vault-transfer-targets' });
		let buttons: ButtonHandle[] = [];
		const refresh = () => buttons.forEach((button) => button.setDisabled(this.chosen.size === 0));

		for (const target of settings.targets) {
			const setting = new Setting(list)
				.setName(targetName(target))
				.setDesc(target.defaultFolder !== '' ? `${target.path} · default folder ${target.defaultFolder}` : target.path);
			setting.addToggle((toggle) => {
				toggle.setValue(this.chosen.has(target.path)).onChange((value) => {
					if (value) this.chosen.add(target.path);
					else this.chosen.delete(target.path);
					refresh();
				});
				rows.add(setting, toggle);
			});
		}

		if (this.purpose === 'transfer') {
			const preview = new Setting(contentEl).setName('Preview before transfer').setDesc('List every destination and conflict first; nothing is written until you confirm.');
			preview.addToggle((toggle) => {
				toggle.setValue(settings.preview).onChange((value) => {
					settings.preview = value;
				});
				rows.add(preview, toggle);
			});
			const notes = contentEl.createDiv({ cls: 'vault-transfer-hint' });
			notes.createDiv({ text: actionNote(settings, 'copy') });
			notes.createDiv({ text: actionNote(settings, 'move') });
		}

		const done = (action: TransferAction) => {
			this.settle({ targets: settings.targets.filter((target) => this.chosen.has(target.path)), action });
			this.close();
		};
		if (this.purpose === 'link') {
			const row = new Setting(contentEl).setClass('vault-transfer-buttons');
			row.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()));
			row.addButton((button) => {
				buttons = [button];
				button.setButtonText('Insert links').setCta().onClick(() => done('copy'));
			});
			this.scope.register([], 'Enter', () => {
				if (this.chosen.size > 0) done('copy');
				return false;
			});
		} else {
			buttons = addActionButtons(this, settings, done, null);
		}
		refresh();
	}
}

/** Shows what a transfer will write, per vault, before anything is copied. */
export class PreviewModal extends PromiseModal<TransferAction> {
	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private plan: PlannedCopy[],
		/** The action chosen on the previous screen; null lets this screen offer both. */
		private action: TransferAction | null,
	) {
		super(app);
	}

	private status(exists: boolean): { text: string; cls: string } {
		if (!exists) return { text: 'new', cls: 'is-new' };
		return this.settings.overwrite ? { text: 'overwrite', cls: 'is-overwrite' } : { text: 'exists, skip', cls: 'is-skip' };
	}

	onOpen() {
		const { contentEl, settings, plan, action } = this;
		this.modalEl.addClass('vault-transfer-preview');
		this.setTitle(action === 'copy' ? 'Preview copy' : action === 'move' ? 'Preview move' : 'Preview transfer');

		const targets = [...new Set(plan.map((planned) => planned.target))];
		const body = contentEl.createDiv({ cls: 'vault-transfer-preview-body' });
		for (const target of targets) {
			const rows = plan.filter((planned) => planned.target === target);
			const section = body.createDiv({ cls: 'vault-transfer-preview-vault' });
			const header = section.createDiv({ cls: 'vault-transfer-preview-header' });
			header.createSpan({ text: targetName(target), cls: 'vault-transfer-preview-name' });
			const conflicts = rows.filter((planned) => planned.exists).length;
			header.createSpan({
				text: `${rows.length} file${rows.length === 1 ? '' : 's'}${conflicts > 0 ? ` · ${conflicts} already there` : ''}`,
				cls: 'vault-transfer-preview-count',
			});

			for (const planned of rows) {
				const row = section.createDiv({ cls: 'vault-transfer-preview-row' });
				if (planned.pathInVault === null) {
					row.createSpan({ text: planned.file.path, cls: 'vault-transfer-preview-path' });
					row.createSpan({ text: 'vault skipped', cls: 'vault-transfer-badge is-skip' });
					continue;
				}
				row.createSpan({ text: planned.pathInVault, cls: 'vault-transfer-preview-path' });
				const status = this.status(planned.exists);
				row.createSpan({ text: status.text, cls: `vault-transfer-badge ${status.cls}` });
				for (const attachment of planned.attachments) {
					const sub = section.createDiv({ cls: 'vault-transfer-preview-row is-attachment' });
					sub.createSpan({ text: `↳ ${attachment.pathInVault}`, cls: 'vault-transfer-preview-path' });
					const attachmentStatus = this.status(attachment.exists);
					sub.createSpan({ text: attachmentStatus.text, cls: `vault-transfer-badge ${attachmentStatus.cls}` });
				}
			}
		}

		const notes = contentEl.createDiv({ cls: 'vault-transfer-hint' });
		for (const shown of action ? [action] : (['copy', 'move'] as TransferAction[])) {
			notes.createDiv({ text: actionNote(settings, shown) });
		}
		const skipped = plan.some((planned) => planned.pathInVault === null || (planned.exists && !settings.overwrite));
		if (skipped && action !== 'copy') notes.createDiv({ text: 'Files skipped in any vault keep their original unchanged.' });

		addActionButtons(
			this,
			settings,
			(chosen) => {
				this.settle(chosen);
				this.close();
			},
			action,
		);
	}
}

export interface PluginChanges {
	copies: PluginCopy[];
	removals: PluginRemoval[];
}

/** Chooses plugins and vaults, then shows per vault what each copy (and removal) does, before anything is written. */
export class PluginCopyModal extends PromiseModal<PluginChanges> {
	private chosenPlugins: Set<string>;
	private chosenTargets: Set<string>;
	private filter = '';
	/** Never remembered: a clean-up has to be asked for every time. */
	private removeOthers = false;
	/** Set while the review is showing, so ←/→ switch its vault tabs. */
	private stepTab: ((step: number) => void) | null = null;

	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private plugins: InstalledPlugin[],
		private plan: (plugins: InstalledPlugin[], targets: TargetVault[]) => PluginCopy[],
		private planRemovals: (keep: Set<string>, targets: TargetVault[]) => PluginRemoval[],
		/** This plugin's own id: offered for removal like any other, but not ticked. */
		private selfId: string,
	) {
		super(app);
		const ids = new Set(plugins.map((plugin) => plugin.id));
		const paths = new Set(settings.targets.map((target) => target.path));
		this.chosenPlugins = new Set(settings.lastPlugins.filter((id) => ids.has(id)));
		this.chosenTargets = new Set(settings.targets.length === 1 ? [...paths] : settings.lastSelected.filter((selected) => paths.has(selected)));
	}

	onOpen() {
		this.modalEl.addClass('vault-transfer-picker', 'vault-transfer-plugins');
		this.scope.register([], 'ArrowRight', () => {
			this.stepTab?.(1);
			return this.stepTab === null;
		});
		this.scope.register([], 'ArrowLeft', () => {
			this.stepTab?.(-1);
			return this.stepTab === null;
		});
		this.showChoice();
	}

	private showChoice() {
		const { contentEl, settings } = this;
		this.stepTab = null;
		contentEl.empty();
		this.setTitle('Copy plugins to other vaults');
		contentEl.createEl('p', {
			text: 'Only the plugin files are copied. Settings and data (data.json) stay in this vault, and nothing is turned on or off in the target.',
			cls: 'vault-transfer-hint',
		});

		let next: { setDisabled: (disabled: boolean) => unknown } | null = null;
		const refresh = () => next?.setDisabled(this.chosenPlugins.size === 0 || this.chosenTargets.size === 0);

		const shownPlugins = () =>
			sortPlugins(
				this.plugins.filter((plugin) => plugin.name.toLowerCase().includes(this.filter) || plugin.id.includes(this.filter)),
				settings.pluginSort,
				(plugin) => plugin,
			);
		/** Acts on the filtered list only, so "filter, then All" picks exactly what is visible. */
		const tickShown = (value: boolean) => {
			for (const plugin of shownPlugins()) {
				if (value) this.chosenPlugins.add(plugin.id);
				else this.chosenPlugins.delete(plugin.id);
			}
			renderPlugins();
			refresh();
		};
		new Setting(contentEl)
			.setName('Plugins')
			.setHeading()
			.addSearch((search) =>
				search.setPlaceholder('Filter').setValue(this.filter).onChange((value) => {
					this.filter = value.toLowerCase();
					renderPlugins();
				}),
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption('name', 'By name')
					.addOption('updated', 'Recently updated')
					.setValue(settings.pluginSort)
					.onChange((value) => {
						settings.pluginSort = value === 'updated' ? 'updated' : 'name';
						renderPlugins();
					}),
			)
			.addButton((button) => button.setButtonText('All').setTooltip('Tick every plugin shown').onClick(() => tickShown(true)))
			.addButton((button) => button.setButtonText('None').setTooltip('Untick every plugin shown').onClick(() => tickShown(false)));
		const pluginList = contentEl.createDiv({ cls: 'vault-transfer-targets vault-transfer-scroll' });
		const renderPlugins = () => {
			pluginList.empty();
			const shown = shownPlugins();
			if (shown.length === 0) pluginList.createEl('p', { text: this.plugins.length === 0 ? 'No community plugins installed in this vault.' : 'No plugin matches.', cls: 'vault-transfer-hint' });
			for (const plugin of shown) {
				new Setting(pluginList)
					.setName(plugin.name)
					.setDesc(`${plugin.id} · ${plugin.version} · updated ${formatUpdated(plugin.updated)}`)
					.addToggle((toggle) =>
						toggle.setValue(this.chosenPlugins.has(plugin.id)).onChange((value) => {
							if (value) this.chosenPlugins.add(plugin.id);
							else this.chosenPlugins.delete(plugin.id);
							refresh();
						}),
					);
			}
		};
		renderPlugins();

		new Setting(contentEl).setName('Target vaults').setHeading();
		const targetList = contentEl.createDiv({ cls: 'vault-transfer-targets' });
		for (const target of settings.targets) {
			new Setting(targetList)
				.setName(targetName(target))
				.setDesc(target.path)
				.addToggle((toggle) =>
					toggle.setValue(this.chosenTargets.has(target.path)).onChange((value) => {
						if (value) this.chosenTargets.add(target.path);
						else this.chosenTargets.delete(target.path);
						refresh();
					}),
				);
		}

		new Setting(contentEl)
			.setName('Remove other plugins from target vaults')
			.setDesc('Destructive. Plugins in the chosen vaults that are not ticked above are moved to that vault\'s .trash, with their settings. Plugins you are copying stay as they are. You confirm every removal on the next screen.')
			.setClass('vault-transfer-danger')
			.addToggle((toggle) =>
				toggle.setValue(this.removeOthers).onChange((value) => {
					this.removeOthers = value;
				}),
			);

		new Setting(contentEl)
			.setClass('vault-transfer-buttons')
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((button) => {
				next = button;
				button.setButtonText('Review').setCta().onClick(() => this.showReview());
			});
		refresh();
	}

	private showReview() {
		const { contentEl, settings } = this;
		settings.lastPlugins = [...this.chosenPlugins];
		const targets = settings.targets.filter((target) => this.chosenTargets.has(target.path));
		const plan = this.plan(
			this.plugins.filter((plugin) => this.chosenPlugins.has(plugin.id)),
			targets,
		);
		// Ticking a plugin on the first screen is the yes; only a downgrade needs a second one.
		const selected = new Set(plan.filter((copy) => copy.status !== 'newer'));
		const removals = this.removeOthers ? this.planRemovals(this.chosenPlugins, targets) : [];
		const removing = new Set(removals.filter((removal) => removal.plugin.id !== this.selfId));

		contentEl.empty();
		this.setTitle('Review plugin changes');
		const tabBar = contentEl.createDiv({ cls: 'vault-transfer-tabs' });
		const body = contentEl.createDiv({ cls: 'vault-transfer-preview-body' });
		let confirm: { setDisabled: (disabled: boolean) => unknown } | null = null;
		let confirmButton: ButtonComponent | null = null;
		const tabRefreshers: (() => void)[] = [];
		const refresh = () => {
			tabRefreshers.forEach((update) => update());
			confirm?.setDisabled(selected.size === 0 && removing.size === 0);
			if (!confirmButton) return;
			confirmButton.setButtonText(removing.size > 0 ? `Copy and remove ${removing.size} plugin${removing.size === 1 ? '' : 's'}` : 'Copy plugins');
			if (removing.size > 0) confirmButton.removeCta().setDestructive();
			else confirmButton.removeDestructive().setCta();
		};

		/** A titled list whose header toggle ticks or unticks every row in it. */
		const addGroup = <T,>(
			parent: HTMLElement,
			title: string,
			items: T[],
			chosen: Set<T>,
			row: (item: T, setting: Setting) => void,
			danger = false,
		) => {
			const toggles: ToggleComponent[] = [];
			let all: ToggleComponent | null = null;
			let syncing = false;
			const syncAll = () => {
				syncing = true;
				all?.setValue(items.length > 0 && items.every((item) => chosen.has(item)));
				syncing = false;
			};
			const header = new Setting(parent).setName(title).setHeading().setClass('vault-transfer-group-header');
			if (danger) header.settingEl.addClass('vault-transfer-danger');
			if (items.length === 0) {
				header.setDesc('Nothing here.');
				return;
			}
			header.setDesc('Toggle to tick or untick the whole list.').addToggle((toggle) => {
				all = toggle;
				toggle.onChange((value) => {
					if (syncing) return;
					items.forEach((item, index) => {
						if (value) chosen.add(item);
						else chosen.delete(item);
						toggles[index]?.setValue(value);
					});
					refresh();
				});
			});
			for (const item of items) {
				const setting = new Setting(parent);
				row(item, setting);
				setting.addToggle((toggle) => {
					toggles.push(toggle);
					toggle.setValue(chosen.has(item)).onChange((value) => {
						if (value) chosen.add(item);
						else chosen.delete(item);
						setting.settingEl.toggleClass('is-removing', danger && value);
						syncAll();
						refresh();
					});
				});
				setting.settingEl.toggleClass('is-removing', danger && chosen.has(item));
			}
			syncAll();
		};

		const panels: HTMLElement[] = [];
		const tabs: HTMLElement[] = [];
		const show = (index: number) => {
			panels.forEach((panel, i) => panel.toggleClass('is-hidden', i !== index));
			tabs.forEach((tab, i) => tab.toggleClass('is-active', i === index));
		};
		targets.forEach((target, index) => {
			const copies = sortPlugins(plan.filter((copy) => copy.target === target), settings.pluginSort, (copy) => copy.plugin);
			const targetRemovals = sortPlugins(removals.filter((removal) => removal.target === target), settings.pluginSort, (removal) => removal.plugin);
			const tab = tabBar.createEl('button', { cls: 'vault-transfer-tab' });
			tab.addEventListener('click', () => show(index));
			tabs.push(tab);
			tabRefreshers.push(() => {
				const copying = copies.filter((copy) => selected.has(copy)).length;
				const removingHere = targetRemovals.filter((removal) => removing.has(removal)).length;
				tab.setText(`${targetName(target)} · ${copying} copy${this.removeOthers ? ` · ${removingHere} remove` : ''}`);
			});

			const panel = body.createDiv({ cls: 'vault-transfer-preview-vault' });
			panels.push(panel);
			addGroup(panel, `Copy to ${targetName(target)}`, copies, selected, (copy, setting) =>
				setting.setName(copy.plugin.name).setDesc(describePluginCopy(copy)).setClass(`vault-transfer-plugin-${copy.status}`),
			);
			if (this.removeOthers) {
				addGroup(
					panel,
					`Remove from ${targetName(target)} (not in your list)`,
					targetRemovals,
					removing,
					(removal, setting) => {
						const isSelf = removal.plugin.id === this.selfId;
						setting
							.setName(removal.plugin.name)
							.setDesc(`${removal.plugin.id} · ${removal.plugin.version} · updated ${formatUpdated(removal.plugin.updated)}${isSelf ? ' · this plugin, kept unless you tick it' : ''}`)
							.setClass('vault-transfer-plugin-remove');
					},
					true,
				);
			}
		});
		this.stepTab = (step) => {
			const current = tabs.findIndex((tab) => tab.hasClass('is-active'));
			show(Math.min(Math.max(current + step, 0), tabs.length - 1));
		};
		show(0);

		contentEl.createEl('p', {
			text: removals.length > 0
				? 'Removed plugins go to each vault\'s .trash folder, so you can restore them. If a target vault is open in another window, reload it afterwards.'
				: 'If a target vault is open in another window, reload it to load the copied plugins.',
			cls: 'vault-transfer-hint',
		});

		new Setting(contentEl)
			.setClass('vault-transfer-buttons')
			.addButton((button) => button.setButtonText('Back').onClick(() => this.showChoice()))
			.addButton((button) => {
				confirm = button;
				confirmButton = button;
				button.onClick(() => {
					this.settle({ copies: plan.filter((copy) => selected.has(copy)), removals: removals.filter((removal) => removing.has(removal)) });
					this.close();
				});
			});
		refresh();
	}
}
