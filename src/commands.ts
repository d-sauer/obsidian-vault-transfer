import { readdirSync } from 'fs';
import { posix as path } from 'path';
import { Menu, TAbstractFile, TFile, TFolder } from 'obsidian';
import type VaultTransferPlugin from './main';
import { insertLinkToOtherVault, showErrorIfSettingsInvalid, transferFolder, transferNote } from './transfer';
import { FolderSuggestModal, VaultSelectionModal } from './modals';
import { unixNormalizePath } from './settings';

export interface Folder {
	absPath: string;
	relPath: string;
}

export function addCommands(plugin: VaultTransferPlugin) {
	plugin.addCommand({
		id: 'transfer-note-to-vault-list',
		name: 'Transfer current note to other vault: From list',
		checkCallback: (checking) => {
			if (!plugin.app.workspace.getActiveFile()) return false;
			if (!checking) new VaultSelectionModal(plugin.app, plugin, plugin.settings.rootDirectory).open();
			return true;
		},
	});

	plugin.addCommand({
		id: 'transfer-note-to-vault',
		name: 'Transfer current note to other vault: From settings',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (!file) return false;
			if (!checking) void transferNote(plugin.app, file, plugin.settings, { editor });
			return true;
		},
	});

	plugin.addCommand({
		id: 'insert-link-to-note-in-vault',
		name: 'Insert link to current note in other vault',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (!file) return false;
			if (!checking) insertLinkToOtherVault(editor, file, plugin.settings);
			return true;
		},
	});
}

/** Every folder of the target vault (nested ones too), skipping hidden folders such as `.obsidian`. */
function listTargetFolders(vaultRoot: string): Folder[] {
	const folders: Folder[] = [];
	const walk = (relDir: string) => {
		for (const entry of readdirSync(path.join(vaultRoot, relDir), { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
			const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
			folders.push({ absPath: path.join(vaultRoot, relPath), relPath });
			walk(relPath);
		}
	};
	walk('');
	return folders.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function transferFile(plugin: VaultTransferPlugin, file: TAbstractFile) {
	if (file instanceof TFolder) {
		void transferFolder(plugin.app, file, plugin.settings);
	} else if (file instanceof TFile) {
		void transferNote(plugin.app, file, plugin.settings);
	}
}

function openFolderPicker(plugin: VaultTransferPlugin, file: TAbstractFile) {
	if (showErrorIfSettingsInvalid(plugin.settings)) return;
	const vaultRoot = unixNormalizePath(plugin.settings.outputVault);
	const folders = listTargetFolders(vaultRoot);
	folders.unshift({ absPath: vaultRoot, relPath: `${path.basename(vaultRoot)} (vault root)` });
	folders.push({ absPath: '', relPath: 'Create new folder' });
	new FolderSuggestModal(plugin, folders, file).open();
}

/**
 * Add a command under the file menu to transfer the current file or folder to another vault.
 * If a folder is selected, all files in the folder will be transferred.
 */
export function addMenuCommands(plugin: VaultTransferPlugin) {
	plugin.registerEvent(
		plugin.app.workspace.on('file-menu', (menu, file) => {
			menu.addItem((item) => {
				item.setTitle('Vault transfer').setIcon('arrow-right-circle');
				// setSubmenu() exists at runtime but is still missing from the public API types.
				const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
				submenu.addItem((subitem) => {
					subitem.setTitle('Transfer').setIcon('arrow-right-circle').onClick(() => transferFile(plugin, file));
				});
				submenu.addItem((subitem) => {
					subitem.setTitle('Transfer to...').setIcon('folder-output').onClick(() => openFolderPicker(plugin, file));
				});
			});
		}),
	);
}
