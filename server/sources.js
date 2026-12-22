// Live grid data, fetched by the Pi and cached so the screen (and any side gadget) reads one tidy document.
// Every source is cached on its own; when one fails the last good value is served and named in `stale`.
export const ELEXON = 'https://data.elexon.co.uk/bmrs/api/v1';
export const CARBON = 'https://api.carbonintensity.org.uk';
const UA = { 'user-agent': 'gridboard/0.1 (desk display)', accept: 'application/json' };

const cache = new Map();
// Keys that carry a date, a half-hour or a place are asked for once and never again: anything not asked for in a
// good while is dropped, so the cache stays the size of what the screen is using however long the display runs.
export function sweep(now = Date.now()) {
  for (const [k, h] of cache) if (!h.pending && now - (h.usedAt || 0) > Math.max(30 * 60_000, 3 * (h.ttl || 0))) cache.delete(k);
  return cache.size;
}
export async function cached(key, ttlMs, fn) {
  const hit = cache.get(key) || {};
  hit.ttl = ttlMs; hit.usedAt = Date.now();
  if (!cache.has(key)) sweep();
  if (hit.at && Date.now() - hit.at < ttlMs) return hit;
  if (hit.retryAt > Date.now()) return hit; // a source that just failed is left alone for a moment
  if (!hit.pending) {
    hit.pending = fn().then((value) => { Object.assign(hit, { value, at: Date.now(), error: null }); })
      .catch((e) => { hit.error = e.message; hit.at = hit.value === undefined ? 0 : hit.at; hit.retryAt = Date.now() + 20_000; })
      .finally(() => { hit.pending = null; });
    cache.set(key, hit);
  }
  // First load waits; afterwards a refresh in flight never holds the screen up.
  if (hit.value === undefined) await hit.pending;
  return hit;
}
export const getJson = async (url) => {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r.json();
};
export const iso = (d) => new Date(d).toISOString().replace(/\.\d+Z$/, 'Z');

export const FUELS = [
  { key: 'wind', label: 'Wind', codes: ['WIND'] },
  { key: 'solar', label: 'Solar', codes: [] },
  { key: 'gas', label: 'Gas', codes: ['CCGT', 'OCGT'] },
  { key: 'nuclear', label: 'Nuclear', codes: ['NUCLEAR'] },
  { key: 'biomass', label: 'Biomass', codes: ['BIOMASS'] },
  { key: 'hydro', label: 'Hydro', codes: ['NPSHYD'] },
  { key: 'storage', label: 'Pumped storage', codes: ['PS'] },
  { key: 'imports', label: 'Imports', codes: [] },
  { key: 'other', label: 'Other', codes: ['OTHER', 'OIL', 'COAL'] },
];
export const LINKS = {
  INTFR: ['IFA', 'France'], INTIFA2: ['IFA2', 'France'], INTELEC: ['ElecLink', 'France'],
  INTNED: ['BritNed', 'Netherlands'], INTNEM: ['Nemo Link', 'Belgium'], INTNSL: ['North Sea Link', 'Norway'],
  INTVKL: ['Viking Link', 'Denmark'], INTIRL: ['Moyle', 'Ireland'], INTEW: ['East–West', 'Ireland'], INTGRNL: ['Greenlink', 'Ireland'],
};

// rows: [{ fuelType, generation }] for one moment. Returns the mix (MW per fuel), flows per country and the total.
export function buildMix(rows, solarMw = 0, embeddedWindMw = 0) {
  const by = Object.fromEntries(rows.map((r) => [r.fuelType, r.generation]));
  const countries = {};
  let net = 0;
  for (const [code, [name, country]] of Object.entries(LINKS)) {
    const mw = by[code] ?? null, c = (countries[country] ||= { country, mw: null, links: [] }); // null: not in the feed, which is not the same as 0
    if (mw != null) { net += mw; c.mw = (c.mw ?? 0) + mw; }
    c.links.push({ name, mw });
  }
  const mix = FUELS.map((f) => ({
    key: f.key, label: f.label,
    mw: Math.max(0, Math.round(f.key === 'solar' ? solarMw : f.key === 'imports' ? net : f.codes.reduce((s, c) => s + (by[c] || 0), 0) + (f.key === 'wind' ? embeddedWindMw : 0))),
  }));
  const totalMw = mix.reduce((s, m) => s + m.mw, 0);
  for (const m of mix) m.pct = totalMw ? (m.mw / totalMw) * 100 : 0;
  const order = ['Norway', 'Denmark', 'Netherlands', 'Belgium', 'France', 'Ireland'];
  return { mix, totalMw, exportsMw: Math.max(0, -Math.round(net)), interconnectors: order.map((c) => countries[c]).filter(Boolean) };
}

export const latestFuel = () => cached('fuelinst', 90_000, async () => {
  const { data } = await getJson(`${ELEXON}/datasets/FUELINST?format=json`);
  const latest = data.reduce((m, r) => (r.startTime > m ? r.startTime : m), '');
  return { at: latest, rows: data.filter((r) => r.startTime === latest) };
});
const solar = () => cached('pvlive', 5 * 60_000, async () => {
  const j = await getJson('https://api.pvlive.uk/pvlive/api/v4/gsp/0');
  return { at: j.data[0][1], mw: j.data[0][2] || 0 };
});
// Wind farms on local networks are not metered with the rest: NESO publishes a half-hourly estimate for them, which is
// added to the wind figure so that demand matches what the country is using. Each figure is stamped at its half hour's end.
const HALF_HOUR = 30 * 60e3;
const NESO = 'https://api.neso.energy/api/3/action';
const embeddedArchive = () => cached('embedded:id', 24 * 3600e3, async () => {
  const { result } = await getJson(`${NESO}/package_show?id=embedded-wind-and-solar-forecasts`);
  const id = result.resources.find((r) => r.name.endsWith(`Archive ${new Date().getUTCFullYear()}`))?.id; if (!id) throw new Error('no archive for this year');
  return id;
});
const embedded = () => cached('embedded', 15 * 60_000, async () => {
  const id = (await embeddedArchive()).value; if (!id) throw new Error('embedded wind archive not found');
  const day = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 10);
  // The archive keeps every forecast ever made for each half hour: the newest of each is wanted.
  const sql = `SELECT DISTINCT ON ("DATE_GMT","TIME_GMT") "DATE_GMT","TIME_GMT","EMBEDDED_WIND_FORECAST" FROM "${id}" WHERE "DATE_GMT" >= '${day(-36 * 3600e3)}' AND "DATE_GMT" <= '${day(24 * 3600e3)}' ORDER BY "DATE_GMT","TIME_GMT","_id" DESC`;
  const { result } = await getJson(`${NESO}/datastore_search_sql?sql=${encodeURIComponent(sql)}`);
  const at = new Map(result.records.map((r) => [Date.parse(`${r.DATE_GMT.slice(0, 10)}T${r.TIME_GMT}:00Z`), r.EMBEDDED_WIND_FORECAST || 0]));
  if (!at.size) throw new Error('no embedded wind figures');
  return at;
});
export const embeddedAt = (at, t) => at?.get(Math.floor(new Date(t).getTime() / HALF_HOUR) * HALF_HOUR + HALF_HOUR) || 0;
const carbonNational = () => cached('ci', 5 * 60_000, async () => (await getJson(`${CARBON}/intensity`)).data[0]);
const carbonRegion = (pc) => cached(`ci:${pc}`, 5 * 60_000, async () => {
  const d = (await getJson(`${CARBON}/regional/postcode/${encodeURIComponent(pc)}`)).data[0];
  return { name: d.shortname, intensity: d.data[0].intensity, mix: d.data[0].generationmix };
});
const history = () => cached('history', 10 * 60_000, async () => {
  const end = new Date(), start = new Date(end - 24 * 3600e3);
  const [gen, pv, emb] = await Promise.all([
    getJson(`${ELEXON}/generation/outturn/summary?startTime=${iso(start)}&endTime=${iso(end)}&includeNegativeGeneration=true&format=json`),
    getJson(`https://api.pvlive.uk/pvlive/api/v4/gsp/0?start=${iso(start)}&end=${iso(end)}`).catch(() => ({ data: [] })),
    embedded().then((h) => h.value),
  ]);
  // PV_Live gives one figure per half hour, stamped at its end; Elexon's points are finer and stamped at their start.
  const sun = new Map(pv.data.map(([, t, mw]) => [new Date(t).getTime(), mw || 0]));
  const HALF = 30 * 60e3;
  const newest = Math.max(0, ...sun.keys()); // the half hour in progress has no figure yet: carry the last one
  return gen.map((p) => {
    const m = buildMix(p.data, sun.get(Math.floor(new Date(p.startTime).getTime() / HALF) * HALF + HALF) ?? (new Date(p.startTime).getTime() >= newest - HALF ? sun.get(newest) : 0) ?? 0, embeddedAt(emb, p.startTime));
    return { t: p.startTime, ...Object.fromEntries(m.mix.map((x) => [x.key, x.mw])) };
  });
});
const weather = (place) => cached(`wx:${place.lat},${place.lon}`, 10 * 60_000, async () => {
  const j = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,weather_code&wind_speed_unit=mph`);
  const c = j.current;
  return { tempC: c.temperature_2m, windMph: c.wind_speed_10m, windDeg: c.wind_direction_10m, cloudPct: c.cloud_cover, rainMm: c.precipitation, code: c.weather_code };
});

// The carbon service is sometimes down for hours. The national figure is then estimated the way NESO works it out:
// each source's output times its published grams of CO2 per kWh (api.carbonintensity.org.uk/intensity/factors),
// over everything generated and imported. The Belgian, Norwegian and Danish cables are not in that list: theirs are
// approximate. Regional figures cannot be estimated (output is not published by region).
const GRAMS = { CCGT: 394, OCGT: 651, COAL: 937, OIL: 935, BIOMASS: 120, OTHER: 300, NUCLEAR: 0, WIND: 0, NPSHYD: 0, PS: 0 };
const GRAMS_FROM = { France: 53, Netherlands: 474, Ireland: 458, Belgium: 180, Norway: 10, Denmark: 150 };
export function estimateCarbon(rows, solarMw = 0, embeddedWindMw = 0) {
  let mw = solarMw + embeddedWindMw, grams = 0;
  for (const r of rows) {
    const g = r.fuelType in GRAMS ? GRAMS[r.fuelType] : GRAMS_FROM[LINKS[r.fuelType]?.[1]], out = r.generation || 0;
    if (g == null || out <= 0) continue; // an export, or something not counted
    mw += out; grams += out * g;
  }
  return mw > 0 ? Math.round(grams / mw) : null;
}

export async function gridSnapshot(config) {
  const parts = { fuel: latestFuel(), solar: solar(), carbon: carbonNational(), embedded: embedded(), region: carbonRegion(config.postcode), history: history(), weather: weather(config.place) };
  const got = Object.fromEntries(await Promise.all(Object.entries(parts).map(async ([k, p]) => [k, await p])));
  const stale = Object.entries(got).filter(([, h]) => h.error).map(([k]) => k);
  const v = (k) => got[k].value;
  const embeddedWindMw = v('fuel') ? embeddedAt(v('embedded'), v('fuel').at) : 0;
  const m = v('fuel') ? buildMix(v('fuel').rows, v('solar')?.mw || 0, embeddedWindMw) : null;
  return {
    generatedAt: new Date().toISOString(),
    dataAt: v('fuel')?.at || null,
    ...(m || { mix: [], totalMw: 0, exportsMw: 0, interconnectors: [] }),
    embeddedWindMw,
    carbon: { national: v('carbon')?.intensity || (v('fuel') ? { forecast: null, actual: null, index: null, estimate: estimateCarbon(v('fuel').rows, v('solar')?.mw || 0, embeddedWindMw) } : null), region: v('region') ? { name: v('region').name, ...v('region').intensity } : null },
    history: v('history') || [],
    weather: v('weather') ? { place: config.place.name, ...v('weather') } : null,
    stale,
  };
}

export async function frequency() {
  const h = await cached('freq', 14_000, async () => {
    const to = new Date(), from = new Date(to - 20 * 60e3);
    const { data } = await getJson(`${ELEXON}/system/frequency?from=${iso(from)}&to=${iso(to)}&format=json`);
    return data.map((d) => ({ t: d.measurementTime, hz: d.frequency })).sort((a, b) => (a.t < b.t ? -1 : 1));
  });
  const points = h.value || [];
  return { latest: points.at(-1) || null, points, stale: !!h.error };
}
