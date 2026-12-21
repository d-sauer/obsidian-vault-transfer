import { FileSystemAdapter, Plugin } from 'obsidian';
import { addCommands, addMenuCommands } from './commands';
import { migrateSettings, SettingTab, unixNormalizePath, VaultTransferSettings } from './settings';

export default class VaultTransferPlugin extends Plugin {
	settings!: VaultTransferSettings;

	async onload() {
		await this.loadSettings();

		addCommands(this);
		addMenuCommands(this);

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
