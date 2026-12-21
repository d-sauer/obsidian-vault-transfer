import { App, FuzzySuggestModal, Modal, Setting, TAbstractFile } from 'obsidian';
import { normalizeFolder, TargetVault, targetName, VaultTransferSettings } from './settings';
import type { PlannedCopy } from './transfer';
import { listVaultFolders } from './vaults';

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
		// A new folder is only created when a file is actually copied into it.
		this.settle(item.folder);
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

/** Shared promise plumbing for the transfer dialogs: Cancel, Esc and closing all resolve to null. */
abstract class PromiseModal<R> extends Modal {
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
		this.contentEl.empty();
		this.settle(null);
	}
}

function originalNote(settings: VaultTransferSettings): string {
	if (settings.deleteOriginal) return 'The original is moved to the trash once every chosen vault has a copy.';
	const parts = [settings.createLink ? 'replaced with links to the copies' : 'left as it is'];
	if (settings.tagToAssign.trim() !== '') parts.push(`tagged “${settings.tagToAssign.trim()}”`);
	return `The original is ${parts.join(' and ')}.`;
}

function addActionButtons(modal: Modal, settings: VaultTransferSettings, onConfirm: () => void, label?: string): { setDisabled: (disabled: boolean) => unknown } {
	let confirmButton: { setDisabled: (disabled: boolean) => unknown } | null = null;
	new Setting(modal.contentEl)
		.setClass('vault-transfer-buttons')
		.addButton((button) => button.setButtonText('Cancel').onClick(() => modal.close()))
		.addButton((button) => {
			confirmButton = button;
			button.setButtonText(label ?? (settings.deleteOriginal ? 'Transfer and delete original' : 'Transfer')).onClick(onConfirm);
			if (settings.deleteOriginal) button.setDestructive();
			else button.setCta();
		});
	return confirmButton ?? { setDisabled: () => undefined };
}

/** Checklist of target vaults for one transfer; starts with the vaults chosen last time. */
export class TargetPickerModal extends PromiseModal<TargetVault[]> {
	private chosen: Set<string>;

	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private items: TAbstractFile[],
		private purpose: 'transfer' | 'link' = 'transfer',
	) {
		super(app);
		const known = new Set(settings.targets.map((target) => target.path));
		const remembered = settings.lastSelected.filter((selected) => known.has(selected));
		this.chosen = new Set(settings.targets.length === 1 ? [...known] : remembered);
	}

	onOpen() {
		const { contentEl, settings } = this;
		this.modalEl.addClass('vault-transfer-picker');
		const subject = this.items.length === 1 && this.items[0] ? describeItem(this.items[0]) : `${this.items.length} items`;
		this.setTitle(this.purpose === 'link' ? `Link ${subject} to…` : `Transfer ${subject} to…`);

		const list = contentEl.createDiv({ cls: 'vault-transfer-targets' });
		let confirm: { setDisabled: (disabled: boolean) => unknown } | null = null;
		const refresh = () => confirm?.setDisabled(this.chosen.size === 0);

		for (const target of settings.targets) {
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

		if (this.purpose === 'transfer') {
			new Setting(contentEl)
				.setName('Preview before transfer')
				.setDesc('List every destination and conflict first; nothing is written until you confirm.')
				.addToggle((toggle) =>
					toggle.setValue(settings.preview).onChange((value) => {
						settings.preview = value;
					}),
				);
			contentEl.createEl('p', { text: originalNote(settings), cls: 'vault-transfer-hint' });
		}

		confirm = addActionButtons(
			this,
			settings,
			() => {
				this.settle(settings.targets.filter((target) => this.chosen.has(target.path)));
				this.close();
			},
			this.purpose === 'link' ? 'Insert links' : undefined,
		);
		refresh();
	}
}

/** Shows what a transfer will write, per vault, before anything is copied. */
export class PreviewModal extends PromiseModal<boolean> {
	constructor(
		app: App,
		private settings: VaultTransferSettings,
		private plan: PlannedCopy[],
	) {
		super(app);
	}

	private status(exists: boolean): { text: string; cls: string } {
		if (!exists) return { text: 'new', cls: 'is-new' };
		return this.settings.overwrite ? { text: 'overwrite', cls: 'is-overwrite' } : { text: 'exists, skip', cls: 'is-skip' };
	}

	onOpen() {
		const { contentEl, settings, plan } = this;
		this.modalEl.addClass('vault-transfer-preview');
		this.setTitle('Preview transfer');

		const targets = [...new Set(plan.map((planned) => planned.target))];
		const body = contentEl.createDiv({ cls: 'vault-transfer-preview-body' });
		for (const target of targets) {
			const rows = plan.filter((planned) => planned.target === target);
			const section = body.createDiv({ cls: 'vault-transfer-preview-vault' });
			const header = section.createDiv({ cls: 'vault-transfer-preview-header' });
			header.createSpan({ text: targetName(target), cls: 'vault-transfer-preview-name' });
			const conflicts = rows.filter((planned) => planned.exists).length;
			header.createSpan({
				text: `${rows.length} file${rows.length === 1 ? '' : 's'}${conflicts > 0 ? ` · ${conflicts} already there` : ''}`,
				cls: 'vault-transfer-preview-count',
			});

			for (const planned of rows) {
				const row = section.createDiv({ cls: 'vault-transfer-preview-row' });
				if (planned.pathInVault === null) {
					row.createSpan({ text: planned.file.path, cls: 'vault-transfer-preview-path' });
					row.createSpan({ text: 'vault skipped', cls: 'vault-transfer-badge is-skip' });
					continue;
				}
				row.createSpan({ text: planned.pathInVault, cls: 'vault-transfer-preview-path' });
				const status = this.status(planned.exists);
				row.createSpan({ text: status.text, cls: `vault-transfer-badge ${status.cls}` });
				for (const attachment of planned.attachments) {
					const sub = section.createDiv({ cls: 'vault-transfer-preview-row is-attachment' });
					sub.createSpan({ text: `↳ ${attachment.pathInVault}`, cls: 'vault-transfer-preview-path' });
					const attachmentStatus = this.status(attachment.exists);
					sub.createSpan({ text: attachmentStatus.text, cls: `vault-transfer-badge ${attachmentStatus.cls}` });
				}
			}
		}

		const skipped = plan.some((planned) => planned.pathInVault === null || (planned.exists && !settings.overwrite));
		const note = originalNote(settings) + (skipped && (settings.deleteOriginal || settings.createLink) ? ' Files that are skipped anywhere keep their original unchanged.' : '');
		contentEl.createEl('p', { text: note, cls: 'vault-transfer-hint' });

		addActionButtons(this, settings, () => {
			this.settle(true);
			this.close();
		});
	}
}
