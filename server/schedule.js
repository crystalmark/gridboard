// Network Rail's SCHEDULE feed: the planned route and times of every train. The specials (headcodes with a Z: 1Z
// charters, 5Z their empty coaches, 0Z engines on their own) are kept in full, which is what lets a live steam train
// be followed and its passing time worked out. Every other train running today or tomorrow is kept packed small (a
// number per station passed), which is what lets the map move a train between reports and follow any one of them.
// The whole day's file is fetched once a day with the same login as the train-movements feed (the account needs the
// SCHEDULE feed ticked) and read as it arrives, so memory stays small.
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { writeSafe } from './safe.js';
import { GEO } from './national.js';
import { secret } from './secrets.js';

const URL_FULL = 'https://publicdatafeeds.networkrail.co.uk/ntrod/CifFileAuthenticate?type=CIF_ALL_FULL_DAILY&day=toc-full';
const byTiploc = new Map(GEO.map((g) => [g[0], g])), indexOf = new Map(GEO.map((g, i) => [g[0], i]));
export const SPECIAL = /^[015]Z\d\d$/;
const OPERATORS = { WR: 'West Coast Railways', LS: 'Locomotive Services', TY: 'Vintage Trains' };
const london = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = (ms) => london.format(new Date(ms)); // 2026-12-19
// Midnight in London on a date, as epoch ms.
const midnights = new Map();
function midnight(date) { if (!midnights.has(date)) { if (midnights.size > 20) midnights.clear(); midnights.set(date, midnightOf(date)); } return midnights.get(date); }
function midnightOf(date) { const guess = Date.parse(date + 'T00:00:00Z'); for (const off of [0, -3600e3]) if (new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(guess + off) === '00') return guess + off; return guess; }
const mins = (t) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(2, 4)) + (t[4] === 'H' ? 0.5 : 0) : null);

// One station passed, as one number: which station, whether the train stops, and the time in half minutes from midnight.
const pack = (route) => Int32Array.from(route, (p) => indexOf.get(p.c) * 16384 + (p.stop ? 8192 : 0) + Math.round(p.m * 2));
const unpack = (pts, base) => Array.from(pts, (p) => { const g = GEO[Math.floor(p / 16384)]; return { name: g[1], lat: g[2], lon: g[3], stop: !!(p & 8192), t: base + (p & 8191) * 30e3 }; });

// One line of the file → a compact record, or null if it is not a train we can place on the map (only the specials,
// unless every train is asked for).
export function parseSchedule(line, every = false) {
  const s = line.JsonScheduleV1; if (!s) return null;
  const seg = s.schedule_segment || {}, head = seg.signalling_id;
  if (s.CIF_stp_indicator !== 'C' && !every && !SPECIAL.test(head || '')) return null;
  const rec = { uid: s.CIF_train_uid, stp: s.CIF_stp_indicator, from: s.schedule_start_date, to: s.schedule_end_date, days: s.schedule_days_runs, del: s.transaction_type === 'Delete' };
  if (rec.stp === 'C' || rec.del) return rec; // a cancellation (kept only if it is for a special we hold)
  let last = -1, add = 0; const route = [];
  for (const l of seg.schedule_location || []) {
    const g = byTiploc.get(l.tiploc_code), m = mins(l.departure || l.pass || l.arrival); if (m == null) continue;
    if (m + add < last - 600) add += 1440; // past midnight
    last = m + add; if (!g) continue;  // junctions and sidings have no place on the map
    const stop = l.location_type === 'LO' || l.location_type === 'LT' || !!(l.arrival && l.departure) && !l.pass;
    // What a passenger is told: the advertised times and the booked platform, kept only where there are any.
    const pub = l.public_departure || l.public_arrival ? `${(l.platform || '').trim()}/${(l.public_departure || '').slice(0, 4)}/${(l.public_arrival || '').slice(0, 4)}` : '';
    route.push({ name: g[1], lat: g[2], lon: g[3], m: last, stop, c: g[0], ...(pub ? { pub } : {}) });
  }
  if (route.length < 2) return null;
  return { ...rec, headcode: head, atoc: s.atoc_code || null, route };
}
// The passenger's side of a packed timetable, one entry per station passed: "platform/departs/arrives" or nothing.
const packPublic = (route) => (route.some((p) => p.pub) ? route.map((p) => p.pub || '').join(',') : null);
// A very-short-term plan from the VSTP feed (same facts, different shape) → the same compact record.
export function parseVstp(msg) {
  const s = msg?.VSTPCIFMsgV1?.schedule; if (!s) return null;
  const seg = [s.schedule_segment].flat()[0] || {}, head = (seg.signalling_id || '').trim(), uid = (s.CIF_train_uid || '').trim();
  const rec = { uid, stp: s.CIF_stp_indicator, from: s.schedule_start_date, to: s.schedule_end_date, days: s.schedule_days_runs, del: s.transaction_type === 'Delete' || s.CIF_stp_indicator === 'C' };
  if (!uid || !rec.from) return null;
  if (rec.del) return rec;
  if (!SPECIAL.test(head)) return null;
  let last = -1, add = 0; const route = [], locs = seg.schedule_location || [], t = (x) => (x && x.trim().length >= 4 ? Number(x.slice(0, 2)) * 60 + Number(x.slice(2, 4)) + (x.slice(4, 6) === '30' ? 0.5 : 0) : null);
  locs.forEach((l, i) => {
    const arr = t(l.scheduled_arrival_time), dep = t(l.scheduled_departure_time), pass = t(l.scheduled_pass_time), m = dep ?? pass ?? arr; if (m == null) return;
    if (m + add < last - 600) add += 1440;
    last = m + add; const g = byTiploc.get((l.location?.tiploc?.tiploc_id || '').trim()); if (!g) return;
    route.push({ name: g[1], lat: g[2], lon: g[3], m: last, stop: pass == null && (i === 0 || i === locs.length - 1 || (arr != null && dep != null)) });
  });
  if (route.length < 2) return null;
  return { ...rec, headcode: head, atoc: (seg.atoc_code || '').trim() || null, route };
}
const runsOn = (r, date) => r.from <= date && date <= r.to && r.days?.[(new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7] === '1';

const state = { date: null, list: [], vstp: [], all: [], byUid: new Map(), byHead: new Map(), fetchedAt: 0, error: null, busy: false, dir: null };
// Reads the day's file from a stream of gzipped lines: the specials running on the dates given, in full (list), and
// every train running on them, packed (all).
export async function readSchedules(gzStream, dates) {
  const keep = new Map(), cancels = []; let lines = 0;
  const first = dates.reduce((a, b) => (a < b ? a : b)), last = dates.reduce((a, b) => (a > b ? a : b));
  const field = (text, name) => { const i = text.lastIndexOf(`"${name}":"`); return i < 0 ? '' : text.substr(i + name.length + 4, 10); };
  // A download that breaks off (wifi drop, time-out) must end this read with an error, not crash the display:
  // pipe() alone does not pass the source's error on.
  const gz = createGunzip(), rl = createInterface({ input: gz, crlfDelay: Infinity });
  let broke = null; const stop = (e) => { broke ||= e; gz.destroy(); rl.close(); };
  gzStream.on('error', stop); gz.on('error', stop);
  gzStream.pipe(gz);
  for await (const text of rl) {
    lines++;
    if (!text.includes('JsonScheduleV1')) continue;
    // Most of the file is trains for other weeks: those are passed over without being taken apart.
    const from = field(text, 'schedule_start_date'), to = field(text, 'schedule_end_date'); if (from && to && (from > last || to < first)) continue;
    let r; try { r = parseSchedule(JSON.parse(text), true); } catch { continue; }
    if (!r || r.del) continue;
    for (const d of dates) if (runsOn(r, d)) {
      const k = `${r.uid}|${d}`;
      if (r.stp === 'C') cancels.push(k);
      else { const old = keep.get(k); if (!old || r.stp < old.stp) keep.set(k, { uid: r.uid, stp: r.stp, headcode: r.headcode || '', atoc: r.atoc, date: d, pts: pack(r.route), pub: packPublic(r.route), ...(SPECIAL.test(r.headcode || '') ? { route: r.route.map(({ c, pub, ...p }) => p) } : {}) }); }
    }
  }
  for (const k of cancels) keep.delete(k);
  const all = [...keep.values()];
  if (broke) throw new Error(`The schedule download broke off: ${broke.message || broke}`);
  return { lines, list: all.filter((r) => r.route).map(({ uid, headcode, atoc, route, date }) => ({ uid, headcode, atoc, route, date })), all: all.map(({ uid, headcode, atoc, date, pts, pub }) => ({ uid, headcode, atoc, date, pts, ...(pub ? { pub } : {}) })) };
}
// Every train is looked up by its schedule number (when the live feed has said which) or by its headcode.
function index() {
  state.byUid = new Map(); state.byHead = new Map();
  for (const r of state.all) for (const [m, k] of [[state.byUid, r.uid], [state.byHead, r.headcode]]) { const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); }
}
const ALL_FILE = 'schedules.json';
const saveAll = () => { if (state.dir) try { writeSafe(path.join(state.dir, ALL_FILE), JSON.stringify({ date: state.date, all: state.all.map((r) => [r.uid, r.headcode, r.atoc, r.date, Array.from(r.pts), r.pub || 0]) })); } catch { /* kept in memory */ } };
// The timetable of the train the live feed has just reported: by schedule number if known, else by headcode, and in
// either case the one due at that station (tiploc) nearest the time it was due there. → { uid, headcode, atoc, route } or null.
export function findSchedule({ uid, headcode, tiploc, at }) {
  const gi = indexOf.get(tiploc), known = uid ? state.byUid.get(uid) : null; if (gi == null) return null;
  let best = null;
  for (const r of known || state.byHead.get(headcode) || []) { const base = midnight(r.date); for (const p of r.pts) if (Math.floor(p / 16384) === gi) { const d = Math.abs(base + (p & 8191) * 30e3 - at); if (!best || d < best.d) best = { d, r }; } }
  if (!best || best.d > (known ? 120 : 20) * 60e3) return null; // a headcode alone is shared by trains elsewhere and at other times of day
  const r = best.r; return { uid: r.uid, headcode: r.headcode, atoc: r.atoc, route: unpack(r.pts, midnight(r.date)) };
}
async function refresh() {
  const user = secret('NR_FEED_USER'), pass = secret('NR_FEED_PASS'); if (!user || !pass || state.busy) return;
  state.busy = true; state.triedAt = Date.now();
  try {
    const today = dayOf(Date.now()), tomorrow = dayOf(Date.now() + 86400e3);
    const r = await fetch(URL_FULL, { headers: { authorization: 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64') }, signal: AbortSignal.timeout(15 * 60e3) });
    if (!r.ok || !r.body) throw new Error(`Network Rail schedule answered ${r.status}`);
    const { list, lines, all } = await readSchedules(Readable.fromWeb(r.body), [today, tomorrow]);
    if (lines < 1000) throw new Error('The schedule file was empty: is the SCHEDULE feed ticked on the Network Rail account?');
    // Trains that set off before midnight are still running when the new file arrives: theirs are kept a day longer.
    const yesterday = dayOf(Date.now() - 86400e3);
    Object.assign(state, { quick: 0, date: today, list, all: [...state.all.filter((x) => x.date === yesterday), ...all], fetchedAt: Date.now(), error: null });
    index(); save(); saveAll();
  } catch (e) {
    state.error = e.message;
    // Just switched on, the wifi is often not up yet: tried again every two minutes for the first ten, then at the usual pace.
    if ((state.quick = (state.quick || 0) + 1) <= 5) setTimeout(refresh, 2 * 60e3).unref?.();
  }
  state.busy = false;
}
const saveNow = () => { if (state.dir) try { writeSafe(path.join(state.dir, 'specials.json'), JSON.stringify({ date: state.date, fetchedAt: state.fetchedAt, list: state.list, vstp: state.vstp })); } catch { /* kept in memory */ } };
const save = () => { clearTimeout(saveTimer); saveTimer = null; saveNow(); };
// Late plans arrive in bursts all day: the card is written at most once in ten minutes for them. A power cut in
// between loses only late plans the feed has sent since, and the day's file is fetched again at the next start.
let saveTimer = null;
const saveSoon = () => { saveTimer ||= setTimeout(save, 10 * 60e3).unref(); };
// A message from the VSTP feed: a late-planned special is added for each day it runs; a deletion or cancellation removes it.
export function addVstp(msg, now = Date.now()) {
  const r = parseVstp(msg); if (!r) return false;
  const dates = [dayOf(now - 86400e3), dayOf(now), dayOf(now + 86400e3)].filter((d) => runsOn(r, d)); if (!dates.length) return false;
  const before = JSON.stringify(state.vstp);
  state.vstp = state.vstp.filter((x) => x.date >= dayOf(now - 86400e3) && !(x.uid === r.uid && dates.includes(x.date)));
  if (r.del) state.gone = [...(state.gone || []).filter((k) => k.slice(-10) >= dayOf(now - 86400e3)), ...dates.map((d) => `${r.uid}|${d}`)];
  else for (const d of dates) state.vstp.push({ uid: r.uid, headcode: r.headcode, atoc: r.atoc, route: r.route, date: d });
  if (JSON.stringify(state.vstp) !== before || r.del) saveSoon();
  return true;
}
let timer = null;
// Starts (or restarts, after the login changed) the daily fetch. The file comes out overnight: a new day's copy is
// fetched from 02:30, and a failed fetch is tried again within the hour.
export function startSchedule(dataDir) {
  state.dir = dataDir;
  try { const f = path.join(dataDir, 'specials.json'); if (existsSync(f)) Object.assign(state, JSON.parse(readFileSync(f, 'utf8'))); } catch { /* fetched afresh */ }
  try { const f = path.join(dataDir, ALL_FILE); if (existsSync(f)) { const j = JSON.parse(readFileSync(f, 'utf8')); if (j.date === state.date) { state.all = j.all.map(([uid, headcode, atoc, date, pts, pub]) => ({ uid, headcode, atoc, date, pts: Int32Array.from(pts), ...(pub ? { pub } : {}) })); index(); } } } catch { /* fetched afresh */ }
  const due = () => { const now = Date.now(), hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(now)); return state.date !== dayOf(now) ? (hour >= 3 || !state.date || now - state.fetchedAt > 30 * 3600e3) && now - state.fetchedAt > 3600e3 * (state.error ? 0.5 : 0) : false; };
  const tick = () => { if (due() || (!state.list.length && !state.fetchedAt) || (state.all.length && !state.all.some((r) => r.pub) && Date.now() - (state.triedAt || 0) > 30 * 60e3) || (!state.all.length && Date.now() - (state.triedAt || 0) > 30 * 60e3)) refresh(); };
  tick(); clearInterval(timer); timer = setInterval(tick, 20 * 60e3);
}
// Every advertised departure from a station between two moments, from the timetables held: for the departure board
// when there is no National Rail key (server/board.js). → [{ uid, date, headcode, atoc, i (place along its route),
// due (ms), platform, calls:[{name, crs, t}] (the advertised stops after it) }], soonest first; null if no
// timetable with advertised times is held.
const hhmm = (text, workingMin) => { const m = Number(text.slice(0, 2)) * 60 + Number(text.slice(2, 4)); return m + 1440 * Math.round((workingMin - m) / 1440); }; // on the same day as the working time
export function departuresFrom(crs, from, to) {
  const gi = GEO.findIndex((g) => g[4] === crs); if (gi < 0 || !state.all.some((r) => r.pub)) return null;
  const out = [];
  for (const r of state.all) {
    if (!r.pub) continue;
    const base = midnight(r.date), first = base + (r.pts[0] & 8191) * 30e3; if (first > to || first < from - 30 * 3600e3) continue;
    for (let i = 0; i < r.pts.length - 1; i++) {
      if (Math.floor(r.pts[i] / 16384) !== gi) continue;
      const pub = r.pub.split(','), [platform, dep] = (pub[i] || '').split('/'); if (!dep) continue;
      const due = base + hhmm(dep, (r.pts[i] & 8191) / 2) * 60e3; if (due < from || due > to) continue;
      const calls = [];
      for (let k = i + 1; k < r.pts.length; k++) { const [, d, a] = (pub[k] || '').split('/'); if (!d && !a) continue; const g = GEO[Math.floor(r.pts[k] / 16384)]; calls.push({ name: g[1], crs: g[4] || null, t: base + hhmm(a || d, (r.pts[k] & 8191) / 2) * 60e3 }); }
      if (calls.length) out.push({ uid: r.uid, date: r.date, headcode: r.headcode, atoc: r.atoc, i, start: first, due, platform: platform || '', calls });
    }
  }
  return out.sort((a, b) => a.due - b.due);
}
// The same for arrivals: every advertised train due to stop at one station, with where it comes from and, in `calls`,
// the stops it makes before this one.
export function arrivalsAt(crs, from, to) {
  const gi = GEO.findIndex((g) => g[4] === crs); if (gi < 0 || !state.all.some((r) => r.pub)) return null;
  const out = [];
  for (const r of state.all) {
    if (!r.pub) continue;
    const base = midnight(r.date), first = base + (r.pts[0] & 8191) * 30e3; if (first > to || first < from - 30 * 3600e3) continue;
    for (let i = 1; i < r.pts.length; i++) {
      if (Math.floor(r.pts[i] / 16384) !== gi) continue;
      const pub = r.pub.split(','), [platform, , arr] = (pub[i] || '').split('/'); if (!arr) continue;
      const due = base + hhmm(arr, (r.pts[i] & 8191) / 2) * 60e3; if (due < from || due > to) continue;
      const calls = [];
      for (let k = 0; k < i; k++) { const [, d, a] = (pub[k] || '').split('/'); if (!d && !a) continue; const g = GEO[Math.floor(r.pts[k] / 16384)]; calls.push({ name: g[1], crs: g[4] || null, t: base + hhmm(d || a, (r.pts[k] & 8191) / 2) * 60e3 }); }
      if (calls.length) out.push({ uid: r.uid, date: r.date, headcode: r.headcode, atoc: r.atoc, i, start: first, due, platform: platform || '', calls });
    }
  }
  return out.sort((a, b) => a.due - b.due);
}
// One train of the timetable, by schedule number and day ("C12345|2026-12-22"). → { uid, atoc, headcode, route } or null.
export function plannedTrain(key) {
  const [uid, date] = String(key || '').split('|'), r = state.all.find((x) => x.uid === uid && x.date === date);
  return r ? { uid, atoc: r.atoc, headcode: r.headcode, route: unpack(r.pts, midnight(r.date)) } : null;
}
export const scheduleStatus = () => ({ date: state.date, specials: state.list.length, trains: state.all.length, latePlans: state.vstp.length, fetchedAt: state.fetchedAt || null, error: state.error, busy: state.busy });
// Today's specials with real clock times: [{ uid, headcode, operator, route:[{name,lat,lon,t,stop}] }].
export function specialsToday(now = Date.now()) {
  const dates = [dayOf(now), dayOf(now - 86400e3)]; // one that set off before midnight is still running
  const late = state.vstp.filter((r) => dates.includes(r.date)), key = (r) => `${r.uid}|${r.date}`, over = new Set([...late.map(key), ...(state.gone || [])]);
  return [...state.list.filter((r) => dates.includes(r.date) && !over.has(key(r))), ...late].map((r) => { const base = midnight(r.date); return { uid: r.uid, headcode: r.headcode, operator: OPERATORS[r.atoc] || null, atoc: r.atoc, route: r.route.map((p) => ({ name: p.name, lat: p.lat, lon: p.lon, stop: p.stop, t: base + p.m * 60e3 })) }; })
    .filter((r) => r.route.at(-1).t > now - 30 * 60e3 && r.route[0].t < now + 20 * 3600e3);
}
// The schedule numbers of the trains the public can catch on a day (freight, empty trains and the like are left out),
// or null when no timetable is held for it.
let ads = { all: null, date: null, set: null };
export function advertisedOn(now = Date.now()) {
  const date = dayOf(now);
  if (ads.all !== state.all || ads.date !== date) { const set = new Set(state.all.filter((r) => r.pub && r.date === date).map((r) => r.uid)); ads = { all: state.all, date, set: set.size ? set : null }; }
  return ads.set;
}
export const _state = state;
export const _index = index;
