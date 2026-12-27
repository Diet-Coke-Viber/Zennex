/// <reference types="chrome" />
import './popup.css';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $<HTMLParagraphElement>('status');
const stashAllBtn = $<HTMLButtonElement>('stashAll');
let stashAllArmedUntil = 0;

function setStatus(text: string) { statusEl.textContent = text; }

async function send(type: string, extra: Record<string, unknown> = {}): Promise<any> {
  return chrome.runtime.sendMessage({ type, ...extra });
}

/** No note/return fields anymore (owner simplification): capture is one click, nothing to fill in. */
function readMeta(): { note?: string; returnDate: number | null } {
  return { note: undefined, returnDate: null };
}

function describeResult(r: any, verb: string): string {
  if (!r?.ok) return `Could not ${verb}: ${r?.error ?? 'unknown error'}`;
  if (r.duplicate) return `Already saved: “${r.duplicate.title}”. Tab left open — use the options above.`;
  const parts: string[] = [];
  if (r.added) parts.push(`saved ${r.added} tab${r.added === 1 ? '' : 's'}`);
  if (r.closed) parts.push(`closed ${r.closed} to free memory`);
  if (r.duplicatesSkipped) parts.push(`skipped ${r.duplicatesSkipped} already saved`);
  if (r.groups) parts.push(`kept ${r.groups} browser group${r.groups === 1 ? '' : 's'} intact`);
  return parts.length ? `${parts.join(' · ')}. Find them in your vault.` : 'Nothing new to save — those tabs are already in your vault.';
}

async function refreshSummary() {
  try {
    const s = await send('GET_SUMMARY');
    if (!s?.ok) return;
    $('openCount').textContent = String(s.openTabs);
    $('groupCount').textContent = String(s.nativeGroups);
    $('vaultCount').textContent = String(s.vaultTabs);
    const bridge = $('bridge');
    bridge.textContent = s.bridge ? 'desktop bridge · on' : 'desktop bridge · phase 2';
    bridge.classList.toggle('on', !!s.bridge);
    bridge.title = s.bridge
      ? 'Local bridge server connected — captures also appear in the localhost app.'
      : 'Bridge server not running (npm run bridge). Extension vault still works; localhost app will sync once it is up — queued captures are kept in the outbox.';
    ($('undo') as HTMLButtonElement).disabled = !s.undoCount;
    if (s.undoCount) $('undo').textContent = `Undo last stash (${s.undoCount})`;
  } catch { /* popup closing */ }
}

async function loadProfile() {
  const r = await send('WHO_AM_I').catch(() => null);
  const p = r?.profile;
  const name: Record<string, string> = { brave: 'Brave', chrome: 'Chrome', edge: 'Edge', opera: 'Opera' };
  $('bindingStatus').textContent = p
    ? `Saving as ${name[p.browserId] ?? p.browserId} · ${p.profileLabel}`
    : 'Profile not detected. Start the bridge (npm run bridge), then reopen this popup.';
}

async function loadGroups() {
  const r = await send('LIST_GROUPS').catch(() => null);
  const list = $('groupList');
  list.innerHTML = '';
  $('groupBox').hidden = !r?.groups?.length;
  for (const g of r?.groups ?? []) {
    const row = document.createElement('div');
    row.className = 'sweepItem';
    const text = document.createElement('span');
    text.textContent = `${g.title} · ${g.count} tab${g.count === 1 ? '' : 's'}`;
    const btn = document.createElement('button');
    btn.className = 'ghost small';
    btn.textContent = 'Send';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const res = await send('SEND_GROUP', { groupId: g.id }).catch((e) => ({ ok: false, error: String(e) }));
      setStatus(res?.ok
        ? `“${g.title}”: ${res.added} saved, ${res.moved ?? 0} moved into the group.`
        : `Could not send the group: ${res?.error ?? 'unknown error'}`);
      btn.disabled = false;
      void refreshSummary();
    });
    row.append(text, btn);
    list.appendChild(row);
  }
}

function busy(btn: HTMLButtonElement, isBusy: boolean) {
  btn.disabled = isBusy;
}

function showDuplicate(r: any, retryType: 'SAVE_CURRENT' | 'STASH_CURRENT') {
  if (!r?.duplicate) { $('dupBar').hidden = true; return; }
  $('dupBar').hidden = false;
  $('dupText').textContent = `“${r.duplicate.title}” is already saved from this profile.`;
  $('dupAnyway').onclick = async () => {
    const res = await send(retryType, { force: true, meta: readMeta() }).catch((e) => ({ ok: false, error: String(e) }));
    $('dupBar').hidden = true;
    setStatus(describeResult(res, 'save the tab'));
    void refreshSummary();
  };
}

async function runStaleSweep() {
  const days = Number($<HTMLSelectElement>('sweepDays').value) || 7;
  const list = $('sweepList');
  list.innerHTML = '';
  setStatus(`Looking for open tabs untouched for ${days}+ days…`);
  const res = await send('SWEEP_CANDIDATES', { days }).catch(() => null);
  if (!res?.ok) { setStatus('Sweep failed — this browser did not provide last-accessed data.'); return; }
  const candidates: any[] = res.candidates;
  if (!candidates.length) {
    setStatus(`No stale open tabs found for ${days}+ days.`);
    return;
  }
  setStatus(`${candidates.length} open tab${candidates.length === 1 ? '' : 's'} untouched for ${days}+ days. Stash or keep each — nothing moves on its own.`);
  for (const c of candidates.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = 'sweepItem';
    const ago = c.lastAccessed ? Math.floor((Date.now() - c.lastAccessed) / 86_400_000) : '?';
    const text = document.createElement('span');
    text.textContent = `${c.title || c.url} · ${c.domain} · ${ago}d ago`;
    text.title = c.url;
    const stashBtn = document.createElement('button');
    stashBtn.className = 'ghost small';
    stashBtn.textContent = 'Stash';
    stashBtn.addEventListener('click', async () => {
      const r = await send('STASH_TAB_IDS', { tabIds: [c.tabId], close: true }).catch(() => null);
      row.remove();
      setStatus(describeResult(r, 'stash the stale tab'));
      void refreshSummary();
    });
    const keepBtn = document.createElement('button');
    keepBtn.className = 'ghost small';
    keepBtn.textContent = 'Keep';
    keepBtn.addEventListener('click', () => { row.remove(); setStatus('Kept — that tab stays exactly where it is.'); });
    row.append(text, stashBtn, keepBtn);
    list.appendChild(row);
  }
  if (candidates.length > 12) {
    const more = document.createElement('p');
    more.className = 'hint';
    more.textContent = `…and ${candidates.length - 12} more. Stash them from the list above or use Stash all.`;
    list.appendChild(more);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void loadProfile();
  void loadGroups();
  void chrome.action.setTitle({ title: 'Zennex' });
  void refreshSummary();

  $('saveCurrent').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    busy(btn, true);
    const r = await send('SAVE_CURRENT', { meta: readMeta() }).catch((err) => ({ ok: false, error: String(err) }));
    showDuplicate(r, 'SAVE_CURRENT');
    setStatus(describeResult(r, 'save the current tab'));
    busy(btn, false);
    void refreshSummary();
  });

  $('stashCurrent').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    busy(btn, true);
    const r = await send('STASH_CURRENT', { meta: readMeta() }).catch((err) => ({ ok: false, error: String(err) }));
    showDuplicate(r, 'STASH_CURRENT');
    setStatus(describeResult(r, 'save & close the current tab'));
    busy(btn, false);
    void refreshSummary();
  });

  $('dupOpen').addEventListener('click', () => {
    $('dupBar').hidden = true;
    void send('OPEN_VAULT').catch(() => undefined);
  });

  stashAllBtn.addEventListener('click', async () => {
    const settings = (await chrome.storage.local.get(['zennex.settings', 'zennex.vault.v1'])) as any;
    const confirmFirst = settings['zennex.settings']?.confirmStashAll ?? settings['zennex.vault.v1']?.settings?.confirmStashAll ?? true;
    const now = Date.now();
    if (confirmFirst && stashAllArmedUntil < now) {
      stashAllArmedUntil = now + 4000;
      stashAllBtn.classList.add('confirm');
      stashAllBtn.textContent = 'Click again to stash & close all';
      setTimeout(() => { stashAllBtn.classList.remove('confirm'); stashAllBtn.textContent = 'Stash all tabs & close them'; stashAllArmedUntil = 0; }, 4000);
      return;
    }
    stashAllArmedUntil = 0;
    stashAllBtn.classList.remove('confirm');
    stashAllBtn.textContent = 'Stash all tabs & close them';
    busy(stashAllBtn, true);
    const r = await send('STASH_ALL', { meta: readMeta() }).catch((err) => ({ ok: false, error: String(err) }));
    setStatus(describeResult(r, 'stash all tabs'));
    busy(stashAllBtn, false);
    void refreshSummary();
  });

  $('importOpen').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    busy(btn, true);
    const r = await send('IMPORT_OPEN', { meta: readMeta() }).catch((err) => ({ ok: false, error: String(err) }));
    setStatus(describeResult(r, 'import open tabs'));
    busy(btn, false);
    void refreshSummary();
  });

  $('importSelected').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    busy(btn, true);
    const r = await send('IMPORT_SELECTED', { meta: readMeta() }).catch((err) => ({ ok: false, error: String(err) }));
    setStatus(r?.added ? describeResult(r, 'import selected tabs') : 'No tabs are selected (highlighted) — Ctrl/Cmd-click tabs first, then import.');
    busy(btn, false);
    void refreshSummary();
  });

  $('sweepBtn').addEventListener('click', () => void runStaleSweep());

  $('openVault').addEventListener('click', () => void send('OPEN_VAULT').catch(() => undefined));
  $('undo').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    busy(btn, true);
    const r = await send('UNDO_LAST').catch(() => ({ ok: false }));
    setStatus(r?.restored ? `Restored ${r.restored} tab${r.restored === 1 ? '' : 's'} and moved them to vault trash.` : 'Nothing to undo.');
    busy(btn, false);
    void refreshSummary();
  });
});
