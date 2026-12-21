// Which way up the screen is. The Touch Display 2's panel is portrait by nature (720×1280), so landscape is a
// quarter turn. Applied on the Pi through the desktop's own display tool (wlr-randr), so touch turns with the
// picture; anywhere else (a laptop) this does nothing and the page simply follows the window's shape.
import { execFile } from 'node:child_process';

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
