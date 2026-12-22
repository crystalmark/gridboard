// "Follow the train between Skipton and Leeds": picks the next train on that journey from the departure board,
// remembers its calling points and expected times, and keeps following it after it has left the board until it
// arrives; then moves on to the next one. The screen works out where the train is from those times (see trainAt).
import { departures, sampleBoard } from './trains.js';
import { placeOf, trainJourney } from './national.js';
import { secret } from './secrets.js';
import { charterJourney } from './charters.js';
import { plannedJourney } from './board.js';

const london = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// "14:32" → the moment nearest to now with that UK wall-clock time (trains near midnight belong to tomorrow or yesterday).
export function clockToMs(hhmm, now = Date.now()) {
  if (!/^\d\d:\d\d$/.test(hhmm || '')) return null;
  const [h, m] = hhmm.split(':').map(Number), [nh, nm] = london.format(now).split(':').map(Number);
  let diff = (h * 60 + m) - (nh * 60 + nm);
  if (diff < -6 * 60) diff += 1440; else if (diff > 18 * 60) diff -= 1440;
  return Math.floor(now / 60e3) * 60e3 + diff * 60e3;
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// One service from the board → the journey from `from` to `to` with a place and a time for every stop.
export function journey(service, from, to, now = Date.now()) {
  if (service.status === 'cancelled') return null;
  const end = service.calls.findIndex((c) => (c.crs && c.crs === to.crs) || norm(c.name) === norm(to.name));
  if (end < 0) return null;
  const due = clockToMs(service.due, now), leaves = clockToMs(service.expected, now) ?? due;
  if (leaves == null) return null;
  const stops = [{ name: from.name, t: leaves }, ...service.calls.slice(0, end + 1).map((c) => ({ name: c.name, t: clockToMs(c.time, leaves) }))];
  for (const s of stops) Object.assign(s, placeOf(s.name) ? { lat: placeOf(s.name).lat, lon: placeOf(s.name).lon } : {});
  // A stop whose place or time is unknown is put evenly between its neighbours, so the train still passes through it.
  const known = (k) => stops.map((s, i) => (s[k] != null ? i : -1)).filter((i) => i >= 0);
  for (const k of ['lat', 'lon', 't']) {
    const ok = known(k); if (ok.length < 2 || ok[0] !== 0 || ok.at(-1) !== stops.length - 1) return null;
    for (let n = 0; n < ok.length - 1; n++) for (let i = ok[n] + 1; i < ok[n + 1]; i++) stops[i][k] = stops[ok[n]][k] + ((stops[ok[n + 1]][k] - stops[ok[n]][k]) * (i - ok[n])) / (ok[n + 1] - ok[n]);
  }
  for (let i = 1; i < stops.length; i++) if (stops[i].t <= stops[i - 1].t) stops[i].t = stops[i - 1].t + 60e3;
  return { key: `${service.due}>${service.destination}`, title: `${service.due} ${from.name} to ${service.destination}`, due: service.due, destination: service.destination, operator: service.operator, coaches: service.coaches, lateMin: Math.max(0, Math.round((leaves - due) / 60e3)), reason: service.reason, calls: stops };
}

const memory = { id: '', trains: new Map() };
export async function followSnapshot(config, now = Date.now()) {
  const f = config.follow;
  if (!f) return { configured: false };
  if (f.charter) { // a steam special: its whole planned route, every place it passes
    const train = charterJourney(f.charter, now);
    return { configured: true, charter: f.charter, from: null, to: null, sample: train ? train.sample : false, now, train, after: [], error: train ? null : 'That train has finished its run, or its route is not known yet.' };
  }
  if (f.train) { // one live train picked off the map: its own timetable, moved by how late it is running
    const train = trainJourney(f.train, now);
    return { configured: true, live: f.train, from: null, to: null, sample: false, now, train, after: [], error: train ? null : 'That train has finished its run.' };
  }
  if (f.plan) { // one train off the arrivals board, whether or not it has set off
    const train = plannedJourney(f.plan, now);
    return { configured: true, live: f.plan, from: null, to: null, sample: false, now, train, after: [], error: train ? null : 'That train has finished its run.' };
  }
  const id = `${f.from.crs}>${f.to.crs}`;
  if (memory.id !== id) { memory.id = id; memory.trains.clear(); }
  // Sample trains include ones that left in the last while, so there is always one on the move to look at.
  let board = await departures({ station: f.from, destination: f.to, rows: 4 });
  if (board.sample) board = sampleBoard(f.from, 6, new Date(now - 40 * 60e3), f.to);
  for (const s of board.services) { const j = journey(s, f.from, f.to, now); if (j && now < j.calls.at(-1).t + 90_000) memory.trains.set(j.key, j); } // fresher times replace remembered ones
  for (const [k, j] of memory.trains) if (now > j.calls.at(-1).t + 90_000) memory.trains.delete(k);                // arrived a while ago
  const trains = [...memory.trains.values()].sort((a, b) => a.calls[0].t - b.calls[0].t);
  return { configured: true, from: f.from, to: f.to, sample: !!board.sample, source: board.source || null, now, train: trains[0] || null, after: trains.slice(1, 3).map((t) => ({ title: t.title, leaves: t.calls[0].t })), error: board.error || null };
}
