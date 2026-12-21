import { Notice } from 'obsidian';

export function showNotice(...message: unknown[]): Notice {
	return new Notice(message.map((part) => (part instanceof Error ? part.message : String(part))).join(' '));
}

/**
 * Frontmatter `tags` can be a list, a single string ("a, b" or "a b") or missing;
 * every caller needs the same plain list.
 */
export function normalizeTags(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw.map((tag) => String(tag).trim()).filter((tag) => tag.length > 0);
	}
	if (typeof raw === 'string') {
		return raw.split(/[,\s]+/).filter((tag) => tag.length > 0);
	}
	return [];
}

/**
 * Removes every run of path segments matching one of `remove` (case-insensitive),
 * so "Notes" strips the folder "Notes" but not "MyNotes".
 */
export function removePathSegments(relativePath: string, remove: string[]): string {
	let segments = relativePath.split('/').filter((segment) => segment.length > 0);
	for (const entry of remove) {
		const target = entry.split('/').filter((segment) => segment.length > 0).map((segment) => segment.toLowerCase());
		if (target.length === 0) continue;
		const kept: string[] = [];
		for (let i = 0; i < segments.length; ) {
			const window = segments.slice(i, i + target.length).map((segment) => segment.toLowerCase());
			if (window.length === target.length && window.every((segment, j) => segment === target[j])) {
				i += target.length;
			} else {
				kept.push(segments[i] as string);
				i++;
			}
		}
		segments = kept;
	}
	return segments.join('/');
}

/**
 * Builds an `obsidian://open` link; `encodeURIComponent` also escapes `#`, `&` and `?`,
 * which `encodeURI` leaves in place and which break the link.
 */
export function buildVaultLink(displayName: string, vaultName: string, pathInVault: string): string {
	const file = pathInVault.replace(/\.md$/i, '');
	return `[${displayName}](obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)})`;
}
