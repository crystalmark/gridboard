// Builds server/data/world.json, the light country outlines the globe is drawn from, from Natural Earth's 1:50m
// countries (public domain). Run on a laptop, once: node scripts/build-world.mjs <ne_50m_admin_0_countries.geojson>
// Every point is moved to a coarse grid (finer in Europe, which the globe zooms into) and repeats are dropped, so two
// countries still share the same border. Output: [{ id, name, rings: [[lat, lon, …]] }].
import { readFileSync, writeFileSync } from 'node:fs';
const src = process.argv[2]; if (!src) { console.error('Give the path of ne_50m_admin_0_countries.geojson'); process.exit(1); }
const area = (r) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const europe = ([lon, lat]) => lon > -26 && lon < 46 && lat > 34 && lat < 72;
const snap = (v, g) => Math.round(Math.round(v / g) * g * 10) / 10;
const out = []; let points = 0;
for (const f of JSON.parse(readFileSync(src, 'utf8')).features) {
  const p = f.properties, id = (p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH : p.ADM0_A3 === 'KOS' ? 'XK' : p.ADM0_A3).toLowerCase();
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates, rings = [];
  for (const [outer] of polys) {
    const ring = [];
    for (const pt of outer.slice(0, -1)) { const g = europe(pt) ? 0.2 : 0.5, q = [snap(pt[0], g), snap(pt[1], g)], l = ring.at(-1); if (!l || l[0] !== q[0] || l[1] !== q[1]) ring.push(q); }
    // A point part way along a straight line adds nothing.
    const kept = ring.filter((b, i) => { const a = ring[(i || ring.length) - 1], c = ring[(i + 1) % ring.length]; return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-6; });
    if (kept.length > 2 && area(kept) > (europe(kept[0]) ? 0.1 : 0.6)) { rings.push(kept.flatMap(([lon, lat]) => [lat, lon])); points += kept.length; }
  }
  if (rings.length) out.push({ id, name: p.NAME, rings });
}
const file = JSON.stringify(out); writeFileSync(new URL('../server/data/world.json', import.meta.url), file);
console.log(`${out.length} countries, ${points} points, ${Math.round(file.length / 1024)} KB`);
