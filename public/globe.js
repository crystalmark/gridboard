// The globe: the world's countries on a sphere, seen from far away. Only the drawing and the geometry; what a tap does
// is in app.js. Points are kept as directions from the centre of the Earth, so turning it is a few sums for each.
const RAD = Math.PI / 180;
export const direction = (lat, lon) => { const c = Math.cos(lat * RAD); return [c * Math.cos(lon * RAD), c * Math.sin(lon * RAD), Math.sin(lat * RAD)]; };

// The outlines from /api/world, made ready once.
export function prepWorld(json) {
  return json.map(({ id, name, rings }) => ({ id, name, rings: rings.map((flat) => {
    const p = new Float32Array((flat.length / 2) * 3), mid = [0, 0, 0];
    for (let i = 0, j = 0; i < flat.length; i += 2, j += 3) { const d = direction(flat[i], flat[i + 1]); p.set(d, j); mid[0] += d[0]; mid[1] += d[1]; mid[2] += d[2]; }
    const len = Math.hypot(...mid) || 1; for (let k = 0; k < 3; k++) mid[k] /= len;
    let near = 1; for (let j = 0; j < p.length; j += 3) near = Math.min(near, p[j] * mid[0] + p[j + 1] * mid[1] + p[j + 2] * mid[2]);
    return { flat, p, mid, reach: Math.acos(Math.max(-1, near)) }; // reach: the angle from its middle to its furthest point
  }) }));
}

// How the Earth is turned when { lat, lon } is in the middle: direction → [right, up, towards us], each −1 to 1.
export function turner({ lat, lon }) {
  const sl = Math.sin(lon * RAD), cl = Math.cos(lon * RAD), sp = Math.sin(lat * RAD), cp = Math.cos(lat * RAD);
  return (x, y, z, out) => { const f = cl * x + sl * y; out[0] = -sl * x + cl * y; out[1] = cp * z - sp * f; out[2] = sp * z + cp * f; return out; };
}
// A point on the disc (right and up, as a share of its radius) → { lat, lon }, or null off the edge.
export function placeAt(cam, x, y) {
  const r2 = x * x + y * y; if (r2 > 1) return null;
  const z = Math.sqrt(1 - r2), sp = Math.sin(cam.lat * RAD), cp = Math.cos(cam.lat * RAD), up = y * cp + z * sp, f = z * cp - y * sp;
  return { lat: Math.asin(Math.max(-1, Math.min(1, up))) / RAD, lon: ((cam.lon + Math.atan2(x, f) / RAD + 540) % 360) - 180 };
}
// Where the sun is overhead, to within a degree or so.
export function sunAt(ms) {
  const day = (ms - Date.UTC(2000, 0, 1, 12)) / 864e5, g = (357.529 + 0.98560028 * day) * RAD, L = (280.459 + 0.98564736 * day + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, tilt = 23.44 * RAD;
  const lat = Math.asin(Math.sin(tilt) * Math.sin(L)) / RAD, ra = Math.atan2(Math.cos(tilt) * Math.sin(L), Math.cos(L)) / RAD, gmst = 280.46062 + 360.98564737 * day;
  return { lat, lon: ((((ra - gmst + 180) % 360) + 360) % 360) - 180 };
}

// Draws it. look: { sea, seaEdge, land, line, night, glow, fills: Map(country id → { colour, alpha, where }) }; where(lat, lon)
// says which of its parts to colour: France's figures are not French Guiana's
const v = [0, 0, 0];
export function drawGlobe(c, world, cam, cx, cy, R, look, now = Date.now()) {
  const turn = turner(cam);
  // Air, then sea.
  const air = c.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.09); air.addColorStop(0, look.glow); air.addColorStop(1, 'transparent');
  c.fillStyle = air; c.globalAlpha = 0.55; c.beginPath(); c.arc(cx, cy, R * 1.09, 0, 7); c.fill(); c.globalAlpha = 1;
  const sea = c.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R); sea.addColorStop(0, look.sea); sea.addColorStop(1, look.seaEdge);
  c.fillStyle = sea; c.beginPath(); c.arc(cx, cy, R, 0, 7); c.fill();
  // Lines of latitude and longitude, every 30 degrees: they show it turning when there is only ocean in front.
  c.strokeStyle = look.line; c.lineWidth = 1; c.globalAlpha = 0.35; c.beginPath();
  const thread = (at) => { let on = false; for (let t = 0; t <= 36; t++) { turn(...at(t), v); if (v[2] > 0) { if (on) c.lineTo(cx + v[0] * R, cy - v[1] * R); else c.moveTo(cx + v[0] * R, cy - v[1] * R); on = true; } else on = false; } };
  for (let lon = -180; lon < 180; lon += 30) thread((t) => direction(-90 + t * 5, lon));
  for (let lat = -60; lat <= 60; lat += 30) thread((t) => direction(lat, t * 10));
  c.stroke(); c.globalAlpha = 1;
  // Land. A point round the back is brought to the edge of the disc, so a country half over the horizon still closes up.
  const trace = (country, only) => {
    for (const ring of country.rings) {
      if (only && !only(ring.flat[0], ring.flat[1])) continue; const { p, mid, reach } = ring;
      turn(mid[0], mid[1], mid[2], v); if (v[2] < -Math.sin(Math.min(reach, Math.PI / 2))) continue;
      let first = true, any = false; const start = p.length;
      for (let j = 0; j < start; j += 3) {
        turn(p[j], p[j + 1], p[j + 2], v); let x = v[0], y = v[1];
        if (v[2] < 0) { const d = Math.hypot(x, y) || 1; x /= d; y /= d; } else any = true;
        if (first) { c.moveTo(cx + x * R, cy - y * R); first = false; } else c.lineTo(cx + x * R, cy - y * R);
      }
      if (any) c.closePath();
    }
  };
  c.lineJoin = 'round'; c.lineWidth = 0.8; c.strokeStyle = look.seaEdge;
  c.beginPath(); for (const w of world) trace(w); c.fillStyle = look.land; c.fill(); c.stroke();
  for (const w of world) { const f = look.fills.get(w.id); if (!f) continue; c.beginPath(); trace(w, f.where); c.globalAlpha = f.alpha; c.fillStyle = f.colour; c.fill(); }
  c.globalAlpha = 1;
  // Night: the half of the Earth facing away from the sun, as it is now.
  const s = turn(...direction(...Object.values(sunAt(now))), [0, 0, 0]), flat = Math.hypot(s[0], s[1]);
  if (flat > 0.02) {
    const a = [-s[1] / flat, s[0] / flat], m = [-s[0] / flat, -s[1] / flat]; // the two ends of the dusk line, and the side that is dark
    c.beginPath();
    for (let i = 0; i <= 40; i++) { const t = (i / 40) * Math.PI, k = Math.sin(t) * s[2]; c.lineTo(cx + (a[0] * Math.cos(t) + m[0] * k) * R, cy - (a[1] * Math.cos(t) + m[1] * k) * R); }
    for (let i = 0; i <= 40; i++) { const t = (i / 40) * Math.PI; c.lineTo(cx + (-a[0] * Math.cos(t) + m[0] * Math.sin(t)) * R, cy - (-a[1] * Math.cos(t) + m[1] * Math.sin(t)) * R); }
    c.closePath(); c.fillStyle = look.night; c.fill();
  }
}
