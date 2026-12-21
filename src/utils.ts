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
 * Builds an `obsidian://open` link; `encodeURIComponent` also escapes `#`, `&` and `?`,
 * which `encodeURI` leaves in place and which break the link.
 */
export function buildVaultLink(displayName: string, vaultName: string, pathInVault: string): string {
	const file = pathInVault.replace(/\.md$/i, '');
	return `[${displayName}](obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)})`;
}
