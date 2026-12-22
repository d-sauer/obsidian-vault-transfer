import { Menu, TAbstractFile, TFile, TFolder } from 'obsidian';
import type VaultTransferPlugin from './main';
import { FolderPromptModal, PluginCopyModal, PreviewModal, TargetChoice, TargetChoiceModal, TargetPickerModal } from './modals';
import { copyPlugin, listInstalledPlugins, planPluginCopies, planPluginRemovals, removePlugins } from './plugins';
import { TargetVault, targetName, TransferAction } from './settings';
import { insertLinks, PlannedCopy, transfer } from './transfer';
import { showNotice } from './utils';

function requireTargets(plugin: VaultTransferPlugin): TargetVault[] | null {
	if (plugin.settings.targets.length === 0) {
		showNotice('Add a target vault first: Settings → Vault Transfer (local).');
		return null;
	}
	return plugin.settings.targets;
}

/** Asks which vaults to use and whether to copy or move, remembering both and the preview toggle. */
async function chooseTargets(plugin: VaultTransferPlugin, items: TAbstractFile[], purpose: 'transfer' | 'link' = 'transfer'): Promise<TargetChoice | null> {
	if (!requireTargets(plugin)) return null;
	const chosen = await new TargetPickerModal(plugin.app, plugin.settings, items, purpose).ask();
	if (chosen && chosen.targets.length > 0) {
		plugin.settings.lastSelected = chosen.targets.map((target) => target.path);
	}
	await plugin.saveSettings();
	return chosen && chosen.targets.length > 0 ? chosen : null;
}

function preview(plugin: VaultTransferPlugin) {
	return async (plan: PlannedCopy[], action: TransferAction | null) => {
		return new PreviewModal(plugin.app, plugin.settings, plan, action).ask();
	};
}

export async function transferItems(plugin: VaultTransferPlugin, items: TAbstractFile[]) {
	const chosen = await chooseTargets(plugin, items);
	if (!chosen) return;
	await transfer(plugin.app, {
		items,
		targets: chosen.targets,
		action: chosen.action,
		settings: plugin.settings,
		confirm: plugin.settings.preview ? preview(plugin) : undefined,
		askFolder: (target, item) => new FolderPromptModal(plugin.app, target, item).ask(),
	});
}

/** No checklist screen on this path, so the preview always shows and offers Copy and Move. */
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
		action: null,
		settings: plugin.settings,
		fixedFolder: folder,
		confirm: preview(plugin),
		askFolder: () => Promise.resolve(null),
	});
}

async function copyPlugins(plugin: VaultTransferPlugin) {
	if (!requireTargets(plugin)) return;
	const configDir = plugin.app.vault.configDir;
	const installed = listInstalledPlugins(plugin.currentVaultPath(), configDir);
	const chosen = await new PluginCopyModal(
		plugin.app,
		plugin.settings,
		installed,
		(plugins, targets) => planPluginCopies(plugins, targets, configDir),
		(keep, targets) => planPluginRemovals(keep, targets, configDir),
		plugin.manifest.id,
	).ask();
	await plugin.saveSettings();
	if (!chosen || (chosen.copies.length === 0 && chosen.removals.length === 0)) return;

	const lines: string[] = [];
	for (const target of [...new Set([...chosen.copies, ...chosen.removals].map((change) => change.target))]) {
		const copies = chosen.copies.filter((copy) => copy.target === target);
		let copied = 0;
		for (const copy of copies) if ((await copyPlugin(copy)) === 'copied') copied++;
		const removals = chosen.removals.filter((removal) => removal.target === target);
		const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-');
		const { removed } = await removePlugins(removals, configDir, stamp);
		const parts = [`${copied} of ${copies.length} plugins copied`];
		if (removals.length > 0) parts.push(`${removed} of ${removals.length} removed to .trash`);
		lines.push(`${targetName(target)}: ${parts.join(', ')}`);
	}
	showNotice(lines.join('\n'));
}

export function addCommands(plugin: VaultTransferPlugin) {
	plugin.addCommand({
		id: 'copy-plugins-to-vaults',
		name: 'Copy plugins to other vaults',
		callback: () => void copyPlugins(plugin),
	});

	plugin.addCommand({
		id: 'transfer-note-to-vault',
		name: 'Transfer current note to other vaults',
		checkCallback: (checking) => {
			const file = plugin.app.workspace.getActiveFile();
			if (!file) return false;
			if (!checking) void transferItems(plugin, [file]);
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
				void chooseTargets(plugin, [file], 'link').then((chosen) => {
					if (chosen) insertLinks(editor, file, chosen.targets);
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
