// The power map: what each power station and wind farm is putting out, the cables abroad, how clean each region's
// electricity is, and the wind and cloud over the country.
//
// Station figures are the output each unit has told the system operator it plans (Elexon "physical notifications"),
// adjusted by any instruction the control room has since given it. Metered output per unit is published days later,
// so this is the nearest thing to live. A wind farm told to turn down is marked as curtailed.
import { readFileSync } from 'node:fs';
import { ELEXON, CARBON, cached, getJson, iso, latestFuel, LINKS } from './sources.js';

const load = (name) => JSON.parse(readFileSync(new URL(`./data/${name}`, import.meta.url), 'utf8'));
export const PLANTS = load('plants.json');
export const REGIONS = load('regions.json');
const unitPlant = new Map(PLANTS.flatMap((p, i) => p.units.map((u) => [u, i])));

// Where each cable comes ashore and a point out to sea towards its other end: enough to draw it on the map.
export const CABLES = {
  INTNSL: [55.14, -1.52, 57.2, 2.9], INTVKL: [53.25, 0.28, 54.3, 3.2], INTNED: [51.44, 0.72, 52.1, 3.1], INTNEM: [51.31, 1.35, 51.25, 2.9],
  INTFR: [51.1, 1.05, 50.75, 1.75], INTELEC: [51.09, 1.15, 50.95, 1.85], INTIFA2: [50.81, -1.2, 49.75, -0.6],
  INTIRL: [55.07, -4.98, 54.75, -5.8], INTEW: [53.3, -3.2, 53.4, -5.7], INTGRNL: [51.68, -5.05, 52.15, -6.3],
};

// Settlement periods are half hours of the London day, numbered from 1.
export function settlement(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, period: +p.hour * 2 + (+p.minute >= 30 ? 2 : 1) };
}
// A unit's level at a moment, from rows that each run from one time and level to another.
export function levelAt(rows, t) {
  let best = null;
  for (const r of rows) {
    const a = Date.parse(r.timeFrom), b = Date.parse(r.timeTo);
    if (t >= a && t <= b) return b > a ? r.levelFrom + ((r.levelTo - r.levelFrom) * (t - a)) / (b - a) : r.levelTo;
    if (b <= t && (!best || b > best.b)) best = { b, level: r.levelTo };
  }
  return best ? best.level : null;
}
// Planned and instructed rows for one half hour, turned into megawatts per station.
export function plantOutput(planned, instructed, t) {
  const group = (rows) => { const m = new Map(); for (const r of rows) { if (unitPlant.has(r.nationalGridBmUnit)) (m.get(r.nationalGridBmUnit) || m.set(r.nationalGridBmUnit, []).get(r.nationalGridBmUnit)).push(r); } return m; };
  const plan = group(planned), told = new Map();
  for (const [u, rows] of group(instructed)) { // the newest instruction covering this moment wins
    const live = rows.filter((r) => t >= Date.parse(r.timeFrom) && t <= Date.parse(r.timeTo)).sort((a, b) => b.acceptanceNumber - a.acceptanceNumber);
    if (live.length) told.set(u, levelAt([live[0]], t));
  }
  const out = PLANTS.map(() => ({ mw: 0, cut: 0, seen: false }));
  for (const [u, rows] of plan) {
    const o = out[unitPlant.get(u)], want = levelAt(rows, t); if (want == null) continue;
    const now = told.has(u) ? told.get(u) : want;
    o.seen = true; o.mw += now; if (now < want) o.cut += want - now;
  }
  return out;
}

const physical = (key, path) => cached(key, 4 * 60_000, async () => (await getJson(`${ELEXON}${path}`)).data || []);
const regional = () => cached('ci:regions', 10 * 60_000, async () => {
  const d = (await getJson(`${CARBON}/regional`)).data?.[0]?.regions; if (!d) throw new Error('no regional figures');
  return d.map((r) => ({ id: r.regionid, intensity: r.intensity.forecast, index: r.intensity.index, mix: r.generationmix.filter((m) => m.perc > 0).sort((a, b) => b.perc - a.perc) }));
});
// Wind and cloud on a coarse grid over Britain, for the streaks and haze.
const GRID = []; for (let lat = 50; lat <= 60.5; lat += 1.5) for (let lon = -7.5; lon <= 2.5; lon += 2) GRID.push([lat, lon]);
const skies = () => cached('skies', 15 * 60_000, async () => {
  const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${GRID.map((g) => g[0]).join(',')}&longitude=${GRID.map((g) => g[1]).join(',')}&current=wind_speed_10m,wind_direction_10m,cloud_cover&wind_speed_unit=mph`);
  return j.map((p, i) => [GRID[i][0], GRID[i][1], Math.round(p.current.wind_speed_10m), p.current.wind_direction_10m, p.current.cloud_cover]);
});

export async function powerSnapshot() {
  const { date, period } = settlement(), q = `settlementDate=${date}&settlementPeriod=${period}&format=json`;
  const parts = { planned: physical(`pn:${date}:${period}`, `/datasets/PN?${q}`), instructed: physical(`boalf:${date}:${period}`, `/balancing/acceptances/all?${q}`), fuel: latestFuel(), regions: regional(), skies: skies() };
  const got = Object.fromEntries(await Promise.all(Object.entries(parts).map(async ([k, p]) => [k, await p])));
  const v = (k) => got[k].value, now = Date.now();
  const out = v('planned') ? plantOutput(v('planned'), v('instructed') || [], now) : [];
  const plants = PLANTS.map((p, i) => ({ i, name: p.name, lat: p.lat, lon: p.lon, fuel: p.fuel, cap: p.cap, mw: Math.round(out[i]?.mw || 0), cut: Math.round(out[i]?.cut || 0), reported: !!out[i]?.seen }));
  const by = Object.fromEntries((v('fuel')?.rows || []).map((r) => [r.fuelType, r.generation]));
  const ci = new Map((v('regions') || []).map((r) => [r.id, r]));
  return {
    generatedAt: new Date().toISOString(), period,
    plants,
    curtailedMw: plants.reduce((s, p) => s + (p.fuel === 'wind' ? p.cut : 0), 0),
    cables: Object.entries(CABLES).map(([code, at]) => ({ name: LINKS[code][0], country: LINKS[code][1], mw: by[code] == null ? null : Math.round(by[code]), at })),
    regions: REGIONS.map((r) => ({ id: r.id, name: r.name, operator: r.operator, ...(ci.get(r.id) || {}) })),
    skies: v('skies') || [],
    stale: Object.entries(got).filter(([, h]) => h.error).map(([k]) => k),
  };
}

// One station: its units now and its planned output over the last 24 hours, in half hours.
export async function plantDetail(i) {
  const p = PLANTS[i]; if (!p) return null;
  const to = new Date(), from = new Date(to - 24 * 3600e3);
  const h = await cached(`plant:${i}`, 10 * 60_000, async () => {
    const rows = (await Promise.all(p.units.slice(0, 12).map((u) => getJson(`${ELEXON}/balancing/physical?bmUnit=${encodeURIComponent(u)}&from=${iso(from)}&to=${iso(to)}&dataset=PN&format=json`).then((j) => j.data || [], () => [])))).flat();
    const sum = new Map(); for (const r of rows) { const t = Date.parse(r.timeFrom) - (Date.parse(r.timeFrom) % 1800e3); sum.set(`${t}:${r.nationalGridBmUnit}`, Math.max(sum.get(`${t}:${r.nationalGridBmUnit}`) ?? -Infinity, r.levelFrom)); }
    const slots = new Map(); for (const [k, mw] of sum) { const t = +k.split(':')[0]; slots.set(t, (slots.get(t) || 0) + mw); }
    return [...slots].sort((a, b) => a[0] - b[0]).map(([t, mw]) => ({ t, mw: Math.round(mw) }));
  });
  return { name: p.name, fuel: p.fuel, cap: p.cap, units: p.units.length, history: h.value || [], stale: !!h.error };
}
