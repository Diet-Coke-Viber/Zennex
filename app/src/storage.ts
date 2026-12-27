import type { ProfileRef, TabItem, VaultState } from 'zennex-shared';
import {
  createEmptyState, decryptProtectedTab, decryptProtectedTabWithKey, deriveProtectedKey, domainOf,
  encryptProtectedTabWithKey, isEncryptedProtectedTab, isV2ProtectedEnc, mergeVaults, normalizeState,
  PROTECTED_PLACEHOLDER_DOMAIN,
} from 'zennex-shared';

// One vault UI, three runtimes (audit §6 platform decision = hybrid):
//  - Tauri desktop app  -> Rust commands persist JSON in app-data
//  - Extension page     -> chrome.storage.local (shared with popup/background)
//  - Plain web dev page -> localStorage
// Web + extension runtimes sync through the local bridge server
// (scripts/bridge-server.mjs) so there is ONE visible vault.

export type RuntimeKind = 'tauri' | 'extension' | 'web';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    // `chrome` is provided by @types/chrome when present (extension build).
  }
}

export function runtimeKind(): RuntimeKind {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return 'tauri';
  if (window.chrome?.storage?.local && location.protocol.startsWith('chrome-extension')) return 'extension';
  return 'web';
}

async function tauriInvoke(cmd: string, args?: Record<string, unknown>): Promise<any> {
  const t = (window as any).__TAURI_INTERNALS__?.invoke;
  if (!t) throw new Error('Tauri bridge unavailable');
  return t(cmd, args);
}

const LS_KEY = 'zennex.vault.v1';
const EXT_KEY = 'zennex.vault.v1';

// --- Local bridge sync -------------------------------------------------
// The extension vault (chrome.storage) and the web vault (localStorage)
// are separate stores. scripts/bridge-server.mjs (127.0.0.1:17321) is
// the shared store both sync through, so a tab saved in Brave shows up
// in the localhost app and vice versa. If the bridge is offline, each
// runtime falls back to its local store and syncs on the next load.
const BRIDGE_URL = 'http://127.0.0.1:17321';
const EPOCH_KEY = 'zennex.bridgeEpoch';
let lastBridgeSeq = -1;
// Bridge `epoch` increments on a point-in-time backup restore. When it moves,
// the bridge snapshot is authoritative: replace the local copy instead of
// merging, so edits made after the snapshot cannot leak back in.
let lastBridgeEpoch = -1;
let lastBridgeOkAt = 0;
let sseConnected = false;
let knownTabIds = new Set<string>();

let knownGroupIds = new Set<string>();

function rememberIds(state: VaultState): void {
  knownTabIds = new Set(state.tabs.map((t) => t.id));
  knownGroupIds = new Set(state.groups.map((g) => g.id));
}

// Per-tab content fingerprints (rev excluded) of what this client last
// synced. On save, tabs whose content changed get rev+1 so legitimate
// edits/restores outrank stale copies in mergeVaults/bridge merge.
let sentFingerprints = new Map<string, string>();
function fingerprint(t: TabItem): string {
  const { rev: _rev, ...rest } = t;
  return JSON.stringify(rest);
}
function rememberSent(state: VaultState): void {
  sentFingerprints = new Map(state.tabs.map((t) => [t.id, fingerprint(t)]));
}

// --- Protected at-rest encryption ------------------------------------------
// Invariant: NO store (localStorage / chrome.storage / bridge / backups)
// ever receives a plaintext protected tab. Persisted protected tabs are
// per-tab AES-256-GCM ciphertext (see encryptProtectedTab in shared). The
// password lives ONLY in this session's memory (+ sessionStorage /
// chrome.storage.session so a page reload or the extension background can
// encrypt captures in the same browser session); it is never written to
// the vault file. Locking clears it after re-encrypting in-memory tabs.
const SESSION_PW_KEY = 'zennex.protectedPw.session';
export const PENDING_PROTECTED_KEY = 'zennex.pendingProtected';
let unlockedPassword: string | null = null;
// Ciphertext cache keyed by tab id + content fingerprint: re-encrypting
// unchanged content would mint fresh IVs on every save and churn revs
// between clients. Same content -> same ciphertext -> stable sync.
const encCache = new Map<string, { fp: string; enc: string }>();
function contentFingerprint(t: TabItem): string {
  const { rev: _r, enc: _e, ...rest } = t;
  return JSON.stringify(rest);
}

// v2 shared key cache: derived once per (password, salt) per session,
// held only in memory as a non-extractable CryptoKey. Cleared with the
// password on lock. The PBKDF2 derivation itself uses the raw salt, while
// the stored verifier hash uses a domain-separated salt (see shared), so
// the vault file never contains key material.
let derivedKeyCache: { pw: string; salt: string; key: CryptoKey } | null = null;
async function getDerivedKey(pw: string, salt: string): Promise<CryptoKey> {
  if (derivedKeyCache && derivedKeyCache.pw === pw && derivedKeyCache.salt === salt) return derivedKeyCache.key;
  const key = await deriveProtectedKey(pw, salt);
  derivedKeyCache = { pw, salt, key };
  return key;
}

export async function setUnlockedPassword(pw: string): Promise<void> {
  unlockedPassword = pw;
  derivedKeyCache = null;
  try { sessionStorage.setItem(SESSION_PW_KEY, pw); } catch { /* private mode */ }
  try {
    if (runtimeKind() === 'extension' && window.chrome?.storage?.session) {
      await window.chrome.storage.session.set({ [SESSION_PW_KEY]: pw });
    }
  } catch { /* session storage unavailable */ }
}

export async function clearUnlockedPassword(): Promise<void> {
  unlockedPassword = null;
  derivedKeyCache = null;
  try { sessionStorage.removeItem(SESSION_PW_KEY); } catch { /* ignore */ }
  try {
    if (runtimeKind() === 'extension' && window.chrome?.storage?.session) {
      await window.chrome.storage.session.remove(SESSION_PW_KEY);
    }
  } catch { /* ignore */ }
}

export async function getUnlockedPassword(): Promise<string | null> {
  if (unlockedPassword) return unlockedPassword;
  try {
    const s = sessionStorage.getItem(SESSION_PW_KEY);
    if (s) { unlockedPassword = s; return s; }
  } catch { /* ignore */ }
  try {
    if (runtimeKind() === 'extension' && window.chrome?.storage?.session) {
      const d = await window.chrome.storage.session.get(SESSION_PW_KEY);
      const v = d[SESSION_PW_KEY];
      if (typeof v === 'string' && v) { unlockedPassword = v; return v; }
    }
  } catch { /* ignore */ }
  return null;
}

async function encryptForPersist(t: TabItem, key: CryptoKey): Promise<TabItem> {
  if (isEncryptedProtectedTab(t)) return t;
  const fp = contentFingerprint(t);
  const hit = encCache.get(t.id);
  if (hit && hit.fp === fp) {
    return {
      ...t,
      url: `https://${PROTECTED_PLACEHOLDER_DOMAIN}/${t.id}`,
      title: 'Protected tab',
      domain: PROTECTED_PLACEHOLDER_DOMAIN,
      note: undefined,
      selectionText: undefined,
      scrollY: null,
      returnDate: null,
      tags: [],
      isProtected: true,
      enc: hit.enc,
    };
  }
  const encTab = await encryptProtectedTabWithKey(t, key);
  if (encTab.enc) encCache.set(t.id, { fp, enc: encTab.enc });
  return encTab;
}

async function decryptForMemory(t: TabItem, pw: string, key: CryptoKey | null): Promise<TabItem> {
  if (isV2ProtectedEnc(t.enc) && !key) throw new Error('Missing derived key for v2 protected tab');
  const dec = isV2ProtectedEnc(t.enc)
    ? await decryptProtectedTabWithKey(t, key as CryptoKey)
    : await decryptProtectedTab(t, pw);
  if (t.enc) encCache.set(t.id, { fp: contentFingerprint(dec), enc: t.enc });
  return dec;
}

/** The only form of state allowed to touch disk/bridge: protected tabs are
 *  ciphertext (encrypted with the session password, or passed through if
 *  already encrypted). Plaintext protected tabs with no password available
 *  are withheld from persistence (they stay in memory until unlock). */
export async function persistableState(state: VaultState): Promise<VaultState> {
  const pw = await getUnlockedPassword();
  const tabs: TabItem[] = [];
  let withheld = 0;
  let key: CryptoKey | null = null;
  for (const t of state.tabs) {
    if (!t.isProtected || t.enc) { tabs.push(t); continue; }
    if (pw) {
      if (!key) key = await getDerivedKey(pw, state.protection.salt ?? '');
      tabs.push(await encryptForPersist(t, key));
    } else withheld++;
  }
  if (withheld) console.warn(`Zennex: withheld ${withheld} plaintext protected tab(s) from storage (no unlock password in this session).`);
  return { ...state, tabs };
}

/** Decrypt every encrypted protected tab in memory (no-op without password).
 *  v2 tabs share one derived key (one PBKDF2 per unlock); legacy v1 tabs
 *  decrypt via their own envelope. */
export async function decryptProtectedTabs(state: VaultState, pwArg?: string): Promise<VaultState> {
  const pw = pwArg ?? (await getUnlockedPassword());
  if (!pw || !state.tabs.some((t) => t.enc)) return state;
  const key = state.tabs.some((t) => isV2ProtectedEnc(t.enc))
    ? await getDerivedKey(pw, state.protection.salt ?? '')
    : null;
  const tabs = await Promise.all(state.tabs.map((t) => (t.enc ? decryptForMemory(t, pw, key) : t)));
  return { ...state, tabs };
}

/** Encrypt every plaintext protected tab (used when locking). */
export async function encryptProtectedTabs(state: VaultState, pwArg?: string): Promise<VaultState> {
  const pw = pwArg ?? (await getUnlockedPassword());
  if (!pw) return state;
  const key = await getDerivedKey(pw, state.protection.salt ?? '');
  const tabs = await Promise.all(state.tabs.map((t) => (t.isProtected && !t.enc ? encryptForPersist(t, key) : t)));
  return { ...state, tabs };
}

/** Extension captures that were routed to Protected while no session
 *  password was available (background cannot encrypt without it). They are
 *  queued locally in chrome.storage.local — never synced — and drained
 *  into the vault here at unlock, where the persist layer encrypts them. */
export async function drainPendingProtectedTabs(): Promise<TabItem[]> {
  try {
    if (runtimeKind() !== 'extension' || !window.chrome?.storage?.local) return [];
    const d = await window.chrome.storage.local.get(PENDING_PROTECTED_KEY);
    const arr = d[PENDING_PROTECTED_KEY];
    if (!Array.isArray(arr) || !arr.length) return [];
    await window.chrome.storage.local.remove(PENDING_PROTECTED_KEY);
    return arr.filter((t) => t && typeof t?.id === 'string' && typeof t?.url === 'string') as TabItem[];
  } catch {
    return [];
  }
}

interface BridgeSnapshot {
  state: VaultState;
  seq: number;
  epoch: number;
  tombstones: string[];
  groupTombstones: string[];
}

/** Epoch remembered across reloads (localStorage on web, chrome.storage in the extension). */
async function readStoredEpoch(kind: RuntimeKind): Promise<number | null> {
  try {
    if (kind === 'extension') {
      const data = await window.chrome.storage.local.get(EPOCH_KEY);
      return typeof data[EPOCH_KEY] === 'number' ? data[EPOCH_KEY] : null;
    }
    const raw = localStorage.getItem(EPOCH_KEY);
    return raw == null ? null : Number(raw);
  } catch {
    return null;
  }
}

async function writeStoredEpoch(kind: RuntimeKind, epoch: number): Promise<void> {
  try {
    if (kind === 'extension') await window.chrome.storage.local.set({ [EPOCH_KEY]: epoch });
    else localStorage.setItem(EPOCH_KEY, String(epoch));
  } catch { /* best effort */ }
}

async function fetchBridge(): Promise<BridgeSnapshot | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const res = await fetch(`${BRIDGE_URL}/vault`, {
      headers: { 'x-zennex-bridge': '1' },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body = await res.json();
    if (!body?.state) return null;
    lastBridgeOkAt = Date.now();
    // NOTE: deliberately do NOT update lastBridgeSeq here — callers
    // (loadVault / syncBridgeVault) own that, otherwise the poll
    // comparison always sees "no change" and never merges.
    return {
      state: normalizeState(body.state),
      seq: typeof body.seq === 'number' ? body.seq : -1,
      epoch: typeof body.epoch === 'number' ? body.epoch : 0,
      tombstones: Array.isArray(body.tombstones) ? body.tombstones : [],
      groupTombstones: Array.isArray(body.groupTombstones) ? body.groupTombstones : [],
    };
  } catch {
    return null;
  }
}

async function postBridgeVault(state: VaultState, withheldIds: ReadonlySet<string> = new Set()): Promise<void> {
  // Bump rev on tabs this client actually changed since last sync.
  for (const t of state.tabs) {
    if (sentFingerprints.get(t.id) !== fingerprint(t)) t.rev = (t.rev ?? 0) + 1;
  }
  try {
    const currentIds = new Set(state.tabs.map((t) => t.id));
    // Withheld ids are plaintext protected tabs omitted from this POST only
    // because no session password is available to encrypt them. They are
    // NOT deletions: excluding them here stops a locked client from
    // tombstoning the bridge's copies (bridge union-merge keeps them).
    const deletedTabIds = [...knownTabIds].filter((id) => !currentIds.has(id) && !withheldIds.has(id));
    const groupIds = new Set(state.groups.map((g) => g.id));
    const deletedGroupIds = [...knownGroupIds].filter((id) => !groupIds.has(id));
    const res = await fetch(`${BRIDGE_URL}/vault`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({ state, deletedTabIds, deletedGroupIds }),
    });
    if (res.ok) {
      const body = await res.json();
      const bridgeEpoch = typeof body.epoch === 'number' ? body.epoch : 0;
      if (lastBridgeEpoch >= 0 && bridgeEpoch !== lastBridgeEpoch) {
        // A backup restore happened since this client last synced. This POST
        // carried a pre-restore copy, so leave seq unadvanced: the next sync
        // will pull and replace the local vault with the restored snapshot.
        return;
      }
      if (typeof body.seq === 'number') lastBridgeSeq = body.seq;
      if (lastBridgeEpoch < 0) lastBridgeEpoch = bridgeEpoch;
      rememberSent(state);
      rememberIds(state); // only once delivered, so a failed delete is re-sent
    }
  } catch { /* bridge offline: local store stays authoritative until next sync */ }
}

/** Poll helper for App: returns a merged state only when the bridge moved. */
export async function syncBridgeVault(getCurrent: () => VaultState): Promise<VaultState | null> {
  // Tauri desktop syncs through the bridge too (see loadVault/saveVault).
  const bridge = await fetchBridge();
  if (!bridge) return null;
  if (bridge.seq === lastBridgeSeq && bridge.epoch === lastBridgeEpoch) return null;
  const epochMoved = lastBridgeEpoch >= 0 && bridge.epoch !== lastBridgeEpoch;
  lastBridgeSeq = bridge.seq;
  lastBridgeEpoch = bridge.epoch;
  // Read state AFTER the fetch, so a delete made meanwhile is not overwritten.
  const current = getCurrent();
  // Epoch move (backup restored): the bridge snapshot is authoritative.
  // Otherwise: union-merge, with the bridge winning per id.
  const merged = epochMoved ? normalizeState(bridge.state) : mergeVaults(current, bridge.state);
  merged.groups = merged.groups.filter((g) => !bridge.groupTombstones.includes(g.id));
  // Permanently deleted tabs are tombstoned on the bridge: never
  // resurrect them from this side's stale local copies.
  if (bridge.tombstones.length) merged.tabs = merged.tabs.filter((t) => !bridge.tombstones.includes(t.id));
  rememberIds(merged);
  if (epochMoved) void writeStoredEpoch(runtimeKind(), bridge.epoch);
  // Decrypt protected tabs for the UI when this session holds the password.
  // (Sent fingerprints below stay keyed to the persisted ciphertext form.)
  const mergedForUi = await decryptProtectedTabs(merged).catch(() => merged);
  // No-op guard: if merging changed nothing, skip the state write
  // (prevents two open clients ping-ponging saves every second).
  const sig = (s: VaultState) => JSON.stringify([
    [...s.tabs].sort((a, b) => a.id.localeCompare(b.id)).map((t) => [t.id, t.title, t.groupId, t.deletedAt ?? null, t.isProtected ?? false, t.lastOpenedAt ?? null]),
    s.groups.map((g) => `${g.id}:${g.name}:${g.pinned ?? false}`).sort(),
    (s.workspaces ?? []).map((w) => `${w.id}:${w.name}:${w.updatedAt}:${w.deletedAt ?? ''}`).sort(),
    (s.automations ?? []).map((a) => `${a.id}:${a.name}:${a.enabled}:${a.updatedAt}`).sort(),
    (s.activity ?? []).map((e) => e.id).sort(),
    s.protection.passwordHash,
    s.settings,
  ]);
  if (sig(mergedForUi) === sig(current)) return null;
  rememberSent(merged);
  return mergedForUi;
}

/** Live status for the sidebar indicator. */
export function bridgeStatus(): { online: boolean; live: boolean; lastOkAt: number } {
  return { online: Date.now() - lastBridgeOkAt < 12_000, live: sseConnected, lastOkAt: lastBridgeOkAt };
}

/**
 * Subscribe to bridge push events (SSE). Every mutation on the bridge
 * broadcasts its new seq; the caller should then run syncBridgeVault.
 * EventSource reconnects on its own; a CLOSED stream is recreated.
 */
export function subscribeBridge(onSeq: (seq: number) => void): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  let es: EventSource | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const connect = () => {
    if (closed) return;
    try {
      es = new EventSource(`${BRIDGE_URL}/events?token=1`);
      es.onopen = () => { sseConnected = true; };
      es.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (typeof data.seq === 'number') {
            lastBridgeOkAt = Date.now();
            onSeq(data.seq);
          }
        } catch { /* ignore malformed event */ }
      };
      es.onerror = () => {
        sseConnected = false;
        if (es && es.readyState === 2 && !closed) {
          es.close();
          retry = setTimeout(connect, 3000);
        }
      };
    } catch {
      retry = setTimeout(connect, 3000);
    }
  };
  connect();
  return () => {
    closed = true;
    sseConnected = false;
    if (retry) clearTimeout(retry);
    try { es?.close(); } catch { /* already closed */ }
  };
}

/** Fetch the bridge state and make it authoritative for this client
 *  (used after point-in-time backup restore). */
export async function pullBridgeNow(): Promise<VaultState | null> {
  const bridge = await fetchBridge();
  if (!bridge) return null;
  lastBridgeSeq = bridge.seq;
  lastBridgeEpoch = bridge.epoch;
  let state = bridge.state;
  if (bridge.tombstones.length) state.tabs = state.tabs.filter((t) => !bridge.tombstones.includes(t.id));
  if (bridge.groupTombstones.length) state.groups = state.groups.filter((g) => !bridge.groupTombstones.includes(g.id));
  rememberIds(state);
  rememberSent(state);
  void writeStoredEpoch(runtimeKind(), bridge.epoch);
  return await decryptProtectedTabs(state).catch(() => state);
}

export interface BackupInfo {
  id: string; at: number; seq: number; tabs: number; activeTabs: number;
  groups: number; workspaces: number; protectedTabs: number;
}

export async function listBridgeBackups(): Promise<BackupInfo[] | null> {
  try {
    const res = await fetch(`${BRIDGE_URL}/backups`, { headers: { 'x-zennex-bridge': '1' } });
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body.backups) ? body.backups : [];
  } catch {
    return null;
  }
}

export async function createBridgeBackup(): Promise<BackupInfo[] | null> {
  try {
    const res = await fetch(`${BRIDGE_URL}/backups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({ action: 'create' }),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body.backups) ? body.backups : null;
  } catch {
    return null;
  }
}

export async function restoreBridgeBackup(id: string): Promise<boolean> {
  try {
    const res = await fetch(`${BRIDGE_URL}/backups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({ restore: id }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function readLocalVault(kind: RuntimeKind): Promise<VaultState | null> {
  if (kind === 'extension') {
    const data = await window.chrome.storage.local.get(EXT_KEY);
    return data[EXT_KEY] ?? null;
  }
  const raw = localStorage.getItem(LS_KEY);
  return raw ? JSON.parse(raw) : null;
}

export async function loadVault(): Promise<VaultState | null> {
  const kind = runtimeKind();
  try {
    // Desktop (Tauri) vault file is its local store; it then merges with
    // the bridge exactly like web/extension, so the .exe is a first-class
    // synced client (captures from Brave appear in the app and vice versa).
    let local: VaultState | null = null;
    if (kind === 'tauri') {
      const raw = await tauriInvoke('load_vault');
      local = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    } else {
      local = await readLocalVault(kind);
    }
    const bridge = await fetchBridge();
    if (bridge && bridge.seq > 0) {
      lastBridgeSeq = bridge.seq;
      const storedEpoch = await readStoredEpoch(kind);
      // If a backup was restored while this client was closed, the bridge
      // snapshot wins outright; otherwise merge the two copies.
      const epochMoved = storedEpoch != null && storedEpoch !== bridge.epoch;
      lastBridgeEpoch = bridge.epoch;
      const merged = local && !epochMoved ? mergeVaults(normalizeState(local), bridge.state) : bridge.state;
      if (bridge.tombstones.length) merged.tabs = merged.tabs.filter((t) => !bridge.tombstones.includes(t.id));
      merged.groups = merged.groups.filter((g) => !bridge.groupTombstones.includes(g.id));
      rememberIds(merged);
      rememberSent(merged);
      void writeStoredEpoch(kind, bridge.epoch);
      return await decryptProtectedTabs(merged).catch(() => merged);
    }
    if (local) { rememberIds(normalizeState(local)); rememberSent(normalizeState(local)); }
    return local ? await decryptProtectedTabs(normalizeState(local)).catch(() => normalizeState(local)) : local;
  } catch {
    return null;
  }
}

export async function saveVault(state: VaultState): Promise<void> {
  const kind = runtimeKind();
  try {
    // Invariant: only the encrypted form ever reaches disk/bridge.
    const persisted = await persistableState(state);
    const persistedIds = new Set(persisted.tabs.map((t) => t.id));
    const withheldIds = new Set(state.tabs.filter((t) => !persistedIds.has(t.id)).map((t) => t.id));
    if (kind === 'tauri') {
      await tauriInvoke('save_vault', { contents: JSON.stringify(persisted) });
      await postBridgeVault(persisted, withheldIds);
      return;
    }
    if (kind === 'extension') {
      await window.chrome.storage.local.set({ [EXT_KEY]: persisted });
      await window.chrome.storage.local.set({ 'zennex.settings': persisted.settings });
    } else {
      localStorage.setItem(LS_KEY, JSON.stringify(persisted));
    }
    await postBridgeVault(persisted, withheldIds);
  } catch {
    /* storage full/blocked: UI keeps working in-memory for the session */
  }
}

/**
 * Audit v2 §2: never silently fall back to another browser/profile.
 * In the extension runtime we can only open in the CURRENT profile,
 * so a source-profile mismatch needs an explicit user choice.
 * Returns false if the user cancelled.
 */
/**
 * v0.4.2: ask the LOCAL bridge to launch the ORIGINAL browser+profile
 * (`<exe> --profile-directory=<dir> [--new-window] <urls>`). Browsers do not
 * let a web page / another profile's extension start a different browser
 * profile, but the local bridge runs on this PC and can.
 * Returns a message on success, or { error } when the bridge is offline or
 * the browser could not be launched (caller then falls back to this browser).
 */
async function launchViaBridge(
  profile: ProfileRef,
  urls: string[],
  newWindow: boolean,
): Promise<{ message: string } | { error: string }> {
  try {
    const res = await fetch(`${BRIDGE_URL}/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-zennex-bridge': '1' },
      body: JSON.stringify({
        browserId: profile.browserId,
        profileDir: profile.profileDir,
        executablePath: profile.executablePath ?? null,
        urls,
        newWindow,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.ok) return { message: 'ok' };
    return { error: typeof body?.error === 'string' ? body.error : `bridge returned ${res.status}` };
  } catch {
    return { error: 'bridge offline' };
  }
}

/** §3.3 best-effort: scroll to the saved position / find saved selection. */
async function tryRestorePosition(tabId: number, tab: TabItem): Promise<void> {
  if (tab.scrollY == null && !tab.selectionText) return;
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      const listener = (id: number, info: any) => {
        if (id === tabId && info.status === 'complete') {
          clearTimeout(timer);
          window.chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      };
      window.chrome.tabs.onUpdated.addListener(listener);
    });
    await window.chrome.scripting.executeScript({
      target: { tabId },
      func: (y: number | null, sel: string | null) => {
        if (sel) { try { (window as unknown as { find: (s: string) => boolean }).find(sel); } catch { /* not found: fine */ } }
        if (typeof y === 'number') window.scrollTo(0, y);
      },
      args: [tab.scrollY ?? null, tab.selectionText ?? null],
    });
  } catch { /* page cannot be scripted: it simply opens normally (§3.3) */ }
}

/** Launch one tab (or a group) honouring its source browser/profile. */
export async function openTab(tab: TabItem): Promise<string> {
  const kind = runtimeKind();
  if (kind === 'tauri') {
    // Throws with the Rust error (e.g. browser not installed) so the
    // caller can explain instead of silently falling back (§2).
    await tauriInvoke('launch_in_profile', {
      browserId: tab.profile.browserId,
      profileDir: tab.profile.profileDir,
      executablePath: tab.profile.executablePath ?? null,
      urls: [tab.url],
      newWindow: false,
    });
    return 'Opened in its original browser profile.';
  }
  // v0.4.2: web + extension dashboards open in the tab's ORIGINAL browser
  // profile via the local bridge. Only if the bridge is offline / cannot
  // launch it do we fall back to this browser (with an honest message).
  const viaBridge = await launchViaBridge(tab.profile, [tab.url], false);
  if ('message' in viaBridge) return `Opened in ${tab.profile.profileDir} (original profile).`;
  const bridgeNote = viaBridge.error === 'bridge offline'
    ? ' (bridge offline - original profile not launched)'
    : ` (original profile unavailable: ${viaBridge.error})`;
  if (kind === 'extension' && window.chrome?.tabs) {
    const created = await window.chrome.tabs.create({ url: tab.url });
    if (created?.id != null) void tryRestorePosition(created.id, tab);
    return `Opened in this browser profile${bridgeNote}.`;
  }
  const w = window.open(tab.url, '_blank', 'noopener,noreferrer');
  if (!w) {
    const a = document.createElement('a');
    a.href = tab.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    document.body.appendChild(a); a.click(); a.remove();
  }
  return `Opened in this browser${bridgeNote}.`;
}

/** Restore a whole group: new window in the original profile when on desktop. */
export async function openGroup(tabs: TabItem[], title: string, targetProfile?: ProfileRef): Promise<string> {
  if (tabs.length === 0) return 'Nothing to open.';
  const kind = runtimeKind();
  const first = tabs[0];
  const destination = targetProfile ?? first.profile;
  if (kind === 'tauri') {
    await tauriInvoke('launch_in_profile', {
      browserId: destination.browserId,
      profileDir: destination.profileDir,
      executablePath: destination.executablePath ?? null,
      urls: tabs.map((t) => t.url),
      newWindow: true,
    });
    return `Restoring “${title}” (${tabs.length} tabs) in ${first.profile.browserId} ${first.profile.profileDir}.`;
  }
  // v0.4.2: restore the whole group in the first tab's ORIGINAL profile.
  const viaBridge = await launchViaBridge(destination, tabs.map((t) => t.url), true);
  if ('message' in viaBridge) return `Restoring “${title}” (${tabs.length} tabs) in ${destination.profileDir} (original profile).`;
  const bridgeNote = viaBridge.error === 'bridge offline'
    ? ' (bridge offline - original profile not launched)'
    : ` (original profile unavailable: ${viaBridge.error})`;
  if (kind === 'extension' && window.chrome?.tabs) {
    const created: number[] = [];
    for (const t of tabs) {
      const nt = await window.chrome.tabs.create({ url: t.url });
      if (nt?.id != null) created.push(nt.id);
    }
    // Re-apply the authoritative Zennex group name where the Chromium
    // tabGroups API is available (audit §2.3 live sync path).
    try {
      if (created.length > 1 && window.chrome.tabs.group && window.chrome.tabGroups?.update) {
        const gid = await window.chrome.tabs.group({ tabIds: created });
        await window.chrome.tabGroups.update(gid, { title });
      }
    } catch { /* grouping unsupported in this browser: tabs stay ungrouped */ }
    return `Restored “${title}” (${tabs.length} tabs) in this profile${bridgeNote}.`;
  }
  let opened = 0;
  for (const t of tabs) {
    const w = window.open(t.url, '_blank', 'noopener,noreferrer');
    if (!w) { const a = document.createElement('a'); a.href = t.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; document.body.appendChild(a); a.click(); a.remove(); }
    opened++;
  }
  return `Opened ${opened} tabs in this browser${bridgeNote}.`;
}



export function faviconFor(tab: TabItem): string {
  if (runtimeKind() === 'extension') {
    return `chrome-extension://${window.chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(tab.url)}&size=64`;
  }
  return `https://www.google.com/s2/favicons?domain=${domainOf(tab.url)}&sz=64`;
}
