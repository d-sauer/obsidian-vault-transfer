import { mkdir } from 'fs/promises';
import { posix as path } from 'path';
import { App, FuzzySuggestModal, MarkdownView, Modal, Setting, TAbstractFile, TFile, TFolder } from 'obsidian';
import type VaultTransferPlugin from './main';
import type { Folder } from './commands';
import { unixNormalizePath } from './settings';
import { listPossibleVaults, transferFolder, transferNote } from './transfer';
import { showNotice } from './utils';

/** Sends a file or folder into an existing folder of the target vault. */
async function transferInto(plugin: VaultTransferPlugin, toTransfer: TAbstractFile, destinationDir: string) {
	if (toTransfer instanceof TFolder) {
		await transferFolder(plugin.app, toTransfer, plugin.settings, destinationDir);
	} else if (toTransfer instanceof TFile) {
		await transferNote(plugin.app, toTransfer, plugin.settings, {
			target: { baseDir: destinationDir, outputPath: path.join(destinationDir, toTransfer.name) },
		});
	}
}

/** Fuzzy modal where you can search a specific folder with the Path */
export class FolderSuggestModal extends FuzzySuggestModal<Folder> {
	constructor(
		private plugin: VaultTransferPlugin,
		private foldersList: Folder[],
		private toTransfer: TAbstractFile,
	) {
		super(plugin.app);
		this.setPlaceholder('Choose a folder in the target vault');
	}

	getItems(): Folder[] {
		return this.foldersList;
	}

	getItemText(item: Folder): string {
		return item.relPath;
	}

	onChooseItem(item: Folder): void {
		if (item.absPath.length === 0) {
			new CreateFolderModal(this.plugin, this.toTransfer).open();
		} else {
			void transferInto(this.plugin, this.toTransfer, item.absPath);
		}
	}
}

class CreateFolderModal extends Modal {
	private folderName = '';

	constructor(
		private plugin: VaultTransferPlugin,
		private toTransfer: TAbstractFile,
	) {
		super(plugin.app);
	}

	onOpen() {
		const { contentEl } = this;
		this.setTitle('Create new folder');
		new Setting(contentEl)
			.setName('Folder name')
			.setDesc('Created inside the output vault. Use "/" for nested folders.')
			.addText((text) =>
				text.setPlaceholder('Folder name').onChange((value) => {
					this.folderName = value;
				}),
			)
			.addButton((button) =>
				button
					.setButtonText('Create and transfer')
					.setCta()
					.onClick(() => void this.createAndTransfer()),
			);
	}

	private async createAndTransfer() {
		const name = unixNormalizePath(this.folderName.trim());
		if (name === '' || name === '/' || name.split('/').includes('..')) {
			showNotice('Error: Enter a folder name inside the output vault.');
			return;
		}
		const absPath = path.join(unixNormalizePath(this.plugin.settings.outputVault), name);
		try {
			await mkdir(absPath, { recursive: true });
		} catch (e) {
			showNotice(`Error creating folder ${absPath}:`, e);
			return;
		}
		this.close();
		await transferInto(this.plugin, this.toTransfer, absPath);
	}

	onClose() {
		this.contentEl.empty();
	}
}

export class VaultSelectionModal extends FuzzySuggestModal<string> {
	constructor(
		app: App,
		private plugin: VaultTransferPlugin,
		private rootDirectory: string,
	) {
		super(app);
		this.setPlaceholder('Choose the vault to transfer to');
	}

	getItems(): string[] {
		return listPossibleVaults(this.rootDirectory);
	}

	getItemText(item: string): string {
		return item;
	}

	onChooseItem(item: string): void {
		const settings = { ...this.plugin.settings, outputVault: path.join(unixNormalizePath(this.rootDirectory), item) };
		const editor = this.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null;
		const file = this.app.workspace.getActiveFile();
		if (file) {
			void transferNote(this.app, file, settings, { editor });
		} else {
			showNotice('No active file to transfer.');
		}
	}
}
