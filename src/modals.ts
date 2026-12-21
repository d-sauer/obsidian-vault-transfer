import { mkdir } from 'fs/promises';
import { posix as path } from 'path';
import { App, FuzzySuggestModal, Modal, Setting, TAbstractFile } from 'obsidian';
import { normalizeFolder, TargetVault, targetName, VaultTransferSettings } from './settings';
import { listVaultFolders } from './vaults';
import { showNotice } from './utils';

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
		if (!item.create) {
			this.settle(item.folder);
			return;
		}
		mkdir(path.join(this.target.path, item.folder), { recursive: true }).then(
			() => this.settle(item.folder),
			(e: unknown) => {
				showNotice(`Error creating folder ${item.folder} in ${targetName(this.target)}:`, e);
				this.settle(null);
			},
		);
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

/** Checklist of target vaults for one transfer; starts with the vaults chosen last time. */
export class TargetPickerModal extends Modal {
	private chosen: Set<string>;
	private resolve: (value: TargetVault[] | null) => void = () => {};
	private settled = false;

	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private items: TAbstractFile[],
	) {
		super(app);
		const known = new Set(settings.targets.map((target) => target.path));
		this.chosen = new Set(settings.lastSelected.filter((selected) => known.has(selected)));
	}

	ask(): Promise<TargetVault[] | null> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	private settle(value: TargetVault[] | null) {
		if (this.settled) return;
		this.settled = true;
		this.resolve(value);
	}

	private originalNote(): string {
		const { settings } = this;
		if (settings.deleteOriginal) return 'The original is moved to the trash once every chosen vault has a copy.';
		const parts = [settings.createLink ? 'replaced with links to the copies' : 'left as it is'];
		if (settings.tagToAssign.trim() !== '') parts.push(`tagged “${settings.tagToAssign.trim()}”`);
		return `The original is ${parts.join(' and ')}.`;
	}

	onOpen() {
		const { contentEl } = this;
		this.modalEl.addClass('vault-transfer-picker');
		const subject = this.items.length === 1 && this.items[0] ? describeItem(this.items[0]) : `${this.items.length} items`;
		this.setTitle(`Transfer ${subject} to…`);

		const list = contentEl.createDiv({ cls: 'vault-transfer-targets' });
		let transferButton: { setDisabled: (disabled: boolean) => unknown } | null = null;
		const refresh = () => transferButton?.setDisabled(this.chosen.size === 0);

		for (const target of this.settings.targets) {
			new Setting(list)
				.setName(targetName(target))
				.setDesc(target.defaultFolder !== '' ? `${target.path} · default folder ${target.defaultFolder}` : target.path)
				.addToggle((toggle) =>
					toggle.setValue(this.chosen.has(target.path)).onChange((value) => {
						if (value) this.chosen.add(target.path);
						else this.chosen.delete(target.path);
						refresh();
					}),
				);
		}

		contentEl.createEl('p', { text: this.originalNote(), cls: 'vault-transfer-hint' });

		new Setting(contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton((button) => {
				transferButton = button;
				button
					.setButtonText(this.settings.deleteOriginal ? 'Transfer and delete original' : 'Transfer')
					.onClick(() => {
						const targets = this.settings.targets.filter((target) => this.chosen.has(target.path));
						this.settle(targets);
						this.close();
					});
				if (this.settings.deleteOriginal) button.setDestructive();
				else button.setCta();
			});
		refresh();
	}

	onClose() {
		this.contentEl.empty();
		this.settle(null);
	}
}
