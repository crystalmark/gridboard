// The two rail logins, typed in on the display's own setup screen (or put in the environment by hand). Kept in a
// file only the service user can read, never sent back out: the rest of the server asks "is it set?" or uses it.
import { readFileSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { writeSafe, readKept } from './safe.js';

const NAMES = { RAIL_API_KEY: 200, NR_FEED_USER: 120, NR_FEED_PASS: 120 };
let file = null, saved = {};
export function openSecrets(dir) { file = path.join(dir, 'secrets.json'); saved = readKept(file) || {}; try { if (existsSync(file + '.bak')) chmodSync(file + '.bak', 0o600); } catch { /* as it is */ } }
export const secret = (name) => saved[name] || process.env[name] || '';
export function saveSecrets(patch) {
  for (const [k, v] of Object.entries(patch)) { if (!(k in NAMES) || typeof v !== 'string' || v.length > NAMES[k]) throw new Error('not a setting'); if (v) saved[k] = v.trim(); else delete saved[k]; }
  writeSafe(file, JSON.stringify(saved), 0o600); chmodSync(file, 0o600);
}
export function clearSecrets() { saved = {}; if (file) { rmSync(file, { force: true }); rmSync(file + '.bak', { force: true }); } }
