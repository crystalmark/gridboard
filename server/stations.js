import { GEO } from './national.js';
// Stations the display can be pointed at by name. Any other station works by its three-letter code.
export const STATIONS = Object.entries({
  SKI: 'Skipton', LDS: 'Leeds', BDQ: 'Bradford Forster Square', BDI: 'Bradford Interchange', KEI: 'Keighley', SHY: 'Shipley',
  BIY: 'Bingley', SAE: 'Saltaire', ILK: 'Ilkley', SON: 'Steeton & Silsden', CEY: 'Cononley', GGV: 'Gargrave', HLD: 'Hellifield',
  SET: 'Settle', CAR: 'Carlisle', LAN: 'Lancaster', MCM: 'Morecambe', YRK: 'York', HGT: 'Harrogate', MAN: 'Manchester Piccadilly',
  MCV: 'Manchester Victoria', KGX: 'London Kings Cross', EUS: 'London Euston', STP: 'London St Pancras', EDB: 'Edinburgh',
  GLC: 'Glasgow Central', NCL: 'Newcastle', SCA: 'Scarborough', WTB: 'Whitby', HUL: 'Hull', SHF: 'Sheffield', PRE: 'Preston',
  LIV: 'Liverpool Lime Street', DON: 'Doncaster', HUD: 'Huddersfield', HFX: 'Halifax', WKF: 'Wakefield Westgate', DAR: 'Darlington',
  MBR: 'Middlesbrough', APP: 'Appleby', RHD: 'Ribblehead', CFL: 'Crossflatts', GSY: 'Guiseley', BHM: 'Birmingham New Street',
  BPN: 'Blackpool North', KSW: 'Kirkby Stephen', HIR: 'Horton-in-Ribblesdale', DNT: 'Dent', GSD: 'Garsdale', BEN: 'Bentham',
  GIG: 'Giggleswick', LPR: 'Long Preston', MNN: 'Menston', BUW: 'Burley-in-Wharfedale', BEY: 'Ben Rhydding', BLD: 'Baildon',
  FZH: 'Frizinghall', KLF: 'Kirkstall Forge', APY: 'Apperley Bridge',
}).map(([crs, name]) => ({ crs, name }));

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// "leeds" → Leeds; "LDS" → Leeds; an unknown three-letter code is passed through to be checked against the live feed.
export function findStation(q) {
  const s = String(q || '').trim();
  if (!s) return { matches: [] };
  const byCode = STATIONS.find((x) => x.crs === s.toUpperCase());
  if (byCode) return { station: byCode };
  const n = norm(s);
  const exact = STATIONS.find((x) => norm(x.name) === n);
  if (exact) return { station: exact };
  const matches = STATIONS.filter((x) => norm(x.name).includes(n));
  if (matches.length === 1) return { station: matches[0] };
  if (!matches.length) { // not one of the well-known ones: any station in Britain, by its full name or its code
    const g = GEO.find((x) => x[4] && norm(x[1]) === n) || (/^[A-Za-z]{3}$/.test(s) && GEO.find((x) => x[4] === s.toUpperCase()));
    if (g) return { station: { crs: g[4], name: g[1] } };
    const some = GEO.filter((x) => x[4] && norm(x[1]).includes(n)).map((x) => ({ crs: x[4], name: x[1] }));
    if (some.length === 1) return { station: some[0] };
    if (some.length && some.length <= 8) return { matches: some };
  }
  if (!matches.length && /^[A-Za-z]{3}$/.test(s)) return { station: { crs: s.toUpperCase(), name: s.toUpperCase() }, unverified: true };
  return { matches };
}
