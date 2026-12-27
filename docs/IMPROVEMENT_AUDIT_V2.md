# Zennex Improvement Audit v2 — implementation log

Baseline inspected 2026-12-24 before edits (audit §0). v2 wins over v1
where they conflict. User's later instruction also applies: Brave-only
in practice, and a browser/profile appears in the sidebar **only**
after tabs are saved from it (never by default). Implementation approved.

## 0. Baseline inspection (evidence from code)

| Requirement (v2) | Baseline | Evidence |
|---|---|---|
| §2 Rename applies on restore; no promise for closed groups | Partial | `app/src/storage.ts` regroups+renames on extension restore; vault badges `pending`. Wording to be tightened. |
| §2 Last-opened = via Zennex only | Done | `lastOpenedAt` set only in vault open/restore paths (`App.tsx`). |
| §2 Weekly review (not per-tab toasts) | Missing/wrong | Per-tab toast stack in `App.tsx`; to be replaced (§3.4). |
| §2 Capture = toolbar + shortcut, no injected button | Wrong vs v2 | Content-script pill (`extension/src/content.ts`) + `host_permissions: <all_urls>`; to be removed. |
| §2 Profile labelled once + desktop bridge launches it | Partial | Popup pairing done; Tauri `launch_in_profile` done; Native Messaging host missing (extension queues to outbox). |
| §2 Unavailable profile: never silent fallback | Partial | Rust returns error, but web/extension open paths proceed in current/default browser with only a toast. To add confirm/remap. |
| §2 Group reopen all-as-group; confirm >15 | Partial | Restore-all-as-group done; no >15 confirmation. |
| §2 Light glass, reduced motion | Partial | Glass everywhere; no `prefers-reduced-motion` handling. |
| §3.1 One-click save, no form required | Partial | Popup/pill exist; pill removed by v2, shortcut exists. |
| §3.1 Optional note / return date | Missing | No fields on `TabItem`. |
| §3.1 Import selected tabs/groups, keep order | Partial | Import-open exists; order not sorted by window/index; no selected-only import. |
| §3.1 Save vs Save-and-close (close only after confirmed save) | Partial | Pill = save&close; popup had no save-only-current. Close already happens after storage write awaits. |
| §3.1 Duplicate warn + open existing / save anyway; other profile ≠ duplicate | Partial | Merge is profile-scoped and skips+counts duplicates, but no warn/offer UI; close still happened on duplicate current-tab stash. |
| §3.2 Stale open-tab sweep (default 7d, excl. pinned/active/audible/private) | Missing | Nothing reads `Tab.lastAccessed/audible/incognito`. |
| §3.3 Scroll/selection resume | Missing | No capture or restore. |
| §3.4 Search title/URL/note/group/browser/profile + shortcut | Partial | Title/URL/domain/tags only; no shortcut; note/group/browser not searched. |
| §3.4 Home: pinned groups, recent, due, 3 forgotten | Missing | No home view, no pinned groups, no due dates. |
| §3.4 Weekly review Open/Snooze/Keep/Archive, dismissible/off | Missing | Keep/Archive states don't exist; per-tab snooze/dismiss only. |
| §3.5 Undo + trash, no auto permanent deletion | Partial | Undo-last-stash exists; delete was permanent; no trash. |
| §3.5 Export/import everything | Done | JSON export/import of full state (will include new fields). |
| §4 Keyboard, focus, SR labels, contrast, never colour-alone | Partial | Text labels exist (good); icon buttons mostly title-only; no Ctrl+K; no focus-visible styling. |
| §4 First-run setup + honest empty/error states | Partial | Pairing box exists; vault empty state generic; no setup checklist. |
| §4 Responsive at 5,000 tabs | Missing | All tab cards render; no cap/virtualisation, no generated-data test. |
| §5 Fewest permissions, explained | Partial | `host_permissions <all_urls>` for content pill is broader than needed once pill is removed. |
| §5 Bridge accepts only Zennex extension | Not feasible yet | Native Messaging host not built (phase 2); Tauri commands are local-app only. |
| §5 Safe URLs only; no shell from tab data | Partial/Done | Merge allowed ftp; Rust uses argv arrays (no shell) — good. |
| §5 No page-content reads on sensitive sites w/o explicit action | Done (baseline) | Baseline read no page content. New resume capture must be explicit-action-only + sensitive-host skip. |

Baseline verification at inspection: `npm test` 5/5, `npm run build:all`
OK, `cargo check` OK, Brave-only sidebar confirmed by screenshot.

## Implementation (priority order §6)

### Step 1–2: safety, capture, import, correct-profile reopen
- Removed injected pill + `<all_urls>` (`extension/src/content.ts`
  deleted; manifest now `tabs, tabGroups, storage, favicon,
  activeTab, scripting`, explained in popup). Capture = popup +
  `Ctrl+Shift+Z`.
- Save (keep open) vs Save-&-close added; close happens only after
  the storage write resolves. Single-tab duplicates warn with
  Open-existing / Save-anyway and do not close the tab. Same URL in
  another profile is not a duplicate (profile-scoped merge, tested).
- Import-selected (highlighted tabs) added; imports sorted by
  window+index with one batch timestamp (order preserved).
- Optional note + return date at capture (popup + manual add).
- Scroll/selection captured only on explicit current-tab saves,
  skipped on banking/payment hosts; restored on extension reopen
  where scriptable, otherwise opens normally.
- Cross-profile extension opens now confirm first; Tauri launch
  errors surface as explanations (no silent fallback). Rust host
  refuses non-http(s) URLs and uses argv only (no shell).
- Group restore confirms above 15 tabs; rename wording = "Renames
  on restore" (no promise for closed groups).

### Step 3: search, notes, undo/trash, export
- Search covers title/URL/domain/tags/note/selection/group/browser/
  profile; Ctrl+K focuses it. Notes editable per card.
- Deletion → Trash (restore / permanent delete / empty-trash, all
  explicit); popup undo now trashes instead of erasing. Archive
  hides but stays searchable. Export/import unchanged in shape,
  now carrying all new fields.
- Migration: `normalizeState` (tested) upgrades v1 vaults, drops
  only unsafe URLs, forces the removed pill toggle off.

### Step 4: sweep + weekly review
- Popup sweep: open tabs untouched ≥ chosen days (default 7) from
  `lastAccessed`, excluding pinned/active/audible/private; per-item
  Stash/Keep, nothing automatic.
- Per-tab toasts deleted. One weekly-review banner (dismiss 7d or
  off in Settings) + Weekly review view with Open/Keep/Snooze/
  Archive per stale tab. Stale default stays 90d configurable.

### Step 5: resume, return dates, home
- Resume capture/restore as above (partial by design where pages
  can't be scripted). Return dates captured in popup/manual add,
  badged on cards, surfaced on Home.
- Home screen (new default view): brand banner, pinned groups
  (pin toggle on group headers), Due now, Recent saves (5),
  Forgotten (3 oldest stale).

### Step 6: accessibility, performance, branding
- Focus-visible outlines, aria labels on icon buttons/inputs,
  dialog roles, `prefers-reduced-motion` (aurora + transitions),
  higher-contrast meta text, first-run setup checklist empty state,
  mobile nav row. 60-card render cap per group + "Show all".
- Branding integrated from the provided zip: `assets/brand-source/`
  originals preserved; `scripts/make_brand_icons.py` derives Tauri
  `.ico/.png`, extension `icon128.png`, web `brand/icon.png`. Used in
  sidebar logo, empty state, popup logo, action icon, favicon,
  manifest. The banner was briefly used as a Home hero, then removed
  at the owner's request — it now stays unintegrated in
  `assets/brand-source/` for later use.

## Verification after v2 changes
- `npm test`: 8/8 pass (incl. safe-URL rejection, metadata carry,
  migration, 5,000-tab smoke <2s).
- `npm run build:all`: web + extension + dashboard copy OK;
  manifest verified: no content_scripts, no host_permissions.
- Headless screenshot: Home with banner/logo, weekly banner,
  Brave-only sidebar (Profile 1/2), Archived/Trash nav — correct.
- Dev server left running at http://127.0.0.1:5173 (HTTP 200).

## Addendum: Archived → Protected (owner decision, supersedes §3.4 Archive)

- Archived section/action replaced by a password-protected area:
  salted SHA-256 verifier (`hashPassword`, tested), session-only
  unlock, setup/unlock gate replaces the main grid while locked,
  and only protected content renders while inside until
  **Exit & lock**. Legacy `archivedAt` tabs migrate to visible
  normal tabs in `normalizeState` (never lost).
- Drag-&-drop: sidebar profile rows are draggable onto Protected;
  per-profile lock buttons and an in-area rules panel (profile or
  whole-browser rules, e.g. `brave:*`) do the same. Captures from
  a ruled source are marked protected at capture time in the
  extension background; manual adds can opt in or auto-route.
- Protected tabs are excluded from main views, Home, search,
  sidebar counts and extension summary counts — verified live via
  CDP automation: setup → unlock → protect Brave Profile 1
  (5 tabs, rule `brave:Profile 1`) → contents visible inside →
  Exit & lock → 0 protected items in main grid, 5 still stored.
- Honest limit (stated in the gate UI): screen lock only — the
  local vault file is not yet AES-encrypted at rest; that is the
  next hardening step and needs no data-model break (same flag).

## Addendum: UI/UX Pro Max polish pass

Skill searches run (`ui-ux-pro-max`): design-system for
"productivity browser tab manager dark glassmorphism", plus
`ux` domain for "keyboard focus visible" and "dark mode text
contrast". The generic design-system palette (light flat teal)
was rejected as off-brand vs the approved Dark Aurora identity
and existing logo; verified guidance applied instead:
- Contrast: muted text raised en masse (white/35–55 → 55–70) toward
  the 4.5:1 normal-text target; aurora blobs dimmed (0.50→0.30,
  gradient alphas lowered) so text never sits on bright wash;
  glass surfaces slightly lifted (bg + border opacity up).
- Focus: existing `:focus-visible` ring kept; status toast made
  `pointer-events-none` so it can never obscure a focused control.
- Targets/motion: toolbar icon buttons now uniform 40px; sidebar
  rows and card/group icon buttons padded up; card hover is a
  200ms ease-out transform (skill range 150–300ms).
- Type: tab titles semibold with slight tight tracking, H1
  tracking-tight, counts/dates `tabular-nums`. Extension popup
  muted text bumped likewise.
Verified: `npm test` 11/11, `npm run build:all` OK, screenshot
compared — visibly brighter small text, calmer backdrop.

## Addendum: simplification pass (owner decision, supersedes Home/tags/notes)

- Home no longer has sections (pinned/due/recent/forgotten removed,
  along with pinning, sort/layout controls, weekly banner on Home,
  collections UI, and the Ungrouped nav item). **Home is the full
  listing**: saved tabs appear immediately as rows; imported/added
  browser groups render as stacked collapsible group cards that
  expand to their tabs.
- Per-tab cards reduced to **Open** (+ discreet trash icon; Restore/
  Delete-forever in Trash; Unprotect inside Protected). Removed:
  tags, notes (display/edit/capture inputs in vault, manual-add and
  extension popup), move-to-group dropdown, keep/snooze/protect
  card buttons, due badges, selection quotes. Data fields remain
  dormant for backward compatibility; nothing reads them in the UI.
- No demo data ships anymore (`seedState` = empty), and
  `normalizeState` migration drops any stored `demo` tabs and their
  now-empty groups (e.g. Clients/Instagram/Facebook examples) while
  keeping the user's own tabs/groups. Tested.
- Verified live via CDP: fresh vault shows the setup empty state
  with no demo groups; manually adding one tab lists it under
  Ungrouped with a single Open button and no move dropdown; the
  source profile (Brave · Default) appears in the sidebar only
  after that save.

## Could not verify here (honest limits)
- §7 reopen-in-original-profile matrix: Rust launch compiles and
  `cargo check` passes, but the Tauri GUI + Native Messaging host
  are not built yet (phase 2), so desktop-launched regroup/rename
  and cross-browser reopen from the *extension* vault are not yet
  end-to-end tested. Within one Brave profile, extension restore
  (incl. regroup+rename via tabGroups) is implemented.
- Firefox: not installed on this machine; no Firefox build yet.
- Scroll restore: implemented for extension reopen where scripting
  is allowed; not exercised against live pages in this session.
- Rename sync badge semantics: "Renames on restore" everywhere a
  Chromium browser-group exists; live-renaming an already-open
  matched group remains optional/unimplemented per v2 §2.

## v0.4 feature drop — implementation log (10 additions)

Owner asked for 10 substantial (non-small) ideas and to start on them
immediately. All ten are implemented, built and verified.

1. **Live Sync 2.0 (SSE + status pill).** `scripts/bridge-server.mjs`
   exposes `GET /events` (token + origin gated) and broadcasts
   `{seq, updatedAt}` on every mutation; `app/src/storage.ts`
   `subscribeBridge()` keeps an EventSource open (auto-reconnect) and the
   sidebar footer shows *Live sync* / *Bridge offline* with last-sync time.
   The 4s poll + focus/visibility sync remain as a safety net.
2. **Workspaces.** `Workspace` / `WorkspaceWindow` / `WorkspaceTab` in the
   shared model; extension `captureWorkspace()` (popup button + context
   menu `zennex-save-workspace`) snapshots every normal window (tab order,
   pinned, native group name/colour, source profile); `WorkspacesView`
   lists/restores/renames/deletes; restore reopens windows + tabs +
   tabGroups in the extension, or `launch_in_profile` per window in Tauri.
3. **Command Palette + query language.** `Ctrl+K` (`CommandPalette`)
   filters commands + tabs + workspaces; `parseQuery` / `matchesQuery`
   support `profile:`, `domain:`, `group:`, `is:stale|protected|trash`,
   `after:`, `before:` plus free words. `is:trash` switches the Home listing
   to Trash scope (bulk actions follow); `is:protected` never reveals
   protected titles outside the unlocked Protected area.
4. **Duplicate Radar.** `canonicalUrl()` strips hash, `www.`, trailing
   slash and tracking params (`utm_*`, `fbclid`, `gclid`, `ref`, `si`,
   `feature`, …); `findDuplicateSets()` groups active tabs (cross-profile
   included) and the view offers "keep newest, trash extras".
5. **Insights.** KPI cards (tabs parked, RAM reclaimed estimate, protected
   count, stale count), captures per day for 14 days, top domains, profile
   split — all computed from the vault, no telemetry.
6. **Automations.** `Automation` rules match domain / title / profile and
   file into a group and/or move to Protected; `applyAutomations()` runs on
   extension capture (activity detail notes the matched rule) and via
   "Apply to existing" in the dashboard. CRUD + enable toggle.
7. **Timeline.** `ActivityEvent` ledger (max 400, newest first) merged by
   event id; captures, opens, trash, restores, protections, workspace saves,
   automation changes, backup restores. Protected tabs are logged by domain
   only. Timeline view + "Undo last trash".
8. **Versioned bridge backups + point-in-time restore.** Rolling snapshots
   in `<vault dir>/.backups` (25 kept, >=15s apart; `POST /backups
   {action:"create"}` forces one). Restore (`POST /backups {restore:id}`):
   - replaces state + snapshot tombstones; tabs that existed before the
     restore but not in the snapshot are added to `tombstones` so stale
     clients cannot resurrect them;
   - bumps `store.epoch`; clients remember the epoch (localStorage /
     chrome.storage `zennex.bridgeEpoch`) and treat a changed epoch as
     authoritative replace instead of merge (web + extension dashboard in
     `storage.ts`, extension background `syncFromBridge`);
   - bumps restored tabs' `rev` and items' `updatedAt` above every value
     the bridge has seen, so an offline client's post-snapshot edit with a
     higher rev cannot overwrite the restored copy (edits made after the
     restore still apply normally);
   - records a `backup-restored` activity event.
   `ZENNEX_BRIDGE_FILE` redirects the vault (tests use a temp file).
9. **Bulk operations + render caps.** Multi-select mode with per-card
   checkbox (`aria-pressed`), bulk bar (open, protect, unprotect, restore
   in Trash scope, trash, delete forever), ungrouped cap 60 with "Show all".
10. **Encrypted export + Protected auto-lock.** `encryptJson`/`decryptJson`
    (AES-256-GCM, PBKDF2-SHA256 150k rounds, random salt+iv) for a portable
    `.zennex` backup; import auto-detects encrypted files and prompts for
    the password (wrong password → clear toast). `settings.autoLockMinutes`
    (never / 5 / 15 / 30, default 15) locks the Protected area after
    inactivity.

### Verification (v0.4)

- `npm test`: **20/20** unit tests pass (`packages/shared`).
- `npm run build:all`: OK (app bundle, extension `popup.js` 7.72 kB /
  `background.js` 21.03 kB, dashboard copied); extension manifest 0.4.0.
- Headless CDP tests (temp bridge vault, real vault untouched):
  - web dashboard smoke: **49/49** (views, palette, operators, bulk ops,
    SSE live update, workspace snapshot/delete sync, settings/backups,
    auto-lock, no console errors);
  - extension in headless Brave: **20/20** (popup Save workspace button,
    workspace snapshot reaches bridge, `IMPORT_OPEN` capture, capture-time
    automation files tab into Research + activity event, extension
    dashboard views, no service-worker errors);
  - bridge API: **19/19** (snapshot list/create, restore, epoch bump,
    tombstone-on-restore, stale-client resurrection blocked, post-snapshot
    edit with higher rev blocked, post-restore edits/captures still work,
    SSE initial + broadcast, header/origin/token rejection);
  - restore convergence: **16/16** (web + extension dashboard both open,
    post-snapshot capture + edit reach both via SSE, restore from the web
    Settings UI, epoch bumps, web local vault replaced, both listings show
    the snapshot, nothing leaks back after settling, new captures sync).
- Known limits: Protected remains a screen lock (vault not encrypted at
  rest); backup restore is bridge-side only (local extension storage
  converges on the next sync, not while the bridge is offline); headless
  Chrome 137+ refuses `--load-extension`, so the extension suite runs in
  headless Brave.

## v0.4.1 — unified omnibar (search bar + command palette merged)

Owner feedback: the search bar and Ctrl+K command palette looked like two
versions of the same thing and forced switching between them. Decision:
merge them into ONE field, delete the overlapping pieces, simplify where
possible (no second copy of tab results).

**What changed**

- `features.tsx`: `CommandPalette` + `CommandItem` removed entirely.
- `App.tsx`:
  - one omnibar at the top of `<main>` (`#zennex-omni`, role=combobox,
    aria-controls/activedescendant into a role=listbox command panel);
  - removed the sidebar search input (`#zennex-search`), the mobile search
    input (`#zennex-search-mobile`) and the sidebar "Commands & quick
    search" launcher button;
  - Ctrl+K now scrolls the main column to the top and focuses/selects the
    same omnibar field (no modal);
  - query semantics: a non-empty query makes the listing a **global
    search** over every group and profile (live, in place). `is:trash`
    searches Trash. Inside the unlocked Protected view search is confined
    to protected tabs; on the lock screen nothing is searched/listed.
    With an empty query the selected sidebar view / profile filter drives
    the listing as before. `go()` (sidebar, mobile nav, profile buttons,
    "Go to …" commands, lock exit, protect-source routing) clears the query;
    the "Start bulk selection" command first goes Home when invoked from a
    (non-search) tool view;
  - command matching: free query words match command label + hint;
    operator-only queries match no commands; empty query lists all
    commands as "Quick actions"; ↑↓ move, Enter runs, Esc closes the list
    → Esc clears the query → Esc blurs; Enter with no matching command
    opens the top tab result (with a visible "Open top match …" pill and
    reserved space so it never overlaps the heading);
  - tab hits are NOT repeated in the command panel — the cards in the
    listing below are the single result surface (bulk bar also works over
    search results);
  - dropped the duplicate "Create an automation rule" command (same
    destination as "Go to Automations"); "Go to Duplicate Radar" hint is
    pluralised;
  - fixed while in there: bulk checkboxes / "Protect selected" vs
    "Unprotect selected" now work in the unlocked Protected view
    (`selectable = bulkMode`; count = visible tabs), because every rendered
    tab in a listing is actionable;
  - changing the query clears the bulk selection so bulk actions can never
    touch tabs hidden by a new search.
- `extension/public/manifest.json`: 0.4.0 → 0.4.1.
- `README.md`: v0.4.1 section describing the merge, removed parts and
  omnibar behaviour; reload/test steps updated.

**Verification (v0.4.1, isolated temp bridge vault — real vault untouched)**

- `npm test`: 20/20. `npm run build:all`: OK (extension manifest 0.4.1,
  dashboard copied). tsc passes.
- Web dashboard CDP smoke: **55/55**, including: one omnibar exists and the
  old inputs/launcher/palette are gone; Ctrl+K focuses it and opens Quick
  actions; ArrowDown ×2 highlights "Go to Protected area" while focus stays
  in the field; typing "go to insi" filters commands and Enter navigates to
  Insights + clears the field; from Insights, typing `domain:github.com`
  shows "Search results" with the Pull Requests tab and no command list;
  Esc clears and returns to Insights; `domain:youtube.com` narrows the
  listing to 3 YouTube tabs; `is:trash` → "Trash is empty"; `is:protected`
  never leaks; "pull requests" shows the "Open top match" pill and Enter
  opens that tab (toast); the clear button restores Home. All earlier v0.4
  feature checks (views, automation, timeline, bulk, SSE, workspaces,
  settings/backups, auto-lock) still pass, no console errors.
- Mobile viewport (390×844) screenshots checked: omnibar at top, no search
  duplication, dropdown and "Open top match" pill sit cleanly above the
  heading/results.
- Extension + restore convergence suites re-run against the rebuilt
  extension 0.4.1 (see below this section in the run log / final report).

## v0.4.2 — simplification, card click, original-profile launch from web

Owner feedback: the dashboard had grown too many surfaces; Trash, Weekly
review, Tools (Workspaces, Duplicate Radar, Insights, Automations, Timeline)
and the omnibar command palette were not wanted. Also: clicking a tab card
must open the tab in the **original browser/profile it was captured from**,
and profiles must be deletable as a whole. This section supersedes earlier
addenda where they conflict (notably Trash, Weekly review, Workspaces,
Duplicate Radar, Insights, Automations, Timeline and the v0.4.1 omnibar).

**UI simplification (`app/src/App.tsx`)**

- Sidebar: **Home**, **Protected** (+ lock), **Saved profiles** (click to
  filter, pencil to rename, lock icon to route captures to Protected, trash
  icon to delete the whole profile after confirm). Profile names are only
  ever set by the user; the default label is the `profileDir`.
- Removed: Trash view/undo, Weekly review, Tools section (Workspaces,
  Duplicate Radar, Insights, Automations, Timeline), and the omnibar /
  command palette.
- Search: one simple field scoped to the **current view** (Home searches
  Home; unlocked Protected searches Protected; locked Protected has no
  search field and returns no tabs). Live substring match on title, URL,
  domain, group name and profile label (`you` matches YouTube); Ctrl+K or
  click focuses; Enter opens the top match; Esc clears/blurs. No operators,
  no commands, no view switching.
- Delete is permanent in the UI. Internally it is still a `deletedAt`
  tombstone + `rev++` so deletions propagate through the bridge to the
  extension and cannot be resurrected by a stale copy; deleted tabs are
  filtered from every view and backups/imports drop trashed items.
- Groups stay as stacked collapsible cards (Restore group, rename, delete
  permanently with confirm), 60-card render cap per group.
- Profiles: delete removes the profile row plus every active tab of that
  profile (including Protected tabs) as tombstones, prunes empty groups,
  clears its custom name and any Protected rules. Custom names live in
  `VaultSettings.profileNames` keyed by `browserId:profileDir`.
- Kept: Dark Aurora glass/motion, Protected password gate with auto-lock,
  manual add tab, JSON export/import, encrypted `.zennex` backup, bridge
  snapshots/restore in Settings.
- Protected area: the "This is a private area / main vault stays hidden"
  info card (and its rule chips) is removed — the unlocked view now goes
  straight to the protected tab listing.
- Duplicates (owner request): `findDuplicateSets` gained a
  `main | protected | all` scope (default `main`, unchanged behaviour).
  Detection runs over the whole current area, so cards are flagged with a
  "Duplicate · N copies" badge anywhere they appear (groups, ungrouped,
  profile filters, search results). Each area has its own **Duplicates**
  sidebar entry (Protected's only rendered while unlocked, so no count
  leaks through the lock screen) listing sets newest-first with
  "Keep newest, delete rest" (permanent tombstone delete, confirmed).
  Search inside the area filters its sets; bulk select works there too.
  Verified: 21/21 unit tests (incl. scope-isolation test) and a 21-check
  headless CDP run against an isolated temp bridge vault covering
  canonical-URL matching (utm/www/hash variants), cross-area isolation,
  lock gating, and keep-newest deletion propagating to the bridge.
  Follow-up: Duplicates clicks land directly on the Duplicates view in one
  step (the view-change effect no longer resets `showDuplicates` after
  `openDuplicates` sets it; `go()`/profile clicks clear it explicitly), and
  while inside the unlocked Protected area the sidebar/mobile nav hide
  Home + the main Duplicates entry — only Protected, its Duplicates,
  Lock protected and Saved profiles remain. Saved-profile clicks inside
  Protected filter the protected listing by that profile (the sidebar list
  switches to protected profiles with protected counts) and never exit to
  Home; leaving via Lock protected restores the main profiles/Home.
  Password recovery removed (owner decision): the Forgot password button,
  RESET panel and `resetProtection` path are deleted — Protected opens only
  with the actual password and forgetting it locks the area permanently in
  the app.

  **At-rest encryption built (owner-requested hardening).** Per-tab model:
  a protected tab at rest carries generic placeholders
  (`https://protected.zennex/<id>`, "Protected tab") plus `enc` — an
  `encryptJson` envelope (AES-256-GCM, PBKDF2-SHA256 150k, random
  salt/IV) over url/title/domain/note/selectionText/scrollY/returnDate/tags
  (`encryptProtectedTab`/`decryptProtectedTab` in shared). Storage layer
  invariant (`persistableState`): disk/bridge only ever receive ciphertext;
  plaintext protected tabs encrypt with the session password or are
  withheld (and crucially excluded from `deletedTabIds`, so a locked
  client can never tombstone the bridge's copies). Password lives only in
  module/session memory (+ `chrome.storage.session` for the extension
  worker), cleared on lock after re-encrypting in-memory tabs. Protect
  actions from a locked session prompt + verify the password first.
  Extension worker encrypts captures with the session password; without
  one they queue locally (`zennex.pendingProtected`, never synced) and
  drain at next unlock — the one residual plaintext window, plus
  plaintext metadata (profile/dates/counts). Bridge scrubs backup
  snapshots containing plaintext protected tabs once ciphertext exists
  (boot + on persist). Legacy plaintext vaults migrate automatically on
  first unlock. Verified: 22/22 unit tests (ciphertext-only + wrong-
  password rejection), isolated crypto CDP suite (bridge/localStorage/
  scrub/lock/wrong-vs-right password), isolated duplicates suite re-run
  (32 checks) — all against a temp bridge on a separate port proxied via
  CDP Fetch so the live bridge and the user's open dashboard are never
  swapped mid-test again (an earlier bridge-swap test method let the
  user's polling dashboard merge test data into the real vault; restored
  from snapshot seq 786 epoch 2, original password intact).
- Desktop executable (owner request): Tauri runtime now syncs through the
  bridge like web/extension (app-data `vault.json` merges with the bridge
  on load, saves also post to the bridge; bridge accepts
  `tauri.localhost` origins). `cargo build --release` produces the
  portable `zennex.exe` (8.9 MB; smoke-launched successfully, app-data
  vault bridge-merged) and `cargo tauri build` produces the NSIS
  installer. The exe does not start the Node bridge itself — keep
  `npm run bridge` running for live sync; offline it uses its local
  app-data vault standalone.
- Selection: the full-width "Select tabs" card is gone from normal view.
  Selection is toggled by a ListChecks icon button placed right beside
  **Add tab** (highlighted while active; click again or **Done** to exit).
  The compact bulk-action bar (count, Select all, Done, Open selected,
  Protect/Unprotect selected, Delete permanently) only appears while
  selection mode is on, in both Home and unlocked Protected.

**Card click + open in the original browser/profile**

- Tab card (`motion.article`) is now clickable/keyboard-activatable
  (role=button, Enter/Space) and calls the same `revisit(tab)` as the Open
  button. Inner buttons (Open, Unprotect, Delete, bulk checkbox) call
  `stopPropagation` so they never double-fire. In bulk mode a card click
  toggles selection instead of opening.
- **Web + extension dashboards** now ask the local bridge, which runs on
  this PC and can start another browser profile even though page JS cannot:
  `POST http://127.0.0.1:17321/open` with
  `{ browserId, profileDir, executablePath?, urls[], newWindow }`
  (header `x-zennex-bridge: 1`, localhost/extension Origin only).
  `scripts/bridge-server.mjs` validates http(s)-only URLs, resolves the
  browser executable (Brave/Chrome/Edge/Firefox/Opera) and spawns it with
  argv only (no shell): Chromium `--profile-directory=<dir> [--new-window]
  <urls>`, Firefox `-P <profile> [-new-window] <urls>`. This mirrors the
  Tauri `launch_in_profile` contract.
- Single tab Open/card click launches `[tab.url]` in `tab.profile`;
  Restore group launches all group URLs in a new window of the first tab's
  profile (`targetProfile` if given).
- Fallback stays honest: if the bridge is offline or reports the browser
  isn't installed, web/extension fall back to the current browser profile
  and the toast says so (`… (original profile unavailable: <reason>)`), or
  plain "Opened in this browser" when the bridge is offline.
- Tauri desktop path unchanged (`launch_in_profile`).
- Extension manifest bumped `0.4.1 → 0.4.2`.

**Verification (v0.4.2)**

- `npm test`: 20/20 pass.
- `npm run build:all`: web + extension + dashboard copy OK (tsc clean).
- Bridge `/open` security/validation via live bridge: missing urls 400,
  non-http(s) 400, unknown browser 404, missing profileDir 400, bad Origin
  403, missing token 403, harmless spawn-contract check 200.
- Headless Chrome CDP check on the real dashboard (`zennex-card-click-test.mjs`,
  `/open` intercepted so no real browser was launched): **10/10** checks —
  clicking the Deep Work card body sends `brave / Profile 2 / youtube.com/
  watch?v=abc123`, toast names Profile 2; Open button on Claude sends
  `brave / Default` without double-firing from card click; Restore group
  sends `newWindow: true` with the 3 group URLs in `Profile 2`; Enter on a
  focused card also triggers `/open`.
- Existing v0.4.1 CDP suites target the removed omnibar/trash/tools UI and
  are stale; not rerun.
- Honest limit unchanged: from a plain web page, opening a profile relies
  on the local bridge being running; if it is down the tab opens in the
  current browser and the toast says the original profile was unavailable.
  Tauri desktop still provides `launch_in_profile` independently of the
  bridge.
