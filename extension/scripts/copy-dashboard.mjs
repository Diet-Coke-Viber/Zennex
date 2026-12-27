// Copy the built vault app into the extension as its dashboard page
// (chrome-extension://<id>/dashboard/index.html). Uses the app's
// extension storage adapter, so it reads/writes the same
// chrome.storage vault as the popup/background capture code.
import { cpSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../../app/dist');
const dest = resolve(here, '../dist/dashboard');

if (!existsSync(src)) {
  console.error('app/dist not found — run `npm run build:web` first.');
  process.exit(1);
}
cpSync(src, dest, { recursive: true });
console.log(`dashboard copied -> ${dest}`);
