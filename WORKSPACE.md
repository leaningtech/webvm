# Workspace panel (local fork additions)

Adds a **Workspace** tab to the WebVM sidebar for moving files in and out of the
VM, shallow storage controls, and a snippet box. Everything uses CheerpX APIs
documented in the 1.2.8 reference; no new dependencies.

## How it works

CheerpX gives JavaScript no access to the ext2 root, only to device mounts:

| Direction | Path | Mechanism |
| --- | --- | --- |
| JS → VM | `/data` (in-memory `DataDevice`) | `dataDevice.writeFile()` then `cx.run('/bin/cp', ['/data/x', '/home/user/x'])` |
| VM → JS | `/home/user/workspace` (new `IDBDevice`) | `cx.run('/bin/cp' \| '/bin/tar', …)` into the drop dir, then `exportDevice.readFileAsBlob()` |

- Imported files land in `/home/user` (persistent overlay), not in `/data`.
- Folder export produces a `.tar` because `readFileAsBlob` reads one file only.
- The drop dir mount is declared in `WebVM.svelte` next to the other mounts; the
  paths live in `src/lib/workspace-config.js`.

## Files

| File | Purpose |
| --- | --- |
| `src/lib/paths.js` | pure name/path helpers (unit-tested) |
| `src/lib/workspace.js` | store with VM + device handles, import/export/storage helpers |
| `src/lib/WorkspaceTab.svelte` | sidebar panel |
| `src/lib/WebVM.svelte` | creates and mounts the export `IDBDevice`, attaches it to the store, resets it |
| `src/lib/SideBar.svelte` | icon + panel entry |
| `test/paths.test.js` | `npm test` |

## Storage notes

- The overlay (`IDBDevice`) survives reloads but the browser may evict it.
  **Keep data** calls `navigator.storage.persist()`; usage/quota come from
  `navigator.storage.estimate()`.
- **Reset disk** clears `blocks_terminal` **and** the `blocks_terminal_export`
  drop dir, then reloads. Both are confirmed first.
- Nothing is stored server-side; exports are plain browser downloads.

## Verification checklist

1. `npm test` → 3 passing.
2. `npm run build`, then `node server.js` (or nginx) and open `http://127.0.0.1:8081/`.
3. Sidebar → folder icon → **Workspace**. Persistence line shows the disk type.
4. Upload a small text file → panel reports it; in the terminal
   `cat ~/<name>` shows the content.
5. `echo hello > ~/t.txt`, Export `/home/user/t.txt` → file downloads with content `hello`.
6. `mkdir -p ~/proj && echo x > ~/proj/a`, Export folder `/home/user/proj` → downloads `proj.tar`; `tar tf` lists `proj/a`.
7. Paste a snippet, save it, run it in the terminal.
8. Reset disk → confirm → page reloads, uploaded file gone from `/home/user`.
9. Reload without reset → upload a file, reload, the file is still there.

## Config hooks

- **Paths**: `src/lib/workspace-config.js`.
- **Custom disk image**: unchanged from upstream — put an `.ext2` in
  `custom-disk-images/`, set `diskImageUrl` + `diskImageType = "bytes"` in
  `config_public_terminal.js`. The Workspace tab reports whichever mode is set.
- **Presets**: nothing in the panel depends on the disk type, so a preset only
  needs to change the config file. Keep `/home/user` writable in custom images,
  otherwise imports copy to `/data` only.
