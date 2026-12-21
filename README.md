# Obsidian Vault Transfer

Copies notes, folders and the files they embed from this vault into one or more other vaults, then deletes, links or tags the original.

## How to use

1. Under Settings → Vault Transfer (local), add your target vaults with **+**. The list offers every vault Obsidian knows on this computer, or you can paste a path.
2. Right-click a note, a folder or a multi-selection and choose **Copy or move to other vaults…**, click the ribbon icon, or run **Copy or move current note to other vaults** from the command palette.
3. Tick the vaults to send to, then press **Copy** or **Move**. The vaults and the last action are remembered.
   - Keyboard: ↑/↓ move between rows, Space toggles, Enter runs the highlighted button (the action you used last), C copies and M moves, Esc cancels.
   - **Copy** leaves the original in place (tagged, if you set a tag). **Move** handles the original as set in **When moving**, once every chosen vault has its copy.
4. Optionally turn on **Preview before transfer** on the same screen: you then see every destination, attachment and conflict per vault, plus whether it is a copy or a move, and nothing is written until you confirm with the same button (Enter works there too). The toggle remembers its last state.

### Where a copy goes

For each target vault, in this order:

1. **The same folder, or the closest parent that exists.** A note from `Projects/2026/Q1` goes to `Projects/2026/Q1` if the target has it, else `Projects/2026`, else `Projects`. A folder that exists in the target at the same path is merged into.
2. **The vault's default folder**, set per target in settings (created if missing).
3. **Ask.** You pick a folder (the vault root is first) or type a name to create one. Escape skips that vault.

**Copy or move to a folder in another vault…** skips all of this and uses the folder you pick; its preview always shows, with Copy and Move buttons.

A folder keeps its subfolders. Images and other files a note embeds or links to go where the target vault's own "Default location for new attachments" setting says (for example `_System`).

### Settings

- **Target vaults**: each with an optional default folder.
- **When moving**: either replace the original note with `obsidian://open` links to its copies (one per vault), or move the original to the trash, following your "Deleted files" preference. A folder is only trashed when every file in it was copied everywhere. Images and other non-note files stay in place when replacing with links.
- **Tag to assign**: added to the `tags` property of originals that stay in this vault (after Copy, or Move with links) and kept out of the copies.
- **Add source properties**: copies get `source_vault`, `source_path` and `transferred` properties.
- **Overwrite existing files**: if off, existing files in a target are skipped and reported, and the original is left unchanged.

### Copy plugins to other vaults

Run **Copy plugins to other vaults** from the command palette, tick plugins and vaults, then review what happens in each vault: a new install, an upgrade (old → new version), the same version, or a newer version already there. New installs and upgrades are ticked; the others only copy if you tick them.

Only `main.js`, `manifest.json` and `styles.css` are copied. A plugin's settings and data (`data.json`) never leave this vault, and the target's list of enabled plugins is not touched: a new plugin arrives turned off, and an upgraded one stays on or off as it was. A vault that is open in another window loads the copied plugins after a reload.

**Insert link to current note in other vaults** inserts links without copying, for notes that already exist in the other vaults.

## Install locally

This fork uses the plugin id `vault-transfer-local`, so Obsidian's community plugin updater never replaces it with the original `vault-transfer`. Settings from the original plugin are not picked up automatically: copy `data.json` from `.obsidian/plugins/vault-transfer/` and its output vault becomes the first target.

1. `npm install`
2. `npm run build` (or `npm run dev` to rebuild on every change)
3. Copy or symlink `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/vault-transfer-local/`.
4. Enable "Vault Transfer (local)" under Settings → Community plugins.

`npm run lint` runs Obsidian's official plugin lint rules.

## Current Limitations

-   This plugin only works on desktop.
-   Commands work on the open note. Other file types can be transferred from the file menu; they are copied but never replaced with a link.
-   Target vaults are stored as full paths on this computer, so settings synced to another device need their targets added again.
-   Attachments are found by name in the target, so `![[img.png]]` keeps working. Markdown links with a relative path (`![](../img.png)`) are not rewritten.
