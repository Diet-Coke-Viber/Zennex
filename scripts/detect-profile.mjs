// Which browser profile is an extension instance running in?
// Extension APIs do not expose this. The extension writes a one-time random
// "probe" to chrome.storage, then we look for it on disk: whichever profile
// folder holds it is the caller. The display name comes from "Local State".
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

function roots() {
  const local = process.env.LOCALAPPDATA;
  const roaming = process.env.APPDATA;
  const out = [];
  if (local) {
    out.push(['brave', join(local, 'BraveSoftware', 'Brave-Browser', 'User Data')]);
    out.push(['chrome', join(local, 'Google', 'Chrome', 'User Data')]);
    out.push(['edge', join(local, 'Microsoft', 'Edge', 'User Data')]);
  }
  if (roaming) out.push(['opera', join(roaming, 'Opera Software', 'Opera Stable')]);
  return out;
}

const list = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

function holdsProbe(profilePath, extensionId, probe) {
  const dir = join(profilePath, 'Local Extension Settings', extensionId);
  if (!existsSync(dir)) return false;
  return list(dir).some((f) => {
    if (!/\.(log|ldb)$/.test(f.name)) return false;
    try { return readFileSync(join(dir, f.name)).includes(probe); } catch { return false; }
  });
}

function nameOf(root, profileDir) {
  try {
    const state = JSON.parse(readFileSync(join(root, 'Local State'), 'utf8'));
    return state.profile?.info_cache?.[profileDir]?.name || profileDir;
  } catch {
    return profileDir;
  }
}

export function detectProfile(extensionId, probe) {
  if (!/^[a-p]{32}$/.test(extensionId || '') || !/^zxp_[a-z0-9]{12,64}$/.test(probe || '')) return null;
  for (const [browserId, root] of roots()) {
    // '' covers browsers (Opera) that keep the default profile in the root itself.
    const dirs = ['', ...list(root).filter((d) => d.isDirectory()).map((d) => d.name)];
    for (const d of dirs) {
      if (holdsProbe(join(root, d), extensionId, probe)) {
        const profileDir = d || 'Default';
        return { browserId, profileDir, profileLabel: nameOf(root, profileDir) };
      }
    }
  }
  return null;
}
