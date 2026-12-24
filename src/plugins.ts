import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { copyFile, mkdir, readFile, rename, writeFile } from 'fs/promises';
import { posix as path } from 'path';
import { PluginSort, TargetVault, targetName } from './settings';
import { showNotice } from './utils';

/** The files a community plugin release ships; `data.json` (its settings and data) is never among them. */
const PLUGIN_FILES = ['main.js', 'manifest.json', 'styles.css'];

export interface InstalledPlugin {
	id: string;
	name: string;
	version: string;
	/** Absolute path of the plugin's folder. */
	dir: string;
	/** When this vault last got a new release of the plugin (its code file's modification time), in ms. */
	updated: number | null;
}

export type PluginStatus = 'new' | 'upgrade' | 'same' | 'newer';

export interface PluginCopy {
	plugin: InstalledPlugin;
	target: TargetVault;
	status: PluginStatus;
	targetVersion: string | null;
	/** When the target last got a release of this plugin, if it has one. */
	targetUpdated: number | null;
	/** Folder the plugin goes to in the target; an existing install keeps its folder. */
	destinationDir: string;
}

export type PluginCopyOutcome = 'copied' | 'failed';

/** Obsidian and this plugin rewrite main.js on every install or update, while data.json changes with settings, so main.js dates the release. */
function lastUpdated(dir: string): number | null {
	for (const name of ['main.js', 'manifest.json']) {
		try {
			return statSync(path.join(dir, name)).mtimeMs;
		} catch {
			// Try the next file; a plugin without main.js is broken but still listed by its manifest.
		}
	}
	return null;
}

/** Newest first for 'updated', with undated plugins last; name order breaks ties. */
export function sortPlugins<T>(items: T[], sort: PluginSort, plugin: (item: T) => InstalledPlugin): T[] {
	return [...items].sort((a, b) => {
		const left = plugin(a);
		const right = plugin(b);
		if (sort === 'updated' && left.updated !== right.updated) return (right.updated ?? -Infinity) - (left.updated ?? -Infinity);
		return left.name.localeCompare(right.name);
	});
}

export function formatUpdated(updated: number | null): string {
	return updated === null ? 'update date unknown' : new Date(updated).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function readManifest(dir: string): InstalledPlugin | null {
	try {
		const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
		if (typeof manifest.id !== 'string' || typeof manifest.version !== 'string') return null;
		return { id: manifest.id, name: typeof manifest.name === 'string' ? manifest.name : manifest.id, version: manifest.version, dir, updated: lastUpdated(dir) };
	} catch {
		return null;
	}
}

/** Community plugins installed in a vault, by name; folders without a readable manifest are left out. */
export function listInstalledPlugins(vaultRoot: string, configDir: string): InstalledPlugin[] {
	const pluginsDir = path.join(vaultRoot, configDir, 'plugins');
	let entries;
	try {
		entries = readdirSync(pluginsDir, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => readManifest(path.join(pluginsDir, entry.name)))
		.filter((plugin): plugin is InstalledPlugin => plugin !== null)
		.sort((a, b) => a.name.localeCompare(b.name));
}

/** Compares dotted version numbers ("1.10.0" > "1.9.2"); a pre-release suffix sorts before its release. */
export function compareVersions(a: string, b: string): number {
	const parse = (version: string) => {
		const [core = '', pre] = version.trim().replace(/^v/, '').split('-', 2);
		return { parts: core.split('.').map((part) => Number.parseInt(part, 10) || 0), pre };
	};
	const left = parse(a);
	const right = parse(b);
	for (let i = 0; i < Math.max(left.parts.length, right.parts.length); i++) {
		const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
		if (diff !== 0) return Math.sign(diff);
	}
	if (left.pre === right.pre) return 0;
	if (left.pre === undefined) return 1;
	if (right.pre === undefined) return -1;
	return left.pre.localeCompare(right.pre);
}

/** What copying each plugin into each target would do, without writing anything. */
export function planPluginCopies(plugins: InstalledPlugin[], targets: TargetVault[], configDir: string): PluginCopy[] {
	const plan: PluginCopy[] = [];
	for (const target of targets) {
		const installed = new Map(listInstalledPlugins(target.path, configDir).map((plugin) => [plugin.id, plugin]));
		for (const plugin of plugins) {
			const existing = installed.get(plugin.id);
			const order = existing ? compareVersions(plugin.version, existing.version) : 1;
			plan.push({
				plugin,
				target,
				status: !existing ? 'new' : order > 0 ? 'upgrade' : order === 0 ? 'same' : 'newer',
				targetVersion: existing?.version ?? null,
				targetUpdated: existing?.updated ?? null,
				destinationDir: existing?.dir ?? path.join(target.path, configDir, 'plugins', path.basename(plugin.dir)),
			});
		}
	}
	return plan;
}

/**
 * Copies a plugin's release files into the target. Its settings (`data.json`) and whether it is turned
 * on (the target's own `community-plugins.json`) are never touched: a new plugin arrives turned off,
 * an upgraded one stays as it was.
 */
export async function copyPlugin(copy: PluginCopy): Promise<PluginCopyOutcome> {
	try {
		await mkdir(copy.destinationDir, { recursive: true });
		for (const name of PLUGIN_FILES) {
			const source = path.join(copy.plugin.dir, name);
			if (existsSync(source)) await copyFile(source, path.join(copy.destinationDir, name));
		}
		return 'copied';
	} catch (e) {
		showNotice(`Error copying plugin ${copy.plugin.name} to ${copy.destinationDir}:`, e);
		return 'failed';
	}
}

export function describePluginCopy(copy: PluginCopy): string {
	const here = `here since ${formatUpdated(copy.plugin.updated)}`;
	const there = `${targetName(copy.target)} since ${formatUpdated(copy.targetUpdated)}`;
	switch (copy.status) {
		case 'new':
			return `new, will be installed turned off in ${targetName(copy.target)} · ${here}`;
		case 'upgrade':
			return `upgrade ${copy.targetVersion ?? '?'} → ${copy.plugin.version} · ${there} · ${here}`;
		case 'same':
			return `same version ${copy.plugin.version} · ${there}`;
		case 'newer':
			return `${targetName(copy.target)} has newer ${copy.targetVersion ?? '?'} · ${there}`;
	}
}

/** A plugin installed in a target vault that is not among the plugins being copied. */
export interface PluginRemoval {
	plugin: InstalledPlugin;
	target: TargetVault;
}

/**
 * Plugins in each target whose id is not in `keep`. Plugins that are kept are left exactly as they
 * are, so their settings and data survive a clean-up.
 */
export function planPluginRemovals(keep: Set<string>, targets: TargetVault[], configDir: string): PluginRemoval[] {
	return targets.flatMap((target) =>
		listInstalledPlugins(target.path, configDir)
			.filter((plugin) => !keep.has(plugin.id))
			.map((plugin) => ({ plugin, target })),
	);
}

/** A folder name under `parent` that is not taken yet, so nothing in the trash is overwritten. */
function freeName(parent: string, name: string): string {
	let candidate = name;
	for (let n = 2; existsSync(path.join(parent, candidate)); n++) candidate = `${name} ${n}`;
	return candidate;
}

/**
 * Moves the plugins' folders into the target vault's own `.trash` (recoverable, like Obsidian's
 * "Move to Obsidian trash") and drops their ids from the vault's list of enabled plugins, so Obsidian
 * does not look for them on the next start.
 */
export async function removePlugins(removals: PluginRemoval[], configDir: string, stamp: string): Promise<{ removed: number; failed: number }> {
	let removed = 0;
	let failed = 0;
	for (const target of [...new Set(removals.map((removal) => removal.target))]) {
		const mine = removals.filter((removal) => removal.target === target);
		const trashDir = path.join(target.path, '.trash', `removed-plugins ${stamp}`);
		const gone: string[] = [];
		for (const removal of mine) {
			try {
				await mkdir(trashDir, { recursive: true });
				await rename(removal.plugin.dir, path.join(trashDir, freeName(trashDir, path.basename(removal.plugin.dir))));
				gone.push(removal.plugin.id);
				removed++;
			} catch (e) {
				showNotice(`Error removing plugin ${removal.plugin.name} from ${targetName(target)} (${removal.plugin.dir}):`, e);
				failed++;
			}
		}
		if (gone.length > 0) await dropFromEnabled(target, configDir, gone);
	}
	return { removed, failed };
}

async function dropFromEnabled(target: TargetVault, configDir: string, ids: string[]) {
	const listPath = path.join(target.path, configDir, 'community-plugins.json');
	try {
		const enabled: unknown = JSON.parse(await readFile(listPath, 'utf8'));
		if (!Array.isArray(enabled)) return;
		const kept = enabled.filter((id) => !ids.includes(String(id)));
		if (kept.length !== enabled.length) await writeFile(listPath, JSON.stringify(kept, null, 2), 'utf8');
	} catch (e) {
		// No list yet means nothing was enabled; anything else is worth knowing about.
		if ((e as { code?: string }).code !== 'ENOENT') showNotice(`Error updating ${listPath}:`, e);
	}
}
