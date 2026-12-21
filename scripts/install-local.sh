#!/usr/bin/env bash
# Builds the plugin and copies it into local vaults.
# Vaults come from the arguments, or one absolute path per line in .local-vaults (git ignores it).
set -euo pipefail

PLUGIN_ID="vault-transfer-local"
FILES=(main.js manifest.json styles.css)
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LIST="$ROOT/.local-vaults"

usage() {
	echo "Usage: $0 [--no-build] [vault path ...]"
	echo "Without paths, reads one vault path per line from $LIST (# starts a comment)."
}

build=1
vaults=()
for arg in "$@"; do
	case "$arg" in
		--no-build) build=0 ;;
		-h|--help) usage; exit 0 ;;
		*) vaults+=("$arg") ;;
	esac
done

if [ ${#vaults[@]} -eq 0 ]; then
	if [ ! -f "$LIST" ]; then
		echo "No vaults given and $LIST does not exist." >&2
		usage >&2
		exit 1
	fi
	# A plain read loop instead of mapfile, so it also runs on macOS's bash 3.2.
	while IFS= read -r line || [ -n "$line" ]; do
		line="${line%%#*}"
		line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
		[ -n "$line" ] && vaults+=("${line/#\~/$HOME}")
	done < "$LIST"
fi

if [ ${#vaults[@]} -eq 0 ]; then
	echo "No vault paths found in $LIST." >&2
	exit 1
fi

cd "$ROOT"
if [ "$build" -eq 1 ]; then
	[ -d node_modules ] || npm ci
	npm run build
fi

for file in "${FILES[@]}"; do
	if [ ! -f "$file" ]; then
		echo "Missing $ROOT/$file; run without --no-build first." >&2
		exit 1
	fi
done

installed=0
failed=0
for vault in "${vaults[@]}"; do
	if [ ! -d "$vault/.obsidian" ]; then
		echo "Skipped, not a vault (no .obsidian folder): $vault" >&2
		failed=$((failed + 1))
		continue
	fi
	target="$vault/.obsidian/plugins/$PLUGIN_ID"
	if mkdir -p "$target" && cp "${FILES[@]}" "$target/"; then
		echo "Installed in: $vault"
		installed=$((installed + 1))
	else
		echo "Failed to copy into: $target" >&2
		failed=$((failed + 1))
	fi
done

echo "$installed installed, $failed skipped or failed. Reload the plugin in vaults that are open."
[ "$failed" -eq 0 ]
