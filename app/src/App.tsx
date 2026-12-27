import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check, ChevronDown, Copy, Download, ExternalLink, Eye, EyeOff, Home, ListChecks, Lock, LockOpen, Pencil, Plus, RotateCcw, Search, Settings2, Trash2, Upload, X,
} from 'lucide-react';
import {
  createEmptyState, decryptJson, encryptJson, findDuplicateSets,
  hashPassword, isEncryptedBackup, matchesProtectionRules,
  newSalt, normalizeState, profileKeyOf, PROTECTION_KDF_VERSION, protectionNeedsVerifierMigration,
  uid, verifyProtectedPassword,
  type ProfileRef, type TabItem, type VaultState, type ZGroup,
} from 'zennex-shared';
import {
  bridgeStatus, clearUnlockedPassword, createBridgeBackup, decryptProtectedTabs, drainPendingProtectedTabs,
  encryptProtectedTabs, faviconFor, getUnlockedPassword, listBridgeBackups, loadVault, openGroup,
  openTab, persistableState, pullBridgeNow, restoreBridgeBackup, runtimeKind, saveVault, setUnlockedPassword,
  subscribeBridge, syncBridgeVault, type BackupInfo,
} from './storage';

const BRAND_ICON = 'brand/icon.png';
type ViewFilter = 'all' | 'protected';
type SortMode = 'newest' | 'oldest' | 'title';
const initials = (t: string) => t.trim().slice(0, 1).toUpperCase() || '?';

function profileDisplayName(profile: ProfileRef, names: Record<string, string> | undefined): string {
  const key = profileKeyOf(profile);
  const custom = names?.[key]?.trim();
  return custom || profile.profileDir || 'Profile';
}

export default function App() {
  const [state, setState] = useState<VaultState | null>(null);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ViewFilter>('all');
  const [profileKey, setProfileKey] = useState<string | null>(null);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [sort, setSort] = useState<SortMode>('newest');
  const [layout, setLayout] = useState<'grid' | 'list'>('list');
  const [toast, setToast] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [protectedUnlocked, setProtectedUnlocked] = useState(false);
  const [pwdDraft, setPwdDraft] = useState('');
  const [pwdConfirm, setPwdConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [dragOverProtected, setDragOverProtected] = useState(false);
  const [pendingRule, setPendingRule] = useState<{ rule: string; label: string } | null>(null);
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Duplicates area: scoped to the current area (Home = main vault,
  // Protected = protected tabs only). Reset whenever the view changes.
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [expandedUngrouped, setExpandedUngrouped] = useState(false);
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const [backupsBusy, setBackupsBusy] = useState(false);
  const [, setSyncTick] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const kind = runtimeKind();

  useEffect(() => {
    (async () => {
      let loaded = await loadVault();
      if (!loaded || loaded.version !== 1) { loaded = createEmptyState(); await saveVault(loaded); }
      loaded = normalizeState(loaded);
      // Trash removed: permanently drop anything previously trashed.
      if (loaded.tabs.some((t) => t.deletedAt)) loaded.tabs = loaded.tabs.filter((t) => !t.deletedAt);
      setState(loaded);
      setReady(true);
    })();
  }, []);

  useEffect(() => { if (!ready || !state) return; saveVault(state).catch(() => undefined); }, [state, ready]);

  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => {
    if (!ready) return;
    const syncNow = () => {
      const cur = stateRef.current; if (!cur) return;
      void syncBridgeVault(() => stateRef.current ?? cur)
        .then((merged) => {
          if (merged) {
            if (merged.tabs.some((t) => t.deletedAt)) merged.tabs = merged.tabs.filter((t) => !t.deletedAt);
            setState(merged);
          }
        })
        .catch(() => undefined)
        .finally(() => setSyncTick((n) => n + 1));
    };
    const unsub = subscribeBridge(() => syncNow());
    const t = setInterval(syncNow, 4000);
    const onVisible = () => { if (document.visibilityState === 'visible') syncNow(); };
    window.addEventListener('focus', syncNow);
    document.addEventListener('visibilitychange', onVisible);
    return () => { unsub(); clearInterval(t); window.removeEventListener('focus', syncNow); document.removeEventListener('visibilitychange', onVisible); };
  }, [ready]);

  useEffect(() => { const t = setInterval(() => setSyncTick((n) => n + 1), 2500); return () => clearInterval(t); }, []);
  // NOTE: showDuplicates is deliberately NOT reset here. openDuplicates()
  // changes filter/profileKey and sets showDuplicates=true in the same
  // batch; resetting here fired after that render and bounced the user
  // through Home/Protected first. Navigation helpers (go/profile clicks)
  // clear showDuplicates explicitly instead.
  useEffect(() => { setSelectedIds(new Set()); setBulkMode(false); }, [filter, profileKey, collectionId]);
  useEffect(() => { setSelectedIds(new Set()); }, [query]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4200); return () => clearTimeout(t); }, [toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); mainRef.current?.scrollTo({ top: 0 }); searchRef.current?.focus(); searchRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const lastActiveRef = useRef(Date.now());
  useEffect(() => {
    const bump = () => { lastActiveRef.current = Date.now(); };
    const evs: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'focus', 'scroll', 'wheel'];
    for (const e of evs) window.addEventListener(e, bump, { passive: true });
    return () => { for (const e of evs) window.removeEventListener(e, bump); };
  }, []);
  useEffect(() => {
    if (!protectedUnlocked) return;
    lastActiveRef.current = Date.now();
    const minutes = state?.settings.autoLockMinutes ?? 0; if (!minutes) return;
    const t = setInterval(() => {
      if (Date.now() - lastActiveRef.current > minutes * 60_000) { void lockAndExitProtected(); setToast(`Protected area locked after ${minutes} min of inactivity.`); }
    }, 20_000);
    return () => clearInterval(t);
  }, [protectedUnlocked, state?.settings.autoLockMinutes]);

  const names = (state?.settings.profileNames ?? {}) as Record<string, string>;
  const nameOf = (p: ProfileRef) => profileDisplayName(p, names);
  const activeTabs = useMemo(() => (state ? state.tabs.filter((t) => !t.deletedAt && !t.isProtected) : []), [state]);
  const protectedTabs = useMemo(() => (state ? state.tabs.filter((t) => t.isProtected && !t.deletedAt) : []), [state]);

  const profiles = useMemo(() => {
    if (!state) return new Map<string, { profile: ProfileRef; count: number }>();
    const m = new Map<string, { profile: ProfileRef; count: number }>();
    for (const t of activeTabs) { const key = profileKeyOf(t.profile); const cur = m.get(key); if (cur) cur.count++; else m.set(key, { profile: t.profile, count: 1 }); }
    return m;
  }, [state, activeTabs]);

  // Profiles that have protected tabs — the Saved profiles list while
  // inside Protected (clicking one filters Protected, never exits to Home).
  const protectedProfiles = useMemo(() => {
    if (!state) return new Map<string, { profile: ProfileRef; count: number }>();
    const m = new Map<string, { profile: ProfileRef; count: number }>();
    for (const t of protectedTabs) { const key = profileKeyOf(t.profile); const cur = m.get(key); if (cur) cur.count++; else m.set(key, { profile: t.profile, count: 1 }); }
    return m;
  }, [state, protectedTabs]);
  const profileByKey = (key: string) => profiles.get(key)?.profile ?? protectedProfiles.get(key)?.profile;

  // Duplicate detection runs on the WHOLE current area (main vault or
  // Protected), never across areas, so every card can be flagged even when
  // a profile/search filter hides its copies. Sets are sorted newest first.
  const mainDuplicateSets = useMemo(() => (state ? findDuplicateSets(state.tabs, 'main') : []), [state]);
  const protectedDuplicateSets = useMemo(() => (state ? findDuplicateSets(state.tabs, 'protected') : []), [state]);
  const duplicateSets = filter === 'protected' ? protectedDuplicateSets : mainDuplicateSets;
  const duplicateCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of duplicateSets) for (const t of s.tabs) m.set(t.id, s.tabs.length);
    return m;
  }, [duplicateSets]);
  const duplicateTabIds = useMemo(() => new Set(duplicateCounts.keys()), [duplicateCounts]);
  const duplicateExtraCount = duplicateSets.reduce((n, s) => n + Math.max(0, s.tabs.length - 1), 0);

  // Search is simple and scoped to the CURRENT view only.
  const q = query.trim().toLowerCase();
  const tabMatchesQuery = (t: TabItem) => {
    if (!q || !state) return true;
    const gName = state.groups.find((g) => g.id === t.groupId)?.name ?? '';
    const hay = `${t.title} ${t.url} ${t.domain} ${t.note ?? ''} ${t.selectionText ?? ''} ${gName} ${nameOf(t.profile)} ${t.profile.profileDir}`.toLowerCase();
    return hay.includes(q);
  };
  // Sets shown in the Duplicates area after the current search query.
  const visibleDuplicateSets = duplicateSets
    .map((s) => ({ key: s.key, tabs: s.tabs.filter(tabMatchesQuery) }))
    .filter((s) => s.tabs.length > 0);
  const visibleTabs = useMemo(() => {
    if (!state) return [];
    if (filter === 'protected' && !protectedUnlocked) return [];
    let tabs = filter === 'protected' ? state.tabs.filter((t) => t.isProtected && !t.deletedAt) : state.tabs.filter((t) => !t.deletedAt && !t.isProtected);
    if (showDuplicates) {
      tabs = tabs.filter((t) => duplicateTabIds.has(t.id));
    } else {
      // A saved-profile click filters the CURRENT area: main profiles in
      // Home, protected profiles inside Protected (never exits Protected).
      if (profileKey) tabs = tabs.filter((t) => profileKeyOf(t.profile) === profileKey);
      if (filter !== 'protected' && collectionId) tabs = tabs.filter((t) => t.groupId === collectionId);
    }
    if (q) tabs = tabs.filter(tabMatchesQuery);
    const sorted = [...tabs];
    if (sort === 'newest') sorted.sort((a, b) => b.savedAt - a.savedAt);
    else if (sort === 'oldest') sorted.sort((a, b) => a.savedAt - b.savedAt);
    else sorted.sort((a, b) => a.title.localeCompare(b.title));
    return sorted;
  }, [state, filter, profileKey, collectionId, q, sort, names, showDuplicates, duplicateTabIds]);

  const visibleGroups = useMemo(() => { if (!state) return []; const ids = new Set(visibleTabs.map((t) => t.groupId)); return state.groups.filter((g) => ids.has(g.id)); }, [state, visibleTabs]);
  const ungroupedVisible = visibleTabs.filter((t) => !t.groupId);

  if (!state) {
    return (<div className="h-full flex items-center justify-center"><div className="aurora" /><div className="grain" /><motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} className="glass rounded-3xl px-8 py-6 relative z-10 font-display text-xl">Opening your annex…</motion.div></div>);
  }

  const update = (fn: (s: VaultState) => VaultState) => setState((s) => (s ? fn(structuredClone(s)) : s));
  function go(f: ViewFilter) { setQuery(''); setFilter(f); setProfileKey(null); setCollectionId(null); setShowDuplicates(false); }
  function openDuplicates(f: ViewFilter) { setQuery(''); setFilter(f); setProfileKey(null); setCollectionId(null); setShowDuplicates(true); }
  function markOpened(tab: TabItem) { update((s) => { const t = s.tabs.find((x) => x.id === tab.id); if (t) t.lastOpenedAt = Date.now(); return s; }); }
  async function revisit(tab: TabItem) {
    try { const msg = await openTab(tab); if (msg.startsWith('cancelled')) { setToast('Left in your vault — nothing was opened.'); return; } markOpened(tab); setToast(msg); }
    catch (err) { setToast(`Could not open this tab: ${err instanceof Error ? err.message : String(err)}`); }
  }
  async function restoreGroup(group: ZGroup) {
    const tabs = state!.tabs.filter((t) => t.groupId === group.id && !t.deletedAt && (filter === 'protected' ? t.isProtected : !t.isProtected));
    if (tabs.length > 15 && !window.confirm(`Open all ${tabs.length} tabs in “${group.name}”?`)) return;
    try { const msg = await openGroup(tabs, group.name); if (msg.startsWith('cancelled')) { setToast('Group left in your vault — nothing was opened.'); return; } update((s) => { const now = Date.now(); for (const t of s.tabs) if (t.groupId === group.id) t.lastOpenedAt = now; return s; }); setToast(msg); }
    catch (err) { setToast(`Could not restore this group: ${err instanceof Error ? err.message : String(err)}`); }
  }
  function commitRename(group: ZGroup) { const name = renameDraft.trim(); if (!name || name === group.name) { setRenamingId(null); return; } update((s) => { const g = s.groups.find((x) => x.id === group.id); if (g) { g.name = name; g.updatedAt = Date.now(); } return s; }); setRenamingId(null); }
  function deleteTab(tab: TabItem) { update((s) => { const t = s.tabs.find((x) => x.id === tab.id); if (t) { t.deletedAt = Date.now(); t.rev = (t.rev ?? 0) + 1; } return s; }); setToast('Deleted.'); }
  // Duplicates area cleanup: set.tabs is newest-first, so keep tabs[0] and
  // permanently delete the rest (tombstoned like deleteTab so it syncs).
  function keepNewestDeleteRest(set: { key: string; tabs: TabItem[] }) {
    const extras = set.tabs.slice(1);
    if (!extras.length) return;
    if (!window.confirm(`Keep the newest copy and permanently delete the other ${extras.length} cop${extras.length === 1 ? 'y' : 'ies'}? This cannot be undone.`)) return;
    const ids = new Set(extras.map((t) => t.id));
    update((s) => { const now = Date.now(); for (const t of s.tabs) if (ids.has(t.id)) { t.deletedAt = now; t.rev = (t.rev ?? 0) + 1; } return s; });
    setToast(`Kept newest copy, deleted ${extras.length} duplicate${extras.length === 1 ? '' : 's'} permanently.`);
  }
  function deleteGroup(group: ZGroup) {
    const count = state!.tabs.filter((t) => t.groupId === group.id && !t.deletedAt).length;
    if (!window.confirm(`Delete “${group.name}” and permanently delete its ${count} tab${count === 1 ? '' : 's'}? This cannot be undone.`)) return;
    update((s) => { s.groups = s.groups.filter((g) => g.id !== group.id); s.tabs = s.tabs.filter((t) => t.groupId !== group.id); return s; });
    setCollectionId((c) => (c === group.id ? null : c)); setToast('Group deleted permanently.');
  }
  function toggleSelected(id: string) { setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function selectAllVisible() { setSelectedIds(new Set(visibleTabs.map((t) => t.id))); }
  function bulkDelete() {
    const tabs = state!.tabs.filter((t) => selectedIds.has(t.id)); if (!tabs.length) return;
    if (!window.confirm(`Permanently delete ${tabs.length} selected tab${tabs.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
    const ids = new Set(tabs.map((t) => t.id)); update((s) => { s.tabs = s.tabs.filter((t) => !ids.has(t.id)); return s; });
    setSelectedIds(new Set()); setToast(`${tabs.length} tab${tabs.length === 1 ? '' : 's'} deleted permanently.`);
  }
  // Moving tabs INTO Protected needs the session password so they are
  // encrypted before anything is persisted. Prompts (and verifies) when
  // this session hasn't unlocked yet; plaintext protected tabs are never
  // written to storage (see persistableState in storage.ts).
  async function ensureUnlockPassword(): Promise<boolean> {
    if (await getUnlockedPassword()) return true;
    const prot = state!.protection;
    if (!prot.passwordHash) return false;
    const pw = window.prompt('Enter your Protected password to encrypt these tabs:');
    if (!pw) return false;
    if (!(await verifyProtectedPassword(pw, prot))) { setToast('Wrong password.'); return false; }
    await setUnlockedPassword(pw);
    if (protectionNeedsVerifierMigration(prot)) {
      const upgraded = await hashPassword(pw, prot.salt ?? '');
      update((s) => { s.protection.passwordHash = upgraded; s.protection.kdfVersion = PROTECTION_KDF_VERSION; return s; });
    }
    return true;
  }
  async function bulkSetProtected(value: boolean) {
    if (!selectedIds.size) return;
    if (value && !(await ensureUnlockPassword())) return;
    update((s) => { for (const t of s.tabs) { if (selectedIds.has(t.id) && !t.deletedAt) t.isProtected = value; } return s; });
    setToast(value ? `${selectedIds.size} tab${selectedIds.size === 1 ? '' : 's'} moved into Protected.` : `${selectedIds.size} tab${selectedIds.size === 1 ? '' : 's'} moved back to Home.`); setSelectedIds(new Set());
  }
  async function bulkOpen() {
    const tabs = (state?.tabs ?? []).filter((t) => selectedIds.has(t.id) && !t.deletedAt); if (!tabs.length) return;
    if (tabs.length > 15 && !window.confirm(`Open all ${tabs.length} selected tabs?`)) return;
    try { const msg = await openGroup(tabs, 'Selected tabs'); update((s) => { const now = Date.now(); for (const t of s.tabs) if (selectedIds.has(t.id)) t.lastOpenedAt = now; return s; }); setToast(msg); }
    catch (err) { setToast(`Could not open selected tabs: ${err instanceof Error ? err.message : String(err)}`); }
  }
  async function applyProtectionRule(rule: string, label: string) {
    if (!(await ensureUnlockPassword())) return;
    update((s) => { if (!s.protection.rules.includes(rule)) s.protection.rules.push(rule); for (const t of s.tabs) if (matchesProtectionRules(t.profile, [rule])) t.isProtected = true; return s; });
    setToast(`${label} now routes into Protected.`);
  }
  function requestProtectSource(rule: string, label: string) { if (!state!.protection.passwordHash) { setPendingRule({ rule, label }); go('protected'); setPwdError(null); setToast('Set a Protected password first.'); return; } void applyProtectionRule(rule, label); }
  function handleProtectedDrop(key: string) { setDragOverProtected(false); if (!key) return; const profile = profileByKey(key); const label = key.endsWith(':*') ? `${key.slice(0, -2)} (all profiles)` : (profile ? nameOf(profile) : key.replace(':', ' / ')); requestProtectSource(key, label); }
  async function setupPassword() {
    if (pwdDraft.length < 4) { setPwdError('Use at least 4 characters.'); return; }
    if (pwdDraft !== pwdConfirm) { setPwdError('Passwords do not match.'); return; }
    const salt = newSalt(); const passwordHash = await hashPassword(pwdDraft, salt);
    await setUnlockedPassword(pwdDraft);
    update((s) => { s.protection.salt = salt; s.protection.passwordHash = passwordHash; s.protection.kdfVersion = PROTECTION_KDF_VERSION; return s; });
    const pendingCaps = await drainPendingProtectedTabs();
    if (pendingCaps.length) update((s) => { for (const p of pendingCaps) if (!s.tabs.some((t) => t.id === p.id)) s.tabs.push(p); return s; });
    setPwdDraft(''); setPwdConfirm(''); setPwdError(null); setProtectedUnlocked(true); setToast('Protected area unlocked for this session.');
    if (pendingRule) { void applyProtectionRule(pendingRule.rule, pendingRule.label); setPendingRule(null); }
  }
  async function unlockPassword() {
    const prot = state!.protection; if (!prot.salt || !prot.passwordHash) return;
    if (!(await verifyProtectedPassword(pwdDraft, prot))) { setPwdError('Wrong password.'); return; }
    const pw = pwdDraft;
    try {
      await setUnlockedPassword(pw);
      const decrypted = await decryptProtectedTabs(stateRef.current ?? state!, pw);
      const pendingCaps = await drainPendingProtectedTabs();
      const tabs = [...decrypted.tabs];
      for (const p of pendingCaps) if (!tabs.some((t) => t.id === p.id)) tabs.push(p);
      setState({ ...decrypted, tabs });
      // Migrate a legacy SHA-256 verifier to PBKDF2 on first successful unlock.
      if (protectionNeedsVerifierMigration(prot)) {
        const upgraded = await hashPassword(pw, prot.salt);
        update((s) => { s.protection.passwordHash = upgraded; s.protection.kdfVersion = PROTECTION_KDF_VERSION; return s; });
      }
    } catch {
      await clearUnlockedPassword();
      setPwdError('Could not decrypt protected tabs — wrong password or corrupted vault.');
      return;
    }
    setPwdDraft(''); setPwdError(null); setProtectedUnlocked(true); setToast('Protected area unlocked.');
    if (pendingRule) { void applyProtectionRule(pendingRule.rule, pendingRule.label); setPendingRule(null); }
  }
  async function lockAndExitProtected() {
    const pw = await getUnlockedPassword();
    if (pw) {
      try { setState(await encryptProtectedTabs(stateRef.current ?? state!, pw)); } catch { /* disk already holds ciphertext */ }
      await clearUnlockedPassword();
    }
    setProtectedUnlocked(false); setPwdDraft(''); setPwdConfirm(''); setShowPassword(false); setShowPasswordConfirm(false); setPwdError(null); go('all');
  }
  // No password recovery by design: there is no reset/forgot path anywhere.
  // Protected opens only with the actual password; forgetting it locks the
  // area permanently in the app.
  function unprotectTab(tab: TabItem) { update((s) => { const t = s.tabs.find((x) => x.id === tab.id); if (t) t.isProtected = false; return s; }); setToast('Moved back to Home.'); }
  function downloadBlob(text: string, filename: string, mime = 'application/json') { const blob = new Blob([text], { type: mime }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); URL.revokeObjectURL(a.href); }
  async function exportJson() {
    // Export only the persisted (ciphertext) form: an unlocked session must
    // never write plaintext protected tabs into a JSON backup file.
    const persisted = await persistableState(state!);
    downloadBlob(JSON.stringify({ ...persisted, exportedAt: Date.now() }, null, 2), `zennex-vault-${new Date().toISOString().slice(0, 10)}.json`);
    setToast('Vault exported. Protected tabs are encrypted in the file.');
  }
  async function exportEncrypted() { try { const pass = window.prompt('Choose a password for the encrypted backup. You will need it to restore the file.'); if (!pass) return; if (pass.length < 4) { setToast('Use at least 4 characters.'); return; } const persisted = await persistableState(state!); const text = await encryptJson({ ...persisted, exportedAt: Date.now() }, pass); downloadBlob(text, `zennex-vault-${new Date().toISOString().slice(0, 10)}.zennex`); setToast('Encrypted backup exported.'); } catch (err) { setToast(`Could not export: ${err instanceof Error ? err.message : String(err)}`); } }
  async function importJson(file: File) {
    try {
      const text = await file.text(); const raw: unknown = JSON.parse(text); let parsed: VaultState;
      if (isEncryptedBackup(raw)) { const pass = window.prompt('Enter backup password:'); if (!pass) return; parsed = JSON.parse(String(await decryptJson(raw, pass))) as VaultState; }
      else parsed = raw as VaultState;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.tabs) || !Array.isArray(parsed.groups)) throw new Error('bad file');
      const next = normalizeState(parsed); next.tabs = next.tabs.filter((t) => !t.deletedAt);
      let note = '';
      const hasPlainProtected = next.tabs.some((t) => t.isProtected && !t.enc);
      if (hasPlainProtected && next.protection.passwordHash && !(await getUnlockedPassword())) {
        const pw = window.prompt('This backup has protected tabs. Enter its Protected password so they are encrypted on import (Cancel keeps them withheld from storage until you unlock with it):');
        if (pw && next.protection.salt && (await verifyProtectedPassword(pw, next.protection))) {
          await setUnlockedPassword(pw);
        } else if (pw) {
          note = ' Protected tabs were not encrypted with that password — unlock with the backup password to view them.';
        } else {
          note = ' Protected tabs stay withheld from storage until you unlock with the backup password.';
        }
      }
      setState(next);
      setToast(`Imported ${next.tabs.length} tabs.${note}`);
    } catch (err) {
      const wrongPwd = err instanceof Error && /decrypt|operation|DOMException/i.test(err.name + ' ' + err.message);
      setToast(wrongPwd ? 'Wrong password.' : 'That file is not a valid Zennex backup.');
    }
  }
  async function handleBackupRestored() { const restored = await pullBridgeNow(); if (!restored) { setToast('Could not reload the restored backup.'); return; } setState(restored); setToast('Backup restored.'); }
  function renameProfile(key: string) { const cur = names[key] ?? profileByKey(key)?.profileDir ?? ''; const next = window.prompt('Name this profile (leave empty to use its folder name):', cur); if (next === null) return; update((s) => { const pn = { ...(s.settings.profileNames ?? {}) }; const v = next.trim(); if (v) pn[key] = v; else delete pn[key]; s.settings.profileNames = pn; return s; }); }

  function deleteProfile(key: string) {
    const profile = profileByKey(key);
    const label = profile ? nameOf(profile) : key;
    const count = state!.tabs.filter((t) => !t.deletedAt && profileKeyOf(t.profile) === key).length;
    if (!window.confirm(`Delete profile “${label}” and permanently delete its ${count} tab${count === 1 ? '' : 's'}? This cannot be undone.`)) return;
    update((s) => {
      const now = Date.now();
      for (const t of s.tabs) {
        if (!t.deletedAt && profileKeyOf(t.profile) === key) { t.deletedAt = now; t.rev = (t.rev ?? 0) + 1; t.groupId = null; }
      }
      const used = new Set(s.tabs.filter((t) => !t.deletedAt).map((t) => t.groupId).filter(Boolean));
      s.groups = s.groups.filter((g) => used.has(g.id));
      const pn = { ...(s.settings.profileNames ?? {}) }; delete pn[key]; s.settings.profileNames = pn;
      s.protection.rules = (s.protection.rules ?? []).filter((r) => r !== key && r !== `${key.split(':')[0]}:*`);
      return s;
    });
    if (profileKey === key) setProfileKey(null);
    setToast(`Profile deleted.`);
  }

  const renderTab = (tab: TabItem) => {
    const selectable = bulkMode; const isSelected = selectedIds.has(tab.id);
    const openLabel = `Open in ${nameOf(tab.profile)}`;
    // v0.4.2: clicking the card itself opens the tab in its original browser
    // profile (same as the Open button). In bulk mode a card click toggles
    // selection instead. Buttons inside stop propagation.
    const activateCard = () => {
      if (bulkMode) toggleSelected(tab.id);
      else void revisit(tab);
    };
    return (
      <motion.article key={tab.id} layout initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.94 }} transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
        role="button" tabIndex={0} onClick={activateCard}
        onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateCard(); } }}
        aria-label={bulkMode ? `${isSelected ? 'Deselect' : 'Select'} ${tab.title}` : `${openLabel}: ${tab.title}`}
        title={bulkMode ? undefined : openLabel}
        className={`glass rounded-2xl p-4 flex gap-3 cursor-pointer hover:-translate-y-0.5 hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-300/70 transition duration-200 ease-out ${layout === 'list' ? 'w-full' : ''} ${selectable && isSelected ? 'ring-2 ring-violet-300/80 bg-violet-400/10' : ''}`}>
        {selectable && (<button onClick={(e) => { e.stopPropagation(); toggleSelected(tab.id); }} aria-pressed={isSelected} aria-label={`${isSelected ? 'Deselect' : 'Select'} ${tab.title}`} className={`mt-1 h-6 w-6 shrink-0 rounded-lg border flex items-center justify-center transition ${isSelected ? 'bg-violet-400 border-violet-300 text-slate-950' : 'bg-white/5 border-white/25 text-transparent hover:border-violet-300'}`}><Check className="h-4 w-4" /></button>)}
        <div className="relative h-10 w-10 shrink-0 rounded-xl bg-white/10 flex items-center justify-center overflow-hidden"><span className="font-display font-bold text-violet-300">{initials(tab.title)}</span><img src={faviconFor(tab)} alt="" className="absolute inset-0 h-full w-full object-contain p-1.5" loading="lazy" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} /></div>
        <div className="min-w-0 flex-1">
          <p className="clamp2 font-semibold leading-snug tracking-[-0.01em]" title={tab.title}>{tab.title}</p>
          <p className="truncate text-xs text-white/70 mt-0.5">{tab.domain} · {nameOf(tab.profile)}</p>
          {duplicateCounts.has(tab.id) && (
            <p className="mt-1.5"><span className="inline-flex items-center gap-1 rounded-full bg-amber-400/15 border border-amber-300/35 text-amber-200 text-[11px] font-medium px-2 py-0.5" title="This page is saved more than once in this area"><Copy className="h-3 w-3" /> Duplicate · {duplicateCounts.get(tab.id)} copies</span></p>
          )}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button onClick={(e) => { e.stopPropagation(); void revisit(tab); }} className="inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-xs font-semibold px-4 py-2 h-9 hover:bg-violet-100 transition"><ExternalLink className="h-3.5 w-3.5" /> Open</button>
            {tab.isProtected ? (<button onClick={(e) => { e.stopPropagation(); unprotectTab(tab); }} className="rounded-full bg-white/10 text-xs px-3.5 py-2 h-9 hover:bg-white/15 transition inline-flex items-center gap-1" title="Move back to Home"><LockOpen className="h-3.5 w-3.5" /> Unprotect</button>) : null}
            <button onClick={(e) => { e.stopPropagation(); deleteTab(tab); }} className="ml-auto -mr-1 p-2.5 text-white/65 hover:text-rose-300 transition" aria-label={`Delete ${tab.title} permanently`} title="Delete permanently"><Trash2 className="h-4 w-4" /></button>
          </div>
        </div>
      </motion.article>
    );
  };

  const renderGroup = (group: ZGroup) => {
    const tabs = visibleTabs.filter((t) => t.groupId === group.id);
    const showAll = expandedGroups.has(group.id); const displayedTabs = showAll ? tabs : tabs.slice(0, 60); const isCollapsed = collapsed.has(group.id); const renaming = renamingId === group.id;
    return (
      <motion.section key={group.id} layout initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="glass rounded-3xl overflow-hidden">
        <header aria-expanded={!isCollapsed} className="flex flex-wrap items-center gap-3 px-5 py-4 cursor-pointer select-none" onClick={() => !renaming && setCollapsed((c) => { const n = new Set(c); if (n.has(group.id)) n.delete(group.id); else n.add(group.id); return n; })}>
          <span className="h-8 w-2 rounded-full shrink-0" style={{ background: group.color ?? 'linear-gradient(#a78bfa,#22d3ee)' }} />
          {renaming ? (
            <span className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
              <input autoFocus value={renameDraft} onChange={(e) => setRenameDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') commitRename(group); if (e.key === 'Escape') setRenamingId(null); }} className="rounded-lg bg-white/10 border border-violet-300/40 px-2 py-1 font-display font-semibold focus:outline-none" />
              <button onClick={() => commitRename(group)} className="rounded-full bg-white text-slate-900 p-1.5"><Check className="h-4 w-4" /></button>
              <button onClick={() => setRenamingId(null)} className="rounded-full bg-white/10 p-1.5"><X className="h-4 w-4" /></button>
            </span>
          ) : (<><h3 className="font-display text-lg font-semibold leading-none">{group.name}</h3><button className="text-white/60 hover:text-white p-2" title="Rename group" aria-label={`Rename group ${group.name}`} onClick={(e) => { e.stopPropagation(); setRenamingId(group.id); setRenameDraft(group.name); }}><Pencil className="h-3.5 w-3.5" /></button></>)}
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/8 border border-white/10">{tabs.length} tab{tabs.length === 1 ? '' : 's'}</span>
          <span className="ml-auto flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => restoreGroup(group)} className="inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-xs font-semibold px-3 py-1.5 hover:bg-violet-100 transition"><RotateCcw className="h-3.5 w-3.5" /> Restore group</button>
            <button onClick={() => deleteGroup(group)} className="text-white/60 hover:text-rose-300 p-2" title="Delete group and its tabs permanently" aria-label={`Delete group ${group.name}`}><Trash2 className="h-4 w-4" /></button>
            <motion.span animate={{ rotate: isCollapsed ? -90 : 0 }} transition={{ duration: 0.18 }}><ChevronDown className="h-5 w-5 text-white/60" /></motion.span>
          </span>
        </header>
        <AnimatePresence initial={false}>{!isCollapsed && (
          <motion.div key="body" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.24, ease: 'easeInOut' }} className="overflow-hidden">
            <div className={`px-5 pb-2 grid gap-3 ${layout === 'grid' ? 'sm:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1'}`}><AnimatePresence mode="popLayout">{displayedTabs.map(renderTab)}</AnimatePresence></div>
            {tabs.length > 60 && (<button onClick={() => setExpandedGroups((s) => { const n = new Set(s); if (n.has(group.id)) n.delete(group.id); else n.add(group.id); return n; })} className="mx-5 mb-4 rounded-full bg-white/8 border border-white/12 px-4 py-2 text-xs hover:bg-white/12 transition">{showAll ? 'Show fewer tabs' : `Show all ${tabs.length} tabs`}</button>)}
          </motion.div>
        )}</AnimatePresence>
      </motion.section>
    );
  };

  const sync = bridgeStatus();
  const searchActive = query.trim() !== '';
  const protectedLocked = filter === 'protected' && !protectedUnlocked;
  // Inside the unlocked Protected area only Protected surfaces remain
  // (Protected, its Duplicates, Lock, Saved profiles) — Home and the main
  // Duplicates entry are hidden until you leave/lock.
  const inProtectedArea = filter === 'protected' && protectedUnlocked;
  // Saved profiles in the sidebar follow the current area: main profiles in
  // Home, protected-only profiles (with protected counts) inside Protected.
  const sidebarProfiles = inProtectedArea ? protectedProfiles : profiles;
  const selectedProfile = profileKey ? profileByKey(profileKey) : undefined;
  const heading = showDuplicates && !protectedLocked
    ? 'Duplicates'
    : filter === 'protected'
      ? (profileKey && selectedProfile ? nameOf(selectedProfile) : 'Protected area')
      : (collectionId ? state.groups.find((g) => g.id === collectionId)?.name : profileKey ? nameOf(selectedProfile ?? { browserId: 'unknown', profileDir: profileKey, profileLabel: profileKey }) : 'Your annex');
  const subtitle = protectedLocked
    ? 'Locked. Unlock to see protected tabs.'
    : showDuplicates
      ? `${duplicateSets.length} duplicate group${duplicateSets.length === 1 ? '' : 's'} · ${duplicateExtraCount} extra cop${duplicateExtraCount === 1 ? 'y' : 'ies'} in ${filter === 'protected' ? 'Protected' : 'your main vault'}`
      : filter === 'protected'
        ? (profileKey
          ? `${protectedTabs.filter((t) => profileKeyOf(t.profile) === profileKey).length} protected tab${protectedTabs.filter((t) => profileKeyOf(t.profile) === profileKey).length === 1 ? '' : 's'} from ${selectedProfile ? nameOf(selectedProfile) : profileKey}`
          : `${protectedTabs.length} protected tab${protectedTabs.length === 1 ? '' : 's'}${protectedDuplicateSets.length ? ` · ${protectedDuplicateSets.length} duplicate group${protectedDuplicateSets.length === 1 ? '' : 's'}` : ''}`)
        : `${activeTabs.length} saved tab${activeTabs.length === 1 ? '' : 's'} · ${state.groups.length} group${state.groups.length === 1 ? '' : 's'} · ${profiles.size} profile${profiles.size === 1 ? '' : 's'}${mainDuplicateSets.length ? ` · ${mainDuplicateSets.length} duplicate group${mainDuplicateSets.length === 1 ? '' : 's'}` : ''}`;

  return (
    <div className="relative h-full">
      <div className="aurora" /><div className="grain" />
      <div className="relative z-10 h-full flex">
        <aside className="hidden md:flex w-72 shrink-0 flex-col gap-1 p-5 overflow-y-auto scroll-thin">
          <div className="flex items-center gap-3 mb-4">
            <img src={BRAND_ICON} alt="Zennex logo" className="h-11 w-11 rounded-2xl object-cover shadow-lg shadow-blue-500/30" />
            <div><p className="font-display text-xl font-bold leading-none">Zennex</p><p className="text-[11px] text-white/70 mt-1">Organize · Stack · Access</p></div>
          </div>

          {!inProtectedArea && <NavBtn active={filter === 'all' && !profileKey && !collectionId} onClick={() => go('all')} icon={<Home className="h-4 w-4" />} label="Home" count={activeTabs.length} />}
          {!inProtectedArea && <NavBtn active={showDuplicates && filter === 'all'} onClick={() => openDuplicates('all')} icon={<Copy className="h-4 w-4" />} label="Duplicates" count={mainDuplicateSets.length} />}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOverProtected(true); }}
            onDragLeave={() => setDragOverProtected(false)}
            onDrop={(e) => { e.preventDefault(); handleProtectedDrop(e.dataTransfer.getData('text/zennex-profile') || e.dataTransfer.getData('text/plain')); }}
            className={`rounded-xl transition ${dragOverProtected ? 'ring-2 ring-violet-300 bg-violet-400/15' : ''}`}
          >
            <NavBtn active={filter === 'protected'} onClick={() => { go('protected'); setPwdError(null); }} icon={protectedUnlocked ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />} label={protectedUnlocked ? 'Protected (unlocked)' : 'Protected'} count={protectedUnlocked ? protectedTabs.length : undefined} className="w-full" />
          </div>
          {protectedUnlocked && <NavBtn active={showDuplicates && filter === 'protected'} onClick={() => openDuplicates('protected')} icon={<Copy className="h-4 w-4" />} label="Duplicates" count={protectedDuplicateSets.length} />}
          {!inProtectedArea && profiles.size > 0 && <p className="text-[11px] text-white/55 px-3 -mt-0.5">Drag a profile onto Protected to auto-route it.</p>}
          {protectedUnlocked && <button onClick={() => void lockAndExitProtected()} className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-amber-200 hover:bg-white/6 transition text-left w-full"><Lock className="h-4 w-4" /> Lock protected</button>}

          {sidebarProfiles.size > 0 && <p className="text-[11px] uppercase tracking-widest text-white/55 mt-5 mb-1 px-2">Saved profiles</p>}
          {[...sidebarProfiles.values()].sort((a, b) => nameOf(a.profile).localeCompare(nameOf(b.profile))).map(({ profile, count }) => {
            const key = profileKeyOf(profile);
            const label = nameOf(profile);
            const alreadyProtected = matchesProtectionRules(profile, state.protection.rules);
            return (
              <div key={key} className="flex items-center gap-1">
                <NavBtn active={profileKey === key && !showDuplicates} className="flex-1 min-w-0"
                  draggable
                  onDragStart={(e) => { e.dataTransfer.setData('text/zennex-profile', key); e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'copy'; }}
                  onClick={() => {
                    if (inProtectedArea) {
                      // Stay inside Protected: filter protected tabs by this
                      // profile (click again to clear). Never go Home here.
                      setQuery(''); setCollectionId(null); setShowDuplicates(false);
                      setProfileKey(profileKey === key ? null : key);
                    } else {
                      go('all'); setProfileKey(profileKey === key ? null : key);
                    }
                  }}
                  icon={<span className="h-2.5 w-2.5 rounded-full bg-violet-300/80" />}
                  label={label} count={count} />
                <button onClick={() => renameProfile(key)} className="p-1.5 rounded-lg text-white/55 hover:text-white hover:bg-white/8 transition shrink-0" title="Rename this profile" aria-label={`Rename ${label}`}><Pencil className="h-3.5 w-3.5" /></button>
                <button onClick={() => requestProtectSource(key, label)} disabled={alreadyProtected} className={`p-1.5 rounded-lg transition shrink-0 ${alreadyProtected ? 'text-violet-300 cursor-default' : 'text-white/60 hover:text-violet-200 hover:bg-white/8'}`} title={alreadyProtected ? 'Already routed to Protected' : 'Route this profile to Protected'} aria-label={alreadyProtected ? `${label} already protected` : `Protect ${label}`}><Lock className="h-3.5 w-3.5" /></button>
                <button onClick={() => deleteProfile(key)} className="p-1.5 rounded-lg text-white/55 hover:text-rose-300 hover:bg-white/8 transition shrink-0" title="Delete this profile and all its tabs" aria-label={`Delete profile ${label}`}><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            );
          })}

          <div className="mt-auto pt-5 space-y-2">
            <div className="mx-2 flex items-center gap-2 rounded-full bg-white/5 border border-white/10 px-3 py-1.5 text-[11px] text-white/70 w-fit" title={sync.live ? 'Live sync connected' : sync.online ? 'Bridge reachable' : 'Local only'}>
              <span className={`h-2 w-2 rounded-full ${sync.live ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]' : sync.online ? 'bg-amber-300' : 'bg-white/30'}`} />
              {sync.live ? 'Live sync' : sync.online ? 'Bridge connected' : kind === 'tauri' ? 'Desktop vault' : 'Local only'}
            </div>
            <p className="text-[11px] text-white/55 px-2">{kind === 'tauri' ? 'Stored locally on this PC' : kind === 'extension' ? 'Stored in this browser profile' : 'Stored in this browser (localStorage)'}</p>
          </div>
        </aside>

        <main ref={mainRef} className="flex-1 min-w-0 overflow-y-auto scroll-thin p-5 md:p-8" key={`${filter}-${profileKey}-${collectionId}`}>
          {/* Simple search: filters the current view only. No commands, no navigation. */}
          {!protectedLocked && (
            <div className="relative max-w-2xl mb-6">
              <Search className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-white/55" />
              <input
                ref={searchRef}
                id="zennex-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') { if (query) setQuery(''); else (e.currentTarget as HTMLInputElement).blur(); }
                  if (e.key === 'Enter' && visibleTabs.length > 0) { e.preventDefault(); void revisit(visibleTabs[0]); }
                }}
                placeholder={showDuplicates ? 'Search duplicates…' : filter === 'protected' ? 'Search protected tabs…' : 'Search saved tabs…'}
                aria-label="Search saved tabs"
                autoComplete="off" spellCheck={false}
                className="w-full glass rounded-full bg-white/[0.07] border border-white/12 pl-11 pr-24 py-3.5 text-sm placeholder:text-white/55 focus:outline-none focus:border-violet-300/60 focus:ring-2 focus:ring-violet-400/25 transition"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" title="Clear search" className="rounded-full p-1.5 text-white/60 hover:text-white hover:bg-white/10 transition"><X className="h-3.5 w-3.5" /></button>}
                <kbd className="hidden sm:inline-flex items-center rounded-lg bg-white/8 border border-white/10 px-2 py-1 text-[10px] text-white/55">Ctrl K</kbd>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-start gap-4 mb-6">
            <div className="min-w-0">
              <motion.h1 initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="font-display text-3xl md:text-4xl font-bold leading-tight tracking-tight">{heading}</motion.h1>
              <p className="text-white/70 text-sm mt-1 tabular-nums">{subtitle}{searchActive ? ` · showing matches for “${query.trim()}”` : ''}</p>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button onClick={() => setShowAdd(true)} className="inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-xs font-semibold px-3.5 py-2 hover:bg-violet-100 transition"><Plus className="h-4 w-4" /> Add tab</button>
              {!protectedLocked && (visibleTabs.length > 0 || bulkMode) && (
                <button
                  onClick={() => { if (bulkMode) { setSelectedIds(new Set()); setBulkMode(false); } else setBulkMode(true); }}
                  className={`rounded-full h-10 w-10 inline-flex items-center justify-center shrink-0 transition ${bulkMode ? 'bg-violet-400/25 text-violet-100 ring-2 ring-violet-300/60' : 'glass-soft hover:bg-white/10'}`}
                  title={bulkMode ? 'Exit selection' : 'Select tabs'}
                  aria-label={bulkMode ? 'Exit selection mode' : 'Select tabs'}
                  aria-pressed={bulkMode}
                ><ListChecks className="h-4 w-4" /></button>
              )}
              <button onClick={() => void exportJson()} className="glass-soft rounded-full h-10 w-10 inline-flex items-center justify-center shrink-0 hover:bg-white/10 transition" title="Export backup (JSON)" aria-label="Export backup"><Download className="h-4 w-4" /></button>
              <button onClick={() => importRef.current?.click()} className="glass-soft rounded-full h-10 w-10 inline-flex items-center justify-center shrink-0 hover:bg-white/10 transition" title="Import backup" aria-label="Import backup"><Upload className="h-4 w-4" /></button>
              <input ref={importRef} type="file" accept=".json,.zennex,application/json" className="hidden" aria-label="Choose a backup file to import" onChange={(e) => { const f = e.target.files?.[0]; if (f) importJson(f); e.target.value = ''; }} />
              <button onClick={() => setShowSettings(true)} className="glass-soft rounded-full h-10 w-10 inline-flex items-center justify-center shrink-0 hover:bg-white/10 transition" title="Settings" aria-label="Open settings"><Settings2 className="h-4 w-4" /></button>
            </div>
          </div>

          {/* Mobile nav */}
          <div className="md:hidden flex gap-2 overflow-x-auto scroll-thin mb-4 -mx-1 px-1">
            {([['all', 'Home'], ['protected', 'Protected']] as [ViewFilter, string][]).filter(([f]) => !(inProtectedArea && f === 'all')).map(([f, label]) => (
              <button key={f} onClick={() => go(f)} className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-medium border ${filter === f && !profileKey && !collectionId && !showDuplicates ? 'bg-white text-slate-900 border-white' : 'bg-white/8 border-white/12 text-white/75'}`}>{label}</button>
            ))}
            {!protectedLocked && (
              <button aria-pressed={showDuplicates} onClick={() => openDuplicates(filter)} className={`shrink-0 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium border ${showDuplicates ? 'bg-white text-slate-900 border-white' : 'bg-white/8 border-white/12 text-white/75'}`}><Copy className="h-3.5 w-3.5" /> Duplicates{duplicateSets.length ? ` (${duplicateSets.length})` : ''}</button>
            )}
          </div>

          {!protectedLocked && bulkMode && visibleTabs.length > 0 && (
            <div className="glass rounded-2xl px-4 py-3 mb-5 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-white/85 tabular-nums">{selectedIds.size} of {visibleTabs.length} selected</span>
              <button onClick={selectAllVisible} className="rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/15 transition">Select all</button>
              <button onClick={() => { setSelectedIds(new Set()); setBulkMode(false); }} className="rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/15 transition">Done</button>
              <span className="flex-1" />
              <button onClick={() => { void bulkOpen(); }} disabled={!selectedIds.size} className="rounded-full bg-white text-slate-900 font-semibold px-3.5 py-1.5 disabled:opacity-40 inline-flex items-center gap-1.5"><ExternalLink className="h-3.5 w-3.5" /> Open selected</button>
              {filter === 'protected' ? (
                <button onClick={() => bulkSetProtected(false)} disabled={!selectedIds.size} className="rounded-full bg-white/10 px-3.5 py-1.5 disabled:opacity-40 hover:bg-white/15 transition inline-flex items-center gap-1.5"><LockOpen className="h-3.5 w-3.5" /> Unprotect selected</button>
              ) : (
                <button onClick={() => bulkSetProtected(true)} disabled={!selectedIds.size} className="rounded-full bg-white/10 px-3.5 py-1.5 disabled:opacity-40 hover:bg-white/15 transition inline-flex items-center gap-1.5"><Lock className="h-3.5 w-3.5" /> Protect selected</button>
              )}
              <button onClick={bulkDelete} disabled={!selectedIds.size} className="rounded-full bg-rose-400/20 text-rose-100 border border-rose-300/30 px-3.5 py-1.5 disabled:opacity-40 hover:bg-rose-400/30 transition inline-flex items-center gap-1.5"><Trash2 className="h-3.5 w-3.5" /> Delete permanently</button>
            </div>
          )}

          {protectedLocked ? (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-8 max-w-lg mx-auto mt-8">
              <div className="flex items-center gap-3 mb-4"><div className="h-12 w-12 rounded-2xl bg-violet-400/15 border border-violet-300/25 flex items-center justify-center text-violet-200"><Lock className="h-6 w-6" /></div><div><h2 className="font-display text-xl font-semibold">{state.protection.passwordHash ? 'Protected area is locked' : 'Create a Protected area'}</h2><p className="text-white/70 text-sm mt-0.5">Password-gated. Local only.</p></div></div>
              <p className="text-sm text-white/80 leading-relaxed mb-5">{state.protection.passwordHash ? 'Enter your password to open it. There is no password recovery.' : 'Choose a password. Saved tabs inside Protected stay out of the main vault.'}</p>
              <div className="space-y-3">
                <div className="relative">
                  <input type={showPassword ? 'text' : 'password'} value={pwdDraft} onChange={(e) => setPwdDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (state.protection.passwordHash ? unlockPassword() : setupPassword()); }} placeholder={state.protection.passwordHash ? 'Password' : 'New password (4+ characters)'} aria-label="Password" className="w-full rounded-xl bg-white/8 border border-white/12 pl-4 pr-12 py-3 text-sm focus:outline-none focus:border-violet-300/50" />
                  <button type="button" onClick={() => setShowPassword((v) => !v)} aria-pressed={showPassword} aria-label={showPassword ? 'Hide password' : 'Show password'} title={showPassword ? 'Hide password' : 'Show password'} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition">{showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                </div>
                {!state.protection.passwordHash && (
                  <div className="relative">
                    <input type={showPasswordConfirm ? 'text' : 'password'} value={pwdConfirm} onChange={(e) => setPwdConfirm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') setupPassword(); }} placeholder="Confirm password" aria-label="Confirm password" className="w-full rounded-xl bg-white/8 border border-white/12 pl-4 pr-12 py-3 text-sm focus:outline-none focus:border-violet-300/50" />
                    <button type="button" onClick={() => setShowPasswordConfirm((v) => !v)} aria-pressed={showPasswordConfirm} aria-label={showPasswordConfirm ? 'Hide password' : 'Show password'} title={showPasswordConfirm ? 'Hide password' : 'Show password'} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition">{showPasswordConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                  </div>
                )}
                {pwdError && <p className="text-rose-200 text-sm">{pwdError}</p>}
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => (state.protection.passwordHash ? unlockPassword() : setupPassword())} className="rounded-full bg-white text-slate-900 text-sm font-semibold px-5 py-2.5 hover:bg-violet-100 transition">{state.protection.passwordHash ? 'Unlock' : 'Create & unlock'}</button>
                </div>
              </div>
            </motion.div>
          ) : showDuplicates ? (
            visibleDuplicateSets.length === 0 ? (
              <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-10 text-center">
                <div className="h-14 w-14 mx-auto rounded-2xl bg-amber-400/15 border border-amber-300/30 flex items-center justify-center text-amber-200"><Copy className="h-6 w-6" /></div>
                <h2 className="font-display text-xl font-semibold mt-4">{searchActive ? 'No matches' : 'No duplicates'}</h2>
                <p className="text-white/70 text-sm mt-2 max-w-md mx-auto">{searchActive ? `No duplicate in ${filter === 'protected' ? 'Protected' : 'your main vault'} matches “${query.trim()}”.` : `No page is saved more than once in ${filter === 'protected' ? 'Protected' : 'your main vault'}.`}</p>
                {searchActive && <button onClick={() => setQuery('')} className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-sm font-semibold px-4 py-2 hover:bg-violet-100 transition"><X className="h-4 w-4" /> Clear search</button>}
              </motion.div>
            ) : (
              <div className="space-y-4">
                {visibleDuplicateSets.map((set) => (
                  <motion.section key={set.key} layout initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className="glass rounded-3xl overflow-hidden border-amber-300/20">
                    <header className="flex flex-wrap items-center gap-3 px-5 py-4">
                      <span className="inline-flex items-center gap-1.5 text-amber-200"><Copy className="h-4 w-4" /></span>
                      <span className="min-w-0">
                        <span className="block font-display text-base font-semibold leading-tight truncate max-w-md" title={set.tabs[0]?.title}>{set.tabs[0]?.title}</span>
                        <span className="block truncate text-xs text-white/60 max-w-md" title={set.key}>{set.key}</span>
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-400/15 border border-amber-300/30 text-amber-200">{set.tabs.length} copies</span>
                      <span className="ml-auto">
                        <button onClick={() => keepNewestDeleteRest(set)} className="rounded-full bg-rose-400/20 text-rose-100 border border-rose-300/30 text-xs font-semibold px-3.5 py-1.5 hover:bg-rose-400/30 transition" title="Keep the newest copy and permanently delete the rest">Keep newest, delete rest</button>
                      </span>
                    </header>
                    <div className={`px-5 pb-5 grid gap-3 ${layout === 'grid' ? 'sm:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1'}`}>
                      <AnimatePresence mode="popLayout">{set.tabs.map(renderTab)}</AnimatePresence>
                    </div>
                  </motion.section>
                ))}
              </div>
            )
          ) : visibleTabs.length === 0 ? (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-10 text-center">
              <img src={BRAND_ICON} alt="Zennex" className="h-14 w-14 mx-auto rounded-2xl object-cover shadow-lg shadow-blue-500/30" />
              <h2 className="font-display text-xl font-semibold mt-4">{searchActive ? 'No matches' : filter === 'protected' ? 'No protected tabs' : 'No saved tabs yet'}</h2>
              <p className="text-white/70 text-sm mt-2 max-w-md mx-auto">{searchActive ? `Nothing in ${filter === 'protected' ? 'Protected' : 'this view'} matches “${query.trim()}”.` : filter === 'protected' ? 'Tabs you move here stay out of the main vault.' : 'Save tabs from the Zennex extension, or add one manually.'}</p>
              {searchActive ? <button onClick={() => setQuery('')} className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-sm font-semibold px-4 py-2 hover:bg-violet-100 transition"><X className="h-4 w-4" /> Clear search</button> : filter !== 'protected' && <button onClick={() => setShowAdd(true)} className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-white text-slate-900 text-sm font-semibold px-4 py-2 hover:bg-violet-100 transition"><Plus className="h-4 w-4" /> Add a tab</button>}
            </motion.div>
          ) : (
            <div className="space-y-4">
              {visibleGroups.map(renderGroup)}
              {ungroupedVisible.length > 0 && (
                <section className="space-y-3">
                  {visibleGroups.length > 0 && <p className="text-[11px] uppercase tracking-widest text-white/55 px-1">Other saved tabs</p>}
                  <div className={`grid gap-3 ${layout === 'grid' ? 'sm:grid-cols-2 xl:grid-cols-3' : 'grid-cols-1'}`}>
                    <AnimatePresence mode="popLayout">{(expandedUngrouped ? ungroupedVisible : ungroupedVisible.slice(0, 60)).map(renderTab)}</AnimatePresence>
                  </div>
                  {ungroupedVisible.length > 60 && <button onClick={() => setExpandedUngrouped((v) => !v)} className="rounded-full bg-white/8 border border-white/12 px-4 py-2 text-xs hover:bg-white/12 transition">{expandedUngrouped ? 'Show fewer tabs' : `Show all ${ungroupedVisible.length} tabs`}</button>}
                </section>
              )}
            </div>
          )}
        </main>
      </div>

      <AnimatePresence>{toast && <motion.div initial={{ opacity: 0, y: 16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.96 }} className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 glass rounded-full px-5 py-3 text-sm shadow-2xl">{toast}</motion.div>}</AnimatePresence>

      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="Add a tab manually" wide>
        <AddTabForm onCancel={() => setShowAdd(false)} onSave={(tab, groupName) => {
          update((s) => {
            if (groupName) { let g = s.groups.find((x) => x.name.toLowerCase() === groupName.toLowerCase()); if (!g) { g = { id: uid('grp'), name: groupName, kind: 'collection', syncStatus: 'local-only', color: '#a78bfa', createdAt: Date.now(), updatedAt: Date.now() }; s.groups.push(g); } tab.groupId = g.id; }
            s.tabs.unshift(tab); return s;
          });
          setShowAdd(false); setToast('Tab saved to your annex.');
        }} />
      </Modal>

      <Modal open={showSettings} onClose={() => { setShowSettings(false); setBackups(null); }} title="Settings">
        <div className="space-y-5 text-sm">
          <label className="block"><span className="text-white/70">Auto-lock Protected after inactivity</span>
            <select value={String(state.settings.autoLockMinutes ?? 15)} onChange={(e) => update((s) => { s.settings.autoLockMinutes = Number(e.target.value); return s; })} className="mt-1.5 w-full rounded-xl bg-white/8 border border-white/12 px-3 py-2.5 focus:outline-none">
              <option value="0" className="bg-slate-900">Never</option><option value="5" className="bg-slate-900">5 minutes</option><option value="15" className="bg-slate-900">15 minutes</option><option value="30" className="bg-slate-900">30 minutes</option><option value="60" className="bg-slate-900">60 minutes</option>
            </select>
          </label>
          <div className="border-t border-white/10 pt-4 space-y-3">
            <p className="font-medium">Backups</p>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void exportJson()} className="rounded-full bg-white text-slate-900 text-xs font-semibold px-4 py-2 hover:bg-violet-100 transition">Export JSON</button>
              <button onClick={() => void exportEncrypted()} className="rounded-full bg-white/10 border border-white/12 text-xs font-semibold px-4 py-2 hover:bg-white/15 transition">Export encrypted</button>
              <button onClick={() => importRef.current?.click()} className="rounded-full bg-white/10 border border-white/12 text-xs font-semibold px-4 py-2 hover:bg-white/15 transition">Import backup</button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button disabled={backupsBusy} onClick={async () => { setBackupsBusy(true); try { setBackups(await listBridgeBackups()); } finally { setBackupsBusy(false); } }} className="rounded-full bg-white/10 border border-white/12 text-xs font-semibold px-4 py-2 hover:bg-white/15 transition disabled:opacity-40">{backupsBusy ? 'Loading…' : 'Load bridge snapshots'}</button>
              <button disabled={backupsBusy} onClick={async () => { setBackupsBusy(true); try { await createBridgeBackup(); setBackups(await listBridgeBackups()); setToast('Snapshot saved.'); } catch { setToast('Could not save snapshot (is the bridge running?).'); } finally { setBackupsBusy(false); } }} className="rounded-full bg-white/10 border border-white/12 text-xs font-semibold px-4 py-2 hover:bg-white/15 transition disabled:opacity-40">Snapshot now</button>
            </div>
            {backups && (
              <div className="rounded-2xl bg-white/5 border border-white/10 overflow-hidden">
                {backups.length === 0 ? <p className="px-4 py-3 text-white/60 text-xs">No bridge snapshots yet.</p> : backups.slice(0, 8).map((b) => (
                  <div key={b.id} className="flex items-center gap-3 px-4 py-2.5 border-b border-white/8 last:border-b-0 text-xs">
                    <div className="min-w-0 flex-1"><p className="text-white/85 truncate">{new Date(b.at).toLocaleString()}</p><p className="text-white/55">{b.activeTabs} active tabs</p></div>
                    <button onClick={async () => { if (!window.confirm('Restore this snapshot? Current vault will be replaced.')) return; setBackupsBusy(true); try { await restoreBridgeBackup(b.id); await handleBackupRestored(); setShowSettings(false); } catch { setToast('Restore failed.'); } finally { setBackupsBusy(false); } }} className="rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/15 transition shrink-0">Restore</button>
                  </div>
                ))}
              </div>
            )}
            <p className="text-white/55 text-xs leading-relaxed">Bridge snapshots are stored locally by <code className="text-white/75">npm run bridge</code>. JSON/encrypted export files are yours to keep.</p>
          </div>
          <p className="text-white/65 text-xs border-t border-white/10 pt-4 leading-relaxed">Zennex is local-only. Your saved tabs stay on this device. Deleting a tab removes it permanently.</p>
          <button onClick={() => setShowSettings(false)} className="rounded-full bg-white text-slate-900 font-semibold px-4 py-2">Done</button>
        </div>
      </Modal>
    </div>
  );
}

function NavBtn(props: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number; className?: string; draggable?: boolean; onDragStart?: (e: React.DragEvent<HTMLButtonElement>) => void }) {
  return (
    <button draggable={props.draggable} onDragStart={props.onDragStart} onClick={props.onClick}
      className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition text-left ${props.active ? 'bg-white/14 text-white shadow-inner' : 'text-white/75 hover:bg-white/6 hover:text-white'} ${props.className ?? ''}`}>
      <span className={props.active ? 'text-violet-200' : 'text-white/60'}>{props.icon}</span>
      <span className="flex-1 truncate">{props.label}</span>
      {typeof props.count === 'number' && <span className="text-[11px] tabular-nums text-white/60">{props.count}</span>}
    </button>
  );
}

function Modal(props: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <AnimatePresence>
      {props.open && (
        <motion.div className="fixed inset-0 z-50 flex items-center justify-center p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="absolute inset-0 bg-slate-950/55 backdrop-blur-sm" onClick={props.onClose} />
          <motion.div initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.98 }} transition={{ duration: 0.2 }} className={`relative glass rounded-3xl p-6 w-full ${props.wide ? 'max-w-xl' : 'max-w-md'} max-h-[85vh] overflow-y-auto scroll-thin`}>
            <div className="flex items-center justify-between gap-4 mb-5"><h2 className="font-display text-xl font-semibold">{props.title}</h2><button onClick={props.onClose} className="p-2 rounded-full hover:bg-white/10 text-white/70" aria-label="Close"><X className="h-5 w-5" /></button></div>
            {props.children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function AddTabForm(props: { onCancel: () => void; onSave: (tab: TabItem, groupName: string) => void }) {
  const [url, setUrl] = useState(''); const [title, setTitle] = useState(''); const [note, setNote] = useState(''); const [groupName, setGroupName] = useState(''); const [err, setErr] = useState<string | null>(null);
  function submit(e: React.FormEvent) {
    e.preventDefault();
    let parsed: URL; try { parsed = new URL(url.startsWith('http') ? url : `https://${url}`); } catch { setErr('Enter a valid URL.'); return; }
    const cleanUrl = parsed.toString();
    props.onSave({ id: uid('tab'), url: cleanUrl, title: title.trim() || parsed.hostname.replace('www.', ''), domain: parsed.hostname.replace(/^www\./, ''), savedAt: Date.now(), lastOpenedAt: null, groupId: null, profile: { browserId: 'unknown', profileDir: 'Default', profileLabel: 'Manual' }, note: note.trim() || undefined, tags: [], isProtected: false, captureSource: 'manual', deletedAt: null }, groupName.trim());
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm"><span className="text-white/70">URL</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" className="mt-1.5 w-full rounded-xl bg-white/8 border border-white/12 px-3 py-2.5 focus:outline-none focus:border-violet-300/50" /></label>
      <label className="block text-sm"><span className="text-white/70">Title (optional)</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Page title" className="mt-1.5 w-full rounded-xl bg-white/8 border border-white/12 px-3 py-2.5 focus:outline-none focus:border-violet-300/50" /></label>
      <label className="block text-sm"><span className="text-white/70">Why are you saving it? (optional)</span><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="A note to your future self" className="mt-1.5 w-full rounded-xl bg-white/8 border border-white/12 px-3 py-2.5 focus:outline-none focus:border-violet-300/50" /></label>
      <label className="block text-sm"><span className="text-white/70">Group name (optional)</span><input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="e.g. Research" className="mt-1.5 w-full rounded-xl bg-white/8 border border-white/12 px-3 py-2.5 focus:outline-none focus:border-violet-300/50" /></label>
      {err && <p className="text-rose-200 text-sm">{err}</p>}
      <div className="flex gap-2 pt-1"><button type="submit" className="rounded-full bg-white text-slate-900 font-semibold px-4 py-2 hover:bg-violet-100 transition">Save tab</button><button type="button" onClick={props.onCancel} className="rounded-full bg-white/10 px-4 py-2 hover:bg-white/15 transition">Cancel</button></div>
    </form>
  );
}
