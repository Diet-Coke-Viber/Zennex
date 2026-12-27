import { describe, expect, it } from 'vitest';
import {
  applyAutomations, canonicalUrl, createEmptyState, decryptJson, decryptProtectedTabWithKey, deriveProtectedKey,
  domainOf, encryptJson, encryptProtectedTabWithKey,
  decryptProtectedTab, encryptProtectedTab, findDuplicateSets, hashPassword, isEncryptedBackup,
  isEncryptedProtectedTab, isSafeWebUrl, isV2ProtectedEnc, legacyHashPassword, matchesProtectionRules,
  mergeCapturedTabs, mergeVaults, newSalt, normalizeState, protectionNeedsVerifierMigration, verifyProtectedPassword,
  type Automation, type TabItem, type VaultState, type Workspace,
} from './index';

const profile = { browserId: 'brave' as const, profileDir: 'Profile 1', profileLabel: 'Business' };
const DAY = 86_400_000;

describe('domainOf', () => {
  it('strips www and falls back on bad URLs', () => {
    expect(domainOf('https://www.linkedin.com/feed/')).toBe('linkedin.com');
    expect(domainOf('not a url')).toBe('unknown');
  });
});

describe('mergeCapturedTabs', () => {
  it('adds tabs, skips same-profile duplicates, keeps other profiles', () => {
    const s = createEmptyState();
    const input = [
      { url: 'https://example.com/a', title: 'A', profile },
      { url: 'https://example.com/a', title: 'A dup', profile },
      { url: 'https://example.com/a', title: 'A other profile', profile: { ...profile, profileDir: 'Profile 2' } },
      { url: 'chrome://settings', title: 'Settings', profile },
    ];
    const r = mergeCapturedTabs(s, input);
    expect(r).toEqual({ added: 2, duplicatesSkipped: 1 });
    expect(s.tabs).toHaveLength(2);
  });
});

describe('audit v2: safe URLs, capture metadata, migration, scale', () => {
  it('rejects non-http(s) urls and carries note/return/resume fields', () => {
    expect(isSafeWebUrl('https://example.com')).toBe(true);
    expect(isSafeWebUrl('ftp://example.com')).toBe(false);
    expect(isSafeWebUrl('javascript:alert(1)')).toBe(false);
    const s = createEmptyState();
    const r = mergeCapturedTabs(s, [
      { url: 'ftp://files.example.com/x', profile },
      { url: 'https://example.com/keep', title: 'Keep', profile, note: ' for thesis ', returnDate: 123, scrollY: 420, selectionText: ' highlighted words ' },
    ]);
    expect(r.added).toBe(1);
    expect(s.tabs[0].note).toBe('for thesis');
    expect(s.tabs[0].returnDate).toBe(123);
    expect(s.tabs[0].scrollY).toBe(420);
    expect(s.tabs[0].selectionText).toBe('highlighted words');
  });

  it('normalizeState migrates an old v1 vault without dropping tabs', () => {
    const old = {
      version: 1,
      tabs: [{ id: 't1', url: 'https://example.com/old', title: 'Old', domain: 'example.com', groupId: null, tags: [], profile, savedAt: 1, lastOpenedAt: null, captureSource: 'manual' },
             { id: 't2', url: 'chrome://settings', title: 'Bad', domain: '', groupId: null, tags: [], profile, savedAt: 1, lastOpenedAt: null, captureSource: 'manual' }],
      groups: [{ id: 'g1', name: 'G', kind: 'collection', syncStatus: 'local-only', createdAt: 1, updatedAt: 1 }],
      settings: { staleDays: 90, showOnPageButton: true, excludePinnedTabs: true, confirmStashAll: true },
      reminders: {},
    };
    const n = normalizeState(old);
    expect(n.tabs).toHaveLength(1); // unsafe URL dropped, valid tab kept
    expect(n.settings.showOnPageButton).toBe(false); // v2: pill removed
    expect(n.settings.sweepDays).toBe(7);
    expect(n.settings.weeklyReviewEnabled).toBe(true);
    expect(n.groups).toHaveLength(1);
  });

  it('handles 5,000 generated tabs (audit §4 scale smoke test)', () => {
    const s = createEmptyState();
    const batch = Array.from({ length: 5000 }, (_, i) => ({
      url: `https://example.com/page-${i}`, title: `Page ${i}`, profile,
    }));
    const start = performance.now();
    const r = mergeCapturedTabs(s, batch);
    expect(r.added).toBe(5000);
    expect(s.tabs).toHaveLength(5000);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('protected area (replaces archived)', () => {
  it('hashPassword is deterministic per salt and differs across salts', async () => {
    const a = await hashPassword('correct horse', 'salt-a');
    expect(a).toBe(await hashPassword('correct horse', 'salt-a'));
    expect(a).not.toBe(await hashPassword('correct horse', 'salt-b'));
    expect(a).not.toBe(await hashPassword('wrong horse', 'salt-a'));
    // Domain separation: the verifier output must differ from the legacy hash.
    expect(a).not.toBe(await legacyHashPassword('correct horse', 'salt-a'));
    expect(newSalt()).not.toBe(newSalt());
  });

  it('legacy SHA-256 verifiers still verify and are flagged for migration', async () => {
    const salt = 'salt-legacy';
    const legacy = await legacyHashPassword('correct horse', salt);
    const protLegacy = { salt, passwordHash: legacy, kdfVersion: undefined };
    expect(protectionNeedsVerifierMigration(protLegacy)).toBe(true);
    expect(await verifyProtectedPassword('correct horse', protLegacy)).toBe(true);
    expect(await verifyProtectedPassword('wrong horse', protLegacy)).toBe(false);
    const upgraded = await hashPassword('correct horse', salt);
    const protV2 = { salt, passwordHash: upgraded, kdfVersion: 2 };
    expect(protectionNeedsVerifierMigration(protV2)).toBe(false);
    expect(await verifyProtectedPassword('correct horse', protV2)).toBe(true);
    expect(await verifyProtectedPassword('wrong horse', protV2)).toBe(false);
  });

  it('v2 shared-key tabs roundtrip and reject a wrong key', async () => {
    const tab: TabItem = {
      id: 'tab-v2', url: 'https://hidden.example/x', title: 'Hidden V2', domain: 'hidden.example',
      groupId: null, tags: ['a'], profile, savedAt: 5, lastOpenedAt: null, captureSource: 'manual',
      isProtected: true, note: 'n2',
    };
    const salt = 'salt-v2';
    const key = await deriveProtectedKey('correct horse', salt);
    const enc = await encryptProtectedTabWithKey(tab, key);
    expect(isV2ProtectedEnc(enc.enc)).toBe(true);
    expect(JSON.stringify(enc)).not.toContain('Hidden V2');
    expect(JSON.stringify(enc)).not.toContain('hidden.example/x');
    const dec = await decryptProtectedTabWithKey(enc, key);
    expect(dec.title).toBe('Hidden V2');
    expect(dec.url).toBe(tab.url);
    expect(dec.note).toBe('n2');
    const wrongKey = await deriveProtectedKey('wrong horse', salt);
    await expect(decryptProtectedTabWithKey(enc, wrongKey)).rejects.toThrow();
    // v1 ciphertexts are not decryptable via the key path (password path only).
    const v1 = await encryptProtectedTab(tab, 'correct horse');
    expect(isV2ProtectedEnc(v1.enc)).toBe(false);
    await expect(decryptProtectedTabWithKey(v1, key)).rejects.toThrow();
  });

  it('profile rules match one profile; browser rules match all its profiles', () => {
    expect(matchesProtectionRules(profile, ['brave:Profile 1'])).toBe(true);
    expect(matchesProtectionRules({ ...profile, profileDir: 'Profile 2' }, ['brave:Profile 1'])).toBe(false);
    expect(matchesProtectionRules({ ...profile, profileDir: 'Profile 2' }, ['brave:*'])).toBe(true);
    expect(matchesProtectionRules(profile, ['chrome:*'])).toBe(false);
    expect(matchesProtectionRules(profile, [])).toBe(false);
  });

  it('captures can land straight in Protected; normalize migrates archived→visible', () => {
    const s = createEmptyState();
    mergeCapturedTabs(s, [{ url: 'https://example.com/secret', title: 'Secret', profile, isProtected: true }]);
    expect(s.tabs[0].isProtected).toBe(true);
    const migrated = normalizeState({
      ...createEmptyState(),
      tabs: [{ ...s.tabs[0], archivedAt: 123 }],
    });
    expect(migrated.tabs[0].archivedAt).toBeNull();
    expect(migrated.tabs[0].isProtected).toBe(true);
    expect(migrated.protection).toEqual({ salt: null, passwordHash: null, rules: [] });
  });

  it('protected tabs at rest are ciphertext-only; only the right password decrypts', async () => {
    const tab: TabItem = {
      id: 'tab-secret', url: 'https://bank.example.com/secret-page?token=abc', title: 'My Secret Page',
      domain: 'bank.example.com', groupId: 'grp-1', tags: ['private'], profile,
      savedAt: 123, lastOpenedAt: null, captureSource: 'manual', isProtected: true,
      note: 'hidden note', selectionText: 'hidden selection', scrollY: 42, returnDate: 999,
    };
    const enc = await encryptProtectedTab(tab, 'correct horse battery');
    expect(isEncryptedProtectedTab(enc)).toBe(true);
    const raw = JSON.stringify(enc);
    expect(raw).not.toContain('bank.example.com/secret-page');
    expect(raw).not.toContain('My Secret Page');
    expect(raw).not.toContain('hidden note');
    expect(raw).not.toContain('hidden selection');
    expect(enc.url).toBe('https://protected.zennex/tab-secret');
    expect(enc.domain).toBe('protected.zennex');
    expect(enc.title).toBe('Protected tab');
    expect(enc.groupId).toBe('grp-1');
    expect(enc.profile).toEqual(profile);
    // Wrong password cannot decrypt (AES-GCM authentication fails).
    await expect(decryptProtectedTab(enc, 'wrong horse')).rejects.toThrow();
    // Right password restores everything and clears the ciphertext.
    const dec = await decryptProtectedTab(enc, 'correct horse battery');
    expect(dec.url).toBe(tab.url);
    expect(dec.title).toBe(tab.title);
    expect(dec.domain).toBe(tab.domain);
    expect(dec.note).toBe('hidden note');
    expect(dec.selectionText).toBe('hidden selection');
    expect(dec.scrollY).toBe(42);
    expect(dec.returnDate).toBe(999);
    expect(dec.tags).toEqual(['private']);
    expect(dec.enc).toBeUndefined();
    // Encrypted tabs survive normalizeState (placeholder URL is safe web URL).
    const roundTripped = normalizeState({ ...createEmptyState(), tabs: [enc] });
    expect(roundTripped.tabs[0].enc).toBe(enc.enc);
    expect(isEncryptedProtectedTab(roundTripped.tabs[0])).toBe(true);
  });
});

describe('mergeVaults (bridge sync between extension and web vaults)', () => {
  it('unions tabs by id with incoming winning per id', () => {
    const base = createEmptyState();
    mergeCapturedTabs(base, [{ url: 'https://example.com/a', title: 'A old', profile }]);
    const incoming = createEmptyState();
    incoming.tabs = [
      { ...base.tabs[0], title: 'A renamed' },
      {
        id: 'new-b', url: 'https://example.com/b', title: 'B new', domain: 'example.com', groupId: null,
        tags: [], profile, savedAt: 5, lastOpenedAt: null, captureSource: 'extension' as const,
      },
    ];
    const merged = mergeVaults(base, incoming);
    expect(merged.tabs.map((t) => t.title).sort()).toEqual(['A renamed', 'B new']);
  });
});

describe('mergeVaults revision guard (anti-resurrection)', () => {
  const tab = (over: Partial<TabItem>): TabItem => ({
    id: 'x1', url: 'https://example.com/x', title: 'X', domain: 'example.com', groupId: null,
    tags: [], profile, savedAt: 1, lastOpenedAt: null, captureSource: 'manual', ...over,
  });
  const stateWith = (t: TabItem): VaultState => ({ ...createEmptyState(), tabs: [t] });

  it('higher-rev deleted beats lower-rev active, and vice versa for restore', () => {
    const merged = mergeVaults(stateWith(tab({ rev: 3 })), stateWith(tab({ rev: 4, deletedAt: 99 })));
    expect(merged.tabs[0].deletedAt).toBe(99);
    const restored = mergeVaults(stateWith(tab({ rev: 4, deletedAt: 99 })), stateWith(tab({ rev: 5, deletedAt: null })));
    expect(restored.tabs[0].deletedAt).toBeNull();
  });

  it('at equal rev, deleted beats active (stale dashboard cannot resurrect)', () => {
    const merged = mergeVaults(stateWith(tab({ rev: 4, deletedAt: 99 })), stateWith(tab({ rev: 4, deletedAt: null, title: 'Stale active copy' })));
    expect(merged.tabs[0].deletedAt).toBe(99);
    expect(merged.tabs[0].title).toBe('X');
  });
});

describe('v0.4 intelligence: duplicates, query language, automations', () => {
  const tab = (over: Partial<TabItem>): TabItem => ({
    id: 'x', url: 'https://example.com/x', title: 'X', domain: 'example.com', groupId: null,
    tags: [], profile, savedAt: Date.now(), lastOpenedAt: null, captureSource: 'manual', ...over,
  });

  it('canonicalUrl strips tracking params, hash, www and trailing slash', () => {
    expect(canonicalUrl('https://www.Example.com/watch/?utm_source=x&v=1&fbclid=abc#t=10'))
      .toBe('https://example.com/watch?v=1');
    expect(canonicalUrl('https://example.com/a?b=2&a=1')).toBe(canonicalUrl('https://www.example.com/a?a=1&b=2&utm_medium=z'));
  });

  it('findDuplicateSets clusters duplicates across profiles and ignores protected/trash', () => {
    const s = createEmptyState();
    mergeCapturedTabs(s, [
      { url: 'https://www.example.com/a?utm_source=mail', title: 'A', profile },
      { url: 'https://example.com/a', title: 'A again', profile: { ...profile, profileDir: 'Profile 2' } },
      { url: 'https://example.com/a', title: 'Protected A', profile, isProtected: true },
      { url: 'https://example.com/only', title: 'Only', profile },
    ]);
    const sets = findDuplicateSets(s.tabs);
    expect(sets).toHaveLength(1);
    expect(sets[0].tabs).toHaveLength(2);
  });

  it('findDuplicateSets scopes main vs protected — areas never mix', () => {
    const s = createEmptyState();
    // Direct push: mergeCapturedTabs dedupes same-profile URLs at capture
    // time, but vaults can still hold duplicates (imports, manual adds).
    s.tabs.push(
      tab({ id: 'm1', url: 'https://example.com/a', title: 'Main A' }),
      tab({ id: 'm2', url: 'https://example.com/a?utm_source=x', title: 'Main A dup', profile: { ...profile, profileDir: 'Profile 2' } }),
      tab({ id: 'p1', url: 'https://example.com/a', title: 'Protected A', isProtected: true }),
      tab({ id: 'p2', url: 'https://www.example.com/a#frag', title: 'Protected A dup', isProtected: true }),
      tab({ id: 'm3', url: 'https://example.com/cross', title: 'Cross main' }),
      tab({ id: 'p3', url: 'https://example.com/cross', title: 'Cross protected', isProtected: true }),
    );
    const main = findDuplicateSets(s.tabs, 'main');
    expect(main).toHaveLength(1);
    expect(main[0].tabs.map((t) => t.title).sort()).toEqual(['Main A', 'Main A dup']);
    const prot = findDuplicateSets(s.tabs, 'protected');
    expect(prot).toHaveLength(1);
    expect(prot[0].tabs.map((t) => t.title).sort()).toEqual(['Protected A', 'Protected A dup']);
    // Same URL once in each area is not a duplicate anywhere.
    expect(findDuplicateSets(s.tabs, 'all')).toHaveLength(2);
  });

  it('automations protect and file matching tabs, leaving others alone', () => {
    const s = createEmptyState();
    s.groups.push({ id: 'g-study', name: 'Study', kind: 'collection', syncStatus: 'local-only', createdAt: 1, updatedAt: 1 });
    const rules: Automation[] = [
      { id: 'a1', name: 'YouTube to Study', enabled: true, matchProfile: 'brave:*', matchDomain: 'youtube.com', protect: false, groupId: 'g-study', createdAt: 1, updatedAt: 1 },
      { id: 'a2', name: 'Bank protected', enabled: true, matchDomain: 'bank.example', protect: true, createdAt: 1, updatedAt: 1 },
      { id: 'a3', name: 'Disabled', enabled: false, matchDomain: 'youtube.com', protect: true, createdAt: 1, updatedAt: 1 },
    ];
    s.automations = rules;
    mergeCapturedTabs(s, [
      { url: 'https://www.youtube.com/watch?v=1', title: 'Video', profile },
      { url: 'https://bank.example/account', title: 'Bank', profile },
      { url: 'https://example.com/other', title: 'Other', profile },
    ]);
    const count = applyAutomations(s, s.tabs.map((t) => t.id));
    expect(count).toBe(2);
    const yt = s.tabs.find((t) => t.domain === 'youtube.com')!;
    expect(yt.groupId).toBe('g-study');
    expect(yt.isProtected).toBe(false);
    const bank = s.tabs.find((t) => t.domain === 'bank.example')!;
    expect(bank.isProtected).toBe(true);
    expect(s.tabs.find((t) => t.domain === 'example.com')!.groupId).toBeNull();
  });

  it('mergeVaults unions workspaces and activity by newest/updatedAt', () => {
    const ws = (name: string, updatedAt: number): Workspace => ({
      id: 'ws1', name, createdAt: 1, updatedAt, profile,
      windows: [{ tabs: [{ url: 'https://example.com/a', title: 'A' }] }], tabCount: 1, source: 'extension',
    });
    const a = { ...createEmptyState(), workspaces: [ws('Old name', 1)], activity: [{ id: 'e1', at: 10, kind: 'captured' as const, title: 'A' }] };
    const b = { ...createEmptyState(), workspaces: [ws('New name', 5)], activity: [{ id: 'e2', at: 20, kind: 'opened' as const, title: 'B' }] };
    const m = mergeVaults(a, b);
    expect(m.workspaces![0].name).toBe('New name');
    expect(m.activity!.map((e) => e.id)).toEqual(['e2', 'e1']);
    expect(normalizeState(m).workspaces).toHaveLength(1);
  });

  it('encrypted backups round-trip and reject the wrong password', async () => {
    const payload = { hello: 'vault', n: [1, 2, 3] };
    const enc = await encryptJson(payload, 'correct horse');
    const envelope = JSON.parse(enc);
    expect(isEncryptedBackup(envelope)).toBe(true);
    expect(enc).not.toContain('vault');
    expect(await decryptJson(enc, 'correct horse')).toEqual(payload);
    await expect(decryptJson(enc, 'wrong horse')).rejects.toBeTruthy();
  });
});

describe('no demo data (owner simplification)', () => {
  it('a fresh vault is completely empty — nothing present by default', () => {
    const s = createEmptyState();
    expect(s.tabs).toHaveLength(0);
    expect(s.groups).toHaveLength(0);
  });

  it('normalizeState drops demo tabs/groups but keeps the user\'s own tabs', () => {
    const demoTab = {
      id: 'd1', url: 'https://www.instagram.com', title: 'Instagram', domain: 'instagram.com',
      groupId: 'g-demo', tags: [], profile, savedAt: 1, lastOpenedAt: null, captureSource: 'demo',
    };
    const ownTab = {
      id: 'o1', url: 'https://example.com/mine', title: 'Mine', domain: 'example.com',
      groupId: 'g-own', tags: [], profile, savedAt: 2, lastOpenedAt: null, captureSource: 'manual',
    };
    const migrated = normalizeState({
      ...createEmptyState(),
      tabs: [demoTab, ownTab],
      groups: [
        { id: 'g-demo', name: 'Instagram', kind: 'browser-group', syncStatus: 'synced', createdAt: 1, updatedAt: 1 },
        { id: 'g-own', name: 'Mine group', kind: 'browser-group', syncStatus: 'synced', createdAt: 1, updatedAt: 1 },
      ],
    });
    expect(migrated.tabs.map((t) => t.id)).toEqual(['o1']);
    expect(migrated.groups.map((g) => g.id)).toEqual(['g-own']);
  });
});
