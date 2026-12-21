import { Editor, Menu, TAbstractFile, TFile, TFolder } from 'obsidian';
import type VaultTransferPlugin from './main';
import { FolderPromptModal, PreviewModal, TargetChoiceModal, TargetPickerModal } from './modals';
import { TargetVault } from './settings';
import { insertLinks, PlannedCopy, transfer } from './transfer';
import { showNotice } from './utils';

function requireTargets(plugin: VaultTransferPlugin): TargetVault[] | null {
	if (plugin.settings.targets.length === 0) {
		showNotice('Add a target vault first: Settings → Vault Transfer (local).');
		return null;
	}
	return plugin.settings.targets;
}

/** Asks which vaults to use, remembering the choice and the preview toggle for next time. */
async function chooseTargets(plugin: VaultTransferPlugin, items: TAbstractFile[], purpose: 'transfer' | 'link' = 'transfer'): Promise<TargetVault[] | null> {
	if (!requireTargets(plugin)) return null;
	const chosen = await new TargetPickerModal(plugin.app, plugin.settings, items, purpose).ask();
	await plugin.saveSettings();
	if (!chosen || chosen.length === 0) return null;
	plugin.settings.lastSelected = chosen.map((target) => target.path);
	await plugin.saveSettings();
	return chosen;
}

function previewIfWanted(plugin: VaultTransferPlugin) {
	return plugin.settings.preview ? (plan: PlannedCopy[]) => new PreviewModal(plugin.app, plugin.settings, plan).ask().then((ok) => ok === true) : undefined;
}

export async function transferItems(plugin: VaultTransferPlugin, items: TAbstractFile[], editor?: Editor) {
	const targets = await chooseTargets(plugin, items);
	if (!targets) return;
	await transfer(plugin.app, {
		items,
		targets,
		settings: plugin.settings,
		editor,
		confirm: previewIfWanted(plugin),
		askFolder: (target, item) => new FolderPromptModal(plugin.app, target, item).ask(),
	});
}

async function transferToFolder(plugin: VaultTransferPlugin, items: TAbstractFile[]) {
	const targets = requireTargets(plugin);
	if (!targets) return;
	const target = targets.length === 1 ? targets[0] : await new TargetChoiceModal(plugin.app, targets).ask();
	if (!target) return;
	const folder = await new FolderPromptModal(plugin.app, target, items.length === 1 ? (items[0] ?? null) : null).ask();
	if (folder === null) return;
	await transfer(plugin.app, {
		items,
		targets: [target],
		settings: plugin.settings,
		fixedFolder: folder,
		confirm: previewIfWanted(plugin),
		askFolder: () => Promise.resolve(null),
	});
}

export function addCommands(plugin: VaultTransferPlugin) {
	plugin.addCommand({
		id: 'transfer-note-to-vault',
		name: 'Transfer current note to other vaults',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (!file) return false;
			if (!checking) void transferItems(plugin, [file], editor);
			return true;
		},
	});

	plugin.addCommand({
		id: 'transfer-note-to-folder',
		name: 'Transfer current note to a folder in another vault',
		checkCallback: (checking) => {
			const file = plugin.app.workspace.getActiveFile();
			if (!file) return false;
			if (!checking) void transferToFolder(plugin, [file]);
			return true;
		},
	});

	plugin.addCommand({
		id: 'insert-link-to-note-in-vault',
		name: 'Insert link to current note in other vaults',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (!file) return false;
			if (!checking) {
				void chooseTargets(plugin, [file], 'link').then((targets) => {
					if (targets) insertLinks(editor, file, targets);
				});
			}
			return true;
		},
	});
}

function addTransferItems(plugin: VaultTransferPlugin, menu: Menu, items: TAbstractFile[]) {
	const transferable = items.filter((item) => item instanceof TFile || item instanceof TFolder);
	if (transferable.length === 0) return;
	menu.addItem((item) => {
		item.setSection('action')
			.setTitle('Transfer to other vaults…')
			.setIcon('folder-output')
			.onClick(() => void transferItems(plugin, transferable));
	});
	menu.addItem((item) => {
		item.setSection('action')
			.setTitle('Transfer to a folder in another vault…')
			.setIcon('folder-tree')
			.onClick(() => void transferToFolder(plugin, transferable));
	});
}

export function addMenuCommands(plugin: VaultTransferPlugin) {
	plugin.registerEvent(plugin.app.workspace.on('file-menu', (menu, file) => addTransferItems(plugin, menu, [file])));
	plugin.registerEvent(plugin.app.workspace.on('files-menu', (menu, files) => addTransferItems(plugin, menu, files)));
}
