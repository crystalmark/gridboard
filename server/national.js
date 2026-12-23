// The national picture for the trains view: where every train is, how late, how many are moving and cancelled.
// LIVE: Network Rail's open TRUST train-movements feed (STOMP), which needs a free Network Rail open-data account in
// NR_FEED_USER / NR_FEED_PASS. Each train is reported at stations; between reports it is moved along its own
// timetable (server/schedule.js), so the dots travel. A train whose timetable is not known sits at its last report.
// WITHOUT an account: simulated trains, marked `sample: true`, so the screen can be seen and worked on.
// NOTE: the live half was written without an account to test against. Expect to adjust it on first contact.
import net from 'node:net';
import { readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secret } from './secrets.js';
import { writeSafe } from './safe.js';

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
const SLOT = 10 * 60e3, r5 = (v) => Math.round(v * 1e5) / 1e5;
export const AHEAD_MS = 40_000;
// Midnight, to the millisecond: the day's counts are cleared whenever this changes.
export const dayStart = (now = Date.now()) => { const d = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'Europe/London' })); return now - (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) * 1000 - (now % 1000); };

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
    // where it is, its colour, where it will be AHEAD_MS from now (the screen moves it between the two), and its id
    trains: trains.map((t) => [r5(t.lat), r5(t.lon), code(t), r5(t.lat2 ?? t.lat), r5(t.lon2 ?? t.lon), t.id ?? null]),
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
// A sample train runs from one station to a neighbour at about 60 mph, waits a moment, and picks another.
function leg(t, now) {
  const n = neighbours(t.to).filter((j) => j !== t.at), next = n.length ? n[Math.floor(Math.random() * n.length)] : t.at;
  t.at = t.to; t.to = next; t.t0 = now + 20_000; t.t1 = t.t0 + Math.max(60_000, km(GEO[t.at][2], GEO[t.at][3], GEO[next][2], GEO[next][3]) * 37_000);
}
const simAt = (t, now) => { const f = Math.min(1, Math.max(0, (now - t.t0) / (t.t1 - t.t0))), a = GEO[t.at], b = GEO[t.to]; return { lat: a[2] + (b[2] - a[2]) * f, lon: a[3] + (b[3] - a[3]) * f }; };
function simulated(now) {
  const start = dayStart(now), want = Math.round(1450 * busyAt(now, start));
  const add = () => {
    const r = Math.random(), freight = Math.random() < 0.05, at = Math.floor(Math.random() * GEO.length);
    const t = { at, to: at, freight, late: freight || r < 0.85 ? Math.floor(Math.random() * 4) : r < 0.97 ? 5 + Math.floor(Math.random() * 9) : 15 + Math.floor(Math.random() * 30), cancelled: false };
    leg(t, now); const part = Math.random() * (t.t1 - t.t0); t.t0 -= part; t.t1 -= part; // already on its way
    sim.trains.push(t);
  };
  while (sim.trains.length < want) add();
  while (sim.trains.length > want) sim.trains.splice(Math.floor(Math.random() * sim.trains.length), 1);
  for (const t of sim.trains) if (now >= t.t1) leg(t, now);
  const series = []; for (let t = start; t < start + 24 * 3600e3; t += SLOT) { const n = 1450 * busyAt(t, start); series.push({ t: new Date(t).toISOString(), passenger: Math.round(n * 0.95), freight: Math.round(n * 0.05 + 25) }); }
  const frac = (now - start) / (24 * 3600e3), seenToday = Math.round(21000 * frac) + 200;
  return summarise(sim.trains.map((t) => { const a = simAt(t, now), b = simAt(t, now + AHEAD_MS); return { ...t, ...a, lat2: b.lat, lon2: b.lon }; }), { cancelledToday: Math.round(seenToday * 0.024), seenToday, series, hourAgo: Math.round(1450 * busyAt(now - 3600e3, start)), sample: true, now });
}

// Live (TRUST over STOMP) --------------------------------------------------------------------------------------------
let memo = { at: 0, value: null };
const OPERATORS = { NT: 'Northern', GR: 'LNER', TP: 'TransPennine Express', XC: 'CrossCountry', VT: 'Avanti West Coast', EM: 'East Midlands Railway', GW: 'GWR', SW: 'South Western Railway', SE: 'Southeastern', SN: 'Southern', TL: 'Thameslink', GN: 'Great Northern', LE: 'Greater Anglia', CC: 'c2c', CH: 'Chiltern Railways', LM: 'West Midlands Trains', LO: 'London Overground', XR: 'Elizabeth line', ME: 'Merseyrail', SR: 'ScotRail', AW: 'Transport for Wales', HT: 'Hull Trains', GC: 'Grand Central', LD: 'Lumo', CS: 'Caledonian Sleeper', HX: 'Heathrow Express', GX: 'Gatwick Express', IL: 'Island Line', WR: 'West Coast Railways', LS: 'Locomotive Services', TY: 'Vintage Trains' };
const live = { gen: 0, started: false, connected: false, trains: new Map(), stanox: new Map(), cancelled: new Set(), seen: new Set(), day: 0, slots: new Map(), yesterday: new Map(), lastMsg: 0, error: null };
const FREIGHT = new Set(['4', '6', '7', '8', '0']);
export function applyTrust(state, msg, now = Date.now()) {
  const type = msg.header?.msg_type, b = msg.body || {}, id = b.train_id;
  if (!id) return;
  if (type === '0001') { if (b.train_uid) (state.uids ||= new Map()).set(id, b.train_uid.trim()); return; } // activation: which schedule this train runs to
  if (type === '0002') { state.cancelled.add(id); state.trains.delete(id); return; }
  if (type === '0005') { state.cancelled.delete(id); return; } // running after all
  if (type !== '0003') return;
  state.seen.add(id);
  if (b.train_terminated === 'true') { state.trains.delete(id); return; }
  const g = state.stanox.get(b.loc_stanox), prev = state.trains.get(id);
  if (!g && !prev) return; // reported somewhere that is not a station, and not yet seen at one
  const mins = Number(b.timetable_variation) || 0, headcode = id.slice(2, 6), uid = state.uids?.get(id) || state.uidsBefore?.get(id) || prev?.uid || null;
  // Its timetable, found once at the first station report that fits one. Each station report then says where along
  // it the train is (anchor): from there the dot runs on at timetable pace until the next report corrects it.
  const due = now - (b.variation_status === 'LATE' ? mins : b.variation_status === 'EARLY' ? -mins : 0) * 60e3;
  const plan = prev?.plan || (g && state.match ? state.match({ uid, headcode, tiploc: g[0], at: due }) : null);
  if (plan?.uid && !uid) (state.uids ||= new Map()).set(id, plan.uid); // its activation was missed: known by its timetable
  let anchor = prev?.anchor || null;
  if (plan && g) {
    let at = -1; plan.route.forEach((p, i) => { if (p.lat === g[2] && p.lon === g[3] && (at < 0 || Math.abs(p.t - due) < Math.abs(plan.route[at].t - due))) at = i; });
    // Arrived at a stop: it waits there for its time (or a minute, if late) and a little longer for the report that it has left.
    if (at >= 0) { const p = plan.route[at], waits = b.event_type === 'ARRIVAL' && p.stop && at < plan.route.length - 1; anchor = { i: at, t: p.t, from: waits ? Math.max(p.t, now + 60e3) + 3 * 60e3 : now }; }
  }
  // Charters run under "Z" headcodes (the odd one under "Y"): kept with the way they have come, for the steam finder.
  const special = /^[015]Z/.test(id.slice(2, 6)), trail = prev?.trail || [];
  if (special && g && trail.at(-1)?.[2] !== g[1]) trail.push([g[2], g[3], g[1]]);
  state.trains.set(id, { lat: g ? g[2] : prev.lat, lon: g ? g[3] : prev.lon, late: b.variation_status === 'LATE' ? mins : 0, freight: !special && FREIGHT.has(id[2]), seenAt: now, headcode, uid, place: g ? g[1] : prev.place, ...(plan ? { plan, anchor } : {}), ...(special ? { special, trail } : {}) });
}
// What the live feed knows of each train, by its schedule number: for the departure board built from the timetables
// (server/board.js). → Map uid → [{ late (min), at (place along its timetable, or null), start (ms its timetable
// begins, or null), seenAt, id }], and the schedule numbers of trains cancelled today.
export function liveByUid() {
  const by = new Map();
  for (const [id, t] of live.trains) { const uid = t.uid || t.plan?.uid; if (!uid) continue; const l = by.get(uid) || []; l.push({ id, late: t.late || 0, at: t.anchor ? t.anchor.i : null, start: t.plan ? t.plan.route[0].t : null, seenAt: t.seenAt }); by.set(uid, l); }
  const cancelled = new Set(), today = dayMark(Date.now()); for (const id of live.cancelled) { if (id.slice(-2) !== today) continue; const u = live.uids?.get(id) || live.uidsBefore?.get(id); if (u) cancelled.add(u); }
  return { by, cancelled, connected: live.connected, started: live.started };
}
export const operatorName = (atoc) => OPERATORS[atoc] || '';
// The timetables come from server/schedule.js, handed over in server.js: ({uid, headcode, tiploc, at}) → {route:[{name,lat,lon,t,stop}], atoc} or null.
export const useSchedules = (fn, advertised) => { live.match = fn; live.advertised = advertised; };
// A train's id ends with the day of the month it set off, so yesterday's or tomorrow's run of a train is not taken for today's.
const dayMark = (now) => new Date(dayStart(now) + 12 * 3600e3).toISOString().slice(8, 10);
// Today's passenger trains cancelled, and all heard of. Network Rail also "cancels" freight that was not needed, empty
// trains, and trains the timetable had already dropped, thousands a day: only trains in today's public timetable count.
// Nulls when no timetable is held to tell them apart.
export function passengerDay(state, now = Date.now()) {
  const ads = state.advertised?.(now), today = dayMark(now); if (!ads) return { cancelledToday: null, seenToday: null };
  const count = (ids) => { const s = new Set(); for (const id of ids) { const u = id.slice(-2) === today && (state.uids?.get(id) || state.uidsBefore?.get(id)); if (u && ads.has(u)) s.add(u); } return s; };
  const off = count(state.cancelled), seen = count(state.seen); return { cancelledToday: off.size, seenToday: new Set([...off, ...seen]).size };
}
// What the feed has said is kept through a restart (an update, a change by Claude), or every train would show its bare
// timetable until its next report. Timetables are not kept: each train's is looked up again. Written only when the
// server is told to stop, so the card is not worn; after a plug-pull the reports start afresh.
const REPORTS = 'reports.json', FRESH = 10 * 60e3;
export function packReports(state, now = Date.now()) {
  const trains = [...state.trains].map(([id, { plan, ...t }]) => {
    const at = plan && t.anchor ? plan.route[t.anchor.i] : null, g = at && GEO.find((x) => x[1] === at.name && x[2] === at.lat && x[3] === at.lon);
    return [id, t, g ? { uid: plan.uid, headcode: plan.headcode, tiploc: g[0], at: t.anchor.t } : null];
  });
  return { at: now, day: state.day, trains, uids: [...(state.uids || [])], uidsBefore: [...(state.uidsBefore || [])], cancelled: [...state.cancelled], seen: [...state.seen], slots: [...state.slots], yesterday: [...state.yesterday] };
}
export function unpackReports(state, j, now = Date.now()) {
  if (!j || j.day !== dayStart(now)) return false; // another day's: its trains and counts are over
  state.day = j.day; for (const k of ['uids', 'uidsBefore', 'slots', 'yesterday']) state[k] = new Map(j[k]);
  for (const k of ['cancelled', 'seen']) state[k] = new Set(j[k]);
  if (now - j.at > FRESH || now < j.at) return true; // off for a while: where the trains were no longer says where they are
  for (const [id, t, find] of j.trains) {
    const plan = find && state.match ? state.match(find) : null, same = plan?.route[t.anchor.i]?.t === t.anchor?.t;
    const { anchor, ...rest } = t; state.trains.set(id, plan && same ? { ...rest, plan, anchor } : rest);
  }
  return true;
}
export function keepReports(dataDir) { if (live.started && live.lastMsg) writeSafe(path.join(dataDir, REPORTS), JSON.stringify(packReports(live))); }
export function restoreReports(dataDir) {
  const f = path.join(dataDir, REPORTS); if (!live.started || !existsSync(f)) return;
  try { unpackReports(live, JSON.parse(readFileSync(f, 'utf8'))); } catch { /* damaged: they come in afresh */ }
}
// How far along its timetable a train is: timetable time at its last station report, plus the time since, but never
// more than ten minutes on, so a train that has stopped reporting does not sail away.
const RUN_ON = 10 * 60e3;
const planTime = (t, now) => t.anchor.t + Math.min(RUN_ON, Math.max(0, now - t.anchor.from));
// Where a train is now: along its timetable if that is known, else where it last reported.
export function whereIs(t, now) {
  if (!t.plan || !t.anchor) return { lat: t.lat, lon: t.lon };
  const r = t.plan.route, at = planTime(t, now);
  if (at <= r[0].t) return { lat: r[0].lat, lon: r[0].lon };
  if (at >= r.at(-1).t) return { lat: r.at(-1).lat, lon: r.at(-1).lon };
  let i = Math.max(1, t.anchor.i); while (r[i].t <= at) i++; while (i > 1 && r[i - 1].t > at) i--;
  const a = r[i - 1], b = r[i], f = (at - a.t) / (b.t - a.t || 1);
  return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
}
async function loadCorpus(user, pass, dataDir) {
  const file = path.join(dataDir, 'corpus.json');
  let rows;
  if (existsSync(file)) try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { rows = null; } // damaged: fetched again
  if (!rows) {
    const r = await fetch('https://publicdatafeeds.networkrail.co.uk/ntrod/SupportingFileAuthenticate?type=CORPUS', { headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw Object.assign(new Error(`Network Rail reference data answered ${r.status}`), { refused: r.status === 401 || r.status === 403 });
    const buf = Buffer.from(await r.arrayBuffer());
    const j = JSON.parse((buf[0] === 0x1f ? gunzipSync(buf) : buf).toString('utf8'));
    rows = (j.TIPLOCDATA || []).filter((x) => x.STANOX?.trim() && x.TIPLOC?.trim()).map((x) => [x.STANOX.trim(), x.TIPLOC.trim()]);
    writeSafe(file, JSON.stringify(rows));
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
  const watch = setInterval(() => { if (gen !== live.gen) { live.connected = false; sock.destroy(); } }, 2000);
  sock.setTimeout(120_000, () => again('the feed went quiet'));
  sock.on('connect', () => frame('CONNECT', { 'accept-version': '1.1', host: '/', login: user, passcode: pass, 'heart-beat': '20000,20000' }));
  sock.on('error', (e) => again(e.message)); sock.on('close', () => { if (live.connected) again('the feed closed'); });
  const beat = setInterval(() => { if (!sock.destroyed) sock.write('\n'); }, 20_000);
  // Every connection ends here, however it ended: its timers go with it, so a feed that drops a thousand times in a
  // year leaves nothing behind.
  sock.on('close', () => { clearInterval(watch); clearInterval(beat); buf = Buffer.alloc(0); });
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (buf.length > 30e6) return again('the feed sent more than could be read'); // a message with no end: start again rather than fill the memory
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
  if (start !== live.day) { live.yesterday = live.slots; live.slots = new Map(); live.cancelled = new Set([...live.cancelled].filter((id) => id.slice(-2) === dayMark(now))); live.seen.clear(); live.day = start; live.uidsBefore = live.uids; live.uids = new Map(); } // yesterday's activations are kept one more day for trains still running, then dropped
  for (const [id, t] of live.trains) if (now - t.seenAt > 45 * 60e3) live.trains.delete(id); // not heard of: finished or off the map
  const trains = [...live.trains].map(([id, t]) => { const a = whereIs(t, now), b = whereIs(t, now + AHEAD_MS); return { ...t, id, ...a, lat2: b.lat, lon2: b.lon, cancelled: false }; });
  const slot = Math.floor((now - start) / SLOT);
  live.slots.set(slot, { passenger: trains.filter((t) => !t.freight).length, freight: trains.filter((t) => t.freight).length });
  const series = []; for (let i = 0; i < 144; i++) { const s = i <= slot ? live.slots.get(i) : live.yesterday.get(i); series.push({ t: new Date(start + i * SLOT).toISOString(), passenger: s?.passenger ?? null, freight: s?.freight ?? null }); }
  const ago = live.slots.get(slot - 6);
  return { ...summarise(trains, { ...passengerDay(live, now), series, hourAgo: ago ? ago.passenger + ago.freight : null, sample: false, now }), feed: { connected: live.connected, error: live.error, lastMessageSecondsAgo: live.lastMsg ? Math.round((now - live.lastMsg) / 1000) : null } };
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

// The train nearest a point on the map (what a finger landed on), with what is known about it. Sample trains only:
// a live one is asked for by its id (trainById).
export function trainNear(lat, lon, now = Date.now()) {
  if (live.started) { let best = null; for (const [id, t] of live.trains) { const p = whereIs(t, now), d = km(lat, lon, p.lat, p.lon); if (!best || d < best.d) best = { d, id }; } return best && best.d <= 15 ? trainById(best.id, now) : null; }
  let best = null; for (const t of sim.trains) { const p = simAt(t, now), d = km(lat, lon, p.lat, p.lon); if (!best || d < best.d) best = { d, t, p }; }
  if (!best || best.d > 15) return null;
  const t = best.t, moving = now > t.t0 && now < t.t1;
  return { sample: true, headcode: null, place: GEO[moving ? t.to : t.at][1], lat: best.p.lat, lon: best.p.lon, lateMin: t.late || 0, kind: t.freight ? 'freight' : 'passenger', reportedMinAgo: null };
}
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// One live train by its id: what it is, where it has come from and is going, and whether it can be followed.
export function trainById(id, now = Date.now()) {
  const t = live.started ? live.trains.get(id) : null; if (!t) return null;
  const p = whereIs(t, now), r = t.plan?.route, late = r ? now - planTime(t, now) : 0;
  const next = r?.find((c, i) => i > 0 && c.stop && c.t > planTime(t, now));
  return { id, sample: false, headcode: t.headcode || null, place: t.place || null, ...p, lateMin: t.late || 0, kind: t.special ? 'special' : t.freight ? 'freight' : 'passenger',
    reportedMinAgo: Math.round((now - t.seenAt) / 60e3), operator: OPERATORS[t.plan?.atoc] || null,
    ...(r ? { from: r[0].name, to: r.at(-1).name, departs: clock.format(r[0].t), next: next ? { name: next.name, at: clock.format(next.t + late) } : null, canFollow: planTime(t, now) < r.at(-1).t } : { canFollow: false }) };
}
// The whole timed journey of one live train, for the follow screen: its timetable, moved by how late it is running.
export function trainJourney(id, now = Date.now()) {
  const t = live.started ? live.trains.get(id) : null, r = t?.plan?.route; if (!r || !t.anchor || planTime(t, now) >= r.at(-1).t) return null;
  const late = now - planTime(t, now);
  return { key: id, title: `${clock.format(r[0].t)} ${r[0].name} to ${r.at(-1).name}`, headcode: t.headcode, operator: OPERATORS[t.plan.atoc] || null, lateMin: Math.max(0, t.late || 0), reported: t.place || null,
    calls: r.map((c) => ({ name: c.name, lat: c.lat, lon: c.lon, stop: c.stop, t: Math.round(c.t + late) })) };
}
