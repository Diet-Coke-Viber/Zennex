/// <reference types="chrome" />
// Zennex extension service worker (Chromium MV3) — audit v2 shape:
//  §2 capture via toolbar popup + keyboard shortcut ONLY (the v1
//    injected on-page pill and <all_urls> access are gone).
//  §3.1 Save (keep open) vs Save-and-close (close ONLY after the
//    storage write succeeds; a duplicate/failed save never closes).
//  §3.1 duplicates warn; same URL in another profile is not a dup.
//  §3.2 stale open-tab sweep from Tab.lastAccessed/audible/incognito.
//  §3.3 scroll/selection captured only on an explicit current-tab
//    save, and never on banking/payment hosts (§5).
//  §2.3 group names: authoritative in Zennex, applied on restore.
import {
  applyAutomations, createEmptyState, deriveProtectedKey, domainOf, encryptProtectedTabWithKey, isEncryptedProtectedTab, isSafeWebUrl,
  matchesProtectionRules, mergeCapturedTabs, mergeVaults, normalizeState, uid,
  type ActivityEvent, type BrowserId, type ProfileRef, type TabItem, type VaultState,
} from 'zennex-shared';

const VAULT_KEY = 'zennex.vault.v1';
const BINDING_KEY = 'zennex.binding';
const SETTINGS_KEY = 'zennex.settings';
const LAST_BATCH_KEY = 'zennex.lastBatch';
const OUTBOX_KEY = 'zennex.outbox';
// Protected at-rest encryption: the dashboard stores the unlock password in
// chrome.storage.session (memory-only, cleared on browser close) so this
// worker can encrypt protected-bound captures. Without it, such captures
// are queued LOCALLY (never synced) until the next dashboard unlock.
const SESSION_PW_KEY = 'zennex.protectedPw.session';
const PENDING_PROTECTED_KEY = 'zennex.pendingProtected';
const NATIVE_HOST = 'com.zennex.host';
const BRIDGE_URL = 'http://127.0.0.1:17321';
const DASHBOARD_PATH = 'dashboard/index.html';

export interface Binding {
  browserId: BrowserId;
  profileDir: string;
  profileLabel: string;
}

const GROUP_COLORS: Record<string, string> = {
  grey: '#9ca3af', blue: '#3b82f6', red: '#ef4444', yellow: '#eab308',
  green: '#22c55e', pink: '#ec4899', purple: '#a855f7', cyan: '#06b6d4', orange: '#f97316',
};

// §5: never read page state on banking/payment sites, even on an
// explicit save. Scroll/selection are simply skipped there.
const SENSITIVE_HOST = /(bank|chase|wellsfargo|fidelity|vanguard|paypal|coinbase|binance|kraken|revolut|mint\.|plaid)/i;

const isSaveable = (url?: string): boolean => !!url && isSafeWebUrl(url);

const PROBE_KEY = 'zennex.probe';
const NO_PROFILE = 'Could not identify this browser profile. Start the bridge (npm run bridge), then try again. Nothing was saved or closed.';

let detecting: Promise<void> | null = null;

/** Ask the bridge which profile we are in (see scripts/detect-profile.mjs). */
async function runDetection(): Promise<void> {
  const probe = `zxp_${crypto.randomUUID().replace(/-/g, '')}`;
  await chrome.storage.local.set({ [PROBE_KEY]: probe });
  try {
    const res = await fetch(`${BRIDGE_URL}/whoami`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({ extensionId: chrome.runtime.id, probe }),
    });
    if (!res.ok) return;
    const { profile } = await res.json();
    if (profile) await chrome.storage.local.set({ [BINDING_KEY]: { ...profile, auto: true } });
  } catch { /* bridge offline: keep the last detected profile */ } finally {
    await chrome.storage.local.remove(PROBE_KEY);
  }
}

function detectNow(): Promise<void> {
  detecting ??= runDetection().finally(() => { detecting = null; });
  return detecting;
}

async function storedBinding(): Promise<(Binding & { auto?: boolean }) | null> {
  const b = (await chrome.storage.local.get(BINDING_KEY))[BINDING_KEY];
  // Old hand-typed bindings are ignored: they defaulted every profile to "Profile 1".
  return b?.auto ? b : null;
}

/** Never guesses: an unidentified profile must not be filed under another one. */
async function getBinding(): Promise<ProfileRef> {
  await detectNow();
  const b = await storedBinding();
  if (!b) throw new Error(NO_PROFILE);
  return { browserId: b.browserId, profileDir: b.profileDir, profileLabel: b.profileLabel };
}

async function loadState(): Promise<VaultState> {
  const data = await chrome.storage.local.get(VAULT_KEY);
  return data[VAULT_KEY] ? normalizeState(data[VAULT_KEY]) : createEmptyState();
}

async function getSessionPassword(): Promise<string | null> {
  try {
    const d = await chrome.storage.session.get(SESSION_PW_KEY);
    const v = d[SESSION_PW_KEY];
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

/** Tabs safe to leave this worker: protected tabs encrypted (v2 shared
 *  key derived once from session password + vault salt), or dropped from
 *  the payload when no password is available (the saveState guard queues
 *  those locally instead). */
async function sanitizeTabsForBridge(tabs: TabItem[]): Promise<TabItem[]> {
  const pw = await getSessionPassword();
  const out: TabItem[] = [];
  let key: CryptoKey | null = null;
  for (const t of tabs) {
    if (!t.isProtected || t.enc) { out.push(t); continue; }
    if (pw) {
      if (!key) {
        const salt = (await loadState()).protection.salt ?? '';
        key = await deriveProtectedKey(pw, salt);
      }
      out.push(await encryptProtectedTabWithKey(t, key));
    }
  }
  return out;
}

/** Invariant: the vault in chrome.storage.local (and anything synced from
 *  it) never contains a plaintext protected tab. Encrypts with the session
 *  password when available; otherwise queues the tab locally for the next
 *  dashboard unlock to encrypt and drain. Mutates state.tabs in place. */
async function protectStateForPersist(state: VaultState): Promise<void> {
  if (!state.tabs.some((t) => t.isProtected && !t.enc)) return;
  const pw = await getSessionPassword();
  const kept: TabItem[] = [];
  const pending: TabItem[] = [];
  let key: CryptoKey | null = null;
  for (const t of state.tabs) {
    if (!t.isProtected || isEncryptedProtectedTab(t)) { kept.push(t); continue; }
    if (pw) {
      if (!key) key = await deriveProtectedKey(pw, state.protection.salt ?? '');
      kept.push(await encryptProtectedTabWithKey(t, key));
    } else pending.push(t);
  }
  state.tabs = kept;
  if (pending.length) {
    try {
      const d = await chrome.storage.local.get(PENDING_PROTECTED_KEY);
      const existing = (Array.isArray(d[PENDING_PROTECTED_KEY]) ? d[PENDING_PROTECTED_KEY] : []) as TabItem[];
      const byId = new Map(existing.map((t) => [t.id, t]));
      for (const t of pending) byId.set(t.id, t);
      await chrome.storage.local.set({ [PENDING_PROTECTED_KEY]: [...byId.values()].slice(-500) });
    } catch { /* queue unavailable: tab stays only in this worker's memory */ }
  }
}

async function saveState(state: VaultState): Promise<void> {
  await protectStateForPersist(state);
  await chrome.storage.local.set({ [VAULT_KEY]: state, [SETTINGS_KEY]: state.settings });
}

async function nativePing(): Promise<boolean> {
  try {
    const res = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'ping' });
    return !!res?.ok;
  } catch {
    return false;
  }
}

interface NativeGroup { id: number; title?: string; color?: string }

/** Local bridge (scripts/bridge-server.mjs): syncs captures to the
 *  localhost/desktop vault so there aren't two separate vaults. */
async function bridgeHealth(): Promise<boolean> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1000);
    const res = await fetch(`${BRIDGE_URL}/health`, { headers: { 'x-zennex-bridge': '1' }, signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function postBridgeDelta(delta: {
  tabs: unknown[]; groups: unknown[]; trashTabIds?: string[];
  workspaces?: unknown[]; activity?: unknown[];
}): Promise<boolean> {
  try {
    // Never send a plaintext protected tab to the bridge (also sanitizes
    // stale outbox payloads queued before encryption existed).
    const safeTabs = await sanitizeTabsForBridge((delta.tabs ?? []) as TabItem[]);
    const res = await fetch(`${BRIDGE_URL}/capture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({ ...delta, tabs: safeTabs }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

const BRIDGE_SEQ_KEY = 'zennex.bridgeSeq';
const BRIDGE_EPOCH_KEY = 'zennex.bridgeEpoch';
const SYNC_ALARM = 'zennex-bridge-sync';

/**
 * Pull the bridge vault into chrome.storage (union merge, bridge
 * wins per id, tombstones removed). This is what makes deletions
 * made in the localhost app disappear here too — even when the
 * extension dashboard page isn't open. Returns the merged state.
 */
/** Re-send saves/undos made while the bridge was not running. */
async function flushOutbox(): Promise<void> {
  const data = await chrome.storage.local.get(OUTBOX_KEY);
  const outbox: any[] = Array.isArray(data[OUTBOX_KEY]) ? data[OUTBOX_KEY] : [];
  const left: any[] = [];
  let changed = false;
  for (const item of outbox) {
    if (item?.payload?.type === 'bridge-delta' && (await postBridgeDelta(item.payload))) changed = true;
    else left.push(item);
  }
  if (changed) await chrome.storage.local.set({ [OUTBOX_KEY]: left });
}

async function syncFromBridge(): Promise<VaultState> {
  await flushOutbox().catch(() => undefined);
  const local = await loadState();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch(`${BRIDGE_URL}/vault`, { headers: { 'x-zennex-bridge': '1' }, signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return local;
    const body = await res.json();
    if (!body?.state) return local;
    const syncMeta = await chrome.storage.local.get([BRIDGE_SEQ_KEY, BRIDGE_EPOCH_KEY]);
    const seen = syncMeta[BRIDGE_SEQ_KEY] as number | undefined;
    const epoch = typeof body.epoch === 'number' ? body.epoch : 0;
    const prevEpoch = typeof syncMeta[BRIDGE_EPOCH_KEY] === 'number' ? (syncMeta[BRIDGE_EPOCH_KEY] as number) : null;
    if (typeof body.seq === 'number' && seen === body.seq && prevEpoch === epoch) return local;
    // Epoch move = a bridge backup was restored: its snapshot replaces the
    // local copy instead of merging (post-snapshot edits must not leak back).
    const epochMoved = prevEpoch != null && prevEpoch !== epoch;
    const merged = epochMoved ? normalizeState(body.state) : mergeVaults(local, normalizeState(body.state));
    const tombstones: string[] = Array.isArray(body.tombstones) ? body.tombstones : [];
    if (tombstones.length) merged.tabs = merged.tabs.filter((t) => !tombstones.includes(t.id));
    const goneGroups: string[] = Array.isArray(body.groupTombstones) ? body.groupTombstones : [];
    merged.groups = merged.groups.filter((g) => !goneGroups.includes(g.id));
    await saveState(merged);
    void updateBadge();
    await chrome.storage.local.set({
      ...(typeof body.seq === 'number' ? { [BRIDGE_SEQ_KEY]: body.seq } : {}),
      [BRIDGE_EPOCH_KEY]: epoch,
    });
    return merged;
  } catch {
    return local;
  }
}

async function queueOutbox(payload: object): Promise<void> {
  const data = await chrome.storage.local.get(OUTBOX_KEY);
  const outbox = Array.isArray(data[OUTBOX_KEY]) ? data[OUTBOX_KEY] : [];
  outbox.push({ at: Date.now(), payload });
  await chrome.storage.local.set({ [OUTBOX_KEY]: outbox.slice(-50) });
}

async function queueNative(payload: object): Promise<boolean> {
  if (await nativePing()) {
    try {
      await chrome.runtime.sendNativeMessage(NATIVE_HOST, payload);
      return true;
    } catch { /* fall through to outbox */ }
  }
  const data = await chrome.storage.local.get(OUTBOX_KEY);
  const outbox = Array.isArray(data[OUTBOX_KEY]) ? data[OUTBOX_KEY] : [];
  outbox.push({ at: Date.now(), payload });
  await chrome.storage.local.set({ [OUTBOX_KEY]: outbox.slice(-50) });
  return false;
}

/** §3.3 explicit-action-only resume capture for one (current) tab. */
async function captureResume(tabId: number, url: string): Promise<{ scrollY: number | null; selectionText: string | null }> {
  try {
    const host = new URL(url).hostname;
    if (SENSITIVE_HOST.test(host)) return { scrollY: null, selectionText: null };
  } catch {
    return { scrollY: null, selectionText: null };
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (maxLen: number) => ({
        y: Math.round(window.scrollY || document.documentElement.scrollTop || 0),
        sel: (window.getSelection()?.toString() ?? '').trim().slice(0, maxLen),
      }),
      args: [500],
    });
    const r = results?.[0]?.result as { y?: number; sel?: string } | undefined;
    return { scrollY: typeof r?.y === 'number' ? r.y : null, selectionText: r?.sel?.trim() ? r.sel.trim() : null };
  } catch {
    return { scrollY: null, selectionText: null }; // page not scriptable: open normally later
  }
}

export interface StashMeta { note?: string; returnDate?: number | null }

interface StashResult {
  added: number;
  duplicatesSkipped: number;
  closed: number;
  groups: number;
  moved?: number;
  duplicate?: { url: string; title: string; vaultTabId: string };
}

interface StashOpts {
  close: boolean;
  force?: boolean;
  single?: boolean;
  meta?: StashMeta;
  resumeForTabId?: number;
}

async function stashTabs(tabs: chrome.tabs.Tab[], opts: StashOpts): Promise<StashResult> {
  const profile = await getBinding();
  const state = await syncFromBridge();
  const settings = state.settings;
  const dashboardUrl = chrome.runtime.getURL(DASHBOARD_PATH);

  // §3.1 import keeps order: window, then position within the window.
  const ordered = [...tabs].sort(
    (a, b) => ((a.windowId ?? 0) - (b.windowId ?? 0)) || ((a.index ?? 0) - (b.index ?? 0)),
  );
  const candidates = ordered.filter((t) =>
    isSaveable(t.url) &&
    !t.url!.startsWith(dashboardUrl) &&
    !(settings.excludePinnedTabs && t.pinned),
  );

  // §3.1 duplicate warn (single-tab saves): same URL in the SAME
  // browser+profile already saved -> don't save, don't close; let the
  // popup offer "open existing / save anyway".
  if (opts.single && !opts.force && candidates.length === 1) {
    const c = candidates[0];
    const existing = state.tabs.find((t) =>
      !t.deletedAt && t.url === c.url &&
      t.profile.browserId === profile.browserId && t.profile.profileDir === profile.profileDir);
    if (existing) {
      return {
        added: 0, duplicatesSkipped: 1, closed: 0, groups: 0,
        duplicate: { url: existing.url, title: existing.title, vaultTabId: existing.id },
      };
    }
  }

  let nativeGroups: NativeGroup[] = [];
  try { nativeGroups = (await chrome.tabGroups.query({})) as unknown as NativeGroup[]; } catch { nativeGroups = []; }
  const nativeById = new Map(nativeGroups.map((g) => [g.id, g]));
  let groupsTouched = 0;
  const newGroupIds = new Set<string>();
  const usedGroupIds = new Set<string>();

  const zGroupFor = (nativeGroupId?: number): string | null => {
    // Chromium reports -1 for a tab that is not in any group.
    if (nativeGroupId == null || nativeGroupId < 0) return null;
    const native = nativeById.get(nativeGroupId);
    const mine = state.groups.filter((g) =>
      g.kind === 'browser-group' && g.sourceBrowserId === profile.browserId && g.sourceProfileDir === profile.profileDir);
    // Native ids change after a browser restart, so fall back to the title.
    const title = native?.title?.trim();
    const existing = mine.find((g) => g.sourceGroupId === nativeGroupId)
      ?? (title ? mine.find((g) => g.name === title) : undefined);
    if (existing) { usedGroupIds.add(existing.id); return existing.id; }
    groupsTouched++;
    const id = uid('grp');
    newGroupIds.add(id);
    usedGroupIds.add(id);
    // Later tabs of the same native group find this entry by sourceGroupId.
    state.groups.push({
      id,
      name: native?.title?.trim() || 'Imported group',
      kind: 'browser-group',
      color: GROUP_COLORS[native?.color ?? ''] ?? '#a78bfa',
      sourceBrowserId: profile.browserId,
      sourceProfileDir: profile.profileDir,
      sourceProfileLabel: profile.profileLabel,
      sourceGroupId: nativeGroupId,
      syncStatus: 'synced',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    return id;
  };

  const batchAt = Date.now();
  const captured = [];
  for (const t of candidates) {
    const resume = opts.resumeForTabId != null && t.id === opts.resumeForTabId && t.id != null
      ? await captureResume(t.id, t.url!)
      : { scrollY: null, selectionText: null };
    captured.push({
      url: t.url!,
      title: t.title,
      profile,
      groupId: zGroupFor(t.groupId),
      sourceGroupId: t.groupId ?? null,
      savedAt: batchAt,
      note: opts.meta?.note,
      returnDate: opts.meta?.returnDate ?? null,
      scrollY: resume.scrollY,
      selectionText: resume.selectionText,
      // Protected-area routing: captures from a protected
      // browser/profile go straight there and stay hidden in main UI.
      isProtected: matchesProtectionRules(profile, state.protection.rules),
    });
  }

  const beforeIds = new Set(state.tabs.map((t) => t.id));
  // Tabs saved earlier on their own move into their group instead of staying loose.
  const moved = [];
  for (const c of captured) {
    if (!c.groupId) continue;
    const old = state.tabs.find((t) => !t.deletedAt && t.url === c.url &&
      t.profile.browserId === profile.browserId && t.profile.profileDir === profile.profileDir);
    if (old && old.groupId !== c.groupId) {
      old.groupId = c.groupId;
      old.rev = (old.rev ?? 0) + 1;
      moved.push(old);
    }
  }
  const { added, duplicatesSkipped } = mergeCapturedTabs(state, captured, 'import');
  // Do not keep a new group that ended up with nothing in it.
  state.groups = state.groups.filter((g) => !newGroupIds.has(g.id) || state.tabs.some((t) => t.groupId === g.id));
  const newTabs = state.tabs.filter((t) => !beforeIds.has(t.id));
  // v0.4 automations: rules may protect and/or file newly saved tabs.
  const automated = applyAutomations(state, newTabs.map((t) => t.id));
  let activityEvent: ActivityEvent | null = null;
  if (newTabs.length) {
    activityEvent = {
      id: uid('evt'), at: Date.now(), kind: 'captured',
      title: newTabs.length === 1 ? (newTabs[0].isProtected ? 'Protected tab' : newTabs[0].title) : `${newTabs.length} tabs saved`,
      detail: `${profile.browserId} · ${profile.profileLabel}${automated ? ` · ${automated} matched automation` : ''}`,
    };
    state.activity = [activityEvent, ...(state.activity ?? [])].slice(0, 400);
  }
  // §3.1/§7: the save must be CONFIRMED (storage write resolved)
  // before any tab is closed. If this throws, nothing closes.
  await saveState(state);
  void updateBadge();

  if (newTabs.length) {
    await chrome.storage.local.set({
      // Protected URLs are redacted here (undo cannot reopen them while locked).
      [LAST_BATCH_KEY]: { tabIds: newTabs.map((t) => t.id), urls: newTabs.map((t) => (t.isProtected ? '' : t.url)), at: Date.now() },
    });
  }
  const changed = [...newTabs, ...moved];
  if (changed.length) {
    const deltaGroups = state.groups.filter((g) => usedGroupIds.has(g.id));
    const activity = activityEvent ? [activityEvent] : [];
    // Sanitize BEFORE queueing too: the outbox itself must never hold a
    // plaintext protected tab. (saveState above already encrypted/queued
    // them in the vault copy; refs here can still be the plaintext ones.)
    const safeChanged = await sanitizeTabsForBridge(changed);
    const bridged = await postBridgeDelta({ tabs: safeChanged, groups: deltaGroups, activity });
    if (!bridged) {
      await queueOutbox({ type: 'bridge-delta', tabs: safeChanged, groups: deltaGroups, activity }).catch(() => undefined);
      await queueNative({ type: 'vault.upsert', profile, tabIds: newTabs.map((t) => t.id), count: newTabs.length }).catch(() => undefined);
    }
  }

  let closed = 0;
  if (opts.close && (added > 0 || opts.force)) {
    for (const t of candidates) {
      if (t.id == null) continue;
      try { await chrome.tabs.remove(t.id); closed++; } catch { /* tab already gone */ }
    }
  }
  return { added, duplicatesSkipped, closed, groups: groupsTouched, moved: moved.length };
}

async function openVault(): Promise<void> {
  const url = chrome.runtime.getURL(DASHBOARD_PATH);
  const existing = await chrome.tabs.query({ url: `${url}*` });
  const match = existing.find((t) => t.url?.startsWith(url));
  if (match?.id != null) {
    // Reload so a long-lived dashboard tab never shows stale
    // in-memory state (which could resurrect deleted tabs).
    try { await chrome.tabs.reload(match.id); } catch { /* tab may be gone */ }
    await chrome.tabs.update(match.id, { active: true });
    if (match.windowId != null) await chrome.windows.update(match.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url });
}

async function undoLastBatch(): Promise<{ restored: number }> {
  const data = await chrome.storage.local.get(LAST_BATCH_KEY);
  const batch = data[LAST_BATCH_KEY] as { tabIds: string[]; urls: string[]; at: number } | undefined;
  if (!batch?.urls?.length) return { restored: 0 };
  const state = await loadState();
  const idSet = new Set(batch.tabIds);
  // v2 §3.5: undo moves to trash, never permanent deletion.
  const now = Date.now();
  for (const t of state.tabs) if (idSet.has(t.id)) t.deletedAt = now;
  await saveState(state);
  if (!(await postBridgeDelta({ tabs: [], groups: [], trashTabIds: batch.tabIds }))) {
    await queueOutbox({ type: 'bridge-delta', tabs: [], groups: [], trashTabIds: batch.tabIds }).catch(() => undefined);
  }
  await chrome.storage.local.remove(LAST_BATCH_KEY);
  const restorable = batch.urls.filter(Boolean);
  for (const url of restorable) await chrome.tabs.create({ url, active: false });
  return { restored: restorable.length };
}

/** §3.2 stale open-tab sweep candidates (browser-provided data only). */
async function sweepCandidates(days: number): Promise<chrome.tabs.Tab[]> {
  const all = await chrome.tabs.query({});
  const cutoff = Date.now() - Math.max(1, days) * 86_400_000;
  return all
    .filter((t) =>
      isSaveable(t.url) &&
      !t.pinned && !t.active && !t.audible && !t.incognito &&
      typeof t.lastAccessed === 'number' && t.lastAccessed < cutoff &&
      !t.url!.startsWith(chrome.runtime.getURL(DASHBOARD_PATH)),
    )
    .sort((a, b) => (a.lastAccessed ?? 0) - (b.lastAccessed ?? 0));
}

/** Toolbar badge: how many tabs are parked in the main vault. */
async function updateBadge(): Promise<void> {
  try {
    const state = await loadState();
    const count = state.tabs.filter((t) => !t.deletedAt && !t.isProtected).length;
    await chrome.action.setBadgeText({ text: count > 0 ? String(count > 999 ? '999+' : count) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#7c3aed' });
  } catch { /* action API unavailable in this browser */ }
}

async function sendGroup(groupId: number) {
  const tabs = await chrome.tabs.query({ groupId });
  // Pinned tabs cannot be grouped, so every tab here belongs to the group.
  return stashTabs(tabs, { close: false });
}

/** Shortcut and right-click saves have no popup, so flag failures on the icon. */
function flagFailure(err: unknown): void {
  void chrome.action.setBadgeText({ text: '!' });
  void chrome.action.setTitle({ title: err instanceof Error ? err.message : String(err) });
}

function setupContextMenus(): void {
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'zennex-save-keep', title: 'Save tab to Zennex (keep open)', contexts: ['action', 'page'] });
      chrome.contextMenus.create({ id: 'zennex-save-close', title: 'Save & close tab to Zennex', contexts: ['action', 'page'] });
      chrome.contextMenus.create({ id: 'zennex-send-group', title: "Send this tab's group to Zennex", contexts: (chrome.contextMenus as any).ContextType?.TAB ? ['action', 'page', 'tab' as any] : ['action', 'page'] });
      chrome.contextMenus.create({ id: 'zennex-import-all', title: 'Import all open tabs to Zennex', contexts: ['action'] });
      chrome.contextMenus.create({ id: 'zennex-open-vault', title: 'Open Zennex vault', contexts: ['action'] });
    });
  } catch { /* contextMenus unavailable */ }
}

function setupSyncAlarm(): void {
  try { chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 0.5 }); } catch { /* alarms unavailable */ }
}

chrome.runtime.onInstalled.addListener(() => { setupContextMenus(); setupSyncAlarm(); void updateBadge(); });
chrome.runtime.onStartup.addListener(() => { setupContextMenus(); setupSyncAlarm(); void updateBadge(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM) void syncFromBridge();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    const target = tab ?? (info as unknown as { tab?: chrome.tabs.Tab }).tab;
    switch (info.menuItemId) {
      case 'zennex-save-keep':
        if (target?.id != null) await stashTabs([target], { close: false, single: true, resumeForTabId: target.id });
        break;
      case 'zennex-save-close':
        if (target?.id != null) await stashTabs([target], { close: true, single: true, resumeForTabId: target.id });
        break;
      case 'zennex-send-group':
        if (target && target.groupId >= 0) await sendGroup(target.groupId);
        else throw new Error('This tab is not in a group.');
        break;
      case 'zennex-import-all': {
        const tabs = target?.windowId != null
          ? await chrome.tabs.query({ windowId: target.windowId })
          : await chrome.tabs.query({ currentWindow: true });
        await stashTabs(tabs, { close: false });
        break;
      }
      case 'zennex-open-vault':
        await openVault();
        break;
    }
    void updateBadge();
  } catch (err) { flagFailure(err); }
});

chrome.commands?.onCommand?.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) return;
  try {
    if (command === 'save-current') {
      await stashTabs([tab], { close: true, single: true, resumeForTabId: tab.id });
    } else if (command === 'save-keep-open') {
      await stashTabs([tab], { close: false, single: true, resumeForTabId: tab.id });
    }
  } catch (err) { flagFailure(err); }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  void sender;
  void (async () => {
    try {
      const meta: StashMeta = {
        note: typeof message?.meta?.note === 'string' ? message.meta.note : undefined,
        returnDate: typeof message?.meta?.returnDate === 'number' ? message.meta.returnDate : null,
      };
      switch (message?.type) {
        case 'SAVE_CURRENT': {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          sendResponse(tab?.id != null
            ? { ok: true, ...(await stashTabs([tab], { close: false, single: true, force: !!message.force, meta, resumeForTabId: tab.id })) }
            : { ok: false, error: 'no active tab' });
          return;
        }
        case 'STASH_CURRENT': {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          sendResponse(tab?.id != null
            ? { ok: true, ...(await stashTabs([tab], { close: true, single: true, force: !!message.force, meta, resumeForTabId: tab.id })) }
            : { ok: false, error: 'no active tab' });
          return;
        }
        case 'STASH_ALL': {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          sendResponse({ ok: true, ...(await stashTabs(tabs, { close: true, meta })) });
          return;
        }
        case 'IMPORT_OPEN': {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          sendResponse({ ok: true, ...(await stashTabs(tabs, { close: false, meta })) });
          return;
        }
        case 'IMPORT_SELECTED': {
          const tabs = await chrome.tabs.query({ highlighted: true });
          sendResponse({ ok: true, ...(await stashTabs(tabs, { close: false, meta })) });
          return;
        }
        case 'SWEEP_CANDIDATES': {
          const days = typeof message.days === 'number' ? message.days : 7;
          const tabs = await sweepCandidates(days);
          sendResponse({
            ok: true,
            candidates: tabs.map((t) => ({
              tabId: t.id, title: t.title || t.url || '', url: t.url ?? '',
              domain: domainOf(t.url ?? ''), lastAccessed: t.lastAccessed ?? null,
            })),
          });
          return;
        }
        case 'STASH_TAB_IDS': {
          const ids: number[] = Array.isArray(message.tabIds) ? message.tabIds.filter((n: unknown) => typeof n === 'number') : [];
          const tabs: chrome.tabs.Tab[] = [];
          for (const id of ids) { try { tabs.push(await chrome.tabs.get(id)); } catch { /* closed meanwhile */ } }
          sendResponse({ ok: true, ...(await stashTabs(tabs, { close: !!message.close, meta })) });
          return;
        }
        case 'LIST_GROUPS': {
          const groups = await chrome.tabGroups.query({});
          const list = [];
          for (const g of groups) {
            list.push({ id: g.id, title: g.title || 'Unnamed group', count: (await chrome.tabs.query({ groupId: g.id })).length });
          }
          sendResponse({ ok: true, groups: list });
          return;
        }
        case 'SEND_GROUP':
          sendResponse({ ok: true, ...(await sendGroup(Number(message.groupId))) });
          return;
        case 'WHO_AM_I': {
          await detectNow();
          sendResponse({ ok: true, profile: await storedBinding() });
          return;
        }
        case 'OPEN_VAULT':
          await openVault();
          sendResponse({ ok: true });
          return;
        case 'UNDO_LAST':
          sendResponse({ ok: true, ...(await undoLastBatch()) });
          return;
        case 'GET_SUMMARY': {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          const groups = await chrome.tabGroups.query({}).catch(() => [] as unknown as NativeGroup[]);
          const state = await syncFromBridge();
          const batch = (await chrome.storage.local.get(LAST_BATCH_KEY))[LAST_BATCH_KEY];
          sendResponse({
            ok: true,
            openTabs: tabs.filter((t) => isSaveable(t.url)).length,
            pinnedTabs: tabs.filter((t) => t.pinned).length,
            nativeGroups: groups.length,
            vaultTabs: state.tabs.filter((t) => !t.deletedAt && !t.isProtected).length,
            bridge: (await bridgeHealth()) || (await nativePing()),
            undoCount: batch?.urls?.length ?? 0,
          });
          return;
        }
        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true; // async response
});
