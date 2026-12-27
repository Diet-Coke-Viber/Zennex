# Zennex â€” Organize Â· Stack Â· Access

Catch forgotten tabs, remember why they mattered, bring you back.
Park tabs and browser tab groups, close them to free memory, and
restore them later â€” in their original browser profile.
Local-only: no account, no cloud, no telemetry, no server.

Requirements: `docs/Zennex_Requirements_Audit_Discussion_Draft.md` (v1),
superseded where they conflict by `docs/IMPROVEMENT_AUDIT_V2.md`
(baseline inspection + implementation log). Plan: `docs/TECHNICAL_PLAN.md`.
Branding: provided icon integrated (sidebar/popup/app icons);
the banner is kept unintegrated in `assets/brand-source/` for later.
Derived icons via `scripts/make_brand_icons.py`.

## What is built (v0.4.2, simplified dashboard)

> **Current state â€” v0.4.2 supersedes the v0.4/v0.4.1 sections below.**
> The dashboard is now just **Home**, **Protected area**, **groups** and
> **Saved profiles** (all in Dark Aurora glass/motion):
>
> - **Clicking a tab card itself** opens the tab in the **original browser
>   profile** it was captured from â€” same as the **Open** button and
>   **Restore group**. In the web dashboard and extension dashboard this
>   goes through the local bridge: `POST http://127.0.0.1:17321/open`
>   spawns the saved browser with `--profile-directory=<dir>` (Firefox `-P`)
>   and the tab URL(s), argv-only, http(s)-only. Tauri uses
>   `launch_in_profile`. If the bridge is offline or the browser isn't
>   installed, web/extension fall back to the current browser and the toast
>   says the original profile was unavailable.
> - **Search** is one simple field scoped to the **current view** (Home
>   searches Home; unlocked Protected searches Protected; locked Protected has
>   no search/results). Live substring matching (`you` finds YouTube), Ctrl+K
>   or click focuses, Enter opens the top match, Esc clears. No operators,
>   no command palette, no â€œGo toâ€¦â€ list, no global search.
> - **Permanent delete:** no Trash view. Deleting a tab/group removes it
>   everywhere via `deletedAt` tombstones + `rev` so the delete syncs through
>   the bridge; deleted items are never shown again.
> - **Profiles:** never auto-named â€” default label is the `profileDir`
>   (`Default`, `Profile 1`, `Profile 2`); rename with the pencil (stored in
>   `VaultSettings.profileNames`). The trash button deletes the **whole
>   profile** (all its tabs, including Protected ones, its name and rules)
>   after a confirm.
> - **Protected encryption + no recovery.** Protected tabs are encrypted
>   at rest, per tab, with AES-256-GCM (PBKDF2-SHA256, 600k iterations;
>   one derived key per unlock session for all tabs, and a domain-separated
>   PBKDF2 verifier so the stored hash can never be reused as the key)
>   keyed only by the Protected password: the vault files, bridge store,
>   bridge backups and JSON exports contain ciphertext + generic
>   placeholders â€” no URLs/titles/notes are readable without the password,
>   and there is no Forgot/Reset path (forgetting it locks the area
>   permanently). The password lives only in session memory; legacy
>   plaintext protected tabs encrypt automatically on first unlock after
>   upgrade, and the bridge deletes older plaintext snapshots. Residuals:
>   tab metadata (profile, saved-at, counts) stays plaintext, and an
>   extension capture routed to Protected while the dashboard has never
>   been unlocked this browser session waits in a local-only queue until
>   the next unlock encrypts it.
> - **Duplicates:** tabs saved more than once (same canonical URL â€” tracking
>   params, `www.`, hash and trailing slash ignored) are flagged with a
>   â€œDuplicate Â· N copiesâ€ badge on their cards everywhere, and collected in
>   a **Duplicates** area in the sidebar. The main vault and Protected each
>   have their **own** Duplicates area (they never mix); each set offers
>   â€œKeep newest, delete restâ€ (permanent, confirmed). The Protected
>   Duplicates entry/count only appears while Protected is unlocked.
> - **Removed:** Trash, Weekly review, Tools (Workspaces, Duplicate Radar,
>   Insights, Automations, Timeline) and the v0.4.1 unified omnibar/command
>   palette. Extension-side capture/import/sweep and bridge backups/restore,
>   bulk mode, add tab, export/import and encrypted `.zennex` backup remain.
>   The unlocked Protected area no longer shows the "This is a private area"
>   info card, and selection mode is now a ListChecks icon beside **Add tab**
>   (the bulk action bar only appears while selecting). Older sections below
>   are kept as an implementation history only.

| Piece | Where | Status |
|---|---|---|
| Shared domain model + tests | `packages/shared` | âœ… 20 tests pass (merge/tombstones, normalization/migration, AES-GCM backup, 5,000-tab smoke, etc.) |
| Vault app (Dark Aurora Glass) | `app/` | âœ… Home, Protected area + auto-lock, stacked collapsible groups, profiles (rename/protect/delete whole profile), clickable tab cards that open in the original browser profile, view-scoped simple search (Ctrl+K), bulk mode, add tab, bridge backups, export/import + encrypted export |
| Chromium extension (MV3) | `extension/` | âœ… toolbar popup + `Ctrl+Shift+Z`: save (keep open) / save-&-close, selected-tab import, ordered group import, stale open-tab sweep, workspace save, capture-time automations, activity sync; dashboard rebuilt from `app/` and synced via the bridge |
| Tauri desktop host (Rust) | `src-tauri/` | âœ… real `Zennex.exe` app (cargo build / tauri build NSIS), profile discovery, original-profile launch (http(s)-only, argv â€” no shell), vault persistence in app-data + bridge sync |
| Local bridge server (extension â†” web app sync) | `scripts/bridge-server.mjs` | âœ… loopback HTTP on 127.0.0.1:17321; SSE push (Live sync), rev/tombstone-aware merge, rolling versioned snapshots + point-in-time restore, `POST /open` original-profile launcher for web/extension dashboards |
| Native Messaging host (desktop app link) | â€” | â³ phase 2 (extension queues to an outbox as fallback) |
| Firefox extension | â€” | â³ not built; Firefox isn't installed here to verify against |

### v0.4 feature drop (implementation history â€” mostly superseded by v0.4.2)

1. **Live Sync 2.0** â€” SSE stream from the bridge (`/events`) pushes changes
   to both dashboards in milliseconds; sidebar pill shows *Live sync* /
   *Bridge offline* (4s poll + focus sync stay as a safety net).
2. **Workspaces** â€” the extension popup saves every open window (tab order,
   pinned state, native group name/colour) as a named snapshot; restore
   reopens all windows, tabs and tab groups. Rename / delete supported;
   deletes sync as soft-deletes.
3. **Unified omnibar (Ctrl+K) + query operators** â€” one field does both
   jobs (v0.4.1, see below): type to search the whole vault with free words
   or `profile:` `domain:` `group:` `is:stale|protected|trash` `after:`
   `before:`; focus it to run commands. Enter runs the highlighted command,
   or opens the top tab match when no command matches.
4. **Duplicate Radar** â€” canonical-URL grouping (strips `utm_*`, `fbclid`,
   `ref`, `www.`, trailing slash, hash) surfaces same-page copies, including
   cross-profile pairs; one-click "keep newest, trash extras".
5. **Insights** â€” tab debt KPIs, RAM reclaimed estimate, protected count,
   captures per day (14-day bars), top domains, profile split.
6. **Automations** â€” capture-time rules (match domain / title / profile â†’
   file into a group and/or move to Protected). Applied on extension save,
   plus "Apply to existing" for the current vault. Rules sync via the bridge.
7. **Timeline** â€” local activity ledger (captures, opens, trash, restores,
   protections, workspaces, automations, backup restores), capped at 400;
   protected titles logged by domain only; "Undo last trash".
8. **Versioned bridge backups** â€” rolling snapshots (last 25, â‰¥15s apart)
   in `scripts/.backups`; Settings â†’ Versioned backups lists, snapshots now,
   and restores point-in-time. Restores bump a bridge `epoch` so clients
   replace (not merge) their copy, bump restored revs/timestamps so offline
   post-snapshot edits can't win, and tombstone tabs created after the
   snapshot.
9. **Bulk operations + render caps** â€” multi-select mode (select page / clear)
   with bulk open, protect, unprotect, restore, trash, delete forever; large
   lists are capped with "Show all".
10. **Encrypted export + Protected auto-lock** â€” portable AES-256-GCM backup
    (PBKDF2-SHA256, 150k rounds) imported via password prompt; Protected
    area auto-locks after 5/15/30 minutes of inactivity (or never).
    Honest limit: the local vault file itself is still not encrypted at rest.

### v0.4.1 â€” one omnibar (search + command palette merged)

The sidebar search box, the mobile search box, the *Commands & quick search*
launcher and the Ctrl+K modal palette were all doing versions of the same
thing: one query over the vault plus a way to run a command. They were
replaced by **one omnibar** at the top of the main column:

- **Type â†’ results in place.** Any non-empty query turns the listing into a
  global search over every saved tab, group and profile (the sidebar view is
  left untouched and returns when the query is cleared). `group:`, `profile:`
  and `is:` operators do the scoping explicitly. Inside the unlocked
  Protected area the search is confined to protected tabs; `is:protected`
  outside never reveals anything, and the lock screen never searches.
- **Focus / Ctrl+K â†’ commands.** Clicking the field or pressing Ctrl+K opens
  a command list right under it (navigation, add tab, bulk select, layout,
  export/import, settings, lock Protected). â†‘â†“ moves, Enter runs, Esc closes
  the list, a second Esc clears the query, a third blurs. Ctrl+K always
  just focuses/selects this same field.
- **No duplicated tab results.** The old palette listed tabs next to the
  listing; now tab matches exist only once, as the normal cards below.
  When the query matches no command, a pill shows what Enter will open
  ("Open top match â€¦") and the wrapper reserves space so it never covers
  the heading.
- **Navigation leaves search.** Clicking any sidebar item, profile, mobile
  tab or "Go to â€¦" command clears the query. Commands that don't navigate
  (bulk select, layout, backupsâ€¦) keep the current query/listing so they act
  on what you're looking at. Changing the query clears any bulk selection.
- **Removed while merging:** `CommandPalette` component & modal, the
  `#zennex-search` / `#zennex-search-mobile` inputs, the sidebar "Commands
  & quick search" button, and the duplicate "Create an automation rule"
  command (it only navigated to Automations). Bulk "Protect selected" now
  also works inside the unlocked Protected view.

Supported browsers in the model: Brave, Edge, Firefox, Chrome.
Current daily use: Brave only (owner's Profile 1 + Profile 2).
**Sidebar rule:** a browser/profile appears only after tabs are saved
from it â€” never by default. Clear the demo data and it empties.

### Audit v2 highlights

- **Capture (Â§3.1):** toolbar button / shortcut only â€” the v1 injected
  on-page pill and `<all_urls>` access are **removed**. *Save* keeps
  the tab open; *Save & close* closes only after the storage write
  succeeds (a failed/duplicate save never closes). Duplicates in
  the same profile warn first (open existing / save anyway); the same
  URL in another profile is not a duplicate.
- **Import (Â§3.1):** open tabs, selected (highlighted) tabs, and stash
  flows preserve native group name/order and source browser+profile.
- **Reopen (Â§2, Â§3.4):** single item opens only itself; a group
  restores all tabs as a group (confirm first above 15). Renames
  apply **on restore** â€” Zennex never promises to rename closed
  browser groups. Cross-profile opens in the extension ask first;
  the desktop launches the original profile or explains the error â€”
  never a silent fallback.
- **Resume (Â§3.3):** on an explicit current-tab save, scroll position
  and selected text are remembered (skipped on banking/payment
  hosts) and restored where the page allows scripting; otherwise the
  tab simply opens normally. Everything else is honest about that.
- **Sweep (Â§3.2):** the popup suggests open tabs untouched for a
  chosen window (default 7d, from browser `lastAccessed`), excluding
  pinned/active/audible/private tabs. Nothing closes without a tap.
- **Weekly review (Â§3.4):** per-tab toasts replaced by one dismissible
  weekly banner + review view (Open / Keep / Snooze / Archive).
  Stale age default 90d, configurable. "Last opened" means opened or
  saved through Zennex only.
- **Safety (Â§3.5):** deletions go to **Trash** (restore or empty
  explicitly; undo-to-trash from the popup); no automatic
  deletion/moves anywhere. Export/Import JSON covers notes,
  groups, profiles, resume data â€” with a tested migration
  (`normalizeState`) for older vaults.
- **Protected area (owner addition, replaces Archived):** a
  password-guarded section (salted SHA-256 verifier, unlock is
  session-only). Drag any browser/profile onto **Protected** in
  the sidebar â€” or use its lock button â€” and everything from that
  source routes straight there, invisible in main views, search
  and counts. While inside, only Protected content renders (main
  grid hidden) until **Exit & lock**. Rules are manageable inside
  the unlocked area; tabs can be unprotected individually.
  Honest limit: this is a screen lock â€” the local vault file is
  not yet encrypted at rest (planned hardening).
- **Quality (Â§4):** one search/command omnibar (Ctrl+K; title/URL/group/
  browser/profile plus command names), visible focus, aria labels
  (combobox + listbox on the omnibar), text labels beside every
  colour cue, `prefers-reduced-motion` support, first-run setup
  checklist, and a 60-card render cap per group (5,000-tab smoke test).
- **Privacy (Â§5):** permissions are `tabs, tabGroups, storage,
  favicon, activeTab, scripting, contextMenus, alarms` plus host access
  to `http://127.0.0.1:17321/*` (the local bridge) â€” explained in the
  popup. Only http(s) URLs are stored/launched; the Rust host passes
  argv only.

Vault data: extension â†’ `chrome.storage.local`; web preview â†’
`localStorage`; **both sync through the local bridge**
(`scripts/.bridge-vault.json`) so Brave captures appear in the
localhost app within seconds; desktop â†’ `vault.json` in app-data.

## Run it

```powershell
cd path\to\Zennex
npm install
npm run bridge         # in a second terminal: local sync bridge (127.0.0.1:17321)
npm run dev            # vault preview: http://127.0.0.1:5173
npm run build:all      # vault + extension builds, dashboard copied in

# Load the extension: chrome://extensions (Brave: brave://extensions)
# â†’ Developer mode â†’ Load unpacked â†’ path\to\Zennex\Brave-Extension
# (ready-to-use build; see HOW-TO-ADD.txt inside it. Rebuild it any time
# with: npm install && npm run build:all, then copy extension\dist)
# â†’ pin it (puzzle-piece menu) so the icon sits in the toolbar.
# Pair this profile once in the popup, then from ANY page you can:
#   â€¢ click the Zennex toolbar icon (badge shows your parked-tab count)
#   â€¢ right-click the page or tab â†’ "Save tab to Zennex" / "Save & closeâ€¦"
#   â€¢ Ctrl+Shift+Z = save & close Â· Ctrl+Shift+L = save, keep open

# Desktop app (Tauri) â€” the real executable, no URL/dev server needed:
cd src-tauri
cargo build --release   # portable exe: target\release\zennex.exe
# â€¦or with the Tauri CLI (cargo install tauri-cli --version "^2.0"):
cargo tauri build       # NSIS installer: target\release\bundle\nsis\Zennex_*_x64-setup.exe
# Dev mode (hot reload): cargo tauri dev
```

**Using the desktop app:** run `Zennex.exe` (or install the NSIS setup) —
that’s all. The app auto-starts its own bundled sync bridge on launch
(Node.js on PATH required) and stops it on exit, so after a reboot you
just open the app: no terminal, no bridge command, no URL. Live sync
with the Brave extension works while the app is running (extension
captures queue while it’s closed and flush on next launch). Its vault
lives in `%APPDATA%\com.zennex.app\` (`vault.json` + `bridge-store.json`;
Protected tabs encrypted there too, same password). If a bridge is
already listening on 17321 (e.g. started manually), the app uses it
as-is instead. Without Node.js the app still works standalone.

### Reloading after an update (v0.4.2)

1. `npm run build:all` (vault + extension builds, dashboard copied into the extension).
2. `brave://extensions` â†’ **Reload** on Zennex (unpacked from `extension\dist`).
   The Zennex extension vault tabs/popup already open need a refresh.
3. Refresh `http://127.0.0.1:5173/` (or restart `npm run dev`). Vite is pinned
   to `127.0.0.1` in `app/vite.config.ts`; its default `localhost` binding
   resolves to IPv6 `::1` only on some Windows machines, which made the
   `127.0.0.1` URL fail to connect.
4. Keep `npm run bridge` running â€” Live sync, backups/restore and
   **opening tabs in their original browser profile from the web/extension
   dashboard** (`POST /open`) all need it. Restart the bridge after updating
   `scripts/bridge-server.mjs` so the `/open` endpoint is loaded.
   - Backups live in `scripts/.backups/` next to `.bridge-vault.json`
     (25 kept, at most one every 15 seconds; "Snapshot now" forces one).
   - `ZENNEX_BRIDGE_FILE=<path>` points the bridge at another vault file
     (used by the headless test suites so the real vault is never touched).
   - `Ctrl+K` focuses the simple view-scoped search field in the dashboard;
     Enter opens the top match, Esc clears/blurs.
   - `POST /open` accepts `{ browserId, profileDir, executablePath?, urls[],
     newWindow }` from localhost or extension origins with the
     `x-zennex-bridge: 1` header; it validates http(s) URLs only and spawns
     the browser with argv (no shell).

## Tests

```powershell
npm test   # 20 unit tests: merge/tombstones, query language, duplicates, automations, AES-GCM, migration, 5k smoke
```

Headless end-to-end suites used during earlier verifications (in
`%TEMP%\opencode`, not part of the repo): web dashboard smoke (55 checks),
extension popup/dashboard (20 checks), bridge backups/restore/SSE/security
(19 checks), and backup-restore convergence across web + extension
dashboards (16 checks). Those v0.4.1 suites target the removed omnibar/trash/
tools UI and are stale. The v0.4.2 card-click / Open / Restore-group launch
check (`zennex-card-click-test.mjs`, 10 checks) passes against the current
dashboard with `/open` intercepted so no real browser is launched; bridge
`/open` validation/spawn-contract checks pass against the live bridge.

## Phase 2 (next)

1. Native Messaging host (`com.zennex.host`) + per-browser registry
   registration so each profile's extension feeds ONE desktop vault.
2. Regroup-on-restore handshake for tabs the desktop app launches
   into a profile (group + Zennex name applied inside that profile).
3. Firefox build (no native tabGroups API â€” groups labelled honestly).
4. Manual per-browser/profile reopen checklist (audit Â§7) on a machine
   with each browser installed; Brave Profile 1 â†” Profile 2 first.

## License

MIT - see [LICENSE](LICENSE).
