// The national picture for the trains view: where every train is, how late, how many are moving and cancelled.
// LIVE: Network Rail's open TRUST train-movements feed (STOMP), which needs a free Network Rail open-data account in
// NR_FEED_USER / NR_FEED_PASS. Each train is placed at the last station it was reported at.
// WITHOUT an account: simulated trains, marked `sample: true`, so the screen can be seen and worked on.
// NOTE: the live half was written without an account to test against. Expect to adjust it on first contact.
import net from 'node:net';
import { readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secret } from './secrets.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// [tiploc, name, lat, lon] for every station, from NaPTAN (Open Government Licence).
export const GEO = JSON.parse(readFileSync(path.join(HERE, 'data', 'stations-geo.json'), 'utf8'));
const byTiploc = new Map(GEO.map((g) => [g[0], g]));
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const stationNamed = (name) => { const n = norm(name || ''); const g = GEO.find((x) => norm(x[1]) === n); return g ? { name: g[1], lat: g[2], lon: g[3], crs: g[4] || null } : null; };
export const placeOf = (name) => { const n = norm(name || ''); const g = GEO.find((x) => norm(x[1]) === n); return g ? { name: g[1], lat: g[2], lon: g[3] } : null; };
const km = (a, b, c, d) => Math.hypot((a - c) * 111, (b - d) * 111 * Math.cos((a * Math.PI) / 180));
const HUBS = ['Leeds', 'York', 'Manchester Piccadilly', 'Sheffield', 'Newcastle', 'Carlisle', 'Preston', 'Liverpool Lime Street', 'Birmingham New Street', 'London Euston', 'London Kings Cross', 'London Waterloo', 'London Paddington', 'Bristol Temple Meads', 'Cardiff Central', 'Edinburgh', 'Glasgow Central', 'Doncaster', 'Crewe', 'Reading', 'Nottingham', 'Milton Keynes Central', 'Peterborough', 'Skipton', 'Bradford Forster Square', 'Lancaster', 'Hull', 'Darlington', 'Exeter St Davids', 'Brighton', 'Norwich', 'Inverness', 'Aberdeen'].map(placeOf).filter(Boolean);
// The big stations nearest a place, nearest first: where a sample departure board sends its trains.
export const nearHubs = (name, n = 4) => { const p = placeOf(name); return p ? HUBS.filter((h) => h.name !== p.name).map((h) => [km(p.lat, p.lon, h.lat, h.lon), h.name]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]) : []; };
const nearestHub = (lat, lon) => HUBS.reduce((best, h) => { const d = km(lat, lon, h.lat, h.lon); return d < best.d ? { d, h } : best; }, { d: 1e9, h: null });

// status codes sent to the screen: 0 on time, 1 5+ min late, 2 15+ min late, 3 freight, 4 cancelled, 5 special (charter)
const code = (t) => (t.cancelled ? 4 : t.special ? 5 : t.freight ? 3 : t.late >= 15 ? 2 : t.late >= 5 ? 1 : 0);
const SLOT = 10 * 60e3;
const dayStart = (now = Date.now()) => { const d = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'Europe/London' })); return now - (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) * 1000; };

// Turns a set of trains into what the screen draws. Shared by the live and simulated sources.
export function summarise(trains, { cancelledToday, seenToday, series, hourAgo, sample, now = Date.now() }) {
  const moving = trains.filter((t) => !t.cancelled);
  const pax = moving.filter((t) => !t.freight);
  const onTime = pax.filter((t) => t.late < 5).length, late15 = pax.filter((t) => t.late >= 15);
  // Disruption: the hub with the most badly late trains near it, when that is more than a handful.
  const clusters = new Map();
  for (const t of late15) { const { h, d } = nearestHub(t.lat, t.lon); if (h && d < 40) clusters.set(h.name, [...(clusters.get(h.name) || []), t]); }
  const worst = [...clusters].sort((a, b) => b[1].length - a[1].length)[0];
  const disruption = worst && worst[1].length >= 4
    ? { level: worst[1].length >= 8 ? 'Severe disruption' : 'Disruption', where: worst[0], count: worst[1].length, maxLate: Math.max(...worst[1].map((t) => t.late)),
      text: `${worst[1].length} trains around ${worst[0]} are running 15 minutes or more late, the worst by ${Math.max(...worst[1].map((t) => t.late))} minutes` }
    : null;
  return {
    at: new Date(now).toISOString(), sample,
    trains: trains.map((t) => [Math.round(t.lat * 1e4) / 1e4, Math.round(t.lon * 1e4) / 1e4, code(t)]),
    stats: {
      moving: moving.length, movingAnHourAgo: hourAgo ?? null,
      passenger: pax.length, onTime, onTimePct: pax.length ? Math.round((onTime / pax.length) * 100) : null,
      late15: late15.length, avgLate15: late15.length ? Math.round(late15.reduce((s, t) => s + t.late, 0) / late15.length) : null,
      cancelledToday, cancelledPct: seenToday ? Math.round((cancelledToday / seenToday) * 1000) / 10 : null,
    },
    series, disruption,
  };
}

// Simulation ---------------------------------------------------------------------------------------------------------
// How busy the railway is through a day (fraction of peak), by hour: quiet overnight, a long daytime plateau.
const BUSY = [.06, .04, .04, .05, .12, .35, .7, .93, 1, .97, .95, .95, .96, .97, .98, 1, 1, .98, .92, .82, .7, .56, .38, .18];
const busyAt = (ms, start) => { const h = ((ms - start) / 3600e3 + 24) % 24, i = Math.floor(h); return BUSY[i] + (BUSY[(i + 1) % 24] - BUSY[i]) * (h - i); };
const sim = { trains: [], at: 0, near: new Map() };
const neighbours = (i) => { if (!sim.near.has(i)) sim.near.set(i, GEO.map((g, j) => [km(GEO[i][2], GEO[i][3], g[2], g[3]), j]).filter(([d]) => d > 0.3 && d < 25).sort((a, b) => a[0] - b[0]).slice(0, 5).map(([, j]) => j)); return sim.near.get(i); };
function simulated(now) {
  const start = dayStart(now), want = Math.round(1450 * busyAt(now, start));
  const add = () => { const r = Math.random(), freight = Math.random() < 0.05; sim.trains.push({ at: Math.floor(Math.random() * GEO.length), freight, late: freight || r < 0.85 ? Math.floor(Math.random() * 4) : r < 0.97 ? 5 + Math.floor(Math.random() * 9) : 15 + Math.floor(Math.random() * 30), cancelled: false }); };
  while (sim.trains.length < want) add();
  while (sim.trains.length > want) sim.trains.splice(Math.floor(Math.random() * sim.trains.length), 1);
  if (now - sim.at > 45_000) { // every so often each train moves on to a station down the line
    sim.at = now;
    for (const t of sim.trains) if (Math.random() < 0.4) { const n = neighbours(t.at); if (n.length) t.at = n[Math.floor(Math.random() * n.length)]; }
    for (let i = 0; i < sim.trains.length * 0.01; i++) { sim.trains.splice(Math.floor(Math.random() * sim.trains.length), 1); add(); }
  }
  const series = []; for (let t = start; t < start + 24 * 3600e3; t += SLOT) { const n = 1450 * busyAt(t, start); series.push({ t: new Date(t).toISOString(), passenger: Math.round(n * 0.95), freight: Math.round(n * 0.05 + 25) }); }
  const frac = (now - start) / (24 * 3600e3), seenToday = Math.round(21000 * frac) + 200;
  return summarise(sim.trains.map((t) => ({ ...t, lat: GEO[t.at][2], lon: GEO[t.at][3] })), { cancelledToday: Math.round(seenToday * 0.024), seenToday, series, hourAgo: Math.round(1450 * busyAt(now - 3600e3, start)), sample: true, now });
}

// Live (TRUST over STOMP) --------------------------------------------------------------------------------------------
let memo = { at: 0, value: null };
const live = { gen: 0, started: false, connected: false, trains: new Map(), stanox: new Map(), cancelled: new Set(), seen: new Set(), day: 0, slots: new Map(), yesterday: new Map(), lastMsg: 0, error: null };
const FREIGHT = new Set(['4', '6', '7', '8', '0']);
export function applyTrust(state, msg, now = Date.now()) {
  const type = msg.header?.msg_type, b = msg.body || {}, id = b.train_id;
  if (!id) return;
  if (type === '0001') { if (b.train_uid) (state.uids ||= new Map()).set(id, b.train_uid.trim()); return; } // activation: which schedule this train runs to
  if (type === '0002') { state.cancelled.add(id); state.trains.delete(id); return; }
  if (type !== '0003') return;
  state.seen.add(id);
  if (b.train_terminated === 'true') { state.trains.delete(id); return; }
  const g = state.stanox.get(b.loc_stanox), prev = state.trains.get(id);
  if (!g && !prev) return; // reported somewhere that is not a station, and not yet seen at one
  const mins = Number(b.timetable_variation) || 0;
  // Charters run under "Z" headcodes (the odd one under "Y"): kept with the way they have come, for the steam finder.
  const special = /^[015]Z/.test(id.slice(2, 6)), trail = prev?.trail || [];
  if (special && g && trail.at(-1)?.[2] !== g[1]) trail.push([g[2], g[3], g[1]]);
  state.trains.set(id, { lat: g ? g[2] : prev.lat, lon: g ? g[3] : prev.lon, late: b.variation_status === 'LATE' ? mins : 0, freight: !special && FREIGHT.has(id[2]), seenAt: now, headcode: id.slice(2, 6), uid: state.uids?.get(id) || prev?.uid || null, place: g ? g[1] : prev.place, ...(special ? { special, trail } : {}) });
}
async function loadCorpus(user, pass, dataDir) {
  const file = path.join(dataDir, 'corpus.json');
  let rows;
  if (existsSync(file)) rows = JSON.parse(readFileSync(file, 'utf8'));
  else {
    const r = await fetch('https://publicdatafeeds.networkrail.co.uk/ntrod/SupportingFileAuthenticate?type=CORPUS', { headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw Object.assign(new Error(`Network Rail reference data answered ${r.status}`), { refused: r.status === 401 || r.status === 403 });
    const buf = Buffer.from(await r.arrayBuffer());
    const j = JSON.parse((buf[0] === 0x1f ? gunzipSync(buf) : buf).toString('utf8'));
    rows = (j.TIPLOCDATA || []).filter((x) => x.STANOX?.trim() && x.TIPLOC?.trim()).map((x) => [x.STANOX.trim(), x.TIPLOC.trim()]);
    writeFileSync(file, JSON.stringify(rows));
  }
  for (const [stanox, tiploc] of rows) { const g = byTiploc.get(tiploc); if (g && !live.stanox.has(stanox)) live.stanox.set(stanox, g); }
}
// Is this Network Rail login accepted? Fetches their reference file with it (kept for the map): 'yes', 'no' or 'unknown'.
export async function checkNetworkRail(user, pass, dataDir) {
  try { rmSync(path.join(dataDir, 'corpus.json'), { force: true }); await loadCorpus(user, pass, dataDir); return 'yes'; } catch (e) { return e.refused ? 'no' : 'unknown'; }
}
// The VSTP feed's messages are handed to whoever asked for them (server/schedule.js, wired up in server.js).
const vstp = { handler: null, refusedAt: 0, subscribed: false, messages: 0, lastAt: 0, error: null };
export const onVstp = (fn) => { vstp.handler = fn; };
export const vstpStatus = () => ({ subscribed: vstp.subscribed && live.connected, messages: vstp.messages, lastMinutesAgo: vstp.lastAt ? Math.round((Date.now() - vstp.lastAt) / 60e3) : null, refused: vstp.refusedAt ? vstp.error : null });
function connect(user, pass, gen = live.gen) {
  if (gen !== live.gen) return; // the login was changed or removed since this was scheduled
  const sock = net.connect(61618, 'publicdatafeeds.networkrail.co.uk');
  let buf = Buffer.alloc(0), vstpAskedAt = 0;
  const frame = (cmd, headers) => sock.write(`${cmd}\n${Object.entries(headers).map(([k, v]) => `${k}:${v}`).join('\n')}\n\n\0`);
  const again = (why) => { if (sock.destroyed && !live.connected && live.error === why) return; live.connected = false; live.error = why; sock.destroy(); setTimeout(() => connect(user, pass, gen), 30_000); };
  const watch = setInterval(() => { if (gen !== live.gen) { clearInterval(watch); live.connected = false; sock.destroy(); } }, 2000);
  sock.setTimeout(120_000, () => again('the feed went quiet'));
  sock.on('connect', () => frame('CONNECT', { 'accept-version': '1.1', host: '/', login: user, passcode: pass, 'heart-beat': '20000,20000' }));
  sock.on('error', (e) => again(e.message)); sock.on('close', () => { if (live.connected) again('the feed closed'); });
  const beat = setInterval(() => (sock.destroyed ? clearInterval(beat) : sock.write('\n')), 20_000);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (let end; (end = buf.indexOf(0)) >= 0; buf = buf.subarray(end + 1)) {
      const text = buf.subarray(0, end).toString('utf8').replace(/^[\r\n]+/, '');
      const split = text.indexOf('\n\n'), cmd = text.slice(0, text.indexOf('\n'));
      if (cmd === 'CONNECTED') {
        live.connected = true; live.error = null; frame('SUBSCRIBE', { destination: '/topic/TRAIN_MVT_ALL_TOC', id: '0', ack: 'auto' });
        // Very-short-term plans (specials arranged too late for the daily schedule file). Asked for second, and given
        // up for half a day if the feed objects, so an account without it never costs the train movements.
        if (vstp.handler && Date.now() - vstp.refusedAt > 12 * 3600e3) setTimeout(() => { if (!sock.destroyed) { vstpAskedAt = Date.now(); frame('SUBSCRIBE', { destination: '/topic/VSTP_ALL', id: '1', ack: 'auto' }); vstp.subscribed = true; } }, 5000);
      } else if (cmd === 'ERROR') {
        const why = text.slice(split + 2, split + 200) || 'the feed refused the connection';
        if (vstpAskedAt && (Date.now() - vstpAskedAt < 60_000 || /VSTP/i.test(text))) { vstp.refusedAt = Date.now(); vstp.subscribed = false; vstp.error = why; }
        again(why);
      } else if (cmd === 'MESSAGE') {
        live.lastMsg = Date.now();
        try {
          const body = JSON.parse(text.slice(split + 2));
          if (!Array.isArray(body) ? !!body?.VSTPCIFMsgV1 : false) { vstp.messages++; vstp.lastAt = Date.now(); vstp.handler?.(body); }
          else for (const m of body) applyTrust(live, m);
        } catch { /* one bad frame is not worth losing the feed over */ }
      }
    }
  });
}
function liveSnapshot(now) {
  const start = dayStart(now);
  if (start !== live.day) { live.yesterday = live.slots; live.slots = new Map(); live.cancelled.clear(); live.seen.clear(); live.day = start; }
  for (const [id, t] of live.trains) if (now - t.seenAt > 45 * 60e3) live.trains.delete(id); // not heard of: finished or off the map
  const trains = [...live.trains.values()].map((t) => ({ ...t, cancelled: false }));
  const slot = Math.floor((now - start) / SLOT);
  live.slots.set(slot, { passenger: trains.filter((t) => !t.freight).length, freight: trains.filter((t) => t.freight).length });
  const series = []; for (let i = 0; i < 144; i++) { const s = i <= slot ? live.slots.get(i) : live.yesterday.get(i); series.push({ t: new Date(start + i * SLOT).toISOString(), passenger: s?.passenger ?? null, freight: s?.freight ?? null }); }
  const ago = live.slots.get(slot - 6);
  return { ...summarise(trains, { cancelledToday: live.cancelled.size, seenToday: live.seen.size + live.cancelled.size, series, hourAgo: ago ? ago.passenger + ago.freight : null, sample: false, now }), feed: { connected: live.connected, error: live.error, lastMessageSecondsAgo: live.lastMsg ? Math.round((now - live.lastMsg) / 1000) : null } };
}

let ticking = null;
// Starts the live feed if there is a login, or restarts it after the login changed; with none, the map is simulated.
export function startNational(dataDir) {
  const user = secret('NR_FEED_USER'), pass = secret('NR_FEED_PASS');
  const gen = ++live.gen; live.started = false; live.connected = false; live.trains.clear(); memo = { at: 0, value: null };
  if (!user || !pass) return;
  live.started = true;
  loadCorpus(user, pass, dataDir).then(() => connect(user, pass, gen), (e) => { live.error = e.message; setTimeout(() => { if (gen === live.gen) startNational(dataDir); }, 5 * 60e3); });
  ticking ||= setInterval(() => { if (live.started) liveSnapshot(Date.now()); }, 60_000); // keeps the day's chart filling in when nobody is looking
}
export function nationalSnapshot(now = Date.now()) {
  if (now - memo.at < 10_000 && memo.value) return memo.value;
  memo = { at: now, value: live.started ? liveSnapshot(now) : simulated(now) };
  return memo.value;
}

// Charters on the move, from the live feed; null when there is no live feed (the steam finder then uses samples).
export function liveSpecials() {
  if (!live.started) return null;
  return [...live.trains].filter(([, t]) => t.special).map(([id, t]) => ({ id, uid: t.uid, headcode: t.headcode, place: t.place, lat: t.lat, lon: t.lon, late: t.late, seenAt: t.seenAt, trail: t.trail.map(([la, lo]) => [la, lo]) }));
}

// The train nearest a point on the map (what a finger landed on), with what is known about it.
export function trainNear(lat, lon, now = Date.now()) {
  const list = live.started ? [...live.trains.values()] : sim.trains.map((t) => ({ ...t, lat: GEO[t.at][2], lon: GEO[t.at][3], place: GEO[t.at][1] }));
  let best = null; for (const t of list) { const d = km(lat, lon, t.lat, t.lon); if (!best || d < best.d) best = { d, t }; }
  if (!best || best.d > 15) return null;
  const t = best.t, here = list.filter((x) => x.lat === t.lat && x.lon === t.lon).length;
  return { sample: !live.started, headcode: t.headcode || null, place: t.place || null, lat: t.lat, lon: t.lon, lateMin: t.late || 0, kind: t.special ? 'special' : t.freight ? 'freight' : 'passenger',
    reportedMinAgo: t.seenAt ? Math.round((now - t.seenAt) / 60e3) : null, trainsHere: here };
}
