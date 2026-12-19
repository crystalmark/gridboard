// The steam finder: charter trains (railtours), where they are, and when one comes near a chosen place.
// What the data can say: a charter is recognisable (it runs under a special "Z" headcode); whether it is STEAM is
// not in any free feed. So each charter is 'yes' (someone has tagged it, with its locomotive), 'likely' (run by an
// operator that mostly runs steam), or 'unknown'.
// LIVE needs the Network Rail login: specials then come from the train-movements feed with their position and the
// way they have come, but not yet the route ahead (that needs the schedule feed, not built). Without a login these
// are SAMPLE charters on plausible routes, repeating through the day so there is always something to look at.
import { placeOf, liveSpecials } from './national.js';
import { trainAt } from '../public/shared.js';
import { specialsToday, scheduleStatus } from './schedule.js';

const STEAM_OPERATORS = ['West Coast Railways', 'Vintage Trains', 'Saphos Trains', 'Locomotive Services', 'Steam Dreams', 'The Railway Touring Company'];
const miles = (a, b, c, d) => Math.hypot((a - c) * 69, (b - d) * 69 * Math.cos((a * Math.PI) / 180));

// name, headcode, operator, how often it repeats (hours), minutes into each cycle it sets off, places (a trailing * = passes without stopping)
const SAMPLES = [
  ['The Dalesman', '1Z52', 'West Coast Railways', 3, 20, ['Carnforth', 'Bentham*', 'Hellifield', 'Gargrave*', 'Skipton', 'Keighley*', 'Shipley*', 'Leeds', 'York']],
  ['The Fellsman', '1Z21', 'West Coast Railways', 4, 95, ['Carlisle', 'Appleby', 'Kirkby Stephen*', 'Garsdale*', 'Ribblehead*', 'Settle', 'Hellifield*', 'Skipton*', 'Keighley*', 'Leeds']],
  ['The Elizabethan', '1Z60', 'Steam Dreams', 8, 30, ['London Kings Cross', 'Peterborough', 'Doncaster*', 'York', 'Darlington*', 'Newcastle']],
  ['The Shakespeare Express', '1Z48', 'Vintage Trains', 2, 10, ['Birmingham Moor Street', 'Dorridge', 'Stratford-upon-Avon']],
  ['The North Wales Coast Express', '1Z72', 'Saphos Trains', 4, 60, ['Crewe', 'Chester', 'Llandudno Junction', 'Holyhead']],
  ['The Jacobite', '1Y61', 'West Coast Railways', 3, 45, ['Fort William', 'Glenfinnan', 'Mallaig']],
];
export function sampleCharters(now = Date.now()) {
  const out = [];
  for (const [name, headcode, operator, hours, offset, places] of SAMPLES) {
    const cycle = hours * 3600e3;
    for (const base of [Math.floor(now / cycle) * cycle, Math.floor(now / cycle) * cycle - cycle, Math.floor(now / cycle) * cycle + cycle]) {
      let t = base + offset * 60e3; const route = [];
      for (const raw of places) {
        const stop = !raw.endsWith('*'), p = placeOf(raw.replace('*', '')); if (!p) continue;
        const prev = route.at(-1);
        if (prev) t += (miles(prev.lat, prev.lon, p.lat, p.lon) * 1.15 / 42) * 3600e3 + (prev.stop && route.length > 1 ? 4 * 60e3 : 0); // steam on the main line averages about 40 mph
        route.push({ ...p, t, stop });
      }
      if (route.length < 2 || now > route.at(-1).t + 5 * 60e3 || now < route[0].t - 120 * 60e3) continue;
      out.push({ id: `${headcode}-${new Date(route[0].t).toISOString().slice(11, 16).replace(':', '')}`, headcode, name, operator, title: `${name}: ${route[0].name} to ${route.at(-1).name}`, route });
    }
  }
  return out;
}

// How close does a route come to a place, and when? Looks along every leg, not only at the stops.
export function approach(route, site) {
  let best = { miles: Infinity, at: null, near: null };
  for (let i = 0; i < route.length - 1; i++) for (let k = 0; k <= 20; k++) {
    const f = k / 20, a = route[i], b = route[i + 1], lat = a.lat + (b.lat - a.lat) * f, lon = a.lon + (b.lon - a.lon) * f;
    const d = miles(lat, lon, site.lat, site.lon);
    if (d < best.miles) best = { miles: d, at: a.t + (b.t - a.t) * f, near: f < 0.5 ? a.name : b.name };
  }
  return best;
}

const KIND = { 0: 'engine on its own', 5: 'empty coaches' };
// Live: today's planned specials from the schedule feed, each joined to its train in the movements feed (by the
// schedule it was activated against, else by headcode). A train running late has its remaining times pushed back.
// One the schedule does not know (a very late plan) still shows, with only the way it has come.
export function liveCharters(now = Date.now(), live = liveSpecials(), planned = specialsToday(now)) {
  const used = new Set(), out = [];
  for (const p of planned) {
    const running = p.route[0].t - 90 * 60e3 < now && now < p.route.at(-1).t + 3 * 3600e3;
    const t = live.find((x) => !used.has(x.id) && x.uid === p.uid) || (running && live.find((x) => !used.has(x.id) && !x.uid && x.headcode === p.headcode));
    if (t) used.add(t.id);
    const late = t?.late || 0, route = p.route.map((r) => ({ ...r, t: r.t + late * 60e3 }));
    const from = p.route[0].name, to = p.route.at(-1).name, kind = KIND[p.headcode[0]];
    out.push({ id: `${p.headcode}-${p.uid}`, headcode: p.headcode, name: kind ? kind[0].toUpperCase() + kind.slice(1) : null, operator: p.operator, title: `${from} to ${to}${kind ? ` (${kind})` : ''}`, route, lateMin: late, seen: !!t, reported: t ? { place: t.place, at: t.seenAt } : null });
  }
  for (const t of live) if (!used.has(t.id)) out.push({ id: t.id, headcode: t.headcode, name: null, operator: null, title: `${t.headcode} special`, route: null, lat: t.lat, lon: t.lon, lateMin: t.late, trail: t.trail, seen: true, reported: { place: t.place, at: t.seenAt } });
  return out;
}

export function steamSnapshot(config, now = Date.now()) {
  const st = config.steam, site = st.site, tags = st.tags || {};
  const live = liveSpecials();
  const list = live ? liveCharters(now, live) : sampleCharters(now);
  const charters = list.map((c) => {
    const tag = tags[c.headcode]; let p = c.route ? trainAt(c.route, now) : { state: 'moving', lat: c.lat, lon: c.lon, speedMph: null, next: null };
    // Planned to be on the move but never heard from: it may not be running, so it is shown as waiting, not placed.
    if (live && c.route && !c.seen && p.state !== 'waiting') p = { ...p, state: p.state === 'arrived' ? 'arrived' : 'unseen', lat: c.route[0].lat, lon: c.route[0].lon, speedMph: null };
    const steam = tag ? (tag.steam === false ? 'no' : 'yes') : STEAM_OPERATORS.includes(c.operator) && c.headcode[0] === '1' ? 'likely' : 'unknown';
    const away = miles(p.lat, p.lon, site.lat, site.lon), ap = c.route ? approach(c.route, site) : { miles: away, at: null, near: null };
    const passes = ap.miles <= st.miles;
    return {
      id: c.id, headcode: c.headcode, name: c.name, operator: c.operator, title: c.title, steam, locomotive: tag?.locomotive || null,
      state: p.state, lat: p.lat, lon: p.lon, speedMph: p.speedMph, lateMin: c.lateMin ?? 0, title: c.title, hasRoute: !!c.route, reported: c.reported || null,
      from: c.route?.[0].name || null, to: c.route?.at(-1).name || null, starts: c.route?.[0].t || null,
      nextPlace: c.route && p.next != null ? c.route[Math.max(p.next, 1)].name : null,
      route: c.route ? c.route.map((r) => [r.lat, r.lon]) : (c.trail || []), done: c.route ? p.prev ?? 0 : (c.trail || []).length,
      milesAway: Math.round(away), site: passes ? { closestMiles: Math.round(ap.miles * 10) / 10, at: ap.at, passed: ap.at != null && ap.at < now - 60e3, near: ap.near } : null,
    };
  }).filter((c) => c.state !== 'arrived');
  // Those still to pass the chosen place come first, soonest first; then the rest on the move, nearest first; then those yet to set off.
  const rank = (c) => (c.site && !c.site.passed ? 0 : c.state !== 'waiting' ? 1 : 2);
  charters.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.site.at - b.site.at : a.milesAway - b.milesAway));
  // The alert: a charter (not one tagged "not steam") that is within range now, or will be within the hour.
  const due = charters.filter((c) => c.steam !== 'no' && c.state !== 'unseen' && ((c.milesAway <= st.miles && c.state !== 'waiting') || (c.site && !c.site.passed && c.site.at && c.site.at - now < 60 * 60e3)))
    .sort((a, b) => !!a.site?.passed - !!b.site?.passed || (a.site?.at ?? now) - (b.site?.at ?? now))[0];
  const mins = due?.site?.at ? Math.round((due.site.at - now) / 60e3) : null;
  const what = due && `${due.steam === 'yes' ? 'Steam train' : due.steam === 'likely' ? 'Steam train (likely)' : 'Special train'}${due.locomotive ? ` ${due.locomotive}` : ''}`;
  const alert = !st.alerts || !due ? null : {
    id: due.id, when: mins == null || mins <= 1 ? 'now' : `in ${mins} min`,
    text: `${what} ${due.milesAway <= st.miles && (mins == null || mins <= 1) ? `near ${site.name} now` : `passing ${site.name} in ${mins} min`}: ${due.headcode} ${due.name || ''}${due.from ? `, ${due.from} to ${due.to}` : ''}`.replace(/\s+/g, ' '),
  };
  return { sample: !live, routes: true, schedule: live ? scheduleStatus() : null, now, site, miles: st.miles, alerts: st.alerts, charters, alert };
}
// The full timed route of one charter, for the follow screen.
export function charterJourney(id, now = Date.now()) {
  const live = liveSpecials(), c = (live ? liveCharters(now, live) : sampleCharters(now)).find((x) => (x.id === id || x.headcode === id) && x.route);
  return c ? { key: c.id, title: `${c.headcode} ${c.title}`, operator: c.operator, lateMin: c.lateMin || 0, special: true, sample: !live, seen: live ? c.seen : true, reported: c.reported || null, calls: c.route } : null;
}
