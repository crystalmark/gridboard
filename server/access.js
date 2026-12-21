// "Allow this computer": how the owner's computer is let in over SSH, to change the display's own code, without a
// password ever being shown, typed or sent. Claude on that computer sends its PUBLIC key (not a secret) through the
// extension; the display asks on its own screen; a tap on Allow adds the key to the login user's authorized_keys.
// Only a finger on the display can allow or remove a computer. Password login is never needed and stays off.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import path from 'node:path';
import { writeSafe } from './safe.js';

const TYPES = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)$/;
const WAIT_MS = 5 * 60_000, MOST = 8;

// One line of an OpenSSH public key → { type, blob, fingerprint }, or { error }.
export function parseKey(line) {
  if (typeof line !== 'string') return { error: 'No key was given.' };
  if (/PRIVATE KEY/.test(line)) return { error: 'That is a PRIVATE key. Never send it anywhere. Send the public one: the single line in the file ending .pub.' };
  const m = line.trim().match(/^(\S+) ([A-Za-z0-9+/]+={0,2})(?: [^\r\n]*)?$/);
  if (!m || !TYPES.test(m[1]) || line.length > 4000) return { error: 'That is not a public SSH key. It should be one line such as "ssh-ed25519 AAAA… name".' };
  const raw = Buffer.from(m[2], 'base64');
  const n = raw.length >= 4 ? raw.readUInt32BE(0) : 0;
  if (raw.toString('base64') !== m[2] || raw.subarray(4, 4 + n).toString() !== m[1]) return { error: 'That key is damaged: copy the whole line from the .pub file.' };
  return { type: m[1], blob: m[2], fingerprint: 'SHA256:' + createHash('sha256').update(raw).digest('base64').replace(/=+$/, '') };
}
const tidy = (name) => String(name || '').replace(/[^A-Za-z0-9 '._-]/g, '').trim().slice(0, 40) || 'A computer';

// file: the authorized_keys to keep. login: { user, address } told to Claude once a computer is allowed.
export function openAccess(file, login) {
  let pending = null, last = null;
  const lines = () => { try { return readFileSync(file, 'utf8').split('\n'); } catch { return []; } };
  // A line may begin with options; the key is the first word that is a key type and the word after it.
  const read = (line) => {
    const w = line.trim().split(/\s+/), i = w.findIndex((x) => TYPES.test(x));
    if (line.trim().startsWith('#') || i < 0 || !w[i + 1]) return null;
    const k = parseKey(`${w[i]} ${w[i + 1]}`);
    return k.error ? null : { ...k, name: tidy(w.slice(i + 2).join(' ').replace(/^gridboard:/, '')) };
  };
  const list = () => lines().map(read).filter(Boolean).map(({ name, type, fingerprint }) => ({ name, type, fingerprint }));
  const save = (text) => { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeSafe(file, text, 0o600); try { chmodSync(file, 0o600); } catch { /* as it is */ } };
  const waiting = () => { if (pending && Date.now() > pending.expires) { last = { name: pending.name, fingerprint: pending.fingerprint, result: 'not answered' }; pending = null; } return pending; };

  return {
    list,
    // What the display's screen should be asking, if anything.
    ask() { const p = waiting(); return p ? { id: p.id, name: p.name, fingerprint: p.fingerprint } : null; },
    request({ name, key }) {
      const k = parseKey(key); if (k.error) return k;
      if (list().some((x) => x.fingerprint === k.fingerprint)) return { already: true, ...login };
      if (list().length >= MOST) return { error: `${MOST} computers are already allowed. One must be removed on the display first (tap the clock).` };
      const p = waiting();
      if (p && p.fingerprint !== k.fingerprint) return { error: `The display is already asking about "${p.name}". Wait for that to be answered.` };
      if (!p) pending = { id: randomBytes(6).toString('hex'), name: tidy(name), ...k, expires: Date.now() + WAIT_MS };
      return { asked: true, name: pending.name, fingerprint: k.fingerprint, minutes: WAIT_MS / 60_000 };
    },
    // From the display's own screen only.
    answer(id, allow) {
      const p = waiting(); if (!p || p.id !== id) return { ok: false, message: 'No longer asking' };
      pending = null; last = { name: p.name, fingerprint: p.fingerprint, result: allow ? 'allowed' : 'declined' };
      if (!allow) return { ok: true };
      try { const kept = lines().filter((l) => l.trim()); save([...kept, `${p.type} ${p.blob} gridboard:${p.name}`].join('\n') + '\n'); } catch (e) { last.result = 'failed'; return { ok: false, message: `Not saved: ${e.code || e.message}` }; }
      return { ok: true };
    },
    remove(fingerprint) {
      if (!existsSync(file)) return { ok: false, message: 'Not found' };
      const kept = lines().filter((l) => l.trim() && read(l)?.fingerprint !== fingerprint);
      try { save(kept.length ? kept.join('\n') + '\n' : ''); } catch (e) { return { ok: false, message: `Not saved: ${e.code || e.message}` }; }
      return { ok: true };
    },
    status() { const p = waiting(); return { waiting: p ? { name: p.name, fingerprint: p.fingerprint } : null, lastAnswer: last, allowed: list(), login }; },
  };
}
