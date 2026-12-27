# Zennex — Technical Plan (pre-implementation, per audit §7)

Status: APPROVED by user (hybrid desktop+extensions · save-&-close
on-page button · custom collections+tags · configurable stale,
default 90d). Phase 1 implemented — see `README.md` for the
requirement map and phase-2 remainder (Native Messaging host,
Firefox build). Vault persistence is JSON (app-data / chrome.storage
/ localStorage per runtime), not SQLite as originally sketched.
Source requirements: `docs/Zennex_Requirements_Audit_Discussion_Draft.md`

## 0. Environment inspected (2026-12-24, this machine)

- Windows NT 10.0.26300.0
- Node v24.19.0, npm 11.17.0
- Rust 1.100.1 / Cargo 1.100.1 available (Tauri desktop app is feasible)
- Browsers installed: Google Chrome, Brave, Microsoft Edge (x86)
- Firefox: NOT found installed — Firefox behaviour cannot be verified on this machine
- Chromium profiles detected (folder names only): Chrome `Default`;
  Brave `Default`, `Profile 1`; Edge `Default`
- `zennex/` was empty before this plan

## 1. The hard truth that drives the architecture

An extension-only app **cannot** satisfy audit §2.1. A Chrome extension
cannot enumerate Brave tabs, cannot know it should reopen a tab in
Brave Profile 1, and cannot launch another browser's profile. Browser
extension APIs are scoped to their own browser/profile instance.

Therefore the recommended architecture is hybrid:

- **Desktop vault app (the annex)** — Tauri 2 (Rust) + React/TypeScript.
  Single local vault (SQLite, local-only, no account/cloud per earlier
  decision). Launches browsers/profiles. Owns groups, rename authority,
  stale tracking, export/import.
- **Per-browser capture extensions** — one install per browser/profile.
  The only component that can see that browser's open tabs + native tab
  groups, and the only component that can rename/recreate native groups.
  Communicates with the desktop vault via Native Messaging
  (a small Rust host registered per-browser), with a localhost
  WebSocket + pairing-token fallback during development.
- **Shared packages** — types/schemas and UI kit shared between desktop
  and extension popup.

Monorepo: `apps/desktop`, `apps/extension`, `packages/shared`, `packages/ui`.

## 2. Requirement-by-requirement approach

### §2.1 Browser & profile awareness / reopen in original profile
- Desktop reads profile lists read-only from each browser's User Data
  (`Local State` profile cache for Chromium; `profiles.ini` for Firefox).
- Each tab records at capture: browserId, profileDir (e.g. `Profile 1`),
  profileDisplayName, executable path, source group if any.
- Honest limitation: extension APIs do not expose the profile *display
  name*. On first pairing the user confirms "this extension = Brave
  Profile 1" once; that binding is stored locally and reused.
- Reopen (Windows): Desktop spawns the original executable, e.g.
  `brave.exe --profile-directory="Profile 1" --new-window <urls>`
  (Firefox: `firefox.exe -P "<name>"`). If browser/profile is missing,
  Zennex must say so and only fall back to the default browser with
  explicit user consent (§3).
- Must verify on this machine: launching a second Chromium profile
  while the first is running (single-instance behaviour) and that URLs
  land in the intended profile.

### §2.2 Import tabs/groups, preserve hierarchy, stacked display
- Chromium extension: `tabs.query` + `tabGroups.query` (MV3) gives
  group id/title/color and tab→group membership. Hierarchy is preserved
  as stored data, never flattened.
- Firefox: native tab-group APIs are limited/version-dependent. Where
  unsupported, tabs import as an ungrouped collection labelled
  "browser groups not supported" — never fabricated.
- Vault UI: groups render as stacked, expandable/collapsible
  collections showing name, browser/profile, tab count (audit §2.6 motion).

### §2.3 Editable names + sync back to browser
- Zennex name is authoritative in the vault DB.
- Live sync: the extension *in that browser/profile* calls
  `tabGroups.update(id, {title})` when a matching live group exists and
  the vault is reachable. Sync state per group is shown honestly:
  `synced / pending (browser closed) / not-supported`.
- Restore path: on restore, desktop opens the tabs in the original
  profile; the extension there groups them and applies the Zennex
  name/color. If the browser cannot be reached, the Zennex name still
  stands in the vault — we never silently claim native sync happened.

### §2.4 Stale reminders (non-destructive)
- Track `savedAt` and `lastOpenedAt` (opened *via Zennex*). Tabs
  reopened manually outside Zennex are not tracked — stated limitation.
- On vault launch, tabs older than the threshold (config: proposed
  default 90 days, audit example 120) produce a toast/reminder queue:
  "You haven't opened this tab in N days. Revisit?" with
  Revisit / Snooze / Dismiss. Reminders never delete/move/ungroup (§3).

### §2.5 Fast capture button on webpages
- Recommended: a small floating Zennex pill injected by the extension
  content script (Shadow DOM, dismissible per-site, settings toggle).
  Click = one-click capture to the matching collection.
- Alternatives/complements: toolbar action (in browser toolbar, not
  on-page) and keyboard shortcut. Right-click-only flow is rejected
  per audit.
- Open decision: capture behaviour on click — save-only vs save-and-
  close tab (RAM goal) — see questions.

### §2.6 Premium UI / motion
- Dark Aurora Glass (earlier decision): animated aurora gradients,
  frosted glass surfaces, Space Grotesk + Inter.
- Framer Motion layout animations for stack expand/collapse, group
  create/restore transitions, staggered card entrances. Animations
  short (150–300ms), interruptible, no clunky waits.
- A calm list mode must remain usable with thousands of tabs:
  virtualised lists, search-first navigation.

### §3 Safety
- No automatic deletion/reorganisation anywhere. Destructive actions
  require explicit confirmation. Imports are additive and preserve
  source metadata. Local DB + JSON export/import backup (local-only
  means export is the portability story).

## 3. Phased implementation (after approval)

1. Monorepo scaffold, shared types, SQLite schema:
   browsers, profiles, groups, tabs, reminders/snoozes, settings.
2. Desktop vault UI: stacked groups, rename, search/filter,
   manual add/import JSON, stale-reminder toasts. Dark Aurora Glass.
3. Chromium extension (Chrome/Brave/Edge): popup stash
   current/all/by-group, on-page capture pill, Native Messaging to
   desktop, tab-group import.
4. Restore-in-original-profile launch + extension-side regroup/rename.
5. Rename live-sync states, stale engine, export/import, hardening.
6. Firefox adapter (untestable here until Firefox is installed).

## 4. Verification plan

- Unit tests: schema/migrations, stale calculation, profile parsing.
- Manual checklist on this machine: Chrome Default, Brave Default +
  Profile 1, Edge Default — capture, rename-sync, restore-to-profile.
- Firefox: marked UNVERIFIED until installed.
- No claim is shipped that a browser API cannot support (audit §2.3).

## 5. Open decisions needing the user (audit §6)

1. Architecture: hybrid desktop+extensions (required for §2.1) — approve?
2. On-page button: save-and-close, save-only, or both actions?
3. Custom Zennex collections/tags beyond imported groups — allowed?
4. Stale threshold: configurable (default 90d) vs fixed 120d; snooze?
5. Partial capture scope: imported group restored as new window
   (proposed) vs reopening into an existing window.
