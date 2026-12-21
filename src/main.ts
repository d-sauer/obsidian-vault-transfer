import { Plugin } from 'obsidian';
import { addCommands, addMenuCommands } from './commands';
import { DEFAULT_SETTINGS, SettingTab, VaultTransferSettings } from './settings';

export default class VaultTransferPlugin extends Plugin {
	settings!: VaultTransferSettings;

	async onload() {
		await this.loadSettings();

		addCommands(this);
		addMenuCommands(this);

		this.addSettingTab(new SettingTab(this.app, this));
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<VaultTransferSettings> | null);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
