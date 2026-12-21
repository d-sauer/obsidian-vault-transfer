import { App, PluginSettingTab, Setting, normalizePath } from 'obsidian';
import type VaultTransferPlugin from './main';

export interface VaultTransferSettings {
	rootDirectory: string;
    outputVault: string;
    outputFolder: string;
    createLink: boolean;
    deleteOriginal: boolean; //takes precedence over createLink and tagToAssign
  	tagToAssign: string; //only relevant deleteOriginal is false
    overwrite: boolean; //if set to false => skip file if it already exists
    recreateTree: boolean; //if set to true => recreate the folder structure in the new vault
    removePath: string[]; //allow to remove parts of the path, separate in the settings by space/comma
}

export const DEFAULT_SETTINGS: VaultTransferSettings = {
	rootDirectory: '',
    outputVault: '',
    outputFolder: '',
    createLink: true,
    deleteOriginal: false,
  	tagToAssign:"",
    overwrite: false,
    recreateTree: false,
    removePath: []
}

export function unixNormalizePath(path: string): string {
    const normalized = normalizePath(path);
    // Check if running on a Unix-like system and path had a leading slash
    if (path.startsWith('/') && !normalized.startsWith('/')) {
        return '/' + normalized;
    }
    return normalized;
}


export class SettingTab extends PluginSettingTab {
    plugin: VaultTransferPlugin;

    constructor(app: App, plugin: VaultTransferPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();

        new Setting(containerEl).setName('Path').setHeading();

        new Setting(containerEl)
            .setName('Output vault')
            .setDesc('The full file path to the other vault root folder.')
            .addText(text => text
                .setPlaceholder('C:/MyVault')
                .setValue(this.plugin.settings.outputVault)
                .onChange(async (value) => {
                    this.plugin.settings.outputVault = unixNormalizePath(value);
                    await this.plugin.saveSettings();
                })
            );

		new Setting(containerEl)
			.setName('Root directory of vaults')
			.setDesc('The full file path to the directory containing all vaults.')
			.addText(text => text
				.setPlaceholder('C:/AllMyVaults')
				.setValue(this.plugin.settings.rootDirectory)
				.onChange(async (value) => {
					this.plugin.settings.rootDirectory = unixNormalizePath(value);
					await this.plugin.saveSettings();
				})
			);
        new Setting(containerEl)
            .setName('Recreate folder structure')
            .setDesc('If set to true, the folder structure of the original file will be recreated in the new vault.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.recreateTree)
                .onChange(async (value) => {
                    this.plugin.settings.recreateTree = value;
                    this.display();
                    await this.plugin.saveSettings();
                })
            );

        if (this.plugin.settings.recreateTree) {
            new Setting(containerEl)
                .setName('Remove folders from path')
                .setDesc('Removes the specified folders from the output path, if present. Separate folders by using a comma or a new line. Names are case insensitive.')
                .addTextArea(text =>
                    text
                        .setPlaceholder('RemoveThisFolder, AndThis')
                        .setValue(this.plugin.settings.removePath.join(', '))
                        .onChange(async (value) => {
                            const rawPaths = value.split(/[,\n]/);
                            const cleanPaths: string[] = [];
                            // Remove empty strings, and clean up paths
                            for (const path of rawPaths) {
                                const trimmedPath = path.trim();
                                if (trimmedPath == "") {
                                    continue;
                                }
                                cleanPaths.push(unixNormalizePath(trimmedPath));
                            }

                            this.plugin.settings.removePath = cleanPaths;
                            await this.plugin.saveSettings();
                        })
                );
        }

        new Setting(containerEl).setName('Original file').setHeading();

        new Setting(containerEl)
            .setName('Delete original')
            .setDesc('Delete the original after it was copied, following your "Deleted files" preference. A folder is only deleted when every file in it was copied.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.deleteOriginal)
                .onChange(async (value) => {
                    this.plugin.settings.deleteOriginal = value;
                    await this.plugin.saveSettings();
                    this.display();
                })
            );

        if (!this.plugin.settings.deleteOriginal) {
            new Setting(containerEl)
                .setName('Create link')
                .setDesc('Replace the contents of a transferred note with a link to its copy in the other vault. If off, the note is left unchanged. Other files are never replaced.')
                .addToggle(toggle => toggle
                    .setValue(this.plugin.settings.createLink)
                    .onChange(async (value) => {
                        this.plugin.settings.createLink = value;
                        await this.plugin.saveSettings();
                        this.display();
                    })
                );
        }

	    if (!this.plugin.settings.deleteOriginal) {
	      new Setting(containerEl).setName("Tag to assign").setDesc(
	        "Add a tag to be assigned automatically to the original note after transfer (without `#`)"
	      ).addText(
	        (tag) => tag.setPlaceholder("Transferred").setValue(this.plugin.settings.tagToAssign).onChange(async (value) => {
	          this.plugin.settings.tagToAssign = value.trim();
	          await this.plugin.saveSettings();
	        })
	      );
	    }
		
        new Setting(containerEl).setName('Other').setHeading();

        new Setting(containerEl)
            .setName('Overwrite')
            .setDesc('If set to false, the file will be skipped if it already exists in the other vault.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.overwrite)
                .onChange(async (value) => {
                    this.plugin.settings.overwrite = value;
                    await this.plugin.saveSettings();
                })
            );
    }
}
