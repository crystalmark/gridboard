// Builds the two reference files the power map needs, from open data. Run by hand when they want refreshing:
//   node scripts/build-power.mjs
// server/data/plants.json   power stations and wind farms: name, place, fuel, capacity and their Elexon unit ids
// server/data/regions.json  the 14 electricity regions as simplified outlines, numbered as the Carbon Intensity API does
//
// Sources: Power Station Dictionary (OSUKED, MIT) for which units make up which station and where it is;
// Elexon BMRS for each unit's fuel and capacity; NESO "GB DNO Licence Areas" (NESO Open Data Licence) for the outlines.
import { writeFileSync } from 'node:fs';

const DICT = 'https://raw.githubusercontent.com/OSUKED/Power-Station-Dictionary/main/data';
const AREAS = 'https://api.neso.energy/dataset/0e377f16-95e9-4c15-a1fc-49e06a39cfa0/resource/1c6a7dc0-1b6c-443a-bc67-5f7125649434/download/gb-dno-license-areas-20240503-as-geojson.geojson';
const get = async (url) => { const r = await fetch(url, { headers: { 'user-agent': 'gridboard-build/0.1' } }); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r; };

// Stations built since the dictionary was last updated, placed by hand (to the nearest few miles). `units` matches unit ids.
const NEWER = [
  ['Keadby 2', 53.594, -0.754, /^KEAD-2$/], ['Seagreen', 56.59, -1.76, /^SGRWO-/], ['Tees Renewable Energy Plant', 54.605, -1.155, /^TSREP-/],
  ['Neart na Gaoithe', 56.27, -2.25, /^NNGAO-/], ['Hornsea 2', 53.94, 1.69, /^HOWBO-/], ['Dogger Bank A', 54.77, 1.91, /^DBAWO-/],
  ['Dogger Bank B', 54.98, 1.68, /^DBBWO-/], ['Moray West', 58.1, -3.1, /^MOWWO-/], ['Viking', 60.31, -1.27, /^VKNGW-/],
  ['Coalburn battery', 55.59, -3.89, /^COALB-/], ['Blackhillock battery', 57.52, -2.95, /^BLHLB-/], ['Pillswood battery', 53.78, -0.44, /^PILLB-/],
  ['Thurrock battery', 51.47, 0.39, /^THURB-/], ['South Kyle', 55.33, -4.33, /^SOKYW-/], ['Wilton battery', 54.59, -1.1, /^LIONB-/],
];
const FUEL = { CCGT: 'gas', OCGT: 'gas', NUCLEAR: 'nuclear', BIOMASS: 'biomass', NPSHYD: 'hydro', PS: 'storage', WIND: 'wind', OTHER: 'other', OIL: 'other', BATTERY: 'battery' }; // coal units are all closed: left out

function csv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (const ch of text.replace(/^\uFEFF/, '')) {
    if (quoted) { if (ch === '"') quoted = false; else cell += ch; } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

// British National Grid eastings and northings to latitude and longitude (Ordnance Survey's published method).
function toLatLon(E, N) {
  const a = 6377563.396, b = 6356256.909, F0 = 0.9996012717, lat0 = (49 * Math.PI) / 180, lon0 = (-2 * Math.PI) / 180, N0 = -100000, E0 = 400000;
  const e2 = 1 - (b * b) / (a * a), n = (a - b) / (a + b);
  let lat = lat0, M = 0;
  do {
    lat = (N - N0 - M) / (a * F0) + lat;
    const d = lat - lat0, s = lat + lat0;
    M = b * F0 * ((1 + n + (5 / 4) * n * n + (5 / 4) * n ** 3) * d - (3 * n + 3 * n * n + (21 / 8) * n ** 3) * Math.sin(d) * Math.cos(s)
      + ((15 / 8) * n * n + (15 / 8) * n ** 3) * Math.sin(2 * d) * Math.cos(2 * s) - (35 / 24) * n ** 3 * Math.sin(3 * d) * Math.cos(3 * s));
  } while (N - N0 - M >= 0.00001);
  const sin = Math.sin(lat), cos = Math.cos(lat), tan = Math.tan(lat);
  const nu = (a * F0) / Math.sqrt(1 - e2 * sin * sin), rho = (a * F0 * (1 - e2)) / (1 - e2 * sin * sin) ** 1.5, eta2 = nu / rho - 1;
  const dE = E - E0;
  const VII = tan / (2 * rho * nu), VIII = (tan / (24 * rho * nu ** 3)) * (5 + 3 * tan * tan + eta2 - 9 * tan * tan * eta2);
  const IX = (tan / (720 * rho * nu ** 5)) * (61 + 90 * tan * tan + 45 * tan ** 4);
  const X = 1 / (cos * nu), XI = (1 / (cos * 6 * nu ** 3)) * (nu / rho + 2 * tan * tan);
  const XII = (1 / (cos * 120 * nu ** 5)) * (5 + 28 * tan * tan + 24 * tan ** 4), XIIA = (1 / (cos * 5040 * nu ** 7)) * (61 + 662 * tan * tan + 1320 * tan ** 4 + 720 * tan ** 6);
  const la = lat - VII * dE * dE + VIII * dE ** 4 - IX * dE ** 6, lo = lon0 + X * dE - XI * dE ** 3 + XII * dE ** 5 - XIIA * dE ** 7;
  // From the Airy 1830 shape (OSGB36) to WGS84: to x, y, z, shift and turn, and back.
  const xyz = (p, l, A, B) => { const E2 = 1 - (B * B) / (A * A), v = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2); return [v * Math.cos(p) * Math.cos(l), v * Math.cos(p) * Math.sin(l), (1 - E2) * v * Math.sin(p)]; };
  const [x1, y1, z1] = xyz(la, lo, a, b);
  const sec = Math.PI / 648000, tx = 446.448, ty = -125.157, tz = 542.06, s = -20.4894e-6, rx = 0.1502 * sec, ry = 0.247 * sec, rz = 0.8421 * sec;
  const x = tx + (1 + s) * x1 - rz * y1 + ry * z1, y = ty + rz * x1 + (1 + s) * y1 - rx * z1, z = tz - ry * x1 + rx * y1 + (1 + s) * z1;
  const A = 6378137, B = 6356752.3142, E2 = 1 - (B * B) / (A * A), p = Math.hypot(x, y);
  let phi = Math.atan2(z, p * (1 - E2));
  for (let i = 0; i < 6; i++) { const v = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2); phi = Math.atan2(z + E2 * v * Math.sin(phi), p); }
  return [(phi * 180) / Math.PI, (Math.atan2(y, x) * 180) / Math.PI];
}

// Fewer points along a line while staying within `tol` metres of it (Douglas and Peucker's method).
function simplify(ring, tol) {
  const keep = new Uint8Array(ring.length); keep[0] = keep[ring.length - 1] = 1;
  // An outline ends where it starts, so it is first cut in two at the point furthest from that start.
  let far0 = 0, d0 = 0; ring.forEach(([x, y], i) => { const d = Math.hypot(x - ring[0][0], y - ring[0][1]); if (d > d0) { d0 = d; far0 = i; } });
  keep[far0] = 1;
  const stack = [[0, far0], [far0, ring.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop(); let far = -1, best = tol;
    const [ax, ay] = ring[i], [bx, by] = ring[j], len = Math.hypot(bx - ax, by - ay) || 1;
    for (let k = i + 1; k < j; k++) { const d = Math.abs((bx - ax) * (ay - ring[k][1]) - (ax - ring[k][0]) * (by - ay)) / len; if (d > best) { best = d; far = k; } }
    if (far > 0) { keep[far] = 1; stack.push([i, far], [far, j]); }
  }
  return ring.filter((_, i) => keep[i]);
}
const area = (ring) => Math.abs(ring.reduce((s, [x, y], i) => { const [x2, y2] = ring[(i + 1) % ring.length]; return s + x * y2 - x2 * y; }, 0)) / 2;

async function regions() {
  // The Carbon Intensity API's region numbers, by the letter each licence area is known by.
  const NUMBER = { P: 1, N: 2, G: 3, F: 4, M: 5, D: 6, K: 7, E: 8, B: 9, A: 10, L: 11, H: 12, C: 13, J: 14 };
  const NAMES = { 1: 'North Scotland', 2: 'South Scotland', 3: 'North West England', 4: 'North East England', 5: 'Yorkshire', 6: 'North Wales & Merseyside', 7: 'South Wales', 8: 'West Midlands', 9: 'East Midlands', 10: 'East England', 11: 'South West England', 12: 'South England', 13: 'London', 14: 'South East England' };
  const geo = await (await get(AREAS)).json();
  return geo.features.map((f) => {
    const id = NUMBER[f.properties.Name.replace('_', '')];
    const polys = (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates]).map((p) => p[0]); // outer edges only
    const rings = polys.filter((r) => area(r) > 12e6).map((r) => simplify(r, 700)).filter((r) => r.length >= 4)
      .map((r) => r.flatMap(([e, n]) => toLatLon(e, n).map((v) => +v.toFixed(3))));
    return { id, name: NAMES[id], operator: f.properties.DNO_Full, rings };
  }).sort((a, b) => a.id - b.id);
}

async function plants() {
  const [ids, locs, units] = await Promise.all([
    get(`${DICT}/dictionary/ids.csv`).then((r) => r.text()).then(csv),
    get(`${DICT}/linked-datapackages/plant-locations/plant-locations.csv`).then((r) => r.text()).then(csv),
    get('https://data.elexon.co.uk/bmrs/api/v1/reference/bmunits/all').then((r) => r.json()),
  ]);
  const ref = new Map(units.filter((u) => u.nationalGridBmUnit).map((u) => [u.nationalGridBmUnit, u]));
  const at = new Map(locs.filter((l) => l.latitude).map((l) => [l.dictionary_id, [+l.latitude, +l.longitude]]));
  const make = (name, lat, lon, list) => {
    const known = list.filter((u) => ref.has(u) && ref.get(u).fuelType !== 'COAL'); if (!known.length) return null;
    name = name.replace(/\s*-\s*$/, '').replace(/ (Power Station|Generator|G)$/i, '').trim();
    const count = {}; for (const u of known) { const f = FUEL[ref.get(u).fuelType]; if (f) count[f] = (count[f] || 0) + (+ref.get(u).generationCapacity || 1); }
    let fuel = Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0]; if (!fuel) return null;
    if (/ battery$/i.test(name)) fuel = 'battery'; // Elexon files grid batteries under "other"
    const cap = Math.round(known.reduce((s, u) => s + Math.max(0, +ref.get(u).generationCapacity || 0), 0));
    return { name, lat: +lat.toFixed(3), lon: +lon.toFixed(3), fuel, cap, units: known };
  };
  const out = [], taken = new Set();
  for (const p of ids) {
    const where = at.get(p.dictionary_id); if (!where) continue;
    const made = make(p.name, where[0], where[1], p.ngc_bmu_id.split(',').map((s) => s.trim()).filter(Boolean));
    if (made) { out.push(made); made.units.forEach((u) => taken.add(u)); }
  }
  for (const [name, lat, lon, match] of NEWER) {
    const made = make(name, lat, lon, [...ref.keys()].filter((u) => match.test(u) && !taken.has(u)));
    if (made) out.push(made);
  }
  return out.sort((a, b) => b.cap - a.cap);
}

const dir = new URL('../server/data/', import.meta.url);
const [r, p] = await Promise.all([regions(), plants()]);
writeFileSync(new URL('regions.json', dir), JSON.stringify(r));
writeFileSync(new URL('plants.json', dir), JSON.stringify(p));
console.log(`${r.length} regions, ${r.reduce((s, x) => s + x.rings.length, 0)} outlines, ${r.reduce((s, x) => s + x.rings.reduce((t, g) => t + g.length / 2, 0), 0)} points`);
console.log(`${p.length} stations: ${Object.entries(p.reduce((c, x) => ({ ...c, [x.fuel]: (c[x.fuel] || 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(', ')}`);
