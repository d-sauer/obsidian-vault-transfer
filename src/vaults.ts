import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { posix as path } from 'path';
import { normalizeFolder, unixNormalizePath } from './settings';

/** Where the Obsidian desktop app keeps its own config, which lists every vault it has opened. */
function obsidianConfigCandidates(): string[] {
	const home = homedir();
	if (process.platform === 'darwin') return [path.join(home, 'Library/Application Support/obsidian/obsidian.json')];
	if (process.platform === 'win32') return [path.join(process.env.APPDATA ?? path.join(home, 'AppData/Roaming'), 'obsidian/obsidian.json')];
	return [
		path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'obsidian/obsidian.json'),
		path.join(home, '.var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json'),
		path.join(home, 'snap/obsidian/current/.config/obsidian/obsidian.json'),
	];
}

/** Vault folders Obsidian knows on this computer; empty when its config can't be read. */
export function listKnownVaults(): string[] {
	for (const configPath of obsidianConfigCandidates()) {
		try {
			const config = JSON.parse(readFileSync(configPath, 'utf8')) as { vaults?: Record<string, { path?: unknown }> };
			return Object.values(config.vaults ?? {})
				.map((vault) => (typeof vault.path === 'string' ? unixNormalizePath(vault.path) : ''))
				.filter((vaultPath) => vaultPath !== '' && existsSync(vaultPath))
				.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
		} catch {
			continue;
		}
	}
	return [];
}

export function isDirectory(absPath: string): boolean {
	try {
		return statSync(absPath).isDirectory();
	} catch {
		return false;
	}
}

/** Every folder of a vault (nested ones too) relative to its root, skipping hidden folders such as `.obsidian`. */
export function listVaultFolders(vaultRoot: string): string[] {
	const folders: string[] = [];
	const walk = (relDir: string) => {
		let entries;
		try {
			entries = readdirSync(path.join(vaultRoot, relDir), { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
			const relPath = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
			folders.push(relPath);
			walk(relPath);
		}
	};
	walk('');
	return folders.sort((a, b) => a.localeCompare(b));
}

/**
 * The deepest folder of `sourceDir` that also exists in the target, e.g. "Projects/2026" for a note
 * from "Projects/2026/Q1" when the target has no "Q1". The vault root never counts as a match.
 */
export function matchFolder(vaultRoot: string, sourceDir: string): string | null {
	const segments = sourceDir.split('/').filter((segment) => segment !== '');
	for (let depth = segments.length; depth > 0; depth--) {
		const candidate = segments.slice(0, depth).join('/');
		if (isDirectory(path.join(vaultRoot, candidate))) return candidate;
	}
	return null;
}

/** The target vault's "Default location for new attachments" from its `app.json`.
 * `configDir` is this vault's config folder name; vaults on one computer normally share it. */
export function readAttachmentSetting(vaultRoot: string, configDir: string): string {
	try {
		const appConfig = JSON.parse(readFileSync(path.join(vaultRoot, configDir, 'app.json'), 'utf8')) as { attachmentFolderPath?: unknown };
		return typeof appConfig.attachmentFolderPath === 'string' ? appConfig.attachmentFolderPath : '/';
	} catch {
		return '/';
	}
}

/**
 * Folder (relative to the vault root) where Obsidian itself would put a new attachment for a note
 * in `noteDir`: "/" is the root, "./" the note's folder, "./x" a subfolder of it, anything else a fixed folder.
 */
export function attachmentFolderFor(setting: string, noteDir: string): string {
	const value = setting.trim();
	if (value === '' || value === '/') return '';
	if (value === '.' || value === './') return noteDir;
	if (value.startsWith('./')) return normalizeFolder(path.join(noteDir, value.slice(2)));
	return normalizeFolder(value);
}
