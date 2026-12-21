// Builds server/data/europe.json, the country outlines for the Europe screen, from Natural Earth's 1:50m countries
// (public domain). Run on a laptop, once: node scripts/build-europe.mjs <ne_50m_admin_0_countries.geojson>
// The file is from github.com/nvkelso/natural-earth-vector (geojson/). Output: [{ id, rings: [[lat, lon, …]] }].
import { readFileSync, writeFileSync } from 'node:fs';
const src = process.argv[2]; if (!src) { console.error('Give the path of ne_50m_admin_0_countries.geojson'); process.exit(1); }
const BOX = { w: -40, e: 66, s: 30, n: 73 };
// Cuts a ring down to the box, one side at a time.
function clip(ring) {
  const sides = [[(p) => p[0] >= BOX.w, 0, BOX.w], [(p) => p[0] <= BOX.e, 0, BOX.e], [(p) => p[1] >= BOX.s, 1, BOX.s], [(p) => p[1] <= BOX.n, 1, BOX.n]];
  let out = ring;
  for (const [inside, k, v] of sides) {
    const next = [];
    out.forEach((b, i) => {
      const a = out[(i || out.length) - 1], cross = () => { const t = (v - a[k]) / (b[k] - a[k]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
      if (inside(b)) { if (!inside(a)) next.push(cross()); next.push(b); } else if (inside(a)) next.push(cross());
    });
    out = next; if (!out.length) break;
  }
  return out;
}
const area = (r) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const out = [];
for (const f of JSON.parse(readFileSync(src, 'utf8')).features) {
  const id = (f.properties.ISO_A2_EH !== '-99' ? f.properties.ISO_A2_EH : f.properties.ADM0_A3 === 'KOS' ? 'XK' : f.properties.ADM0_A3).toLowerCase();
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const rings = polys.map((p) => clip(p[0].slice(0, -1))).filter((r) => r.length > 2 && area(r) > 0.02).map((r) => r.flatMap(([lon, lat]) => [Math.round(lat * 100) / 100, Math.round(lon * 100) / 100]));
  if (rings.length) out.push({ id, rings });
}
writeFileSync(new URL('../server/data/europe.json', import.meta.url), JSON.stringify(out));
console.log(out.length, 'countries:', out.map((c) => c.id).join(' '));
