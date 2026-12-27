# Zennex — Organize · Stack · Access

Park tabs and browser tab groups, close them to free memory, and restore
them later — in the original browser profile they came from.

Zennex is a **local-only** Windows desktop app with a companion
Brave/Chrome extension. No account, no cloud, no telemetry: your tabs
never leave your PC.

- **Desktop app:** v0.1.0 (`Zennex_0.1.0_x64-setup.exe` in this repo)
- **Browser extension:** v0.4.3 (Chromium: Brave, Chrome, Edge)

---

## What is Zennex?

If you work across many tabs and browser profiles, your memory fills up
with forgotten-but-important pages. Zennex lets you stash a tab (or a
whole group) into your personal annex, close it to free RAM, and bring
it back later with one click — reopened in the exact browser and
profile it was saved from, logins and all.

Sensitive tabs can live in a **Protected area** behind a password. Those
tabs are encrypted at rest with AES-256-GCM keyed only by that password,
so the vault files on disk contain no readable URLs, titles, or notes
for them. There is deliberately **no password recovery**: forget the
password and the Protected area stays locked forever.

## Features

- **One-click capture** — toolbar popup, right-click menu, or shortcuts
  (`Ctrl+Shift+Z` save & close, `Ctrl+Shift+L` save & keep open). Save a
  single tab, stash everything, or import open/selected tabs and whole
  browser groups (order and group names preserved).
- **Restore in the original profile** — clicking a tab card, its **Open**
  button, or **Restore group** launches the original browser with the
  original profile. Works from the desktop app directly, and from the
  web/extension dashboards via the local bridge.
- **Groups** — imported browser groups appear as collapsible cards.
  Rename (applies when the group is restored), restore all tabs, or
  delete permanently.
- **Protected area** — password gate with Show/Hide toggle and optional
  auto-lock after inactivity. Route a whole browser profile to it with
  the lock icon or by dragging the profile onto **Protected**; future
  captures from that profile go straight there and stay hidden.
- **Duplicate detection** — the same page saved more than once (tracking
  parameters, `www.`, hashes ignored) is flagged on every card. The main
  vault and Protected each have their **own** Duplicates area with
  “Keep newest, delete rest.” Areas never mix.
- **Simple search** — one field, current view only. Type anything
  (`you` finds YouTube), `Ctrl+K` focuses it, `Enter` opens the top
  match, `Esc` clears.
- **Profiles** — a browser profile appears only after you capture from
  it. Names are never invented for you (the folder name is shown until
  you rename it). You can also delete a whole profile and all its tabs.
- **Bulk actions** — the select icon beside **Add tab** toggles selection
  mode (open, protect/unprotect, or permanently delete selected tabs).
- **Backups & export** — rolling bridge snapshots (Settings), JSON
  export/import, and password-encrypted `.zennex` backups. Exported
  Protected tabs stay ciphertext even in plain JSON exports.

## How it works

1. **Capture:** the extension saves tabs to its local vault and syncs
   them to a tiny local bridge server on `127.0.0.1:17321`.
2. **Sync:** the bridge is the shared hub between the extension, the
   desktop app, and the optional web dashboard. The desktop app starts
   its own bundled bridge automatically when it launches and stops it
   when it closes — no terminal commands needed.
3. **Storage:** the desktop app keeps everything in
   `%APPDATA%\com.zennex.app\` (`vault.json`, `bridge-store.json`,
   `backups\`). The install folder (`Program Files\Zennex`) only holds
   the program itself. Deletes sync as tombstones so removed tabs don't
   resurrect from another device view.
4. **Restore:** the desktop app launches the saved browser executable
   with that profile's directory (Firefox uses `-P`). Only http(s)
   URLs are ever opened, and the browser is spawned directly — no shell.
5. **Protected encryption:** unlocking derives one AES key from your
   password (PBKDF2-SHA256, 600k iterations). Tabs are decrypted only
   in memory while unlocked; at rest they are always ciphertext. The
   password itself is never stored — only a salt and a one-way verifier
   hash. Locking re-encrypts and clears the key.

## Installation

### 1. Windows app (recommended)

1. Download **`Zennex_0.1.0_x64-setup.exe`** from this repo and run it.
   (For live Brave sync, Node.js also needs to be on your PATH — the app
   uses it to run its bundled bridge. Without Node the app still works
   standalone, just without extension sync.)
2. Open **Zennex** from the Start menu or desktop shortcut. Done — no
   browser, terminal, or URL involved.

Updating later: just run the new setup over the old one; your data and
password are kept. Uninstalling: run the uninstaller and optionally tick
**“Delete the application data”** for a complete wipe of vault,
Protected data, settings and backups.

### 2. Brave / Chrome extension

A ready-to-use build is in the **`Brave-Extension`** folder of this repo:

1. Open `brave://extensions` (Chrome: `chrome://extensions`).
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select the `Brave-Extension` folder.
4. Pin the Zennex icon (puzzle-piece menu) so it stays in your toolbar.

See `Brave-Extension/HOW-TO-ADD.txt` for the same steps in a text file.
Keep the Zennex app running while you browse: captures sync within
seconds, and anything captured while the app is closed syncs on next
launch.

## First steps (60 seconds)

1. Open any tab in Brave → click the Zennex toolbar icon →
   **Save & close** (or press `Ctrl+Shift+Z`).
2. Open Zennex — your tab is under **Home**. Click the card: the tab
   reopens in the browser profile it came from.
3. Drag a profile onto **Protected** once, set a password, and future
   captures from it land in the encrypted area automatically.

## What is built

| Piece | Where | Version / notes |
|---|---|---|
| Desktop app | `src-tauri/` (Tauri/Rust shell) + `app/` (React UI) | v0.1.0 — the `Zennex.exe` you install |
| Browser extension | `extension/` (source), `Brave-Extension/` (prebuilt) | v0.4.3 — MV3 for Chromium browsers |
| Local bridge | `scripts/bridge-server.mjs` | Loopback sync hub: vault merge, live events, snapshots, original-profile launcher |
| Shared core | `packages/shared/` | Vault model, merge rules, duplicate detection, AES encryption helpers |

## Privacy & where data lives

- **Desktop app:** `%APPDATA%\com.zennex.app\` (vault + bridge store +
  backups). WebView profile: `%LOCALAPPDATA%\com.zennex.app\`.
- **Extension:** its own browser-profile storage (`chrome.storage`),
  synced only to the local bridge on your own PC.
- **Protected tabs:** URLs/titles/notes are AES ciphertext everywhere
  (vault files, backups, exports). Profile names, dates and counts
  remain plain metadata. Your password is never written to disk.
- **Uninstall wipe:** ticking “Delete the application data” removes the
  two `com.zennex.app` folders above completely.

## Honest limitations

- Sync needs the bridge: the desktop app auto-starts it (Node.js must be
  installed); the standalone web dashboard needs it started manually
  (`npm run bridge`). Captures made while everything is closed queue in
  the extension and sync on next launch.
- An extension capture routed to Protected *before* the dashboard has
  been unlocked in that browser session waits in a local-only queue
  until the next unlock encrypts it.
- Capture is Chromium-only today (Brave/Chrome/Edge). Saved tabs can be
  restored into Firefox profiles from the desktop app, but there is no
  Firefox capture extension yet.
- Renaming a group applies when it is restored/recreated in the browser;
  closed browser groups are not renamed live.
- Forgetting the Protected password locks the area permanently, by
  design. There is no reset and no recovery.

## Building from source (developers)

Prerequisites: Node.js (LTS) and Rust (for the desktop app).

```powershell
npm install

# Optional web preview + bridge (only needed for development):
npm run bridge        # terminal 1: local sync bridge on 127.0.0.1:17321
npm run dev           # terminal 2: dashboard at http://127.0.0.1:5173

# Production builds:
npm run build:all     # web app + extension + dashboard copied into extension/dist

# Desktop app:
cd src-tauri
cargo tauri build     # NSIS setup in target\release\bundle\nsis\
cargo build --release # portable exe only: target\release\zennex.exe
# or, with the Tauri CLI (cargo install tauri-cli --version "^2.0"):
cargo tauri dev       # hot-reload desktop development
```

To load the extension from source instead of the prebuilt folder, run
`npm run build:all` and select `extension\dist` in "Load unpacked".

## Tests

```powershell
npm test
```

22 unit tests for the shared core: vault merge/tombstone rules,
migration, duplicate scoping (main vs Protected), authenticated
encryption round-trips and wrong-password rejection, password-verifier
migration, and a 5,000-tab smoke test. There is no automated end-to-end
suite in the repo; UI flows were verified manually during development.

## License

MIT - see [LICENSE](LICENSE).
