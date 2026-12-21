# Obsidian Vault Transfer

Transfers the contents of the selected note to another vault, then links to it from the original note.

## How to use

1. Set the output vault and (optionally) output folder in the settings tab. You can also configure:
    - To create a link to the transferred note in the original note. If set to `false`, you can allow the plugin to delete the original note.
    - If the file must overwrite an existing file in the target vault.
2. Confirm that the target vault and folder exist.
3. Open the note you want to transfer.
4. Run `Vault Transfer: Transfer current note to other vault: From settings`.

![vault-transfer](https://user-images.githubusercontent.com/92801558/212498180-34ed6ddf-9800-4904-b5a8-209be067e992.gif)

It is also possible to transfer a whole folder. The plugin creates a folder with the same name in the target and keeps its subfolders. When "Delete original" is on, the original folder is only deleted if every file in it was copied, and a summary shows how many files were copied, skipped or failed.

You can also use the file-menu to transfer the folder or note, and you can also send to a specific folder in the target vault, or create a new folder in the target vault, and then transfer the note to it.

## Other commands

**Insert link to current note in other vault**

Inserts a link to the current note in the other vault, without transferring the contents. Used when you know a file with the same name already exists in the other vault.

**Transfer current note to other vault: From list**

If the "Root directory of vaults" setting is configured, this command will allow you to pick any vault within that root to transfer to.

## Install locally

This fork uses the plugin id `vault-transfer-local`, so Obsidian's community plugin updater never replaces it with the original `vault-transfer`. Settings from the original plugin are not picked up automatically: copy `data.json` from `.obsidian/plugins/vault-transfer/` if you want them.

1. `npm install`
2. `npm run build` (or `npm run dev` to rebuild on every change)
3. Copy or symlink `main.js` and `manifest.json` into `<your vault>/.obsidian/plugins/vault-transfer-local/`.
4. Enable "Vault Transfer (local)" under Settings → Community plugins.

`npm run lint` runs Obsidian's official plugin lint rules.

## Current Limitations

-   This plugin only works on desktop.
-   Commands work on the open note. Other file types can be transferred from the file menu; they are copied but never replaced with a link.
-   You need to input the full file path of the target vault in order to transfer, so you may run into problems if you are attempting to use this plugin from multiple devices.
