// Gridboard: everything the display needs, on the Pi itself. Serves the screen (public/), the live data it draws
// (/api/*), custom views (/custom/<name>/) and the MCP endpoint Claude talks to (/mcp/<key>) on the home network.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, useHome } from './store.js';
import { gridSnapshot, frequency } from './sources.js';
import { powerSnapshot, plantDetail, REGIONS } from './power.js';
import { europeSnapshot, startEurope, countryGrid, countryFrequency } from './europe.js';
import { departures, arrivals } from './trains.js';
import { findStation } from './stations.js';
import { handleMcp } from './mcp.js';
import { extensionFile } from './zip.js';
import { openAccess } from './access.js';
import { wifiStatus, wifiJoin } from './wifi.js';
import { GEO, placeOf, stationNamed, trainNear, trainById, startNational, nationalSnapshot, onVstp, vstpStatus, useSchedules, keepReports, restoreReports } from './national.js';
import { followSnapshot } from './follow.js';
import { plannedJourney } from './board.js';
import { keepScreenTurned, turnNow, keepBrightness, dimNow, canDim } from './screen.js';
import { startSchedule, scheduleStatus, addVstp, findSchedule, advertisedOn } from './schedule.js';
import { steamSnapshot, sampleCharters, liveCharters, approach } from './charters.js';
import { ORIENTATIONS, brightnessAt } from '../public/shared.js';
import { openSecrets, secret, saveSecrets } from './secrets.js';
import { checkRailKey } from './trains.js';
import { checkNetworkRail } from './national.js';
import { writeFileSync } from 'node:fs';
import { writeSafe } from './safe.js';
import os from 'node:os';
import qrcode from 'qrcode-generator';
import { existsSync, readFileSync, rmSync } from 'node:fs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3002);
const HOST = process.env.HOST || '0.0.0.0';
// The key is part of the address Claude is given. With none set, only this machine itself may use the MCP endpoint.
const MCP_KEY = process.env.GRIDBOARD_KEY || '';
const BUILD = String(Date.now()); // the screen reloads itself when this changes, i.e. after an update and restart
const DATA = process.env.GRIDBOARD_DATA || path.join(ROOT, 'var');
useHome(process.env.GRIDBOARD_HOME || path.join(DATA, 'home.json'));
const store = openStore(DATA);
openSecrets(DATA);
let vstpKept = false; // the first late plan after each start is kept as it arrived, for checking the feed's shape
onVstp((m) => { if (!vstpKept) { vstpKept = true; try { writeFileSync(path.join(DATA, 'vstp-example.json'), JSON.stringify(m, null, 1)); } catch { /* not needed */ } } addVstp(m); });
startNational(DATA);
startSchedule(DATA);
useSchedules(findSchedule, advertisedOn);
restoreReports(DATA);
// Told to stop (an update, a restart): keep what the trains have reported, for the next start.
process.on('SIGTERM', () => { try { keepReports(DATA); } catch (e) { console.error('reports not kept:', e.message); } process.exit(0); });
startEurope();
const EUROPE_LAND = readFileSync(path.join(ROOT, 'server', 'data', 'europe.json')), WORLD_LAND = readFileSync(path.join(ROOT, 'server', 'data', 'world.json'));
keepScreenTurned(() => store.get().config.orientation);
// Night dimming: a touch on the dimmed screen brings it up to full for two minutes.
let awakeUntil = 0;
const brightness = () => (Date.now() < awakeUntil ? 100 : brightnessAt(store.get().config));
keepBrightness(brightness);
// Setup has been gone through (or skipped) once: the display no longer opens on it.
const SETUP_FILE = path.join(DATA, 'setup.json');
const WIFI_ONLY_FILE = path.join(DATA, 'wifi-only'); // left by pi/reset-for-gift.sh: everything else is set up already
const SITES = { rail: 'https://raildata.org.uk', nr: 'https://publicdatafeeds.networkrail.co.uk' };
// The backdrop of the train map never changes while the server runs: every station as [lat, lon], and the big ones named.
const BIG = ['Leeds', 'York', 'Manchester Piccadilly', 'Sheffield', 'Newcastle', 'Carlisle', 'Preston', 'Liverpool Lime Street', 'Birmingham New Street', 'London Kings Cross', 'Bristol Temple Meads', 'Cardiff Central', 'Edinburgh', 'Glasgow Central', 'Doncaster', 'Crewe', 'Nottingham', 'Skipton', 'Bradford Forster Square', 'Lancaster', 'Hull', 'Darlington', 'Harrogate', 'Keighley', 'Settle', 'Blackpool North', 'Huddersfield', 'Halifax', 'Scarborough', 'Middlesbrough', 'Inverness', 'Aberdeen', 'Norwich', 'Plymouth', 'Brighton', 'Exeter St Davids', 'Ilkley', 'Morecambe', 'Blackburn', 'Burnley Manchester Road', 'Wakefield Westgate', 'Reading', 'Peterborough', 'Stoke-on-Trent', 'Derby', 'Leicester', 'Oxford', 'Cambridge', 'Southampton Central', 'Swansea', 'Holyhead', 'Penzance', 'Fort William', 'Perth', 'Dundee'];
// Railway lines, if scripts/build-tracks.mjs has been run: flat [lat, lon, lat, lon…] per line, with a box for quick picking.
const TRACKS_FILE = path.join(ROOT, 'server', 'data', 'tracks.json');
const TRACKS = (existsSync(TRACKS_FILE) ? JSON.parse(readFileSync(TRACKS_FILE, 'utf8')) : []).map((l) => { let s = 90, n = -90, w = 180, e = -180; for (let i = 0; i < l.length; i += 2) { s = Math.min(s, l[i]); n = Math.max(n, l[i]); w = Math.min(w, l[i + 1]); e = Math.max(e, l[i + 1]); } return { l, s, n, w, e }; });
const BACKDROP = JSON.stringify({ stations: GEO.map((g) => [g[2], g[3], g[1]]), labels: BIG.map(placeOf).filter(Boolean) });

// What the screen last told us: which settings version it has applied and which view is up.
const seen = { at: 0, version: 0, view: null };
// What each custom view has reported about itself since it was last saved (see BRIDGE): for Claude, who cannot see
// the screen's console.
const viewNotes = new Map();
const device = {
  notes: (name) => viewNotes.get(name) || { loadedAt: 0, notes: [] },
  clearNotes: (name) => viewNotes.delete(name),
  read: async (p) => { const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { headers: { 'x-gridboard-view': '1' }, signal: AbortSignal.timeout(25_000) }); return { status: r.status, body: await r.text() }; },
  status(version) {
    const age = Math.round((Date.now() - seen.at) / 1000);
    if (!seen.at || age > 60) return { on: false, view: null, summary: seen.at ? `not heard from for ${age} seconds: it may be off or restarting` : 'not heard from since the display started' };
    const current = seen.version === version;
    return { on: true, view: seen.view, country: seen.country, upToDate: current, summary: `on, showing "${seen.view}"${current ? ', up to date with the latest settings' : ', about to pick up the latest settings'}` };
  },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
// No cross-origin header: nothing but the display's own page reads these. A custom view gets data through that page
// (the bridge in public/app.js), which passes on only the data routes.
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const sameKey = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
// "A finger on the display's own screen": the request comes from this machine AND from the display's own page.
// A custom view is also shown by this machine's browser, so the address alone does not tell them apart; the browser
// marks a request from the page itself as same-origin, and one from a sandboxed view (or any other site) as not.
const fromScreen = (req) => isLoopback(req) && req.headers['sec-fetch-site'] === 'same-origin' && !req.headers['x-gridboard-view'];
const readBody = (req, limit = 600_000) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', reject);
});
// Custom views are someone else's code as far as the built-in screen is concerned. The sandbox directive in this
// header (not an attribute on the frame, so it also holds when a view is opened on its own) gives each a unique
// origin: it can run scripts and draw, and cannot touch the display page or act as the Pi's own pages.
// ('self' means nothing to a sandboxed page, whose origin is unique, so the Pi's own address is allowed by scheme.)
// A custom view runs scripts and nothing else: no forms, no pop-ups, no origin of its own. It may load pictures and
// data over https only, so it cannot call this display (or anything else on the home network) directly.
const CUSTOM_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https: data: blob:; media-src https: data: blob:; font-src data:; connect-src https:; form-action 'none'; base-uri 'none'";

// A sandboxed page cannot be relied on to reach the Pi's own /api/ itself, so its fetch('/api/…') calls are passed to
// the display page around it, which makes them and hands the answer back. Calls to anywhere else are untouched.
const BRIDGE = String.raw`<script>(()=>{if(parent===window)return;const say=m=>{try{parent.postMessage(m,'*')}catch(e){}};const str=x=>{try{return x&&x.message||(typeof x==='object'?JSON.stringify(x):String(x))}catch(e){return String(x)}};const note=t=>say({gridboardNote:String(t).slice(0,300)});addEventListener('error',e=>{const t=e.target;if(t&&t!==window&&(t.src||t.href))note('Could not load '+(t.src||t.href));else note((e.message||'Script error')+(e.lineno?' (line '+e.lineno+')':''))},true);addEventListener('unhandledrejection',e=>note('Unhandled: '+str(e.reason)));addEventListener('securitypolicyviolation',e=>note('Blocked by the display ('+e.violatedDirective+'): '+(e.blockedURI||'inline')));const ce=console.error.bind(console);console.error=(...a)=>{ce(...a);note('console.error: '+a.map(str).join(' '))};addEventListener('load',()=>say({gridboardLoaded:true}));const w=new Map();let n=0;addEventListener('message',e=>{const m=e.data;if(!m||!m.gridboardReply)return;const r=w.get(m.id);if(!r)return;w.delete(m.id);if(m.error){note(r.u+': '+m.error);r.reject(new TypeError(m.error))}else{if(m.status>=400)note(r.u+' answered '+m.status);r.resolve(new Response(m.body,{status:m.status,headers:{'content-type':'application/json'}}))}});const f=window.fetch.bind(window);window.fetch=(u,o)=>{const s=String(u&&u.url||u);const m=s.match(/^(?:https?:\/\/[^\/]+)?(\/api\/[^#]*)/);if(!m||(m[0]!==m[1]&&!s.startsWith(location.origin)))return f(u,o).then(r=>{if(!r.ok)note(s+' answered '+r.status);return r},e=>{note('Could not fetch '+s+': '+str(e));throw e});return new Promise((resolve,reject)=>{const id=++n;w.set(id,{resolve,reject,u:m[1]});say({gridboardFetch:m[1],id});setTimeout(()=>{if(w.delete(id)){note(m[1]+': the display did not answer');reject(new TypeError('The display did not answer'))}},20000)})}})()</script>`;
const withBridge = (html) => { const m = html.match(/<head[^>]*>/i) || html.match(/<html[^>]*>/i) || html.match(/<!doctype[^>]*>/i); const at = m ? m.index + m[0].length : 0; return html.slice(0, at) + BRIDGE + html.slice(at); };

const ownAddress = () => `${os.hostname().replace(/\.local$/, '')}.local`;
// Computers allowed in over SSH. On the Pi this is the login user's own authorized_keys; anywhere else (a developer's
// machine) it is a file of the display's own, so trying the flow never lets anything into that machine.
const access = openAccess(process.env.GRIDBOARD_AUTHORIZED_KEYS || (process.platform === 'linux' ? path.join(os.homedir(), '.ssh', 'authorized_keys') : path.join(DATA, 'authorized_keys')),
  { user: os.userInfo().username, address: ownAddress() });
// The way back (pi/restore.sh): only on a Pi that was installed with a saved copy of the program beside it.
const canRestore = () => existsSync(`${path.resolve(ROOT)}-original`);

// One bad answer from a data source must not take the display down: a crash here restarts the program, and five in a
// row would put the saved program back over the owner's changes (pi/restore.sh). Logged, and carried on from.
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e?.stack || e));
process.on('uncaughtException', (e) => console.error('uncaught exception:', e?.stack || e));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/mcp')) {
      const key = p.slice(5);
      if (MCP_KEY ? !sameKey(key, MCP_KEY) : !isLoopback(req)) return json(res, 404, { error: 'not found' });
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return res.end(); }
      let body; try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'The body must be JSON.' }); }
      return await handleMcp(req, res, body, { store, device, access });
    }
    if (p === '/extension' || p === '/gridboard.mcpb') { // the Claude Desktop extension, for the owner's computer
      const file = extensionFile(fileURLToPath(new URL('../extension', import.meta.url)), ownAddress());
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="gridboard.mcpb"', 'content-length': file.length, 'cache-control': 'no-store' });
      return res.end(req.method === 'HEAD' ? undefined : file);
    }
    if (p.startsWith('/api/wifi') || p.startsWith('/api/setup')) {
      // Setup belongs to whoever is at the screen: never to another machine on the network.
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      const demo = process.env.NODE_ENV !== 'production' && url.searchParams.has('demo');
      const post = async () => { try { return JSON.parse(await readBody(req, 2000)); } catch { return null; } };
      if (p === '/api/wifi' && req.method === 'GET') return json(res, 200, await wifiStatus({ demo, rescan: url.searchParams.has('rescan') }));
      if (p === '/api/wifi/join' && req.method === 'POST') { const b = await post(); return b ? json(res, 200, await wifiJoin({ ssid: b.ssid, password: b.password, demo })) : json(res, 400, { ok: false, message: 'Bad request.' }); }
      if (p === '/api/setup' && req.method === 'GET') return json(res, 200, {
        done: existsSync(SETUP_FILE) && !demo, wifiOnly: existsSync(WIFI_ONLY_FILE) || (demo && url.searchParams.has('wifionly')), departures: !!secret('RAIL_API_KEY'), map: !!(secret('NR_FEED_USER') && secret('NR_FEED_PASS')),
        claude: { address: ownAddress(), port: PORT, key: MCP_KEY || null },
        computers: access.list(), canRestore: canRestore(),
      });
      if (p === '/api/setup/qr' && req.method === 'GET') {
        const site = SITES[url.searchParams.get('site')]; if (!site) return json(res, 404, { error: 'not found' });
        const q = qrcode(0, 'M'); q.addData(site); q.make();
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=86400' }); return res.end(q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }));
      }
      if (p === '/api/setup/turn' && req.method === 'POST') { // the "Turn the screen" button: a quarter turn each press
        const next = ['landscape', 'portrait', 'landscape-flipped', 'portrait-flipped'];
        const r = store.update({ orientation: next[(next.indexOf(store.get().config.orientation) + 1) % 4] }, 'screen turned');
        return json(res, 200, { ok: !r.error, orientation: store.get().config.orientation });
      }
      if (p === '/api/setup/done' && req.method === 'POST') { if (!demo) { writeSafe(SETUP_FILE, JSON.stringify({ at: new Date().toISOString() })); rmSync(WIFI_ONLY_FILE, { force: true }); } return json(res, 200, { ok: true }); }
      if (p === '/api/setup/rail' && req.method === 'POST') {
        const b = await post(); if (!b || typeof b.key !== 'string' || b.key.trim().length < 8) return json(res, 200, { ok: false, message: 'That does not look like a key. Check it and try again.' });
        const verdict = demo ? (b.key.includes('wrong') ? 'no' : 'yes') : await checkRailKey(b.key.trim());
        if (verdict === 'no') return json(res, 200, { ok: false, message: 'That key was not accepted. Check it against the one on the Rail Data Marketplace website.' });
        if (!demo) saveSecrets({ RAIL_API_KEY: b.key });
        return json(res, 200, { ok: true, message: verdict === 'yes' ? 'Key accepted. Departures are now live.' : 'Saved. The rail service could not be reached to check it just now.' });
      }
      if (p === '/api/setup/nr' && req.method === 'POST') {
        const b = await post(); if (!b || typeof b.user !== 'string' || typeof b.pass !== 'string' || !b.user.includes('@') || !b.pass) return json(res, 200, { ok: false, message: 'Enter the e-mail address and the password of the Network Rail account.' });
        const verdict = demo ? (b.pass.includes('wrong') ? 'no' : 'yes') : await checkNetworkRail(b.user.trim(), b.pass, DATA);
        if (verdict === 'no') return json(res, 200, { ok: false, message: 'Network Rail did not accept that e-mail and password. A new account can take a little while to be switched on.' });
        if (!demo) { saveSecrets({ NR_FEED_USER: b.user, NR_FEED_PASS: b.pass }); startNational(DATA); startSchedule(DATA); }
        return json(res, 200, { ok: true, message: verdict === 'yes' ? 'Signed in. The train map is now live.' : 'Saved. Network Rail could not be reached to check it just now.' });
      }
      return json(res, 405, { error: 'not allowed' });
    }
    if (p === '/api/view/note' && req.method === 'POST') {
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      let b; try { b = JSON.parse(await readBody(req, 8000)); } catch { b = {}; }
      if (!store.listCustom().includes(b.view)) return json(res, 200, { ok: false });
      const v = viewNotes.get(b.view) || { loadedAt: 0, notes: [] }; viewNotes.set(b.view, v);
      if (b.loaded) v.loadedAt = Date.now();
      for (const t of Array.isArray(b.notes) ? b.notes.slice(0, 20) : []) {
        if (typeof t !== 'string') continue;
        const had = v.notes.find((n) => n.text === t);
        if (had) { had.times += 1; had.at = Date.now(); } else v.notes.push({ text: t.slice(0, 300), times: 1, at: Date.now() });
      }
      v.notes = v.notes.slice(-20);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/steam/follow' && req.method === 'POST') {
      // A tap on a steam train (its alert, or its row in the list) on the display's own screen.
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      let b; try { b = JSON.parse(await readBody(req, 200)); } catch { b = {}; }
      const r = store.follow({ charter: String(b.id || '') }, 'follow a steam train');
      return json(res, 200, { ok: !r.error });
    }
    if (p === '/api/act' && req.method === 'POST') {
      // What a finger on the display's own screen can change: the station shown, the train followed, where steam is watched for.
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      let b; try { b = JSON.parse(await readBody(req, 400)); } catch { b = {}; }
      const st = (q) => { const f = findStation(q).station; return f && /^[A-Z]{3}$/.test(f.crs) ? { crs: f.crs, name: f.name } : null; };
      if (b.do === 'restore') { if (!canRestore()) return json(res, 200, { ok: false, message: 'No saved program here' }); writeFileSync(path.join(DATA, 'restore-request'), ''); return json(res, 200, { ok: true }); }
      if (b.do === 'access') return json(res, 200, access.answer(String(b.id || ''), b.allow === true));
      if (b.do === 'accessRemove') return json(res, 200, access.remove(String(b.fingerprint || '')));
      let patch = null, why = ''; const s = store.get();
      if (b.do === 'station') { const x = st(b.name); if (x) { patch = { station: x, destination: null }; why = `station ${x.name}`; } }
      const before = s.config.view !== 'follow' ? { viewBefore: s.config.view } : {}; // what to go back to afterwards
      if (b.do === 'follow') { const from = st(b.from), to = st(b.to); if (from && to) { patch = { follow: { from, to }, view: 'follow', ...before }; why = `follow ${from.name} to ${to.name}`; } }
      if (b.do === 'followTrain') { const t = trainById(String(b.id || '')); if (t?.canFollow) { patch = { follow: { train: t.id }, view: 'follow', ...before }; why = `follow ${t.headcode}`; } }
      if (b.do === 'followPlan') { const t = plannedJourney(String(b.plan || '')); if (!t) return json(res, 200, { ok: false, message: 'That train has finished its run.' }); patch = { follow: { plan: String(b.plan) }, view: 'follow', ...before }; why = `follow the ${t.title}`; }
      if (b.do === 'choose') { const r = store.choose(String(b.view), /^[a-z]{2}$/.test(b.country) ? b.country : null); return json(res, 200, r.error ? { ok: false, message: r.error } : { ok: true, version: r.state.version }); }
      if (b.do === 'unfollow') { const r = store.unfollow(); return json(res, 200, r.error ? { ok: false, message: r.error } : { ok: true }); }
      if (b.do === 'place' && typeof b.name === 'string') { patch = { place: { name: b.name, lat: Number(b.lat), lon: Number(b.lon) }, ...(b.postcode ? { postcode: String(b.postcode) } : {}) }; why = `place ${b.name}`; }
      if (b.do === 'steamSite') { const x = stationNamed(b.name); if (x) { patch = { steam: { site: { name: x.name, lat: x.lat, lon: x.lon } } }; why = `steam watch ${x.name}`; } }
      if (b.do === 'mapLayer') { patch = { mapLayer: String(b.layer) }; why = 'map layer'; }
      if (b.do === 'theme') { patch = { theme: String(b.theme) }; why = 'theme'; }
      if (b.do === 'wake') { awakeUntil = Date.now() + 2 * 60e3; dimNow(100); return json(res, 200, { ok: true }); }
      if (b.do === 'night') { patch = { night: b.mode === 'off' ? { on: false } : { on: true, brightness: b.mode === 'dark' ? 0 : (s.config.night.brightness > 0 && s.config.night.brightness < 100 ? s.config.night.brightness : 25) } }; why = `night ${b.mode}`; }
      if (b.do === 'textSize') { patch = { textSize: String(b.size) }; why = 'text size'; }
      if (b.do === 'turn') { patch = { orientation: ORIENTATIONS[(ORIENTATIONS.indexOf(s.config.orientation) + 1) % ORIENTATIONS.length] }; why = 'screen turned'; }
      if (b.do === 'view') { patch = { view: String(b.view) }; why = `view ${b.view}`; }
      if (b.do === 'mapArea') { patch = { mapArea: s.config.mapArea === 'britain' ? 'region' : 'britain' }; why = 'map area'; }
      if (b.do === 'board') { patch = { board: String(b.board) }; why = `${b.board} board`; }
      if (!patch) return json(res, 200, { ok: false, message: 'That station is not one the display knows.' });
      const r = store.update(patch, why, { quiet: b.do === 'board' }); // flicking between the boards is not a step to undo
      if (!r.error && b.do === 'turn') turnNow(store.get().config.orientation);
      if (!r.error && b.do === 'night') dimNow(brightness());
      return json(res, 200, r.error ? { ok: false, message: r.error } : { ok: true });
    }
    if (p === '/api/follow/zoom' && req.method === 'POST') {
      // The + and − buttons on the display's own screen.
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      let b; try { b = JSON.parse(await readBody(req, 200)); } catch { b = {}; }
      const r = store.update({ followMiles: Number(b.miles) }, 'follow map zoom');
      return json(res, 200, r.error ? { ok: false, message: r.error } : { ok: true });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'read only' });
    const s = store.get();
    if (p === '/api/config') {
      if (url.searchParams.has('seen') && fromScreen(req)) Object.assign(seen, { at: Date.now(), version: Number(url.searchParams.get('seen')), view: url.searchParams.get('view'), country: url.searchParams.get('country') });
      return json(res, 200, { build: BUILD, version: s.version, config: s.config, customViews: store.listCustom(), ask: fromScreen(req) ? access.ask() : null, backlight: canDim() });
    }
    if (p === '/api/grid') return json(res, 200, await gridSnapshot(s.config));
    if (p === '/api/freq') return json(res, 200, await frequency());
    if (p === '/api/power') return json(res, 200, await powerSnapshot());
    if (p === '/api/power/regions') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=86400' }); return res.end(JSON.stringify(REGIONS.map((r) => ({ id: r.id, rings: r.rings })))); }
    if (p === '/api/europe') return json(res, 200, await europeSnapshot(s.config));
    if (p === '/api/europe/grid' || p === '/api/europe/freq') {
      const code = url.searchParams.get('country') || '', out = /^[a-z]{2}$/.test(code) ? await (p.endsWith('grid') ? countryGrid(code, s.config) : countryFrequency(code)) : null;
      return out ? json(res, 200, out) : json(res, 404, { error: 'No figures for that country.' });
    }
    if (p === '/api/world') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=86400' }); return res.end(WORLD_LAND); }
    if (p === '/api/europe/outlines') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=86400' }); return res.end(EUROPE_LAND); }
    if (p === '/api/power/plant') { const d = await plantDetail(Number(url.searchParams.get('i'))); return d ? json(res, 200, d) : json(res, 404, { error: 'No such station.' }); }
    if (p === '/api/trains') {
      const pick = (q, fallback) => (q ? findStation(q).station || fallback : fallback);
      const rows = Math.min(10, Math.max(1, Number(url.searchParams.get('rows')) || s.config.trainRows));
      if (url.searchParams.get('board') === 'arrivals') return json(res, 200, arrivals({ station: pick(url.searchParams.get('station'), s.config.station), rows }));
      return json(res, 200, await departures({ station: pick(url.searchParams.get('station'), s.config.station), destination: url.searchParams.has('to') ? pick(url.searchParams.get('to'), null) : s.config.destination, rows }));
    }
    if (p === '/api/place/search') {
      // Towns and postcode districts by name, from postcodes.io (Ordnance Survey and ONS open data, no key). Only the
      // display's own screen may ask: what is typed there goes to that service and nowhere else.
      if (!fromScreen(req)) return json(res, 404, { error: 'not found' });
      const q = (url.searchParams.get('q') || '').trim().slice(0, 40); if (q.length < 2) return json(res, 200, { places: [] });
      const ask = async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(10_000) }); return r.ok ? (await r.json()).result : null; };
      try {
        const code = /^[A-Za-z]{1,2}\d[A-Za-z\d]?$/.test(q) ? await ask(`https://api.postcodes.io/outcodes/${q.toUpperCase()}`) : null;
        const towns = code ? [] : (await ask(`https://api.postcodes.io/places?limit=8&q=${encodeURIComponent(q)}`)) || [];
        const r4 = (v) => Math.round(v * 1e4) / 1e4;
        const places = code
          ? [{ name: code.outcode, area: code.admin_district?.join(', ') || '', postcode: code.outcode, lat: r4(code.latitude), lon: r4(code.longitude) }] // a district has many villages: it goes by its own name
          : towns.filter((t) => t.outcode && t.latitude).map((t) => ({ name: t.name_1, area: [t.local_type, t.district_borough || t.county_unitary].filter(Boolean).join(' · '), postcode: t.outcode, lat: r4(t.latitude), lon: r4(t.longitude) }));
        return json(res, 200, { places });
      } catch { return json(res, 200, { places: [], error: 'Search unavailable' }); }
    }
    if (p === '/api/rail/stations') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=86400', 'access-control-allow-origin': '*' }); return res.end(BACKDROP); }
    if (p === '/api/rail/tracks') {
      const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon')), km = Math.min(700, Number(url.searchParams.get('km')) || 100);
      const dLat = km / 111, dLon = km / (111 * Math.cos((lat * Math.PI) / 180));
      const lines = TRACKS.filter((t) => t.n > lat - dLat && t.s < lat + dLat && t.e > lon - dLon && t.w < lon + dLon).map((t) => t.l);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=3600', 'access-control-allow-origin': '*' }); return res.end(JSON.stringify({ lines }));
    }
    if (p === '/api/follow') {
      const snap = await followSnapshot(s.config);
      // A steam train that has finished its run: go back to the usual views instead of sitting on an empty map.
      if ((snap.charter || snap.live) && !snap.train) store.unfollow('train finished', { quiet: true });
      return json(res, 200, snap);
    }
    if (p === '/api/station') { // one station's page: its departures, and any steam due past
      const x = stationNamed(url.searchParams.get('name'));
      if (!x) return json(res, 404, { error: 'unknown station' });
      const board = x.crs ? await departures({ station: { crs: x.crs, name: x.name }, destination: null, rows: 6 }) : null;
      const now = Date.now(), snapS = steamSnapshot(s.config), pool = snapS.sample ? sampleCharters(now) : liveCharters(now).filter((c) => c.route);
      const steam = pool.map((c) => ({ c, ap: approach(c.route, x) })).filter(({ ap }) => ap.miles < 2 && ap.at > now - 60e3)
        .sort((a, b) => a.ap.at - b.ap.at).slice(0, 2).map(({ c, ap }) => ({ id: c.id, headcode: c.headcode, name: c.name, at: ap.at, calls: c.route.some((r) => r.stop && r.name === x.name) }));
      return json(res, 200, { station: x, home: s.config.station.crs === x.crs, local: isLoopback(req), board, steam, steamSample: snapS.sample });
    }
    if (p === '/api/rail/train') {
      const id = url.searchParams.get('id'), t = id ? trainById(id) : trainNear(Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon')));
      return t ? json(res, 200, t) : json(res, 404, { error: 'no train there' });
    }
    if (p === '/api/steam') return json(res, 200, { ...steamSnapshot(s.config), latePlans: vstpStatus() });
    if (p === '/api/rail') {
      const n = nationalSnapshot(), steam = steamSnapshot(s.config);
      // Sample charters are not in the simulated crowd of trains: add them, so the gold dots show on this map too.
      const extra = steam.sample ? steam.charters.filter((c) => c.state !== 'waiting').map((c) => [c.lat, c.lon, 5]) : [];
      return json(res, 200, { centre: placeOf(s.config.station.name) || s.config.place, ...n, age: Date.now() - Date.parse(n.at), trains: [...n.trains, ...extra], steamAlert: steam.alert }); // age: how old the positions are, in ms
    }
    if (p === '/healthz') return json(res, 200, { ok: true, build: BUILD, screen: device.status(s.version) });
    const custom = p.match(/^\/custom\/([a-z0-9-]+)\/$/);
    if (custom) {
      const html = store.readCustom(custom[1]);
      if (html == null) return json(res, 404, { error: 'no such view' });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CUSTOM_CSP });
      return res.end(withBridge(html));
    }
    const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC + path.sep)) return json(res, 404, { error: 'not found' });
    const data = await readFile(file).catch(() => null);
    if (!data) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch (e) {
    console.error(req.method, req.url, e);
    if (!res.headersSent) json(res, 500, { error: 'Something went wrong on the display.' }); else res.end();
  }
});
server.listen(PORT, HOST, () => console.log(`gridboard on http://${HOST}:${PORT}  (MCP ${MCP_KEY ? 'at /mcp/<key>' : 'for this machine only: set GRIDBOARD_KEY to open it to the network'}; departure board ${secret('RAIL_API_KEY') ? 'live' : 'SAMPLE until a rail key is entered'}; train map ${secret('NR_FEED_USER') ? 'live' : 'SAMPLE until a Network Rail login is entered'})`));
