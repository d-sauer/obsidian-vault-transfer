import { existsSync, readdirSync } from 'fs';
import { access, copyFile, mkdir } from 'fs/promises';
import { posix as path } from 'path';
import { App, Editor, FileSystemAdapter, TFile, TFolder } from 'obsidian';
import { unixNormalizePath, VaultTransferSettings } from './settings';
import { buildVaultLink, normalizeTags, removePathSegments, showNotice } from './utils';

export type TransferOutcome = 'copied' | 'skipped' | 'failed';

/** Where one file goes: `baseDir` must already exist, everything below it is created. */
export interface TransferTarget {
	baseDir: string;
	outputPath: string;
}

interface TransferOptions {
	editor?: Editor | null;
	target?: TransferTarget;
	/** Part of a folder transfer: the folder decides about deletion and reports once. */
	inFolder?: boolean;
}

/**
 * Lists all directories that could be vaults
 * (excluding those starting with a '.') in the specified root directory
 */
export function listPossibleVaults(rootDirectory: string): string[] {
	if (rootDirectory.trim().length === 0 || !existsSync(rootDirectory)) {
		showNotice(`Error: Root directory of vaults "${rootDirectory}" is not set or does not exist.`);
		return [];
	}
	return readdirSync(rootDirectory, { withFileTypes: true })
		.filter((dirent) => dirent.isDirectory() && !dirent.name.startsWith('.'))
		.map((dirent) => dirent.name);
}

function vaultName(outputVault: string): string {
	return path.basename(unixNormalizePath(outputVault));
}

/** The note's path inside the target vault when the settings decide where it goes. */
function settingsPathInVault(file: TFile, settings: VaultTransferSettings): string {
	const relative = settings.recreateTree ? removePathSegments(file.path, settings.removePath) : file.name;
	return path.join(unixNormalizePath(settings.outputFolder), relative);
}

function targetFromSettings(file: TFile, settings: VaultTransferSettings): TransferTarget {
	const vault = unixNormalizePath(settings.outputVault);
	return {
		baseDir: path.join(vault, unixNormalizePath(settings.outputFolder)),
		outputPath: path.join(vault, settingsPathInVault(file, settings)),
	};
}

async function exists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Copies a file (and the attachments a note links to) to another vault, then, depending on the
 * settings, deletes the original or replaces a note's contents with a link to the copy.
 */
export async function transferNote(app: App, file: TFile, settings: VaultTransferSettings, options: TransferOptions = {}): Promise<TransferOutcome> {
	try {
		if (showErrorIfSettingsInvalid(settings)) {
			return 'failed';
		}

		const adapter = app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) {
			showNotice('Error: Vault Transfer only works with a vault stored on the local file system.');
			return 'failed';
		}

		const { baseDir, outputPath } = options.target ?? targetFromSettings(file, settings);
		const isNote = file.extension === 'md';

		if (!(await exists(baseDir))) {
			showNotice(`Error: Directory does not exist at ${baseDir}`);
			return 'failed';
		}

		if ((await exists(outputPath)) && !settings.overwrite) {
			if (!options.inFolder) showNotice(`Skipped ${file.path}: ${outputPath} already exists.`);
			return 'skipped';
		}

		if (!options.inFolder) showNotice(`Copying ${file.path} to ${outputPath}`);

		const tagToAssign = settings.tagToAssign.trim();
		const tagOriginal = isNote && !settings.deleteOriginal && tagToAssign !== '';
		// A note transferred again must not carry the "transferred" tag into the other vault.
		if (tagOriginal) {
			await removeTagFromNote(app, file, tagToAssign);
		}

		await mkdir(path.dirname(outputPath), { recursive: true });
		await copyFile(adapter.getFullPath(file.path), outputPath);
		if (isNote) {
			await copyAllAttachments(app, file, outputPath, adapter, settings.overwrite);
		}

		if (settings.deleteOriginal) {
			if (!options.inFolder) await app.fileManager.trashFile(file);
		} else if (settings.createLink && isNote) {
			const pathInVault = path.relative(unixNormalizePath(settings.outputVault), outputPath);
			const link = buildVaultLink(file.basename, vaultName(settings.outputVault), pathInVault);
			if (options.editor) options.editor.setValue(link);
			else await app.vault.modify(file, link);
		}

		if (tagOriginal) {
			await assignTagToNote(app, file, tagToAssign);
		}
		return 'copied';
	} catch (e) {
		showNotice(`Error copying ${file.path}:`, e);
		return 'failed';
	}
}

/** All files in a folder and its subfolders. */
function listToTransfer(folder: TFolder): TFile[] {
	const filesToTransfer: TFile[] = [];
	for (const child of folder.children) {
		if (child instanceof TFile) {
			filesToTransfer.push(child);
		} else if (child instanceof TFolder) {
			filesToTransfer.push(...listToTransfer(child));
		}
	}
	return filesToTransfer;
}

/**
 * Transfers a folder with its subfolders, keeping its structure under `destinationDir` (or the
 * output folder from the settings). The original folder is only deleted when every file copied.
 */
export async function transferFolder(app: App, folder: TFolder, settings: VaultTransferSettings, destinationDir?: string): Promise<void> {
	if (showErrorIfSettingsInvalid(settings)) return;

	const files = listToTransfer(folder);
	const counts: Record<TransferOutcome, number> = { copied: 0, skipped: 0, failed: 0 };
	const notice = showNotice(`Transferring ${files.length} files from ${folder.path}…`);

	for (const file of files) {
		let target: TransferTarget | undefined;
		if (destinationDir !== undefined || !settings.recreateTree) {
			const baseDir = destinationDir ?? path.join(unixNormalizePath(settings.outputVault), unixNormalizePath(settings.outputFolder));
			const relative = file.path.slice(folder.path.length).replace(/^\/+/, '');
			target = { baseDir, outputPath: path.join(baseDir, folder.name, relative) };
		}
		counts[await transferNote(app, file, settings, { target, inFolder: true })]++;
	}

	notice.hide();
	const summary = `${folder.path}: ${counts.copied} copied, ${counts.skipped} skipped, ${counts.failed} failed.`;
	if (settings.deleteOriginal) {
		if (counts.skipped === 0 && counts.failed === 0) {
			await app.fileManager.trashFile(folder);
			showNotice(`${summary} Original folder deleted.`);
		} else {
			showNotice(`${summary} Original folder kept because not every file was copied.`);
		}
	} else {
		showNotice(summary);
	}
}

/**
 * Inserts a link at the cursor to the current file in another vault.
 */
export function insertLinkToOtherVault(editor: Editor, file: TFile, settings: VaultTransferSettings) {
	if (showErrorIfSettingsInvalid(settings)) return;
	editor.replaceSelection(buildVaultLink(file.basename, vaultName(settings.outputVault), settingsPathInVault(file, settings)));
}

/**
 * Ensures necessary info has been set in plugin settings, otherwise displays an error notice.
 * @returns True if an error was shown, otherwise false.
 */
export function showErrorIfSettingsInvalid(settings: VaultTransferSettings): boolean {
	if (settings.outputVault.trim().length === 0) {
		showNotice('Error: Target vault has not been set.');
		return true;
	}
	if (!existsSync(settings.outputVault)) {
		showNotice(`Error: Target vault does not exist at ${settings.outputVault}`);
		return true;
	}
	return false;
}

/**
 * Copies the files a note embeds or links to (not other notes) next to the transferred note,
 * keeping their path from this vault.
 */
async function copyAllAttachments(app: App, file: TFile, outputPath: string, adapter: FileSystemAdapter, overwrite: boolean) {
	const cache = app.metadataCache.getFileCache(file);
	const links = [...(cache?.embeds ?? []), ...(cache?.links ?? []), ...(cache?.frontmatterLinks ?? [])];
	const outputDir = path.dirname(outputPath);
	const seen = new Set<string>();

	for (const link of links) {
		const attachment = app.metadataCache.getFirstLinkpathDest(link.link.replace(/#.*/, ''), file.path);
		if (!attachment || attachment.extension === 'md' || seen.has(attachment.path)) continue;
		seen.add(attachment.path);

		const destination = path.join(outputDir, attachment.path);
		if (!overwrite && (await exists(destination))) continue;
		await mkdir(path.dirname(destination), { recursive: true });
		await copyFile(adapter.getFullPath(attachment.path), destination);
	}
}

async function assignTagToNote(app: App, file: TFile, tag: string) {
	await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
		const tags = normalizeTags(fm.tags);
		if (!tags.includes(tag)) tags.push(tag);
		fm.tags = tags;
	});
}

async function removeTagFromNote(app: App, file: TFile, tag: string) {
	await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
		if (fm.tags === undefined) return;
		fm.tags = normalizeTags(fm.tags).filter((existing) => existing !== tag);
	});
}
