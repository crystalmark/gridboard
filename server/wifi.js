// Wifi setup for a Pi that arrives with no network: list what is in range and join one, through NetworkManager's
// nmcli. Only the display's own screen may use this (the server checks the caller is this machine).
// Anywhere without nmcli (a development laptop) it reports itself unsupported; ?demo=1 there fakes a few networks.
import { execFile } from 'node:child_process';

const run = (args, timeout = 45_000) => new Promise((resolve) => {
  execFile('nmcli', args, { timeout, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ ok: !err, missing: err?.code === 'ENOENT', out: stdout || '', err: stderr || '' }));
});
// nmcli -t separates fields with ':' and escapes a ':' inside a field as '\:'.
export const splitTerse = (line) => line.split(/(?<!\\):/).map((f) => f.replace(/\\(.)/g, '$1'));

export function parseNetworks(out) {
  const best = new Map();
  for (const line of out.split('\n').filter(Boolean)) {
    const [active, ssid, signal, security] = splitTerse(line);
    if (!ssid) continue; // hidden networks
    const n = { ssid, signal: Number(signal) || 0, secure: !!security && security !== '--', active: active === 'yes' };
    const had = best.get(ssid);
    if (!had || n.active || (!had.active && n.signal > had.signal)) best.set(ssid, n);
  }
  return [...best.values()].sort((a, b) => b.active - a.active || b.signal - a.signal).slice(0, 12);
}

const DEMO = [{ ssid: 'BT-Hub6-X7QM', signal: 82, secure: true, active: false }, { ssid: 'SKY12345', signal: 61, secure: true, active: false }, { ssid: 'Next door guest', signal: 34, secure: false, active: false }];
let demoJoined = null;

export async function wifiStatus({ demo = false, rescan = false } = {}) {
  if (demo) return { supported: true, connected: !!demoJoined, ssid: demoJoined, networks: DEMO.map((n) => ({ ...n, active: n.ssid === demoJoined })) };
  const dev = await run(['-t', '-f', 'TYPE,STATE', 'device'], 8000);
  if (!dev.ok) return { supported: false, connected: true, ssid: null, networks: [] };
  const states = dev.out.split('\n').map(splitTerse);
  const connected = states.some(([type, state]) => (type === 'wifi' || type === 'ethernet') && state === 'connected');
  const list = await run(['-t', '-f', 'ACTIVE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', rescan ? 'yes' : 'auto'], 20_000);
  const networks = parseNetworks(list.out);
  return { supported: states.some(([type]) => type === 'wifi'), connected, ssid: networks.find((n) => n.active)?.ssid || null, networks };
}

export async function wifiJoin({ ssid, password, demo = false }) {
  if (typeof ssid !== 'string' || !ssid || ssid.length > 32) return { ok: false, message: 'Choose a network first.' };
  if (password != null && (typeof password !== 'string' || password.length > 63)) return { ok: false, message: 'That password is too long.' };
  if (password && password.length < 8) return { ok: false, message: 'Wifi passwords are at least 8 characters long.' };
  if (demo) { await new Promise((r) => setTimeout(r, 1500)); if (password === 'wrongpass') return { ok: false, message: 'That password was not accepted. Check it and try again.' }; demoJoined = ssid; return { ok: true }; }
  const r = await run(['device', 'wifi', 'connect', ssid, ...(password ? ['password', password] : [])]);
  if (r.ok) return { ok: true };
  // A failed attempt leaves a saved profile with the wrong password behind: remove it so the next try starts clean.
  await run(['connection', 'delete', 'id', ssid], 8000);
  const why = /secrets were required|property is invalid|802-11-wireless-security/i.test(r.err) ? 'That password was not accepted. Check it and try again.'
    : /no network with ssid/i.test(r.err) ? 'That network has gone out of range. Try again in a moment.'
    : /not authorized/i.test(r.err) ? 'The display is not allowed to change its wifi (setup problem: run pi/install.sh again).'
    : 'Could not join that network. Check the password and try again.';
  return { ok: false, message: why };
}
