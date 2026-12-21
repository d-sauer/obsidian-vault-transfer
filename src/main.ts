import { FileSystemAdapter, Plugin } from 'obsidian';
import { addCommands, addMenuCommands, transferItems } from './commands';
import { showNotice } from './utils';
import { migrateSettings, SettingTab, unixNormalizePath, VaultTransferSettings } from './settings';

export default class VaultTransferPlugin extends Plugin {
	settings!: VaultTransferSettings;

	async onload() {
		await this.loadSettings();

		addCommands(this);
		addMenuCommands(this);

		this.addRibbonIcon('folder-output', 'Copy or move current note to other vaults', () => {
			const file = this.app.workspace.getActiveFile();
			if (file) void transferItems(this, [file], this.app.workspace.activeEditor?.editor);
			else showNotice('Open a note to transfer it.');
		});

		this.addSettingTab(new SettingTab(this.app, this));
	}

	currentVaultPath(): string {
		const adapter = this.app.vault.adapter;
		return adapter instanceof FileSystemAdapter ? unixNormalizePath(adapter.getBasePath()) : '';
	}

	async loadSettings() {
		this.settings = migrateSettings((await this.loadData()) as Record<string, unknown> | null);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
