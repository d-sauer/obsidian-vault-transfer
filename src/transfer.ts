import { existsSync } from 'fs';
import { access, copyFile, mkdir, writeFile } from 'fs/promises';
import { posix as path } from 'path';
import { App, Editor, FileSystemAdapter, parseYaml, stringifyYaml, TAbstractFile, TFile, TFolder } from 'obsidian';
import { normalizeFolder, TargetVault, targetName, TransferAction, VaultTransferSettings } from './settings';
import { buildVaultLink, normalizeTags, showNotice } from './utils';
import { attachmentFolderFor, isDirectory, matchFolder, readAttachmentSetting } from './vaults';

export type TransferOutcome = 'copied' | 'skipped' | 'failed';

/** Asks the user for a folder in `target`; resolves to a folder relative to its root, or null when cancelled. */
export type FolderPrompt = (target: TargetVault, item: TAbstractFile) => Promise<string | null>;

export interface TransferRequest {
	items: TAbstractFile[];
	targets: TargetVault[];
	settings: VaultTransferSettings;
	askFolder: FolderPrompt;
	/** Editor showing the note, so a link replacement keeps the cursor and undo history. */
	editor?: Editor | null;
	/** A folder the user already picked, used for every target instead of looking one up. */
	fixedFolder?: string;
	/** Copy leaves the original; Move links or trashes it, per settings.moveAction. Null: ask during confirm. */
	action: TransferAction | null;
	/** Shown the plan before anything is written; resolves to the action to run, or null to cancel. */
	confirm?: (plan: PlannedCopy[], action: TransferAction | null) => Promise<TransferAction | null>;
	/** Today's date for the "transferred" property; a parameter so tests stay stable. */
	today?: string;
}

interface Copy {
	target: TargetVault;
	pathInVault: string;
	outcome: TransferOutcome;
}

export interface PlannedAttachment {
	file: TFile;
	pathInVault: string;
	exists: boolean;
}

/** One file going to one target; `pathInVault` is null when the user skipped that vault. */
export interface PlannedCopy {
	file: TFile;
	target: TargetVault;
	pathInVault: string | null;
	exists: boolean;
	attachments: PlannedAttachment[];
}

async function exists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

/** The folder a file or folder sits in, relative to the vault root ("" for the root). */
function parentDir(item: TAbstractFile): string {
	const parent = item.parent?.path ?? '';
	return parent === '/' ? '' : parent;
}

/** All files in a folder and its subfolders. */
function listFiles(folder: TFolder): TFile[] {
	const files: TFile[] = [];
	for (const child of folder.children) {
		if (child instanceof TFile) files.push(child);
		else if (child instanceof TFolder) files.push(...listFiles(child));
	}
	return files;
}

/**
 * Where an item goes in a target: the deepest matching folder from the source path, else the target's
 * default folder (created if missing), else whatever the user picks.
 */
async function resolveFolder(request: TransferRequest, target: TargetVault, item: TAbstractFile, answers: Map<string, string | null>): Promise<string | null> {
	if (request.fixedFolder !== undefined) return request.fixedFolder;
	// A folder that already exists in the target at the same path is merged into, even at the root.
	if (item instanceof TFolder && isDirectory(path.join(target.path, item.path))) return parentDir(item);
	const matched = matchFolder(target.path, parentDir(item));
	if (matched !== null) return matched;
	const fallback = normalizeFolder(target.defaultFolder);
	if (fallback !== '') return fallback;
	// Several selected files from one folder share a single question per target.
	const key = `${target.path}\n${parentDir(item)}`;
	if (!answers.has(key)) answers.set(key, await request.askFolder(target, item));
	return answers.get(key) ?? null;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n?---[ \t]*(\r?\n|$)/;

/**
 * The note text as written into a target: adds the source properties and drops the tag that marks
 * the original as transferred, so a note sent again does not carry it into the other vault.
 */
export function prepareCopy(content: string, sourceVault: string, sourcePath: string, settings: VaultTransferSettings, today: string): string {
	const tag = settings.tagToAssign.trim();
	if (!settings.addSourceInfo && tag === '') return content;

	const match = FRONTMATTER.exec(content);
	const body = match ? content.slice(match[0].length) : content;
	const parsed: unknown = match ? parseYaml(match[1] ?? '') : null;
	const frontmatter: Record<string, unknown> = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};

	if (tag !== '' && frontmatter.tags !== undefined) {
		const tags = normalizeTags(frontmatter.tags).filter((existing) => existing !== tag);
		if (tags.length > 0) frontmatter.tags = tags;
		else delete frontmatter.tags;
	}
	if (settings.addSourceInfo) {
		frontmatter.source_vault = sourceVault;
		frontmatter.source_path = sourcePath;
		frontmatter.transferred = today;
	}
	if (Object.keys(frontmatter).length === 0) return body;
	return `---\n${stringifyYaml(frontmatter)}---\n${body}`;
}

/** Files a note embeds or links to (not other notes), placed per the target's attachment setting. */
function planAttachments(app: App, file: TFile, target: TargetVault, noteDir: string): PlannedAttachment[] {
	if (file.extension !== 'md') return [];
	const cache = app.metadataCache.getFileCache(file);
	const links = [...(cache?.embeds ?? []), ...(cache?.links ?? []), ...(cache?.frontmatterLinks ?? [])];
	const folder = attachmentFolderFor(readAttachmentSetting(target.path, app.vault.configDir), noteDir);
	const planned = new Map<string, PlannedAttachment>();
	for (const link of links) {
		const attachment = app.metadataCache.getFirstLinkpathDest(link.link.replace(/#.*/, ''), file.path);
		if (!attachment || attachment.extension === 'md' || planned.has(attachment.path)) continue;
		const pathInVault = path.join(folder, attachment.name);
		planned.set(attachment.path, { file: attachment, pathInVault, exists: existsSync(path.join(target.path, pathInVault)) });
	}
	return [...planned.values()];
}

async function copyToTarget(app: App, adapter: FileSystemAdapter, planned: PlannedCopy, request: TransferRequest): Promise<TransferOutcome> {
	const { file, target, pathInVault } = planned;
	if (pathInVault === null) return 'skipped';
	const outputPath = path.join(target.path, pathInVault);
	try {
		if ((await exists(outputPath)) && !request.settings.overwrite) return 'skipped';
		await mkdir(path.dirname(outputPath), { recursive: true });
		if (file.extension === 'md') {
			const content = await app.vault.read(file);
			const today = request.today ?? new Date().toISOString().slice(0, 10);
			await writeFile(outputPath, prepareCopy(content, app.vault.getName(), file.path, request.settings, today), 'utf8');
			for (const attachment of planned.attachments) {
				const destination = path.join(target.path, attachment.pathInVault);
				if (!request.settings.overwrite && (await exists(destination))) continue;
				await mkdir(path.dirname(destination), { recursive: true });
				await copyFile(adapter.getFullPath(attachment.file.path), destination);
			}
		} else {
			await copyFile(adapter.getFullPath(file.path), outputPath);
		}
		return 'copied';
	} catch (e) {
		showNotice(`Error copying ${file.path} to ${outputPath}:`, e);
		return 'failed';
	}
}

async function assignTag(app: App, file: TFile, tag: string) {
	await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
		const tags = normalizeTags(fm.tags);
		if (!tags.includes(tag)) tags.push(tag);
		fm.tags = tags;
	});
}

/** Links the original note to its copies, one line per target, labelled by vault when there are several. */
function linkText(file: TFile, copies: Copy[]): string {
	return copies
		.map((copy) => buildVaultLink(copies.length > 1 ? `${file.basename} (${targetName(copy.target)})` : file.basename, targetName(copy.target), copy.pathInVault))
		.join('\n');
}

/** Deletes, links or tags the original once every target has its copy; otherwise leaves it untouched. */
async function finishOriginal(app: App, file: TFile, copies: Copy[], request: TransferRequest, action: TransferAction, deleteFile: boolean) {
	const { settings } = request;
	if (!copies.every((copy) => copy.outcome === 'copied')) return;
	if (action === 'move' && settings.moveAction === 'trash') {
		if (deleteFile) await app.fileManager.trashFile(file);
		return;
	}
	if (file.extension !== 'md') return;
	if (action === 'move') {
		const link = linkText(file, copies);
		if (request.editor && app.workspace.getActiveFile() === file) request.editor.setValue(link);
		else await app.vault.modify(file, link);
	}
	const tag = settings.tagToAssign.trim();
	if (tag !== '') await assignTag(app, file, tag);
}

/** Decides every destination (asking where needed) without writing anything. */
export async function planTransfer(app: App, request: TransferRequest): Promise<PlannedCopy[]> {
	const plan: PlannedCopy[] = [];
	const answers = new Map<string, string | null>();
	for (const target of request.targets) {
		for (const item of request.items) {
			const folder = await resolveFolder(request, target, item, answers);
			const files = item instanceof TFolder ? listFiles(item) : item instanceof TFile ? [item] : [];
			for (const file of files) {
				const relative = item instanceof TFolder ? path.join(item.name, file.path.slice(item.path.length + 1)) : file.name;
				const pathInVault = folder === null ? null : path.join(folder, relative);
				plan.push({
					file,
					target,
					pathInVault,
					exists: pathInVault !== null && existsSync(path.join(target.path, pathInVault)),
					attachments: pathInVault === null ? [] : planAttachments(app, file, target, path.dirname(pathInVault).replace(/^\.$/, '')),
				});
			}
		}
	}
	return plan;
}

/**
 * Copies files and folders into every chosen target, then handles the originals. A folder keeps its
 * subfolders, and an original is only deleted or replaced when all targets got a copy.
 */
export async function transfer(app: App, request: TransferRequest): Promise<void> {
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) {
		showNotice('Error: Vault Transfer only works with a vault stored on the local file system.');
		return;
	}
	const missing = request.targets.filter((target) => !isDirectory(target.path));
	if (missing.length > 0) {
		showNotice(`Error: Target vault not found: ${missing.map((target) => target.path).join(', ')}`);
		return;
	}

	const plan = await planTransfer(app, request);
	const action = request.confirm ? await request.confirm(plan, request.action) : request.action;
	if (action === null) return;
	const trashing = action === 'move' && request.settings.moveAction === 'trash';

	const copies = new Map<TFile, Copy[]>();
	const counts = new Map<TargetVault, Record<TransferOutcome, number>>(request.targets.map((target) => [target, { copied: 0, skipped: 0, failed: 0 }]));
	const progress = showNotice('Transferring…');

	for (const planned of plan) {
		const outcome = await copyToTarget(app, adapter, planned, request);
		const count = counts.get(planned.target);
		if (count) count[outcome]++;
		copies.set(planned.file, [...(copies.get(planned.file) ?? []), { target: planned.target, pathInVault: planned.pathInVault ?? '', outcome }]);
	}

	for (const item of request.items) {
		if (item instanceof TFolder) {
			const files = listFiles(item);
			for (const file of files) await finishOriginal(app, file, copies.get(file) ?? [], request, action, false);
			const complete = files.every((file) => (copies.get(file) ?? []).every((copy) => copy.outcome === 'copied'));
			if (trashing && complete) await app.fileManager.trashFile(item);
		} else if (item instanceof TFile) {
			await finishOriginal(app, item, copies.get(item) ?? [], request, action, true);
		}
	}

	progress.hide();
	const lines = request.targets.map((target) => {
		const count = counts.get(target) ?? { copied: 0, skipped: 0, failed: 0 };
		const extra = [count.skipped > 0 ? `${count.skipped} skipped` : '', count.failed > 0 ? `${count.failed} failed` : ''].filter((part) => part !== '');
		return `${targetName(target)}: ${count.copied} copied${extra.length > 0 ? `, ${extra.join(', ')}` : ''}`;
	});
	const incomplete = [...copies.values()].some((list) => list.some((copy) => copy.outcome !== 'copied'));
	if (incomplete && action === 'move') {
		lines.push('Originals of files not copied everywhere were left unchanged.');
	}
	showNotice(lines.join('\n'));
}

/** Inserts links at the cursor to where this note would be in each target, without copying. */
export function insertLinks(editor: Editor, file: TFile, targets: TargetVault[]) {
	const copies: Copy[] = targets.map((target) => {
		const dir = matchFolder(target.path, parentDir(file)) ?? normalizeFolder(target.defaultFolder);
		return { target, pathInVault: path.join(dir, file.name), outcome: 'copied' };
	});
	editor.replaceSelection(linkText(file, copies));
}
