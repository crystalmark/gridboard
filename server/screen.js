// Which way up the screen is. The Touch Display 2's panel is portrait by nature (720×1280), so landscape is a
// quarter turn. Applied on the Pi through the desktop's own display tool (wlr-randr), so touch turns with the
// picture; anywhere else (a laptop) this does nothing and the page simply follows the window's shape.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, accessSync, constants } from 'node:fs';

export const TURNS = { landscape: '90', 'landscape-flipped': '270', portrait: 'normal', 'portrait-flipped': '180' };
let applied = null;
function apply(orientation) {
  if (process.platform !== 'linux' || applied === orientation) return;
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || 'wayland-0' };
  execFile('wlr-randr', ['--output', process.env.GRIDBOARD_OUTPUT || 'DSI-1', '--transform', TURNS[orientation] || TURNS.landscape], { env, timeout: 8000 }, (err) => { if (!err) applied = orientation; });
}
// Checked every few seconds: picks up a changed setting, and the desktop not having started yet at boot.
export const turnNow = (orientation) => apply(orientation); // a tap on Turn: no waiting for the next check
export function keepScreenTurned(getOrientation) { const tick = () => apply(getOrientation()); tick(); setInterval(tick, 4000); }

// How bright the screen is. On the Pi this is the panel's own backlight (/sys/class/backlight), so "off" really is
// dark; where there is none to set (a laptop, or no permission), the page darkens itself instead (see app.js).
let light = null, lookedAt = 0, lit = null;
function backlight() {
  if (light || Date.now() - lookedAt < 60_000) return light; // looked for again each minute: it can appear after us at boot
  lookedAt = Date.now();
  const root = process.env.GRIDBOARD_BACKLIGHT || (process.platform === 'linux' ? '/sys/class/backlight' : null);
  if (!root) return null;
  try {
    for (const d of readdirSync(root)) {
      const file = `${root}/${d}/brightness`, max = Number(readFileSync(`${root}/${d}/max_brightness`, 'utf8'));
      accessSync(file, constants.W_OK);
      if (max > 0) { light = { file, max }; break; }
    }
  } catch { /* none we may set */ }
  return light;
}
export const canDim = () => !!backlight();
export function dimNow(percent) {
  const b = backlight(); if (!b || lit === percent) return;
  // Anything above zero keeps at least a glimmer: a rounding to 0 would switch the panel off.
  try { writeFileSync(b.file, String(percent <= 0 ? 0 : Math.max(1, Math.round(b.max * percent / 100)))); lit = percent; } catch { light = null; lookedAt = Date.now(); }
}
export function keepBrightness(getPercent) { const tick = () => dimNow(getPercent()); tick(); setInterval(tick, 5000); }
