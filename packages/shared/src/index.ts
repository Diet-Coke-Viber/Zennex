// Zennex shared domain model. Used by the vault app and the browser
// extension so both agree on shape, grouping and stale calculations.
// Audit ref: docs/Zennex_Requirements_Audit_Discussion_Draft.md

export type BrowserId = 'chrome' | 'brave' | 'edge' | 'firefox' | 'opera' | 'unknown';

export interface ProfileRef {
  browserId: BrowserId;
  /** Chromium profile directory, e.g. "Default" or "Profile 1". Firefox: profile name. */
  profileDir: string;
  profileLabel: string;
  executablePath?: string;
}

export type GroupKind = 'browser-group' | 'collection' | 'ungrouped';
export type SyncStatus = 'synced' | 'pending' | 'not-supported' | 'local-only';

export interface ZGroup {
  id: string;
  name: string;
  kind: GroupKind;
  color?: string;
  /** Pinned groups surface on the Home screen (audit v2 §3.4). */
  pinned?: boolean;
  sourceBrowserId?: BrowserId;
  sourceProfileDir?: string;
  sourceProfileLabel?: string;
  /** Native browser group id at import time (Chromium tabGroups id). */
  sourceGroupId?: number | null;
  syncStatus: SyncStatus;
  createdAt: number;
  updatedAt: number;
}

export interface TabItem {
  id: string;
  url: string;
  title: string;
  domain: string;
  groupId: string | null;
  tags: string[];
  profile: ProfileRef;
  sourceGroupId?: number | null;
  savedAt: number;
  /** Last time this tab was opened VIA Zennex. Null = never reopened via Zennex. */
  lastOpenedAt: number | null;
  captureSource: 'extension' | 'manual' | 'import' | 'demo';
  /** Audit v2 §3.1: optional "why did I save this / next step". */
  note?: string;
  /** Audit v2 §3.1: optional return-by timestamp (user-chosen). */
  returnDate?: number | null;
  /** Audit v2 §3.3: scroll position captured on explicit save, where scriptable. */
  scrollY?: number | null;
  /** Audit v2 §3.3: user-selected text captured on explicit save. */
  selectionText?: string | null;
  /** @deprecated Archived was replaced by Protected (owner decision). Migrated to visible by normalizeState. */
  archivedAt?: number | null;
  /** Protected area: hidden from every main view until the area is unlocked. */
  isProtected?: boolean;
  /** At-rest encryption: when set, this protected tab's url/title/domain/
   *  note/selectionText/scrollY/returnDate/tags live ONLY inside this
   *  AES-256-GCM ciphertext (encryptJson envelope, PBKDF2-SHA256). The
   *  stored fields are generic placeholders. Only the Protected password
   *  can decrypt it; there is no recovery path. */
  enc?: string;
  /** Monotonic per-tab revision for bridge sync: higher rev wins; at
   *  equal rev a deleted copy beats an active one (stale-client guard). */
  rev?: number;
  /** Audit v2 §3.5: trashed removals stay recoverable until explicitly emptied. */
  deletedAt?: number | null;
}

export function isSafeWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export interface ReminderState {
  snoozedUntil: number | null;
  dismissedAt: number | null;
}

export interface VaultSettings {
  staleDays: number;
  /** @deprecated v2 removed the injected page button; kept for migration compat. */
  showOnPageButton: boolean;
  excludePinnedTabs: boolean;
  confirmStashAll: boolean;
  /** Audit v2 §3.2: open-tab sweep inactivity window (days). */
  sweepDays: number;
  /** Audit v2 §3.4: weekly review master switch. */
  weeklyReviewEnabled: boolean;
  /** Audit v2 §3.4: when the weekly review was last dismissed (until +7d). */
  weeklyReviewDismissedUntil?: number | null;
  /** Protected area: lock automatically after this many idle minutes (0 = never). */
  autoLockMinutes?: number;
  /** User-given names for browser/profile sources, keyed by browserId:profileDir. */
  profileNames?: Record<string, string>;
}

/** A saved snapshot of one browser window's tabs and native groups. */
export interface WorkspaceTab {
  url: string;
  title: string;
  pinned?: boolean;
  groupName?: string | null;
  groupColor?: string | null;
}

export interface WorkspaceWindow {
  tabs: WorkspaceTab[];
}

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  profile: ProfileRef;
  windows: WorkspaceWindow[];
  tabCount: number;
  source: 'extension' | 'manual';
  deletedAt?: number | null;
}

/** Capture-time automation: when a newly saved tab matches, protect it
 *  and/or file it into an existing vault group. */
export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  /** "brave:Profile 1", "brave:*" (whole browser), or null = any. */
  matchProfile?: string | null;
  /** Host suffix match, e.g. "youtube.com". */
  matchDomain?: string | null;
  /** Case-insensitive title substring. */
  matchTitle?: string | null;
  protect: boolean;
  groupId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type ActivityKind =
  | 'captured' | 'opened' | 'trashed' | 'restored' | 'deleted' | 'protected' | 'unprotected'
  | 'group-deleted' | 'workspace-saved' | 'workspace-restored' | 'automation' | 'backup-restored';

export interface ActivityEvent {
  id: string;
  at: number;
  kind: ActivityKind;
  title: string;
  detail?: string;
  tabId?: string;
}

export interface ProtectionState {
  /** Salt (hex). Never the password itself. */
  salt: string | null;
  /** PBKDF2-HMAC-SHA256 verifier (600k iterations, domain-separated salt).
   *  Legacy vaults (kdfVersion absent) hold a single SHA-256(salt:pw) hash
   *  and migrate to this on first successful unlock. */
  passwordHash: string | null;
  /** Verifier KDF version. Absent/1 = legacy SHA-256; 2 = PBKDF2 600k. */
  kdfVersion?: number;
  /**
   * Auto-protect rules: "brave:Profile 1" (one profile) or
   * "brave:*" (every profile of that browser). Captures from a
   * matching source go straight into the Protected area.
   */
  rules: string[];
}

export interface VaultState {
  version: 1;
  groups: ZGroup[];
  tabs: TabItem[];
  settings: VaultSettings;
  reminders: Record<string, ReminderState>;
  protection: ProtectionState;
  /** Saved browser-window snapshots (v0.4). */
  workspaces?: Workspace[];
  /** Capture-time automation rules (v0.4). */
  automations?: Automation[];
  /** Local activity ledger, newest first, capped (v0.4). */
  activity?: ActivityEvent[];
  exportedAt?: number;
}

export function profileKeyOf(p: ProfileRef): string {
  return `${p.browserId}:${p.profileDir}`;
}

export function protectionRuleForProfile(p: ProfileRef): string {
  return profileKeyOf(p);
}

export function protectionRuleForBrowser(browserId: BrowserId): string {
  return `${browserId}:*`;
}

/** Does this tab's source match any auto-protect rule? */
export function matchesProtectionRules(p: ProfileRef, rules: string[]): boolean {
  return rules.some((r) => r === profileKeyOf(p) || r === protectionRuleForBrowser(p.browserId));
}

export function newSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const PROTECTION_KDF_VERSION = 2;
export const PROTECTION_KDF_ITERATIONS = 600_000;

/** Legacy verifier (pre-encryption-hardening vaults): SHA-256(salt:pw), hex.
 *  Kept ONLY to verify/migrate old vault hashes on first unlock. */
export async function legacyHashPassword(password: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Current verifier: PBKDF2-HMAC-SHA256, 600k iterations, hex. The salt is
 * domain-separated (`::zennex-verify-v2`) so the verifier output can never
 * be reused as the tab-encryption key (which derives from the raw salt) —
 * knowing the stored hash gives an attacker nothing toward decryption
 * beyond the intended slow password-guessing cost.
 */
export async function hashPassword(password: string, salt: string): Promise<string> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(`${salt}::zennex-verify-v2`), iterations: PROTECTION_KDF_ITERATIONS, hash: 'SHA-256' },
    base,
    256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Verify a password against a ProtectionState of either KDF version. */
export async function verifyProtectedPassword(
  password: string,
  prot: { salt: string | null; passwordHash: string | null; kdfVersion?: number },
): Promise<boolean> {
  if (!prot.salt || !prot.passwordHash) return false;
  const candidate = prot.kdfVersion === PROTECTION_KDF_VERSION
    ? await hashPassword(password, prot.salt)
    : await legacyHashPassword(password, prot.salt);
  return candidate === prot.passwordHash;
}

/** True when a verified password should rehash the verifier to v2. */
export function protectionNeedsVerifierMigration(prot: { kdfVersion?: number }): boolean {
  return prot.kdfVersion !== PROTECTION_KDF_VERSION;
}

export const DEFAULT_SETTINGS: VaultSettings = {
  staleDays: 90,
  showOnPageButton: false,
  excludePinnedTabs: true,
  confirmStashAll: true,
  sweepDays: 7,
  weeklyReviewEnabled: true,
  weeklyReviewDismissedUntil: null,
  autoLockMinutes: 15,
};

/**
 * Migration/normalisation for vaults saved by older builds (audit v2
 * §3.5/§0 protect data). Any missing fields get safe defaults; no tab
 * or group is ever dropped here.
 */
export function normalizeState(raw: unknown): VaultState {
  const base = createEmptyState();
  if (!raw || typeof raw !== 'object') return base;
  const s = raw as Partial<VaultState>;
  const settings: VaultSettings = { ...base.settings, ...(s.settings ?? {}) };
  // v2 removed the injected page button regardless of the old toggle.
  settings.showOnPageButton = false;
  if (typeof settings.sweepDays !== 'number' || settings.sweepDays < 1) settings.sweepDays = 7;
  if (typeof settings.weeklyReviewEnabled !== 'boolean') settings.weeklyReviewEnabled = true;
  // Demo content is gone for good (owner simplification): any
  // captureSource 'demo' tabs are dropped by migration; the user's
  // own saved tabs are untouched.
  const tabs = (Array.isArray(s.tabs) ? s.tabs : []).filter(
    (t) => t && typeof t.url === 'string' && isSafeWebUrl(t.url) && t.captureSource !== 'demo',
  ) as TabItem[];
  // Archived was replaced by Protected (owner decision): legacy
  // archived tabs become visible normal tabs again — never lost.
  for (const t of tabs) t.archivedAt = null;
  const usedGroupIds = new Set(tabs.map((t) => t.groupId));
  const groups = (Array.isArray(s.groups) ? s.groups : []).filter(
    (g) => g && typeof g.id === 'string' && typeof g.name === 'string'
      && (usedGroupIds.has(g.id) || g.kind === 'collection'),
  ) as ZGroup[];
  const prot = (s.protection && typeof s.protection === 'object' ? s.protection : {}) as Partial<ProtectionState>;
  if (typeof settings.autoLockMinutes !== 'number' || settings.autoLockMinutes < 0) settings.autoLockMinutes = 15;
  const pn = settings.profileNames;
  settings.profileNames = pn && typeof pn === 'object' && !Array.isArray(pn)
    ? Object.fromEntries(Object.entries(pn).filter((e) => typeof e[0] === 'string' && typeof e[1] === 'string' && e[1].trim()))
    : {};
  const fallbackProfile: ProfileRef = { browserId: 'brave', profileDir: 'Default', profileLabel: 'Default' };
  const workspaces: Workspace[] = (Array.isArray(s.workspaces) ? s.workspaces : [])
    .filter((w) => w && typeof w.id === 'string' && Array.isArray(w.windows))
    .map((w) => {
      const windows: WorkspaceWindow[] = w.windows
        .filter((win) => win && Array.isArray(win.tabs))
        .map((win) => ({
          tabs: win.tabs.filter((t): t is WorkspaceTab => !!t && typeof t.url === 'string' && isSafeWebUrl(t.url)),
        }))
        .filter((win) => win.tabs.length > 0);
      return {
        id: w.id,
        name: typeof w.name === 'string' && w.name.trim() ? w.name : 'Workspace',
        createdAt: typeof w.createdAt === 'number' ? w.createdAt : Date.now(),
        updatedAt: typeof w.updatedAt === 'number' ? w.updatedAt : (typeof w.createdAt === 'number' ? w.createdAt : Date.now()),
        profile: w.profile && typeof w.profile === 'object' ? { ...fallbackProfile, ...w.profile } : fallbackProfile,
        windows,
        tabCount: windows.reduce((n, win) => n + win.tabs.length, 0),
        source: w.source === 'manual' ? 'manual' : 'extension',
        deletedAt: typeof w.deletedAt === 'number' ? w.deletedAt : null,
      };
    });
  const automations: Automation[] = (Array.isArray(s.automations) ? s.automations : [])
    .filter((a) => a && typeof a.id === 'string')
    .map((a) => ({
      id: a.id,
      name: typeof a.name === 'string' && a.name.trim() ? a.name : 'Automation',
      enabled: a.enabled !== false,
      matchProfile: typeof a.matchProfile === 'string' && a.matchProfile ? a.matchProfile : null,
      matchDomain: typeof a.matchDomain === 'string' && a.matchDomain.trim() ? a.matchDomain.trim() : null,
      matchTitle: typeof a.matchTitle === 'string' && a.matchTitle.trim() ? a.matchTitle.trim() : null,
      protect: !!a.protect,
      groupId: typeof a.groupId === 'string' && a.groupId ? a.groupId : null,
      createdAt: typeof a.createdAt === 'number' ? a.createdAt : Date.now(),
      updatedAt: typeof a.updatedAt === 'number' ? a.updatedAt : (typeof a.createdAt === 'number' ? a.createdAt : Date.now()),
    }));
  const activity: ActivityEvent[] = (Array.isArray(s.activity) ? s.activity : [])
    .filter((e) => e && typeof e.id === 'string' && typeof e.at === 'number' && typeof e.kind === 'string')
    .sort((a, b) => b.at - a.at)
    .slice(0, 400);
  return {
    version: 1,
    tabs,
    groups,
    settings,
    reminders: s.reminders && typeof s.reminders === 'object' ? s.reminders : {},
    protection: {
      salt: typeof prot.salt === 'string' ? prot.salt : null,
      passwordHash: typeof prot.passwordHash === 'string' ? prot.passwordHash : null,
      kdfVersion: typeof prot.kdfVersion === 'number' ? prot.kdfVersion : undefined,
      rules: Array.isArray(prot.rules) ? prot.rules.filter((r) => typeof r === 'string') : [],
    },
    workspaces,
    automations,
    activity,
  };
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createEmptyState(): VaultState {
  return {
    version: 1,
    groups: [],
    tabs: [],
    settings: { ...DEFAULT_SETTINGS },
    reminders: {},
    protection: { salt: null, passwordHash: null, rules: [] },
    workspaces: [],
    automations: [],
    activity: [],
  };
}

export interface CapturedTabInput {
  url: string;
  title?: string;
  profile: ProfileRef;
  groupId?: string | null;
  sourceGroupId?: number | null;
  tags?: string[];
  savedAt?: number;
  note?: string;
  returnDate?: number | null;
  scrollY?: number | null;
  selectionText?: string | null;
  isProtected?: boolean;
}

/**
 * Merge captured tabs into state. Duplicates (same URL already saved
 * from the same browser+profile) are SKIPPED and counted, never
 * silently deleted from the existing vault (audit §3).
 */
export function mergeCapturedTabs(
  state: VaultState,
  captured: CapturedTabInput[],
  source: TabItem['captureSource'] = 'extension',
): { added: number; duplicatesSkipped: number } {
  const key = (t: { url: string; profile: ProfileRef }) =>
    `${t.profile.browserId}:${t.profile.profileDir}:${t.url}`;
  // Trashed copies don't count as duplicates: re-saving restores intent.
  const existing = new Set(state.tabs.filter((t) => !t.deletedAt).map(key));
  let added = 0;
  let duplicatesSkipped = 0;
  for (const c of captured) {
    // Audit v2 §5: only safe web URLs are ever stored/launched.
    if (!c.url || !isSafeWebUrl(c.url)) continue;
    const k = key(c);
    if (existing.has(k)) {
      duplicatesSkipped++;
      continue;
    }
    existing.add(k);
    state.tabs.push({
      id: uid('tab'),
      url: c.url,
      title: c.title?.trim() || c.url,
      domain: domainOf(c.url),
      groupId: c.groupId ?? null,
      tags: c.tags ?? [],
      profile: c.profile,
      sourceGroupId: c.sourceGroupId ?? null,
      savedAt: c.savedAt ?? Date.now(),
      lastOpenedAt: null,
      captureSource: source,
      note: c.note?.trim() ? c.note.trim() : undefined,
      returnDate: c.returnDate ?? null,
      scrollY: typeof c.scrollY === 'number' && c.scrollY >= 0 ? c.scrollY : null,
      selectionText: c.selectionText?.trim() ? c.selectionText.trim().slice(0, 500) : null,
      isProtected: !!c.isProtected,
    });
    added++;
  }
  return { added, duplicatesSkipped };
}

/**
 * Union-merge two vault states (local bridge sync): tabs/groups are
 * unioned by id with `incoming` winning per id, settings/protection/
 * reminders come from `incoming`. Used when the extension vault and
 * the web/desktop vault converge through the bridge server.
 */
export function mergeVaults(base: VaultState, incoming: VaultState): VaultState {
  const tabs = new Map(base.tabs.map((t) => [t.id, t]));
  for (const t of incoming.tabs) {
    const cur = tabs.get(t.id);
    if (!cur) { tabs.set(t.id, t); continue; }
    const cr = cur.rev ?? 0;
    const nr = t.rev ?? 0;
    if (nr > cr) tabs.set(t.id, t);
    else if (nr === cr) {
      // Tie: a deleted copy beats an active one (stale clients must
      // not resurrect deletions); otherwise incoming wins.
      if (cur.deletedAt && !t.deletedAt) continue;
      tabs.set(t.id, t);
    }
    // nr < cr: stale copy — keep current.
  }
  const groups = new Map(base.groups.map((g) => [g.id, g]));
  for (const g of incoming.groups) {
    const cur = groups.get(g.id);
    if (!cur || (g.updatedAt ?? 0) >= (cur.updatedAt ?? 0)) groups.set(g.id, g);
  }
  // Workspaces/automations: newest updatedAt wins (soft-deleted copies included).
  const workspaces = new Map((base.workspaces ?? []).map((w) => [w.id, w]));
  for (const w of incoming.workspaces ?? []) {
    const cur = workspaces.get(w.id);
    if (!cur || (w.updatedAt ?? 0) >= (cur.updatedAt ?? 0)) workspaces.set(w.id, w);
  }
  const automations = new Map((base.automations ?? []).map((a) => [a.id, a]));
  for (const a of incoming.automations ?? []) {
    const cur = automations.get(a.id);
    if (!cur || (a.updatedAt ?? 0) >= (cur.updatedAt ?? 0)) automations.set(a.id, a);
  }
  // Activity ledger: union by event id, newest first, capped.
  const activity = new Map((base.activity ?? []).map((e) => [e.id, e]));
  for (const e of incoming.activity ?? []) if (e?.id) activity.set(e.id, e);
  const mergedActivity = [...activity.values()].sort((a, b) => b.at - a.at).slice(0, 400);
  return {
    version: 1,
    tabs: [...tabs.values()],
    groups: [...groups.values()],
    settings: incoming.settings,
    reminders: incoming.reminders,
    protection: incoming.protection,
    workspaces: [...workspaces.values()],
    automations: [...automations.values()],
    activity: mergedActivity,
  };
}

// ---- v0.4 local intelligence helpers --------------------------------------

/** Canonical form of a URL for duplicate detection: no hash, no www,
 *  no tracking params, no trailing slash. */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    const track = /^(utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref|ref_src|ref_url|spm|si|feature|pp|ab_channel)$/i;
    for (const key of [...u.searchParams.keys()]) if (track.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';
    return u.toString().replace(/\/$/, '');
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Clusters of active tabs that point at the same canonical URL, scoped to
 * one area: `main` (default, non-protected), `protected`, or `all`.
 * Main and Protected are kept strictly separate — a tab in one area is
 * never reported as a duplicate of a tab in the other.
 */
export function findDuplicateSets(
  tabs: TabItem[],
  scope: 'main' | 'protected' | 'all' = 'main',
): { key: string; tabs: TabItem[] }[] {
  const map = new Map<string, TabItem[]>();
  for (const t of tabs) {
    if (t.deletedAt) continue;
    if (scope === 'main' && t.isProtected) continue;
    if (scope === 'protected' && !t.isProtected) continue;
    const key = canonicalUrl(t.url);
    const arr = map.get(key);
    if (arr) arr.push(t);
    else map.set(key, [t]);
  }
  return [...map.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([key, arr]) => ({ key, tabs: [...arr].sort((a, b) => b.savedAt - a.savedAt) }))
    .sort((a, b) => b.tabs.length - a.tabs.length);
}

/** Does one automation rule match a tab's source/domain/title? */
export function automationMatches(a: Automation, tab: TabItem): boolean {
  if (!a.enabled) return false;
  if (a.matchProfile) {
    const key = profileKeyOf(tab.profile);
    const ok = a.matchProfile.endsWith(':*')
      ? key.startsWith(a.matchProfile.slice(0, -1))
      : key === a.matchProfile;
    if (!ok) return false;
  }
  if (a.matchDomain) {
    const d = a.matchDomain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const host = tab.domain.toLowerCase();
    if (d && !(host === d || host.endsWith('.' + d))) return false;
  }
  if (a.matchTitle && !tab.title.toLowerCase().includes(a.matchTitle.trim().toLowerCase())) return false;
  return true;
}

/** Apply enabled automation rules to the given tabs. Mutates state and
 *  bumps each touched tab's rev so the change syncs. Returns touched count. */
export function applyAutomations(state: VaultState, tabIds: string[]): number {
  const rules = state.automations ?? [];
  if (!rules.length || !tabIds.length) return 0;
  const ids = new Set(tabIds);
  let changed = 0;
  for (const t of state.tabs) {
    if (!ids.has(t.id) || t.deletedAt) continue;
    let touched = false;
    for (const a of rules) {
      if (!automationMatches(a, t)) continue;
      if (a.protect && !t.isProtected) { t.isProtected = true; touched = true; }
      if (a.groupId && state.groups.some((g) => g.id === a.groupId) && t.groupId !== a.groupId) {
        t.groupId = a.groupId;
        touched = true;
      }
    }
    if (touched) { t.rev = (t.rev ?? 0) + 1; changed++; }
  }
  return changed;
}

// ---- encrypted backups (AES-GCM + PBKDF2, WebCrypto) ----------------------

export interface EncryptedBackup {
  format: 'zennex-encrypted-v1';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ct: string;
}

const bytesToB64 = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const b64ToBytes = (str: string): Uint8Array => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));

async function deriveVaultKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedBackup(value: unknown): value is EncryptedBackup {
  const v = value as Partial<EncryptedBackup> | null;
  return !!v && typeof v === 'object' && v.format === 'zennex-encrypted-v1'
    && typeof v.ct === 'string' && typeof v.salt === 'string' && typeof v.iv === 'string';
}

/** Encrypt any JSON-serialisable value into a password-protected envelope string. */
export async function encryptJson(data: unknown, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = 600_000;
  const key = await deriveVaultKey(password, salt, iterations);
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, plain));
  const env: EncryptedBackup = {
    format: 'zennex-encrypted-v1', kdf: 'PBKDF2-SHA256', iterations,
    salt: bytesToB64(salt), iv: bytesToB64(iv), ct: bytesToB64(ct),
  };
  return JSON.stringify(env, null, 2);
}

/** Decrypt an encrypted backup envelope. Throws on a wrong password/corrupt file. */
export async function decryptJson(input: string | EncryptedBackup, password: string): Promise<unknown> {
  const env: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isEncryptedBackup(env)) throw new Error('Not an encrypted Zennex backup');
  const iterations = typeof env.iterations === 'number' && env.iterations > 0 ? env.iterations : 600_000;
  const key = await deriveVaultKey(password, b64ToBytes(env.salt), iterations);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(env.iv) as unknown as BufferSource },
    key,
    b64ToBytes(env.ct) as unknown as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---- Protected tabs at rest: per-tab AES-256-GCM payloads -----------------
// A protected tab at rest carries ONLY generic placeholder fields plus `enc`
// (an encryptJson envelope around its real url/title/domain/note/
// selectionText/scrollY/returnDate/tags). Reading the vault file, a bridge
// backup, or the extension store reveals no page data, and the ciphertext
// cannot be decrypted without the Protected password (PBKDF2-SHA256,
// 150k iterations + AES-GCM authentication: a wrong password simply fails).

export const PROTECTED_PLACEHOLDER_DOMAIN = 'protected.zennex';

export function isEncryptedProtectedTab(t: TabItem): boolean {
  return !!t.isProtected && !!t.enc;
}

export async function encryptProtectedTab(tab: TabItem, password: string): Promise<TabItem> {
  const payload = {
    url: tab.url,
    title: tab.title,
    domain: tab.domain,
    note: tab.note ?? null,
    selectionText: tab.selectionText ?? null,
    scrollY: tab.scrollY ?? null,
    returnDate: tab.returnDate ?? null,
    tags: tab.tags ?? [],
  };
  const enc = await encryptJson(payload, password);
  return {
    ...tab,
    url: `https://${PROTECTED_PLACEHOLDER_DOMAIN}/${tab.id}`,
    title: 'Protected tab',
    domain: PROTECTED_PLACEHOLDER_DOMAIN,
    note: undefined,
    selectionText: undefined,
    scrollY: null,
    returnDate: null,
    tags: [],
    isProtected: true,
    enc,
  };
}

export async function decryptProtectedTab(tab: TabItem, password: string): Promise<TabItem> {
  if (!tab.enc) return tab;
  const p = await decryptJson(tab.enc, password) as {
    url: string; title: string; domain: string;
    note?: string | null; selectionText?: string | null;
    scrollY?: number | null; returnDate?: number | null; tags?: string[];
  };
  return {
    ...tab,
    url: p.url,
    title: p.title,
    domain: p.domain,
    note: p.note ?? undefined,
    selectionText: p.selectionText ?? undefined,
    scrollY: p.scrollY ?? null,
    returnDate: p.returnDate ?? null,
    tags: p.tags ?? [],
    enc: undefined,
  };
}

// ---- Protected tabs v2: one derived key for the whole vault ----------------
// v1 (above) derives a PBKDF2 key per tab via encryptJson. v2 derives ONE
// non-extractable AES-256-GCM key from password + ProtectionState.salt
// (PBKDF2-HMAC-SHA256, 600k) at unlock and reuses it for every tab with a
// fresh random IV per tab: unlock cost is one KDF, not one per tab. The
// verifier uses a domain-separated salt (see hashPassword) so the stored
// hash can never be used as this key. v1 ciphertexts still decrypt via
// decryptProtectedTab(password) and migrate to v2 on next save.

export async function deriveProtectedKey(password: string, salt: string): Promise<CryptoKey> {
  return deriveVaultKey(password, new TextEncoder().encode(salt), PROTECTION_KDF_ITERATIONS);
}

function protectedPayloadOf(tab: TabItem) {
  return {
    url: tab.url,
    title: tab.title,
    domain: tab.domain,
    note: tab.note ?? null,
    selectionText: tab.selectionText ?? null,
    scrollY: tab.scrollY ?? null,
    returnDate: tab.returnDate ?? null,
    tags: tab.tags ?? [],
  };
}

function placeholderFor(tab: TabItem, enc: string): TabItem {
  return {
    ...tab,
    url: `https://${PROTECTED_PLACEHOLDER_DOMAIN}/${tab.id}`,
    title: 'Protected tab',
    domain: PROTECTED_PLACEHOLDER_DOMAIN,
    note: undefined,
    selectionText: undefined,
    scrollY: null,
    returnDate: null,
    tags: [],
    isProtected: true,
    enc,
  };
}

export async function encryptProtectedTabWithKey(tab: TabItem, key: CryptoKey): Promise<TabItem> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(protectedPayloadOf(tab)));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, plain));
  const enc = JSON.stringify({ v: 2, iv: bytesToB64(iv), ct: bytesToB64(ct) });
  return placeholderFor(tab, enc);
}

export async function decryptProtectedTabWithKey(tab: TabItem, key: CryptoKey): Promise<TabItem> {
  if (!tab.enc) return tab;
  const env = JSON.parse(tab.enc) as { v?: number; iv: string; ct: string };
  if (env.v !== 2) throw new Error('Protected tab is in legacy (v1) format; decrypt it with the password path');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(env.iv) as unknown as BufferSource },
    key,
    b64ToBytes(env.ct) as unknown as BufferSource,
  );
  const p = JSON.parse(new TextDecoder().decode(plain)) as {
    url: string; title: string; domain: string;
    note?: string | null; selectionText?: string | null;
    scrollY?: number | null; returnDate?: number | null; tags?: string[];
  };
  return {
    ...tab,
    url: p.url,
    title: p.title,
    domain: p.domain,
    note: p.note ?? undefined,
    selectionText: p.selectionText ?? undefined,
    scrollY: p.scrollY ?? null,
    returnDate: p.returnDate ?? null,
    tags: p.tags ?? [],
    enc: undefined,
  };
}

/** True when an `enc` payload uses the v2 (shared-key) format. */
export function isV2ProtectedEnc(enc: string | undefined): boolean {
  if (!enc) return false;
  try {
    return (JSON.parse(enc) as { v?: number }).v === 2;
  } catch {
    return false;
  }
}


