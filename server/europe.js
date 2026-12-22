// Europe's electricity: what each country is making and using, and what is crossing each border.
//
// Most of it comes from Energy-Charts (Fraunhofer ISE, CC BY 4.0, no key), which is two to six hours behind and
// allows two requests a minute, so countries are asked for in turn, all day, the largest first. Four grid operators
// publish fresher figures without a key, and theirs are used where there are any: Britain (Elexon), France (RTE),
// Denmark's borders (Energinet), and the Nordic and Baltic countries (Statnett, up to an hour or so behind). Every figure carries the time it is for.
import { cached, getJson, gridSnapshot } from './sources.js';

const EC = 'https://api.energy-charts.info/v2';
const HOUR = 3600e3, TOO_OLD = 9 * HOUR, LIVE = 45 * 60e3; // live: no older than this, whoever published it
// code, name, where its marker goes, and whether Energy-Charts is asked for its borders: enough countries are asked
// to cover every border once.
export const COUNTRIES = [
  ['de', 'Germany', 51.1, 10.3, 1], ['fr', 'France', 46.7, 2.4, 1], ['it', 'Italy', 42.9, 12.6, 1], ['es', 'Spain', 40.0, -3.6, 1],
  ['pl', 'Poland', 52.2, 19.4, 1], ['se', 'Sweden', 60.8, 15.2, 1], ['no', 'Norway', 61.2, 8.6, 1], ['nl', 'Netherlands', 52.4, 5.5, 1],
  ['be', 'Belgium', 50.6, 4.6, 1], ['ch', 'Switzerland', 46.8, 8.2, 0], ['at', 'Austria', 47.5, 14.4, 1], ['cz', 'Czechia', 49.8, 15.4, 0],
  ['fi', 'Finland', 62.6, 26.0, 1], ['dk', 'Denmark', 56.0, 9.4, 1], ['ua', 'Ukraine', 49.2, 31.2, 1], ['ro', 'Romania', 45.8, 25.0, 1],
  ['gr', 'Greece', 39.4, 21.9, 1], ['pt', 'Portugal', 39.7, -8.2, 0], ['hu', 'Hungary', 47.1, 19.4, 1], ['bg', 'Bulgaria', 42.7, 25.3, 1],
  ['ie', 'Ireland', 53.2, -7.9, 1], ['rs', 'Serbia', 44.2, 20.8, 1], ['sk', 'Slovakia', 48.7, 19.5, 1], ['hr', 'Croatia', 45.4, 16.3, 1],
  ['ba', 'Bosnia & Herz.', 44.2, 17.8, 0], ['si', 'Slovenia', 46.1, 14.8, 0], ['lt', 'Lithuania', 55.3, 23.9, 1], ['lv', 'Latvia', 56.9, 25.3, 0],
  ['ee', 'Estonia', 58.8, 25.6, 1], ['me', 'Montenegro', 42.8, 19.2, 1], ['mk', 'N. Macedonia', 41.6, 21.7, 0], ['lu', 'Luxembourg', 49.7, 6.1, 0],
  ['xk', 'Kosovo', 42.6, 20.9, 0],
].map(([code, name, lat, lon, borders]) => ({ code, name, lat, lon, borders: !!borders }));
// Britain's own figures are live from Elexon. The rest only ever appear at the far end of a border.
const OTHERS = [['gb', 'Britain', 52.8, -1.5], ['al', 'Albania', 41.1, 20.1], ['md', 'Moldova', 47.2, 28.5], ['tr', 'Türkiye', 40.2, 29.5], ['by', 'Belarus', 53.6, 28.0], ['ru', 'Russia', 55.6, 36.0], ['ma', 'Morocco', 34.6, -5.0], ['mt', 'Malta', 35.9, 14.4]].map(([code, name, lat, lon]) => ({ code, name, lat, lon }));
export const PLACES = new Map([...COUNTRIES, ...OTHERS].map((c) => [c.code, c]));
const OWN = new Set(COUNTRIES.map((c) => c.code));
const plain = (s) => String(s).toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
const BY_NAME = new Map([...PLACES.values()].map((c) => [plain(c.name), c.code]));
for (const [n, c] of [['Czech Republic', 'cz'], ['United Kingdom', 'gb'], ['Great Britain', 'gb'], ['UK', 'gb'], ['Bosnia and Herzegovina', 'ba'], ['Bosnia-Herzegovina', 'ba'], ['Bosnia', 'ba'], ['North Macedonia', 'mk'], ['Macedonia', 'mk'], ['Turkey', 'tr'], ['Slovak Republic', 'sk'], ['Republic of Moldova', 'md'], ['Russian Federation', 'ru']]) BY_NAME.set(plain(n), c);
export const codeOf = (name) => BY_NAME.get(plain(name)) || null;

// Reading each source ------------------------------------------------------------------------------------------------
const FUEL_OF = [[/consumption|trading|load|share/i, null], [/nuclear/i, 'nuclear'], [/pumped|battery/i, 'storage'], [/hydro/i, 'hydro'], [/wind/i, 'wind'], [/solar/i, 'solar'], [/coal-derived|fossil gas/i, 'gas'], [/coal|lignite|peat|oil shale/i, 'coal'], [/biomass|waste/i, 'biomass'], [/./, 'other']];
const LABEL = { wind: 'Wind', solar: 'Solar', gas: 'Gas', coal: 'Coal', nuclear: 'Nuclear', biomass: 'Biomass, waste', hydro: 'Hydro', storage: 'Storage', other: 'Other' };
const fuelOf = (name) => FUEL_OF.find(([re]) => re.test(name))[1];
export function mixOf(by) { // { fuel: MW } → largest first, with shares
  const rows = Object.entries(by).map(([key, mw]) => ({ key, label: LABEL[key] || key, mw: Math.max(0, Math.round(mw)) })).filter((m) => m.mw > 0).sort((a, b) => b.mw - a.mw);
  const total = rows.reduce((s, m) => s + m.mw, 0);
  return { mix: rows.map((m) => ({ ...m, pct: (m.mw / total) * 100 })), genMw: total };
}
// Energy-Charts' generation for one country. The newest rows are often only part filled in, so the newest that is
// about as full as the fullest is used. → { at, mix, genMw, demandMw } or null.
export function parsePower(j) {
  const name = new Map((j?.series || []).map((s) => [s.id, s.name])), rows = j?.data || [];
  const count = (r) => Object.entries(r.values).filter(([id, v]) => v != null && !/share|residual/i.test(name.get(id) || id)).length;
  const full = Math.max(0, ...rows.map(count)); if (full < 2) return null;
  const row = rows.findLast((r) => count(r) >= full * 0.85 && Object.entries(r.values).some(([id, v]) => v > 0 && fuelOf(name.get(id) || id))); if (!row) return null;
  const read = (r) => {
    const by = {}; let demand = null, trade = null;
    for (const [id, v] of Object.entries(r.values)) {
      const n = name.get(id) || id; if (v == null) continue;
      if (/^load$/i.test(n)) demand = Math.round(v); else if (/trading/i.test(n)) trade = Math.round(v); // trade: positive is into the country
      const f = fuelOf(n); if (f) by[f] = (by[f] || 0) + v;
    }
    return { by, demand, trade };
  };
  const { by, demand, trade } = read(row), at = Date.parse(row.timestamp);
  // The 24 hours up to then, a point every half hour at most, for the chart.
  const history = []; for (const r of rows) {
    const t = Date.parse(r.timestamp); if (t < at - 24 * HOUR || t > at || count(r) < full * 0.85 || t - (history.at(-1)?.t ?? 0) < 29 * 60e3) continue;
    const h = read(r), p = { t }; for (const [k, v] of Object.entries(h.by)) if (v > 0) p[k] = Math.round(v); if (h.trade > 0) p.imports = h.trade; history.push(p);
  }
  return { at, ...mixOf(by), demandMw: demand, tradeMw: trade, history };
}
// Its borders: positive is into the country asked about. → [{ from, to, mw (from → to), at }]
// Borders not reported yet arrive as exactly 0, not as a gap. So zeros at the end are taken as "not in yet" and the
// reading before them used, with its own time; once they have lasted two and a half hours the border really is idle.
const lastReal = (rows, id) => {
  const known = rows.filter((r) => r.values[id] != null), last = known.at(-1); if (!last || last.values[id] !== 0) return last;
  const real = known.findLast((r) => r.values[id] !== 0); return real && Date.parse(last.timestamp) - Date.parse(real.timestamp) < 2.5 * HOUR ? real : last;
};
export function parseFlows(code, j) {
  const scale = j?.unit === 'MW' ? 1 : 1000, out = [];
  for (const s of j?.series || []) {
    const other = codeOf(s.name); if (!other || other === code) continue;
    const row = lastReal(j.data || [], s.id); if (!row) continue;
    out.push({ from: other, to: code, mw: Math.round(row.values[s.id] * scale), at: Date.parse(row.timestamp) });
  }
  return out;
}
const num = (s) => { const t = String(s ?? '').replace(/[^\d-]/g, ''); return /\d/.test(t) ? Number(t) : null; };
// Statnett's table of the Nordic and Baltic countries now. → Map code → { at, genMw, demandMw, netMw (positive in) }
// This feed now and then sends a figure with most of a country missing (Norway generating 1.2 GW, not 19). So a reading
// is dropped if it means more trade than the country's cables and lines can carry (MW, rounded up), or if the
// generation given by fuel does not add up to the total.
const MOST_TRADE = { no: 10000, se: 12000, dk: 10000, fi: 6000, ee: 3000, lv: 3500, lt: 3500 }, PARTS = ['NuclearData', 'HydroData', 'ThermalData', 'WindData', 'NotSpecifiedData'];
export function parseNordic(j) {
  const out = new Map(), cell = (list, cc) => num((j[list] || []).find((c) => c.countryCode === cc)?.value);
  for (const c of j?.ProductionData || []) {
    const cc = c.countryCode; if (!cc || !PLACES.has(cc.toLowerCase())) continue;
    const genMw = cell('ProductionData', cc), demandMw = cell('ConsumptionData', cc);
    if (genMw == null || demandMw == null) continue;
    const code = cc.toLowerCase(), netMw = cell('NetExchangeData', cc) ?? demandMw - genMw, parts = PARTS.map((p) => cell(p, cc)).filter((x) => x != null);
    if (Math.max(Math.abs(netMw), Math.abs(demandMw - genMw)) > (MOST_TRADE[code] ?? Infinity) || (parts.length && Math.abs(parts.reduce((s, x) => s + x, 0) - genMw) > Math.max(300, genMw * 0.15))) continue;
    out.set(code, { at: j.MeasuredAt, genMw, demandMw, netMw });
  }
  return out;
}
export function parseFrance(r) {
  if (!r || r.consommation == null) return null;
  const v = (k) => Number(r[k]) || 0;
  return { at: Date.parse(r.date_heure), gramsPerKwh: r.taux_co2 ?? null, demandMw: r.consommation, netMw: r.ech_physiques ?? null, ...mixOf({ nuclear: v('nucleaire'), wind: v('eolien'), solar: v('solaire'), hydro: v('hydraulique'), gas: v('gaz'), coal: v('charbon'), other: v('fioul'), biomass: v('bioenergies') }) };
}
export function parseDanish(r) {
  if (!r) return [];
  const sum = {}; for (const [k, mw] of Object.entries(r)) { const m = k.match(/^Exchange_(?:DK[12]|Bornholm)_([A-Z]{2})$/); if (m && mw != null) sum[m[1].toLowerCase()] = (sum[m[1].toLowerCase()] || 0) + mw; }
  const at = Date.parse(r.Minutes1UTC + 'Z');
  return Object.entries(sum).filter(([c]) => PLACES.has(c)).map(([c, mw]) => ({ from: c, to: 'dk', mw: Math.round(mw), at, live: true }));
}
// Britain, from the figures the Grid screen already has.
export function britain(g) {
  if (!g?.totalMw || !g.dataAt) return { country: null, flows: [] };
  const at = Date.parse(g.dataAt), imports = g.mix.find((m) => m.key === 'imports')?.mw || 0;
  const flows = g.interconnectors.filter((i) => i.mw != null).map((i) => ({ from: codeOf(i.country), to: 'gb', mw: Math.round(i.mw), at, live: true })).filter((f) => f.from);
  const { mix, genMw } = mixOf(Object.fromEntries(g.mix.filter((m) => m.key !== 'imports').map((m) => [m.key, m.mw])));
  return { country: { at, mix, mixAt: at, genMw, demandMw: Math.round(g.totalMw - g.exportsMw), netMw: imports || -g.exportsMw }, flows };
}

// Everything known, put together: one figure per border, turned to the way the power is going, a live one winning
// over an older one.
export function combine({ power, flows, nordic = new Map(), france = null, danish = [], gb = { country: null, flows: [] }, whole = () => true }, now = Date.now()) {
  const fresh = (x) => (x && now - x.at < TOO_OLD ? x : null), border = new Map();
  for (const f of [...flows, ...(danish || []), ...gb.flows]) {
    if (!fresh(f)) continue;
    const k = [f.from, f.to].sort().join('-'), was = border.get(k);
    if (!was || (f.live && !was.live) || (!!f.live === !!was.live && f.at >= was.at)) border.set(k, f);
  }
  const lines = [...border.values()].map((f) => ({ ...f, live: !!f.live && now - f.at < LIVE, ...(f.mw < 0 ? { from: f.to, to: f.from, mw: -f.mw } : {}) })).sort((a, b) => b.mw - a.mw);
  const countries = [];
  for (const { code, name, lat, lon } of PLACES.values()) {
    const mine = lines.filter((f) => f.from === code || f.to === code), p = fresh(power.get(code));
    const best = code === 'gb' ? fresh(gb.country) : code === 'fr' ? fresh(france) : fresh(nordic?.get(code));
    if (!mine.length && !p && !best) continue;
    // A country's borders add up to its own net figure only once all of them are known (whole).
    const summed = mine.length && OWN.has(code) && whole(code) ? mine.reduce((s, f) => s + (f.to === code ? f.mw : -f.mw), 0) : null;
    const base = { code, name, lat, lon, live: !!best && now - best.at < LIVE, at: p?.at || (summed != null ? Math.min(...mine.map((f) => f.at)) : null), genMw: p?.genMw ?? null, demandMw: p?.demandMw ?? null, netMw: summed, mix: p?.mix || [], mixAt: p?.at || null };
    countries.push(best ? { ...base, ...best, mixAt: best.mix ? best.at : base.mixAt, netMw: best.netMw ?? summed } : base);
  }
  return { countries, flows: lines };
}

// Asking Energy-Charts, a little at a time ---------------------------------------------------------------------------
const got = { power: new Map(), flows: new Map() };
const due = new Map(), tried = new Set(), asks = { power: 0, flows: 0 }; // due: `kind:code` → when next to ask
let askedAt = 0, started = false, error = null;
async function askNext(kind) {
  const now = Date.now(), at = (c) => due.get(`${kind}:${c}`) || 0;
  const code = COUNTRIES.filter((c) => (kind === 'power' || c.borders) && at(c.code) <= now).map((c) => c.code).sort((a, b) => at(a) - at(b))[0];
  if (!code) return 31e3;
  const key = `${kind}:${code}`, again = (now - askedAt < 2 * HOUR ? 1 : 2.5) * HOUR; // less often while nobody is looking
  asks[kind]++;
  try {
    const r = await fetch(`${EC}/${kind === 'power' ? 'public_power' : 'cbpf'}?country=${code}&start=${Math.floor(now / 1000) - (kind === 'power' ? 28 : 10) * 3600}&end=${Math.floor(now / 1000)}`, { headers: { 'user-agent': 'gridboard/0.1 (desk display)', accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (r.status === 429) return Math.min(600, Math.max(45, Number(r.headers.get('retry-after')) || 60)) * 1000; // too soon: the same one again later
    due.set(key, now + again); tried.add(key);
    if (r.status === 404) return 31e3; // nothing published for this country at the moment
    if (!r.ok) throw new Error(`Energy-Charts answered ${r.status}`);
    const j = await r.json(), v = kind === 'power' ? parsePower(j) : parseFlows(code, j);
    if (kind === 'power' ? v : v.length) got[kind].set(code, v);
    error = null;
  } catch (e) { error = e.message; due.set(key, now + 5 * 60e3); }
  return asks[kind] < 3 ? 2e3 : 31e3; // a short burst is allowed at the start
}
// Runs for as long as the display does: one request of each kind every half minute until all are in, then hourly.
export function startEurope() {
  if (started) return; started = true;
  for (const kind of ['flows', 'power']) { const turn = async () => { const wait = await askNext(kind).catch(() => 60e3); setTimeout(turn, wait).unref?.(); }; turn(); }
}
const nordic = () => cached('eu-nordic', 4 * 60e3, async () => parseNordic(await getJson('https://driftsdata.statnett.no/restapi/ProductionConsumption/GetLatestDetailedOverview')));
const france = () => cached('eu-france', 7 * 60e3, async () => parseFrance((await getJson('https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/eco2mix-national-tr/records?limit=1&order_by=date_heure%20desc&where=nucleaire%20is%20not%20null')).results?.[0]));
const danish = () => cached('eu-danish', 3 * 60e3, async () => parseDanish((await getJson('https://api.energidataservice.dk/dataset/PowerSystemRightNow?limit=1')).records?.[0]));

export async function europeSnapshot(config) {
  // Those asked about their borders told us all of them; the rest are known once everyone else has answered.
  const allIn = COUNTRIES.every((c) => !c.borders || tried.has(`flows:${c.code}`)), whole = (code) => got.flows.has(code) || (allIn && !COUNTRIES.find((c) => c.code === code)?.borders);
  askedAt = Date.now(); startEurope();
  const [n, f, d, g] = await Promise.all([nordic(), france(), danish(), gridSnapshot(config).catch(() => null)]);
  const of = COUNTRIES.length + COUNTRIES.filter((c) => c.borders).length;
  return {
    now: Date.now(), ...combine({ power: got.power, flows: [...got.flows.values()].flat(), nordic: n.value, france: f.value, danish: d.value, gb: britain(g), whole }),
    loading: tried.size < of ? { done: tried.size, of } : null, // all are in about a quarter of an hour after starting
    stale: [n.error && 'nordic', f.error && 'france', d.error && 'denmark', error && 'energy-charts'].filter(Boolean),
  };
}

// One country's Grid screen --------------------------------------------------------------------------------------------
// The same shape as /api/grid gives for Britain, so the same screen draws it.
// Grams of CO2 for each kWh, the figures NESO uses for Britain; hydro, nuclear, wind and solar count as none.
const GRAMS = { coal: 937, gas: 394, biomass: 120, other: 300 };
export const gramsOf = (mix) => { const total = mix.reduce((s, m) => s + m.mw, 0); return total ? Math.round(mix.reduce((s, m) => s + m.mw * (GRAMS[m.key] || 0), 0) / total) : null; };
export function gridOf(code, snapshot, power, france) {
  const c = snapshot.countries.find((x) => x.code === code); if (!c) return null;
  // The mix and the trade beside it are of the same moment: scheduled trade with an hourly mix, metered with a live one.
  const own = c.mix, scheduled = !!power && c.mixAt === power.at && power.tradeMw != null, trade = scheduled ? power.tradeMw : c.netMw, rows = own.map(({ key, label, mw }) => ({ key, label, mw }));
  if (own.length && trade > 0) rows.push({ key: 'imports', label: 'Net import', mw: trade });
  const totalMw = rows.reduce((s, m) => s + m.mw, 0), flows = snapshot.flows.filter((f) => f.from === code || f.to === code);
  return {
    code, name: c.name, live: c.live, at: c.at, dataAt: c.mixAt, demandMw: c.demandMw, genMw: c.genMw, ...(scheduled && c.at === c.mixAt ? { netMw: trade, scheduled } : { netMw: c.netMw, scheduled: false }), totalMw, // beside a live demand figure, the live exchange
    mix: rows.map((m) => ({ ...m, pct: (m.mw / totalMw) * 100 })).sort((a, b) => b.mw - a.mw),
    interconnectors: flows.map((f) => ({ country: PLACES.get(f.from === code ? f.to : f.from).name, mw: f.to === code ? f.mw : -f.mw, at: f.at, live: f.live, links: [] })),
    carbon: { national: !own.length ? null : code === 'fr' && france?.gramsPerKwh != null ? { actual: france.gramsPerKwh, source: 'RTE' } : { estimate: gramsOf(own) }, region: null },
    zone: zoneOf(code), history: power?.history || [], embeddedWindMw: 0, weather: null, stale: snapshot.stale || [], loading: snapshot.loading || null,
  };
}
export async function countryGrid(code, config) {
  if (!OWN.has(code)) return null;
  const snapshot = await europeSnapshot(config); return gridOf(code, snapshot, got.power.get(code), code === 'fr' ? (await france()).value : null);
}
// The mains frequency is the same everywhere on one connected grid. Ireland's own is not published; Belarus and
// Russia are on another. Denmark is on two: this gives the one for Jutland.
const ZONES = { continental: { name: 'Continental Europe', normal: 0.05 }, nordic: { name: 'Nordic', normal: 0.1 } };
export const zoneOf = (code) => (['no', 'se', 'fi'].includes(code) ? 'nordic' : ['gb', 'ie', 'by', 'ru'].includes(code) || !PLACES.has(code) ? null : 'continental');
export function thin(points, everyMs = 15e3) { const out = []; for (const p of points) if (p.hz > 45 && p.hz < 55 && p.t - (out.at(-1)?.t ?? 0) >= everyMs) out.push(p); const last = points.at(-1); if (last && out.length && out.at(-1).t !== last.t && last.hz > 45 && last.hz < 55) out.push(last); return out; }
let nordicHz = [];
// New readings after the ones held; the held ones are dropped if too old, or if there is a hole between.
export function joinHz(held, fresh, from) {
  const last = held.at(-1)?.t ?? 0, first = fresh[0]?.t ?? 0; if (!fresh.length) return held.filter((p) => p.t >= from);
  return thin([...(first - last > 90e3 ? [] : held.filter((p) => p.t >= from)), ...fresh.filter((p) => p.t > last || first - last > 90e3)]);
}
export async function countryFrequency(code) {
  const zone = zoneOf(code); if (!zone) return { zone: null, latest: null, points: [] };
  const from = Date.now() - 22 * 60e3;
  const h = zone === 'nordic'
    ? await cached('hz-nordic', 14e3, async () => {
      // Statnett gives only the last minute, so the 20 minutes build up here while the screen is looking.
      const j = await getJson(`https://driftsdata.statnett.no/restapi/Frequency/BySecond?From=${from}`), minute = j.Measurements.map((hz, i) => ({ t: j.StartPointUTC + i * j.PeriodTickMs, hz }));
      return nordicHz = joinHz(nordicHz, minute, from);
    })
    : await cached('hz-continental', 31e3, async () => { const j = await getJson(`${EC}/frequency?region=DE-Freiburg&start=${Math.floor(from / 1000)}&end=${Math.floor(Date.now() / 1000)}`); return thin(j.data.filter((r) => r.values.frequency != null).map((r) => ({ t: Date.parse(r.timestamp), hz: r.values.frequency }))); });
  const points = h.value || []; return { zone: ZONES[zone].name + (code === 'dk' ? ' (west)' : ''), normal: ZONES[zone].normal, latest: points.at(-1) || null, points, stale: !!h.error };
}
