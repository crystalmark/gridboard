// Departure boards. The live source is National Rail's Live Departure Board (Darwin) through the Rail Data
// Marketplace, which needs a free key in RAIL_API_KEY. Without a key the board shows made-up sample trains, marked
// as such on screen, so the layout can be seen and worked on.
import { secret } from './secrets.js';
import { nearHubs } from './national.js';
import { timetableBoard } from './board.js';

const BASE = process.env.RAIL_API_BASE || 'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120';
const cache = new Map();

const names = (list) => (list || []).map((l) => l.locationName + (l.via ? ` ${l.via}` : '')).join(' & ');
// Darwin's JSON → the few fields the board draws. Defensive: fields come and go with the service's state.
export function normaliseBoard(j, rows = 10) {
  const services = (j.trainServices || []).slice(0, rows).map((s) => {
    const etd = s.etd || '';
    const cancelled = !!s.isCancelled || /cancel/i.test(etd);
    const calls = (s.subsequentCallingPoints?.[0]?.callingPoint || []).map((c) => ({ name: c.locationName, crs: c.crs, time: /^\d\d:\d\d$/.test(c.et || '') ? c.et : c.st }));
    return {
      due: s.std || '', expected: cancelled ? 'Cancelled' : etd || '',
      status: cancelled ? 'cancelled' : /on time/i.test(etd) ? 'ontime' : /^\d\d:\d\d$/.test(etd) ? 'late' : 'unknown',
      destination: names(s.destination), platform: s.platform || '', operator: s.operator || '',
      coaches: s.length || null, reason: s.cancelReason || s.delayReason || '', calls,
    };
  });
  const messages = (j.nrccMessages || []).map((m) => String(m.Value ?? m.value ?? m).replace(/<[^>]+>/g, '').trim()).filter(Boolean);
  return { station: { crs: j.crs, name: j.locationName }, generatedAt: j.generatedAt || new Date().toISOString(), services, messages, sample: false };
}

const pad = (n) => String(n).padStart(2, '0');
const london = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function sampleBoard(station, rows = 10, now = new Date(), destination = null) {
  const all = station.crs === 'SKI'
    ? [[2, 'Bradford Forster Square', '3', ['Cononley', 'Steeton & Silsden', 'Keighley', 'Bingley', 'Saltaire', 'Shipley', 'Frizinghall']], [15, 'Leeds', '2', ['Keighley', 'Bingley', 'Shipley']], [24, 'Carlisle', '1', ['Gargrave', 'Hellifield', 'Settle', 'Ribblehead', 'Appleby']], [32, 'Bradford Forster Square', '3', ['Cononley', 'Keighley', 'Shipley']], [45, 'Leeds', '2', ['Cononley', 'Steeton & Silsden', 'Keighley', 'Crossflatts', 'Bingley', 'Saltaire', 'Shipley']], [51, 'Morecambe', '1', ['Gargrave', 'Hellifield', 'Giggleswick', 'Bentham', 'Lancaster']]]
    : (() => { // anywhere else: made-up trains to the big stations nearest it
      const hubs = nearHubs(station.name); if (!hubs.length) hubs.push('Leeds', 'York');
      return [[5, hubs[0], '1', []], [20, hubs[1 % hubs.length], '2', []], [35, hubs[2 % hubs.length], '1', []], [50, hubs[0], '2', []]];
    })();
  const pattern = destination ? all.filter((p) => [...p[3], p[1]].includes(destination.name)) : all;
  const [h, m] = london.format(now).split(':').map(Number);
  const start = h * 60 + m, services = [];
  for (let t = start; services.length < rows && t < start + 600; t++) {
    const p = pattern.find((x) => x[0] === t % 60);
    if (!p) continue;
    const due = `${pad(Math.floor(t / 60) % 24)}:${pad(t % 60)}`, late = services.length === 2;
    services.push({ due, expected: late ? `${pad(Math.floor((t + 4) / 60) % 24)}:${pad((t + 4) % 60)}` : 'On time', status: late ? 'late' : 'ontime', destination: p[1], platform: p[2], operator: 'Northern', coaches: 4, reason: '', calls: [...p[3], p[1]].map((name, k, all) => { const gap = all.length <= 5 ? 7 : 4, c = t + (late ? 4 : 0) + gap * (k + 1) + (k === all.length - 1 ? 6 : 0); return { name, time: `${pad(Math.floor(c / 60) % 24)}:${pad(c % 60)}` }; }) });
  }
  return { station, generatedAt: now.toISOString(), services, messages: [], sample: true };
}

export async function departures({ station, destination, rows = 6 }) {
  const key = secret('RAIL_API_KEY');
  // Without National Rail's key the board is made from Network Rail's timetables and live lateness, if that login
  // is in (server/board.js); with neither, sample trains.
  const own = () => (secret('NR_FEED_USER') ? timetableBoard({ station, destination, rows }) : null);
  if (!key) return own() || sampleBoard(station, rows, new Date(), destination);
  const id = `${station.crs}:${destination?.crs || ''}:${rows}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 25_000) return hit.value;
  try {
    const q = new URLSearchParams({ numRows: String(rows), ...(destination ? { filterCrs: destination.crs, filterType: 'to' } : {}) });
    const r = await fetch(`${BASE}/GetDepBoardWithDetails/${station.crs}?${q}`, { headers: { 'x-apikey': key, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`National Rail answered ${r.status}`);
    const value = normaliseBoard(await r.json(), rows);
    for (const [k, h] of cache) if (Date.now() - h.at > 10 * 60_000) cache.delete(k); // boards nobody is looking at any more
    cache.set(id, { at: Date.now(), value });
    return value;
  } catch (e) {
    // Trains that are minutes old are worse than none: after two minutes say so instead.
    if (hit && Date.now() - hit.at < 120_000) return { ...hit.value, stale: true };
    return own() || { station, generatedAt: new Date().toISOString(), services: [], messages: [], sample: false, error: e.message };
  }
}

// Trains due in. The rail key covers National Rail's departures only (arrivals are a separate product), so these are
// always made from the timetable and live lateness; without the Network Rail login, samples.
export function arrivals({ station, rows = 6 }) {
  if (secret('NR_FEED_USER')) return timetableBoard({ station, rows, arriving: true }) || { station, board: 'arrivals', generatedAt: new Date().toISOString(), services: [], messages: [], sample: false, error: 'No timetable held' };
  const b = sampleBoard(station, rows);
  return { ...b, board: 'arrivals', services: b.services.map((s) => ({ ...s, origin: s.destination, destination: station.name, calls: [{ name: s.destination, time: '' }] })) };
}

// Is this key accepted? 'yes', 'no', or 'unknown' when the service could not be reached to ask.
export async function checkRailKey(key) {
  try {
    const r = await fetch(`${BASE}/GetDepBoardWithDetails/SKI?numRows=1`, { headers: { 'x-apikey': key, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    return r.ok ? 'yes' : r.status === 401 || r.status === 403 ? 'no' : 'unknown';
  } catch { return 'unknown'; }
}
