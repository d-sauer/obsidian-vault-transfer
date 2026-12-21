import { existsSync } from 'fs';
import { homedir } from 'os';
import { posix as path } from 'path';
import { App, FuzzySuggestModal, normalizePath, PluginSettingTab, SettingDefinitionItem } from 'obsidian';
import type VaultTransferPlugin from './main';
import { listKnownVaults } from './vaults';
import { showNotice } from './utils';

export interface TargetVault {
	/** Absolute path of the target vault's root folder. */
	path: string;
	/** Folder inside the target used when the note's own folder is not found there; empty means ask. */
	defaultFolder: string;
}

export interface VaultTransferSettings {
	targets: TargetVault[];
	/** Paths of the targets ticked last time, so the picker starts with them. */
	lastSelected: string[];
	deleteOriginal: boolean; //takes precedence over createLink and tagToAssign
	createLink: boolean;
	tagToAssign: string;
	addSourceInfo: boolean;
	overwrite: boolean; //if set to false => skip file if it already exists
	/** Plugin ids ticked last time in "Copy plugins to other vaults". */
	lastPlugins: string[];
	/** Last state of the transfer screen's preview toggle. */
	preview: boolean;
}

export const DEFAULT_SETTINGS: VaultTransferSettings = {
	targets: [],
	lastSelected: [],
	deleteOriginal: false,
	createLink: true,
	tagToAssign: '',
	addSourceInfo: true,
	overwrite: false,
	preview: false,
	lastPlugins: [],
};

/** Settings saved by 1.3.0 had one output vault and folder; carry them over as the first target. */
export function migrateSettings(saved: Record<string, unknown> | null): VaultTransferSettings {
	const settings: VaultTransferSettings = Object.assign({}, DEFAULT_SETTINGS, saved);
	const legacyVault = typeof saved?.outputVault === 'string' ? saved.outputVault.trim() : '';
	if (settings.targets.length === 0 && legacyVault !== '') {
		const legacyFolder = typeof saved?.outputFolder === 'string' ? saved.outputFolder : '';
		settings.targets = [{ path: unixNormalizePath(legacyVault), defaultFolder: normalizeFolder(legacyFolder) }];
	}
	for (const key of ['outputVault', 'outputFolder', 'rootDirectory', 'recreateTree', 'removePath', 'moveToSystemTrash']) {
		delete (settings as unknown as Record<string, unknown>)[key];
	}
	return settings;
}

export function unixNormalizePath(value: string): string {
	const normalized = normalizePath(value);
	// normalizePath drops the leading slash of absolute macOS and Linux paths.
	if (value.startsWith('/') && !normalized.startsWith('/')) {
		return '/' + normalized;
	}
	return normalized;
}

/** A folder inside a vault: no leading or trailing slash, "" for the vault root. */
export function normalizeFolder(value: string): string {
	const normalized = normalizePath(value.trim());
	return normalized === '/' ? '' : normalized.replace(/^\/+|\/+$/g, '');
}

export function targetName(target: TargetVault): string {
	return path.basename(target.path);
}

interface VaultChoice {
	path: string;
	label: string;
}

/** Offers the vaults Obsidian knows, plus whatever path the user types. */
class AddVaultModal extends FuzzySuggestModal<VaultChoice> {
	constructor(
		app: App,
		private vaults: string[],
		private onPick: (vaultPath: string) => void,
	) {
		super(app);
		this.setPlaceholder('Choose one of your vaults, or paste the full path of a vault folder');
	}

	getItems(): VaultChoice[] {
		const choices = this.vaults.map((vault) => ({ path: vault, label: `${path.basename(vault)} — ${vault}` }));
		const typed = this.inputEl.value.trim();
		if (/^([a-zA-Z]:)?[\\/]/.test(typed) || typed.startsWith('~')) {
			choices.push({ path: typed, label: `Use path “${typed}”` });
		}
		return choices;
	}

	getItemText(item: VaultChoice): string {
		return item.label;
	}

	onChooseItem(item: VaultChoice): void {
		this.onPick(item.path);
	}
}

type ToggleKey = 'deleteOriginal' | 'createLink' | 'addSourceInfo' | 'overwrite';

export class SettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: VaultTransferPlugin,
	) {
		super(app, plugin);
	}

	private async addTarget(rawPath: string) {
		const vaultPath = unixNormalizePath(rawPath.trim().replace(/^~(?=\/|$)/, homedir()));
		const settings = this.plugin.settings;
		if (vaultPath === '' || !existsSync(vaultPath)) {
			showNotice(`Error: No folder at "${rawPath}".`);
			return;
		}
		if (vaultPath === this.plugin.currentVaultPath()) {
			showNotice('Error: That is the vault you are in.');
			return;
		}
		if (settings.targets.some((target) => target.path === vaultPath)) {
			showNotice(`${path.basename(vaultPath)} is already a target.`);
			return;
		}
		const configDir = this.app.vault.configDir;
		if (!existsSync(path.join(vaultPath, configDir))) {
			showNotice(`Note: ${vaultPath} has no ${configDir} folder; it may not be a vault yet.`);
		}
		settings.targets.push({ path: vaultPath, defaultFolder: '' });
		await this.plugin.saveSettings();
		this.update();
	}

	private openAddVault() {
		const taken = new Set([this.plugin.currentVaultPath(), ...this.plugin.settings.targets.map((target) => target.path)]);
		const vaults = listKnownVaults().filter((vault) => !taken.has(vault));
		new AddVaultModal(this.app, vaults, (vault) => void this.addTarget(vault)).open();
	}

	getControlValue(key: string): unknown {
		const settings = this.plugin.settings;
		const folderOf = /^defaultFolder:(\d+)$/.exec(key);
		if (folderOf) return settings.targets[Number(folderOf[1])]?.defaultFolder ?? '';
		return (settings as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown) {
		const settings = this.plugin.settings;
		const folderOf = /^defaultFolder:(\d+)$/.exec(key);
		if (folderOf) {
			const target = settings.targets[Number(folderOf[1])];
			if (target) target.defaultFolder = normalizeFolder(String(value));
		} else if (key === 'tagToAssign') {
			settings.tagToAssign = String(value).trim().replace(/^#/, '');
		} else {
			settings[key as ToggleKey] = Boolean(value);
		}
		await this.plugin.saveSettings();
		if (key === 'deleteOriginal') this.update();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const settings = this.plugin.settings;
		const keeping = () => !settings.deleteOriginal;
		return [
			{
				type: 'list',
				heading: 'Target vaults',
				emptyState: 'No target vaults yet. Use + to add one.',
				addItem: { name: 'Add target vault', action: () => this.openAddVault() },
				onDelete: (index) => {
					settings.targets.splice(index, 1);
					void this.plugin.saveSettings().then(() => this.update());
				},
				items: settings.targets.map((target, index) => ({
					id: target.path,
					name: targetName(target),
					desc: `${target.path}. Default folder, used when the note's own folder is not in this vault (empty: ask):`,
					control: { type: 'text', key: `defaultFolder:${index}`, placeholder: 'Ask each time' },
				})),
			},
			{
				type: 'group',
				heading: 'Original after transfer',
				items: [
					{
						name: 'Delete original',
						desc: 'Move the original to the trash once every chosen vault has a copy, following your "Deleted files" preference.',
						control: { type: 'toggle', key: 'deleteOriginal' },
					},
					{
						name: 'Replace with link',
						desc: "Replace the original note's contents with links to its copies. Images and other files are never replaced.",
						visible: keeping,
						control: { type: 'toggle', key: 'createLink' },
					},
					{
						name: 'Tag to assign',
						desc: 'Added to the original note\'s "tags" property, without #. Leave empty for none.',
						visible: keeping,
						control: { type: 'text', key: 'tagToAssign', placeholder: 'transferred' },
					},
				],
			},
			{
				type: 'group',
				heading: 'Copies',
				items: [
					{
						name: 'Add source properties',
						desc: 'Add "source_vault", "source_path" and "transferred" properties to each copied note.',
						control: { type: 'toggle', key: 'addSourceInfo' },
					},
					{
						name: 'Overwrite existing files',
						desc: 'Replace files that already exist in a target. If off, they are skipped and reported.',
						control: { type: 'toggle', key: 'overwrite' },
					},
				],
			},
		];
	}
}
