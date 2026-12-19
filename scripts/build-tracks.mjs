#!/usr/bin/env node
// Builds server/data/tracks.json: Britain's main and branch railway lines, simplified, for the train maps.
// Source: OpenStreetMap through the public Overpass API (© OpenStreetMap contributors, ODbL). The public servers
// are often busy, so this goes tile by tile, waits and retries, and can be re-run: finished tiles are kept in var/.
//   node scripts/build-tracks.mjs
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(ROOT, 'var', 'tracks-tiles'); mkdirSync(TMP, { recursive: true });
const HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tile(s, w, n, e) {
  const file = path.join(TMP, `${s}_${w}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const q = `[out:json][timeout:120];way[railway=rail][usage~"^(main|branch)$"][!service](${s},${w},${n},${e});out geom qt;`;
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const r = await fetch(HOSTS[attempt % HOSTS.length], { method: 'POST', headers: { 'user-agent': 'gridboard/0.1 (desk display)', 'content-type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(150_000) });
      const text = await r.text();
      if (r.ok && text.startsWith('{')) { const ways = JSON.parse(text).elements.map((x) => ({ id: x.id, g: x.geometry.map((p) => [p.lat, p.lon]) })); writeFileSync(file, JSON.stringify(ways)); return ways; }
    } catch { /* try again */ }
    await sleep(Math.min(120_000, 5000 * 2 ** attempt));
  }
  throw new Error(`gave up on tile ${s},${w}`);
}
// Douglas–Peucker, tolerance in degrees (about 25 m): lines stay true at the zoom the display uses.
function simplify(pts, tol = 0.00025) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts.at(-1)]; let worst = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1e-12;
    const d = Math.abs(dy * (x - a[0]) - dx * (y - a[1])) / len; if (d > worst) { worst = d; at = i; }
  }
  return worst <= tol ? [a, b] : [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}
const seen = new Set(), lines = [];
for (let s = 49.9; s < 58.8; s += 1.1) for (let w = -6.5; w < 1.9; w += 2.1) {
  const n = +(s + 1.1).toFixed(2), e = +(w + 2.1).toFixed(2); s = +s.toFixed(2); w = +w.toFixed(2);
  const ways = await tile(s, w, n, e);
  for (const way of ways) { if (seen.has(way.id)) continue; seen.add(way.id); lines.push(simplify(way.g).flatMap(([la, lo]) => [Math.round(la * 1e4) / 1e4, Math.round(lo * 1e4) / 1e4])); }
  console.log(`tile ${s},${w}: ${ways.length} ways (${lines.length} lines so far)`);
  await sleep(2000);
}
writeFileSync(path.join(ROOT, 'server', 'data', 'tracks.json'), JSON.stringify(lines));
console.log(`wrote ${lines.length} lines`);
