// Zennex local bridge server (audit phase-2, localhost variant + v0.4 sync).
//
// Why: the extension vault (chrome.storage.local) and the web app
// (localhost:5173 localStorage) are separate stores — captures in
// Brave never appeared in the localhost app. This tiny loopback-only
// server is the shared vault both sides sync through:
//
//   extension background --POST /capture--> bridge --SSE /events--> web/extension dashboards
//   web/extension dashboards --POST /vault (union merge)--> bridge
//
// Bind: 127.0.0.1 only. POSTs require the x-zennex-bridge header and
// a localhost/extension Origin. State persists to .bridge-vault.json
// next to this script. Run: npm run bridge
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { detectProfile } from './detect-profile.mjs';

const PORT = Number(process.env.ZENNEX_BRIDGE_PORT || 17321);
// ZENNEX_BRIDGE_FILE lets tests / power users point the bridge at another vault file.
const FILE = process.env.ZENNEX_BRIDGE_FILE || join(dirname(fileURLToPath(import.meta.url)), '.bridge-vault.json');
const BACKUP_DIR = join(dirname(FILE), '.backups');
const BACKUP_KEEP = 25;
const BACKUP_EVERY_MS = 15_000;
const TOKEN_HEADER = 'x-zennex-bridge';

const emptyState = () => ({
  version: 1,
  tabs: [],
  groups: [],
  workspaces: [],
  automations: [],
  activity: [],
  settings: {
    staleDays: 90, showOnPageButton: false, excludePinnedTabs: true,
    confirmStashAll: true, sweepDays: 7, weeklyReviewEnabled: true,
    weeklyReviewDismissedUntil: null, autoLockMinutes: 15,
  },
  reminders: {},
  protection: { salt: null, passwordHash: null, rules: [] },
});

// `epoch` increments on a point-in-time backup restore. Clients treat a new
// epoch as authoritative: they replace their local copy with the snapshot
// instead of merging, so edits made after the snapshot cannot leak back in.
let store = { seq: 0, epoch: 0, state: emptyState(), tombstones: [], groupTombstones: [], updatedAt: 0 };
try {
  if (existsSync(FILE)) {
    const parsed = JSON.parse(readFileSync(FILE, 'utf8'));
    if (parsed?.state?.tabs) {
      store = { ...store, ...parsed };
      // Migrate older bridge files: make sure v0.4 collections exist.
      store.state = { ...emptyState(), ...store.state };
      store.tombstones ||= [];
      store.groupTombstones ||= [];
      if (typeof store.epoch !== 'number') store.epoch = 0;
      console.log(`[bridge] restored vault seq=${store.seq} epoch=${store.epoch} tabs=${store.state.tabs.length}`);
    }
  }
} catch (e) {
  console.error('[bridge] stored vault unreadable, starting empty:', e.message);
}

// ---- rolling local backups (v0.4) -----------------------------------------
let lastBackupAt = 0;
function writeBackup(force = false) {
  if (!force && Date.now() - lastBackupAt < BACKUP_EVERY_MS) return;
  try {
    if (!existsSync(BACKUP_DIR)) mkdirSync(BACKUP_DIR, { recursive: true });
    const id = `vault-${String(store.seq).padStart(6, '0')}-${Date.now()}`;
    writeFileSync(join(BACKUP_DIR, `${id}.json`), JSON.stringify({ ...store, backupAt: Date.now() }));
    lastBackupAt = Date.now();
    const files = readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort();
    while (files.length > BACKUP_KEEP) {
      const old = files.shift();
      try { unlinkSync(join(BACKUP_DIR, old)); } catch { /* already gone */ }
    }
  } catch (e) {
    console.error('[bridge] backup failed:', e.message);
  }
}

function listBackups() {
  if (!existsSync(BACKUP_DIR)) return [];
  return readdirSync(BACKUP_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, BACKUP_KEEP)
    .map((f) => {
      try {
        const b = JSON.parse(readFileSync(join(BACKUP_DIR, f), 'utf8'));
        const st = b.state || {};
        const tabs = Array.isArray(st.tabs) ? st.tabs : [];
        return {
          id: f.replace(/\.json$/, ''),
          at: b.backupAt || b.updatedAt || 0,
          seq: b.seq ?? 0,
          tabs: tabs.length,
          activeTabs: tabs.filter((t) => !t.deletedAt).length,
          groups: Array.isArray(st.groups) ? st.groups.length : 0,
          workspaces: Array.isArray(st.workspaces) ? st.workspaces.length : 0,
          protectedTabs: tabs.filter((t) => t.isProtected).length,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function restoreBackup(id) {
  if (!/^[a-zA-Z0-9_-]+$/.test(String(id || ''))) return false;
  const p = join(BACKUP_DIR, `${id}.json`);
  if (!existsSync(p)) return false;
  try {
    const b = JSON.parse(readFileSync(p, 'utf8'));
    if (!b?.state || !Array.isArray(b.state.tabs)) return false;
    store.seq += 1;
    store.epoch = (store.epoch ?? 0) + 1;
    store.updatedAt = Date.now();
    const preTabs = store.state.tabs || [];
    store.state = { ...emptyState(), ...b.state };
    store.state.workspaces ||= [];
    store.state.automations ||= [];
    store.state.activity ||= [];
    // Restore the snapshot's own tombstones so tabs trashed/deleted after
    // the snapshot can come back (point-in-time recovery).
    store.tombstones = Array.isArray(b.tombstones) ? b.tombstones : [];
    store.groupTombstones = Array.isArray(b.groupTombstones) ? b.groupTombstones : [];
    // Tabs that only existed after the snapshot must not leak back in when
    // another client (extension / other tab) syncs its pre-restore copy.
    const restoredIds = new Set(store.state.tabs.map((t) => t.id));
    const resurrected = [];
    for (const t of preTabs) {
      if (!restoredIds.has(t.id) && !store.tombstones.includes(t.id)) resurrected.push(t.id);
    }
    if (resurrected.length) store.tombstones = [...store.tombstones, ...resurrected];
    // Restored items get a fresh rev/timestamp so a copy edited after the
    // snapshot (and still sitting on an offline client) cannot outrank the
    // restored version when that client next syncs. Clients that saw the
    // restore compute their fingerprint as unchanged and do not re-bump.
    let maxRev = 0;
    let maxStamp = Date.now();
    const note = (x) => {
      if (typeof x?.rev === 'number') maxRev = Math.max(maxRev, x.rev);
      if (typeof x?.updatedAt === 'number') maxStamp = Math.max(maxStamp, x.updatedAt);
    };
    for (const t of preTabs) note(t);
    for (const t of store.state.tabs) note(t);
    for (const g of [...(b.state.groups || [])]) note(g);
    for (const w of [...(b.state.workspaces || [])]) note(w);
    for (const a of [...(b.state.automations || [])]) note(a);
    let i = 1;
    for (const t of store.state.tabs) { t.rev = maxRev + i; i++; }
    let j = 1;
    for (const coll of [store.state.groups, store.state.workspaces, store.state.automations]) {
      if (!Array.isArray(coll)) continue;
      for (const item of coll) { item.updatedAt = maxStamp + j; j++; }
    }
    // Keep the restored snapshot's activity but note the restore itself.
    store.state.activity = [{
      id: `evt_${Date.now().toString(36)}_restore`, at: Date.now(), kind: 'backup-restored',
      title: 'Bridge backup restored', detail: `Snapshot seq ${b.seq ?? 0} · ${restoredIds.size} tabs`,
    }, ...(store.state.activity || [])].slice(0, 400);
    persist();
    broadcast();
    return true;
  } catch (e) {
    console.error('[bridge] restore failed:', e.message);
    return false;
  }
}

function persist() {
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(store));
  renameSync(tmp, FILE);
  writeBackup();
  // Once protected tabs exist only as ciphertext, older rolling snapshots
  // that still hold plaintext protected tabs are a leak-by-file: delete
  // them. (Current snapshots are ciphertext-only and are kept.)
  if ((store.state.tabs || []).some((t) => t.enc)) scrubPlaintextBackups();
}

// Delete bridge backup snapshots containing plaintext protected tabs.
function scrubPlaintextBackups() {
  try {
    if (!existsSync(BACKUP_DIR)) return;
    for (const f of readdirSync(BACKUP_DIR).filter((x) => x.endsWith('.json'))) {
      try {
        const b = JSON.parse(readFileSync(join(BACKUP_DIR, f), 'utf8'));
        const tabs = b?.state?.tabs || [];
        if (tabs.some((t) => t.isProtected && !t.enc && !t.deletedAt)) unlinkSync(join(BACKUP_DIR, f));
      } catch { /* unreadable snapshot: leave it */ }
    }
  } catch { /* best effort */ }
}

// ---- SSE: push changes to every open dashboard (v0.4 Sync 2.0) ------------
const sseClients = new Set();
function broadcast() {
  const msg = `data: ${JSON.stringify({ seq: store.seq, updatedAt: store.updatedAt })}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch { sseClients.delete(res); }
  }
}

// Rev-aware winner: higher rev wins; tie -> deleted beats active;
// otherwise incoming wins. Prevents stale clients resurrecting deletions.
function pickTab(cur, next) {
  if (!cur) return next;
  const cr = cur.rev ?? 0;
  const nr = next.rev ?? 0;
  if (nr > cr) return next;
  if (nr === cr) {
    if (cur.deletedAt && !next.deletedAt) return cur;
    return next;
  }
  return cur;
}

// Newest edit wins, so a stale client cannot undo a group rename.
const pickUpdated = (cur, next) => (!cur || (next.updatedAt ?? 0) >= (cur.updatedAt ?? 0) ? next : cur);

function mergeActivity(base, incoming) {
  const map = new Map((base || []).map((e) => [e.id, e]));
  for (const e of incoming || []) if (e?.id) map.set(e.id, e);
  return [...map.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 400);
}

function mergeVault(base, incoming, deletedIds = []) {
  const tomb = new Set([...(store.tombstones || []), ...deletedIds]);
  const tabs = new Map((base.tabs || []).map((t) => [t.id, t]));
  for (const t of incoming.tabs || []) if (!tomb.has(t.id)) tabs.set(t.id, pickTab(tabs.get(t.id), t));
  for (const id of tomb) tabs.delete(id);
  const groups = new Map((base.groups || []).map((g) => [g.id, g]));
  for (const g of incoming.groups || []) groups.set(g.id, pickUpdated(groups.get(g.id), g));
  for (const id of store.groupTombstones || []) groups.delete(id);
  const workspaces = new Map((base.workspaces || []).map((w) => [w.id, w]));
  for (const w of incoming.workspaces || []) if (w?.id) workspaces.set(w.id, pickUpdated(workspaces.get(w.id), w));
  const automations = new Map((base.automations || []).map((a) => [a.id, a]));
  for (const a of incoming.automations || []) if (a?.id) automations.set(a.id, pickUpdated(automations.get(a.id), a));
  return {
    version: 1,
    tabs: [...tabs.values()],
    groups: [...groups.values()],
    workspaces: [...workspaces.values()],
    automations: [...automations.values()],
    activity: mergeActivity(base.activity, incoming.activity),
    settings: incoming.settings || base.settings,
    reminders: incoming.reminders || base.reminders || {},
    protection: incoming.protection || base.protection,
  };
}

function originOk(req) {
  // Host check: stops a website that re-points its own domain at 127.0.0.1.
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return false;
  const origin = req.headers.origin;
  // Chromium omits Origin on an extension's GET requests (it sends it on POST).
  // Requiring it here blocked every read by the extension, so deletions made
  // in the web app never reached the extension vault.
  if (!origin) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    return req.method === 'GET' && (req.headers[TOKEN_HEADER] === '1' || url.searchParams.get('token') === '1');
  }
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
    || origin.includes('tauri.localhost')
    || origin.startsWith('tauri://')
    || origin.startsWith('chrome-extension://')
    || origin.startsWith('moz-extension://');
}

function sendJson(res, code, obj) {
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-zennex-bridge',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 20_000_000) req.destroy(new Error('too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// ---- v0.4.2: open a saved tab in its ORIGINAL browser profile ----
// The web dashboard (and the extension dashboard) cannot launch another
// browser profile from inside the page, so the local bridge does it with the
// same argv contract as the desktop app's launch_in_profile:
//   Chromium: <exe> --profile-directory="<dir>" [--new-window] <urls>
//   Firefox:  <exe> -P "<profile>" [-new-window] <urls>
// No shell is involved; only http(s) URLs are accepted.
function browserExecutableCandidates(browserId) {
  const pf = process.env.ProgramFiles || process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const list = (arr) => arr.filter(Boolean);
  switch (browserId) {
    case 'brave': return list([
      join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      local && join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ]);
    case 'chrome': return list([
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local && join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]);
    case 'edge': return list([
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ]);
    case 'firefox': return list([
      join(pf, 'Mozilla Firefox', 'firefox.exe'),
      join(pf86, 'Mozilla Firefox', 'firefox.exe'),
    ]);
    case 'opera': return list([
      local && join(local, 'Programs', 'Opera', 'opera.exe'),
      join(pf, 'Opera', 'opera.exe'),
    ]);
    default: return [];
  }
}

function resolveBrowserExecutable(browserId, executablePath) {
  if (typeof executablePath === 'string' && executablePath.trim() && /\.exe$/i.test(executablePath.trim()) && existsSync(executablePath.trim())) {
    return executablePath.trim();
  }
  return browserExecutableCandidates(browserId).find((p) => existsSync(p)) || null;
}

function openInOriginalProfile(body) {
  const browserId = typeof body?.browserId === 'string' ? body.browserId : 'unknown';
  const profileDir = typeof body?.profileDir === 'string' && body.profileDir.trim() ? body.profileDir.trim() : '';
  const newWindow = !!body?.newWindow;
  const urls = Array.isArray(body?.urls) ? body.urls.filter((u) => typeof u === 'string') : [];
  if (!urls.length) return { code: 400, error: 'no urls' };
  if (urls.length > 200) return { code: 400, error: 'too many urls' };
  for (const u of urls) {
    const lower = u.toLowerCase();
    if (!(lower.startsWith('http://') || lower.startsWith('https://'))) return { code: 400, error: 'only http(s) urls can be opened' };
  }
  if (!profileDir && browserId !== 'unknown') return { code: 400, error: 'profileDir is required' };
  const exe = resolveBrowserExecutable(browserId, body?.executablePath);
  if (!exe) return { code: 404, error: `${browserId} is not installed on this PC (no executable found)` };
  const args = [];
  if (browserId === 'firefox') {
    if (profileDir) args.push('-P', profileDir);
    if (newWindow) args.push('-new-window');
  } else {
    if (profileDir) args.push(`--profile-directory=${profileDir}`);
    if (newWindow) args.push('--new-window');
  }
  args.push(...urls);
  try {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { code: 200, ok: true, browserId, profileDir, count: urls.length, exe };
  } catch (e) {
    return { code: 500, error: `could not launch ${exe}: ${e?.message || e}` };
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  try {
    if (req.method === 'OPTIONS') return sendJson(res, 204, {});
    if (!originOk(req) && url.pathname !== '/health') return sendJson(res, 403, { error: 'origin not allowed' });

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, service: 'zennex-bridge', seq: store.seq, tabs: store.state.tabs.length });
    }
    if (req.headers[TOKEN_HEADER] !== '1' && req.method === 'POST') {
      return sendJson(res, 403, { error: 'missing x-zennex-bridge header' });
    }

    // Server-Sent Events: push every vault change to open dashboards.
    if (req.method === 'GET' && url.pathname === '/events') {
      if (req.headers[TOKEN_HEADER] !== '1' && url.searchParams.get('token') !== '1') {
        return sendJson(res, 403, { error: 'missing token' });
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'access-control-allow-origin': '*',
      });
      res.write(`data: ${JSON.stringify({ seq: store.seq, updatedAt: store.updatedAt })}\n\n`);
      sseClients.add(res);
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20_000);
      req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/vault') {
      if (req.headers[TOKEN_HEADER] !== '1') return sendJson(res, 403, { error: 'missing x-zennex-bridge header' });
      return sendJson(res, 200, {
        seq: store.seq, epoch: store.epoch ?? 0, updatedAt: store.updatedAt, state: store.state,
        tombstones: store.tombstones || [], groupTombstones: store.groupTombstones || [],
      });
    }
    if (req.method === 'POST' && url.pathname === '/vault') {
      const body = await readBody(req);
      if (!body.state || body.state.version !== 1) return sendJson(res, 400, { error: 'expected {state} v1' });
      const deletedIds = Array.isArray(body.deletedTabIds) ? body.deletedTabIds : [];
      store.tombstones = [...new Set([...(store.tombstones || []), ...deletedIds])];
      const deletedGroups = Array.isArray(body.deletedGroupIds) ? body.deletedGroupIds : [];
      store.groupTombstones = [...new Set([...(store.groupTombstones || []), ...deletedGroups])];
      store.state = mergeVault(store.state, body.state, deletedIds);
      store.seq++; store.updatedAt = Date.now(); persist();
      broadcast();
      return sendJson(res, 200, { ok: true, seq: store.seq, epoch: store.epoch ?? 0, state: store.state });
    }

    // ---- backups (v0.4) ----
    if (req.method === 'GET' && url.pathname === '/backups') {
      if (req.headers[TOKEN_HEADER] !== '1') return sendJson(res, 403, { error: 'missing x-zennex-bridge header' });
      return sendJson(res, 200, { backups: listBackups() });
    }
    if (req.method === 'POST' && url.pathname === '/backups') {
      const body = await readBody(req);
      if (body.action === 'create') {
        writeBackup(true);
        return sendJson(res, 200, { ok: true, backups: listBackups() });
      }
      if (typeof body.restore === 'string') {
        const ok = restoreBackup(body.restore);
        if (!ok) return sendJson(res, 404, { ok: false, error: 'backup not found' });
        return sendJson(res, 200, { ok: true, seq: store.seq, epoch: store.epoch ?? 0, state: store.state, backups: listBackups() });
      }
      return sendJson(res, 400, { error: 'expected {action:"create"} or {restore:"<id>"}' });
    }

    if (req.method === 'POST' && url.pathname === '/open') {
      const body = await readBody(req);
      const out = openInOriginalProfile(body);
      if (out.ok) return sendJson(res, 200, { ok: true, browserId: out.browserId, profileDir: out.profileDir, count: out.count });
      return sendJson(res, out.code || 500, { ok: false, error: out.error || 'could not open' });
    }

    if (req.method === 'POST' && url.pathname === '/whoami') {
      const body = await readBody(req);
      const profile = detectProfile(body.extensionId, body.probe);
      return sendJson(res, profile ? 200 : 404, profile ? { ok: true, profile } : { error: 'profile not found' });
    }
    if (req.method === 'POST' && url.pathname === '/capture') {
      const body = await readBody(req);
      const tabs = new Map(store.state.tabs.map((t) => [t.id, t]));
      const tomb = new Set(store.tombstones || []);
      for (const t of body.tabs || []) if (t?.id && !tomb.has(t.id)) tabs.set(t.id, pickTab(tabs.get(t.id), t));
      for (const id of body.trashTabIds || []) {
        const t = tabs.get(id);
        if (t) tabs.set(id, { ...t, deletedAt: Date.now(), rev: (t.rev ?? 0) + 1 });
      }
      const groups = new Map(store.state.groups.map((g) => [g.id, g]));
      for (const g of body.groups || []) if (g?.id) groups.set(g.id, pickUpdated(groups.get(g.id), g));
      for (const id of store.groupTombstones || []) groups.delete(id);
      const workspaces = new Map((store.state.workspaces || []).map((w) => [w.id, w]));
      for (const w of body.workspaces || []) if (w?.id) workspaces.set(w.id, pickUpdated(workspaces.get(w.id), w));
      store.state = {
        ...store.state,
        tabs: [...tabs.values()],
        groups: [...groups.values()],
        workspaces: [...workspaces.values()],
        activity: mergeActivity(store.state.activity, body.activity),
      };
      store.seq++; store.updatedAt = Date.now(); persist();
      broadcast();
      return sendJson(res, 200, { ok: true, seq: store.seq, epoch: store.epoch ?? 0, tabs: store.state.tabs.length });
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (e) {
    return sendJson(res, 500, { error: String(e?.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  if ((store.state.tabs || []).some((t) => t.enc)) scrubPlaintextBackups();
  console.log(`[bridge] Zennex bridge listening on http://127.0.0.1:${PORT}`);
});
