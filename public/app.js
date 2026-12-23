// The display. Polls the Pi for settings every 10 s and redraws when they change; draws the grid and trains views
// from /api/*; keeps the last good data on screen when the network drops.
import { brightnessAt, VIEW_MAY_READ, MAP_LAYERS, VIEWS, MENU, VIEW_NAMES, THEMES, resolveView, trainAt, boardName } from './shared.js';
import { prepWorld, drawGlobe, turner, placeAt, direction } from './globe.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const getJson = async (u) => { const r = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const FUEL_ORDER = ['nuclear', 'biomass', 'hydro', 'gas', 'coal', 'imports', 'storage', 'other', 'wind', 'solar']; // steady at the bottom, weather on top

let config = null, version = 0, build = null, customViews = [];
let shown = null;                 // the view on screen
let override = null;              // { view, until }: holds a view for a while over the saved one
let wasCountry = null, choosing = 0;
// A reload of the page (the code was updated, or someone pressed refresh) comes back to the screen that was showing,
// not to the saved view: the screen and how long it was being held are noted every second, and picked up again if
// the note is under a minute old. Kept for this tab only.
try { const was = JSON.parse(sessionStorage.getItem('gridboard-screen') || 'null'); if (was?.view && Date.now() - was.at < 60e3) { override = { view: was.view, until: Math.max(was.until || 0, Date.now() + 2 * 60e3) }; wasCountry = was.country; } } catch { /* starts on the saved view */ }
const noteScreen = () => { try { if (shown) sessionStorage.setItem('gridboard-screen', JSON.stringify({ view: shown, country, until: override?.until || 0, at: Date.now() })); } catch { /* not remembered */ } };
const failing = new Set();

function setStatus() { const el = $('status'); el.hidden = !failing.size; el.textContent = failing.has('config') ? 'Reconnecting…' : failing.size ? 'Waiting for fresh data…' : ''; }
const track = (name, p) => p.then((v) => { failing.delete(name); setStatus(); return v; }, (e) => { failing.add(name); setStatus(); throw e; });

// Settings ----------------------------------------------------------------------------------------------------------
async function pollConfig() {
  try {
    const j = await track('config', getJson(`api/config?seen=${version}&view=${encodeURIComponent(shown || '')}&country=${country}`));
    if (choosing) return; // a screen has just been picked and is being saved: these settings are from before it
    if (build && j.build !== build) return location.reload(); // the display's software was updated
    build = j.build;
    showAsk(j.ask);
    hasBacklight = !!j.backlight;
    if (j.version !== version) { config = j.config; customViews = j.customViews; const first = !version; version = j.version; applyConfig(); if (!first) { override = null; if (isAbroad(config.view)) country = config.country; tick(); } getJson(`api/config?seen=${version}&view=${encodeURIComponent(shown || '')}&country=${country}`).catch(() => {}); } // tell the display's program at once, so Claude's next look is current
  } catch { /* keep going on what we have */ }
}
// "Allow this computer": Claude on the owner's computer has asked to be let in over SSH. Only a tap here answers it.
let asking = null, askAt = 0;
function showAsk(a) {
  if (a && !asking) askAt = Date.now();
  asking = a || null; $('ask').hidden = !asking;
  if (asking) { $('ask-title').textContent = `Allow ${asking.name} to log in?`; $('ask-print').textContent = asking.fingerprint; }
}
const answerAsk = async (allow) => {
  const a = asking; showAsk(null); if (!a) return;
  try { await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'access', id: a.id, allow }) }); } catch { /* it will ask again */ }
  pollConfig();
};
$('ask-yes').addEventListener('click', () => answerAsk(true));
$('ask-no').addEventListener('click', () => answerAsk(false));
function applyConfig() {
  const root = document.documentElement;
  root.dataset.theme = config.theme; root.dataset.size = config.textSize;
  root.style.setProperty('--accent', config.accent || ''); if (!config.accent) root.style.removeProperty('--accent');
  $('message').textContent = config.message;
  for (const el of document.querySelectorAll('[data-panel]')) el.hidden = config.panels[el.dataset.panel] === false;
  document.querySelector('.g-top').hidden = config.panels.mix === false && config.panels.carbon === false;
  showPage();
  $('frame').dataset.name = ''; // a saved view may have changed: load it afresh
  zoomMiles = null;
  tick(); refreshAll();
}
// The menu: Power, Trains and any views Claude has added; then where you are within it. For Power that is a trail,
// Globe › Europe › Britain, which works as the way back, and the country's own screens. A group opens at the screen
// last used in it, and tapping Power a second time goes out to the globe.
const isAbroad = (v) => v === 'country' || v === 'countrygrid', isGrid = (v) => v === 'grid' || v === 'countrygrid';
const lastIn = new Map();
function drawMenu(view) {
  const group = MENU.find((g) => g.views.includes(view)), there = (v) => v !== 'follow' || config.follow;
  if (group) lastIn.set(group, view);
  const btn = (label, go, on) => `<button data-go="${esc(go)}" aria-current="${!!on}">${esc(label)}</button>`;
  const put = (el, html) => { if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } };
  put($('tabs'), MENU.map((g) => btn(g.label, (there(lastIn.get(g)) && lastIn.get(g)) || g.first, g === group)).join('') + customViews.map((v) => btn(v.replace(/-/g, ' '), v, v === view)).join(''));
  if (group?.label === 'Power') {
    const own = ['grid', 'power'].includes(view) || isAbroad(view), screens = country === 'gb' ? ['grid', 'power'] : ['countrygrid', 'country'];
    put($('subtabs'), `<div class="trail" role="group" aria-label="Place">${btn('Globe', 'world', view === 'world')}${btn('Europe', 'europe', view === 'europe')}${btn(country === 'gb' || europe ? euName(country) : '…', 'c:' + country, own)}</div>`
      + (own ? `<div role="group" aria-label="Screen">${screens.map((v) => btn(VIEW_NAMES[v], v, v === view)).join('')}</div>` : ''));
  } else put($('subtabs'), `<div role="group" aria-label="Screen">${(group?.views || []).filter(there).map((v) => btn(VIEW_NAMES[v], v, v === view)).join('')}</div>`);
  $('subtabs').hidden = !group;
}
for (const id of ['tabs', 'subtabs']) $(id).addEventListener('click', (e) => {
  const go = e.target.closest('button')?.dataset.go; if (!go || gflight || eflight) return;
  if (go === 'world' || (id === 'tabs' && inPower(go) && inPower(shown))) { if (shown !== 'world') openGlobe(); }
  else if (go === 'europe') { if (shown !== 'europe') openEurope(); }
  else if (go.startsWith('c:')) { if (['world', 'europe'].includes(shown)) openCountry(go.slice(2)); }
  else holdView(go);
});

// Night dimming --------------------------------------------------------------------------------------------------
// Between the night hours the screen is dimmed: by its backlight where the display's program can set it (the Pi),
// otherwise by a dark sheet over the page. A touch brings it up to full for two minutes; if it was very dark, that
// touch does nothing else, so a button nobody could see is not pressed.
let hasBacklight = false, awakeUntil = 0, toldAwake = 0;
const levelNow = () => (!config || Date.now() < awakeUntil ? 100 : brightnessAt(config));
function dim() { const l = levelNow(); document.documentElement.dataset.night = l < 100 ? 'on' : ''; $('dim').style.opacity = hasBacklight ? 0 : 1 - Math.max(l, 0) / 100; }
addEventListener('pointerdown', (e) => {
  if (!config || brightnessAt(config) >= 100) return;
  const was = levelNow();
  awakeUntil = Date.now() + 2 * 60e3; dim();
  if (Date.now() - toldAwake > 30e3) { toldAwake = Date.now(); fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'wake' }) }).catch(() => {}); }
  if (was <= 10) { e.stopPropagation(); e.preventDefault(); swallowClick = Date.now() + 700; }
}, true);
let swallowClick = 0;
addEventListener('click', (e) => { if (Date.now() < swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);

// Which view, and the clock ------------------------------------------------------------------------------------------
const clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' });
function tick() {
  $('clock').textContent = clockFmt.format(new Date());
  if (!config) return;
  dim();
  if (override && Date.now() > override.until) override = null;
  noteScreen();
  let view = override?.view || resolveView(config);
  if ((!VIEWS.includes(view) && !customViews.includes(view)) || (view === 'follow' && !config.follow)) view = 'grid';
  if (view === 'grid' || view === 'power') country = 'gb'; else if (isAbroad(view) && country === 'gb') country = config.country;
  if (view !== shown) {
    shown = view; if (!$('sheet').hidden) closeSheet();
    const custom = !VIEWS.includes(view);
    $('view-grid').hidden = !isGrid(view); $('view-trains').hidden = view !== 'trains'; $('view-follow').hidden = view !== 'follow'; $('view-steam').hidden = view !== 'steam'; $('view-power').hidden = view !== 'power'; $('view-europe').hidden = view !== 'europe'; $('view-world').hidden = view !== 'world'; $('view-country').hidden = view !== 'country'; $('view-custom').hidden = !custom;
    credit();
    if (view === 'trains') { loadTrains(); loadRail(); }
    if (view === 'follow') loadFollow();
    if (view === 'steam') loadSteam();
    if (view === 'power') { drawPowerSide(); drawPower(); loadPower(); } // what is known at once, then the latest
    if (view === 'world') { drawWorldSide(); loadWorld(); }
    if (view === 'countrygrid') loadEurope(); // for the country's name in the menu
    if (['world', 'europe', 'country'].includes(view)) { drawEuropeSide(); drawCountrySide(); if (!eflight) drawEurope(); drawEurope('cmap'); loadEurope(); }
  }
  if (isGrid(view) && gridOn !== country) { gridOn = country; showGrid(); }
  // A custom view always goes into a frame of its own: a frame that has already shown one sandboxed view can come
  // up blank when sent to another address, so a changed view would never be seen.
  let f = $('frame');
  if (!VIEWS.includes(view) && f.dataset.name !== view) { const fresh = f.cloneNode(false); fresh.dataset.name = view; fresh.src = `custom/${view}/?theme=${config.theme}&accent=${encodeURIComponent(config.accent || css('--accent'))}&v=${version}`; f.replaceWith(fresh); f = fresh; }
  if (VIEWS.includes(view) && f.dataset.name) { const empty = f.cloneNode(false); empty.dataset.name = ''; empty.removeAttribute('src'); f.replaceWith(empty); }
  drawMenu(view);
}

// Custom views read the Pi's data through this page (see BRIDGE in server/server.js).
// What a view reports about itself (script errors, things it could not load) goes to the display's program, where
// Claude can read it: a view is written by someone who cannot see this screen's console.
const viewNotes = []; let notesTimer = 0;
function viewNote(text, loaded) {
  if (text && viewNotes.length < 20) viewNotes.push(String(text).slice(0, 300));
  const view = $('frame').dataset.name; if (!view) return;
  if (loaded) fetch('api/view/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view, loaded: true }) }).catch(() => {});
  if (!notesTimer && viewNotes.length) notesTimer = setTimeout(() => { notesTimer = 0; fetch('api/view/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ view: $('frame').dataset.name, notes: viewNotes.splice(0) }) }).catch(() => {}); }, 800);
}
addEventListener('message', async (e) => {
  const m = e.data;
  if (e.source !== $('frame').contentWindow || !m) return;
  if (m.gridboardLoaded) return viewNote(null, true);
  if (typeof m.gridboardNote === 'string') return viewNote(m.gridboardNote);
  if (typeof m.gridboardFetch !== 'string') return;
  // Only the data routes, and marked as a view's request: a view must not reach what only the screen may do
  // (the Claude key, wifi, allowing a computer in).
  if (!VIEW_MAY_READ.test(m.gridboardFetch) || m.gridboardFetch.includes('..')) return e.source.postMessage({ gridboardReply: true, id: m.id, error: 'A view cannot read that.' }, '*');
  try { const r = await fetch(m.gridboardFetch.slice(1), { cache: 'no-store', headers: { 'x-gridboard-view': '1' } }); e.source.postMessage({ gridboardReply: true, id: m.id, status: r.status, body: await r.text() }, '*'); }
  catch (err) { e.source.postMessage({ gridboardReply: true, id: m.id, error: String(err.message || err) }, '*'); }
});

// Grid ---------------------------------------------------------------------------------------------------------------
const gw = (mw) => (mw / 1000).toFixed(mw >= 9950 ? 0 : 1);
// A flow along a cable or over a border: idle only at a true 0; null means the feed has no reading for it.
const flowDir = (mw) => (mw == null ? 'none' : mw > 0 ? 'in' : mw < 0 ? 'out' : 'idle');
const flowSize = (mw) => (Math.abs(mw) < 100 ? `${Math.abs(mw)} MW` : `${gw(Math.abs(mw))} GW`);
const WMO = { 0: 'Clear', 1: 'Mostly clear', 2: 'Part cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Fog', 51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 95: 'Thunder' };
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
// gridOn: whose grid the screen is on. Another country's comes in the same shape as Britain's, with a name.
let gridData = null, boardData = null, gridOn = '';
const gridHad = new Map(); // the last figures for each country, shown at once while newer ones are fetched
function showGrid() {
  $('hz').textContent = '–'; $('hz-note').textContent = ''; $('hz-dial').innerHTML = $('hz-spark').innerHTML = ''; $('hz-from').textContent = $('hz-to').textContent = '';
  drawGrid(gridHad.get(gridOn) || { ...(gridOn === 'gb' ? {} : { name: euName(gridOn) }), mix: [], interconnectors: [], history: [], carbon: {}, stale: [], zone: 'wait', waiting: true });
  showPage(); if (gridOn === 'gb') loadGrid(); else loadAbroad(); loadFreq();
}
async function loadGrid() {
  if (!config) return;
  let g; try { g = await track('grid', getJson('api/grid')); } catch { return; }
  gridHad.set('gb', g);
  const w = g.weather;
  $('weather').textContent = w && config.panels.weather !== false ? `${w.place}: ${Math.round(w.tempC)}°C · ${WMO[w.code] || ''} · wind ${Math.round(w.windMph)} mph ${COMPASS[Math.round(w.windDeg / 45) % 8]}` : '';
  if (!gridOn || gridOn === 'gb') drawGrid(g);
}
async function loadAbroad() {
  if (!config || shown !== 'countrygrid') return;
  const code = country; let g; try { g = await track('europe', getJson(`api/europe/grid?country=${code}`)); } catch { return; }
  gridHad.set(code, g); if (gridOn === code) drawGrid(g);
}
// The generation mix as one bar. A block carries its name and share if they fit inside it, or its share with the name
// below if that fits under it; a block too narrow for either stays plain, and is returned for the line underneath
// ("Also Imports 4%, Hydro 3%"). Measured, not guessed from the share: the screen may be portrait, or the text large.
const mixPen = document.createElement('canvas').getContext('2d');
function mixBar(el, mix) {
  const name = (m) => m.label.replace('Pumped storage', 'Pumped').split(',')[0], pc = (m) => `${m.pct < 0.5 ? '<1' : Math.round(m.pct)}%`;
  el.innerHTML = mix.map((m) => `<div class="seg mid" data-fuel="${esc(m.key)}" style="flex:${m.share} 1 0"><i style="background:var(--${m.key}, var(--text))"></i><small></small></div>`).join('');
  const segs = [...el.children]; if (!segs.length) return '';
  const wide = (node, text) => { mixPen.font = getComputedStyle(node).font; return mixPen.measureText(text).width; };
  const [i0, s0] = segs[0].children; segs[0].classList.remove('mid'); // "mid" has no padding, so a sliver stays a sliver
  const pad = 2 * parseFloat(getComputedStyle(i0).paddingLeft) || 0; segs[0].classList.add('mid');
  const all = el.clientWidth || innerWidth - 60, sum = mix.reduce((n, m) => n + m.share, 0), left = [];
  mix.forEach((m, n) => {
    const w = segs[n].clientWidth || (all * m.share) / sum, [i, small] = segs[n].children, both = `${name(m)} ${pc(m)}`;
    if (wide(i0, both) + pad <= w) { segs[n].classList.remove('mid'); i.textContent = both; }
    else if (wide(i0, pc(m)) + 4 <= w && wide(s0, name(m)) <= w) { i.textContent = pc(m); small.textContent = name(m); }
    else left.push(both);
  });
  return left.join(', ');
}
function drawGrid(g) {
  gridData = g; const abroad = !!g.name;
  $('g-freq').hidden = config.panels.frequency === false || (abroad && !g.zone); // no figure is published for Ireland's
  if (g.stale.includes('fuel')) failing.add('grid-stale'); else failing.delete('grid-stale'); setStatus();
  const demand = abroad ? g.demandMw : g.totalMw;
  $('total').textContent = demand ? (demand / 1000).toFixed(1) : '–';
  const mw = (k) => g.mix.find((m) => m.key === k)?.mw || 0, pct = (k) => (g.mix.find((m) => m.key === k)?.pct || 0).toFixed(0);
  const flows = g.interconnectors.flatMap((c) => c.links || []), imp = flows.reduce((t, l) => t + Math.max(0, l.mw), 0), exp = flows.reduce((t, l) => t + Math.max(0, -l.mw), 0);
  const made = g.totalMw - mw('imports'), net = imp - exp;
  const g1 = (v) => (v / 1000).toFixed(1);
  $('g-made').textContent = abroad ? [g.genMw != null ? `${g1(g.genMw)} GW generated` : '', g.netMw != null ? `${g1(Math.abs(g.netMw))} GW ${g.scheduled ? 'scheduled' : 'net'} ${g.netMw >= 0 ? 'import' : 'export'}` : ''].filter(Boolean).join(' · ') || (g.waiting || g.loading ? 'Loading' : 'No data') : g.totalMw ? `${g1(made)} GW generated · ${g1(Math.abs(net))} GW net ${net >= 0 ? 'import' : 'export'}` : '';
  $('g-ws').textContent = g.totalMw ? (((mw('wind') + mw('solar')) / g.totalMw) * 100).toFixed(0) : '–';
  $('g-ws-sub').textContent = abroad ? g.mix.filter((m) => !['wind', 'solar', 'imports'].includes(m.key)).slice(0, 2).map((m) => `${m.label} ${m.pct.toFixed(0)}%`).join(' · ') : g.totalMw ? `Gas ${pct('gas')}% · Nuclear ${pct('nuclear')}%` : '';
  $('g-at').textContent = abroad ? (g.dataAt ? `As at ${ukTime(g.dataAt)} UK time` : '') : g.dataAt ? `Elexon ${clockFmt.format(new Date(g.dataAt))} · 5 min` : '';
  // One bar, a block for each source, largest first: named where there is room, tapped for its detail.
  const slim = mixBar($('mix'), g.mix.filter((m) => m.mw > 0).sort((a, b) => b.mw - a.mw).map((m) => ({ ...m, share: m.mw })));
  $('g-note').textContent = abroad ? (slim ? `Also ${slim}` : g.totalMw ? '' : g.loading ? 'Loading' : g.waiting ? '' : 'No data') : g.totalMw ? [slim ? `Also ${slim}` : '', `${g1(imp)} GW import`, exp > 20 ? `${g1(exp)} GW export` : '', g.embeddedWindMw ? `wind incl. ${g1(g.embeddedWindMw)} GW embedded (NESO est.)` : ''].filter(Boolean).join(' · ') : '';
  if (!abroad && config.panels.producers !== false) getJson('api/power').then((p) => { power = p; drawProducers(); }, () => {});
  const chip = (id, idx) => { $(id).textContent = idx || ''; $(id).className = 'chip ' + String(idx || '').replace(/\s/g, ''); };
  const n = g.carbon.national, r = g.carbon.region;
  $('ci-nat').textContent = n ? n.actual ?? n.forecast ?? n.estimate ?? '–' : '–'; chip('ci-nat-idx', n?.index || (n?.estimate != null ? 'est.' : ''));
  carbonEst = !!n && n.actual == null && n.forecast == null && n.estimate != null;
  $('ci-reg').textContent = r ? r.forecast : '–'; chip('ci-reg-idx', r?.index); $('ci-reg-name').textContent = abroad ? (n ? 'Of generation' : '') : r?.name || 'Local'; $('ci-reg').hidden = abroad;
  $('links').innerHTML = g.interconnectors.map((c) => {
    const mw = c.mw == null ? null : Math.round(c.mw), dir = flowDir(mw);
    return `<div class="link ${dir === 'none' ? 'idle' : dir}" data-link="${esc(c.country)}"><span>${esc(c.country)}</span><b>${mw == null ? '–' : flowSize(mw)}</b><small>${{ in: '← Import', out: '→ Export', idle: 'Idle', none: 'No data' }[dir]}</small></div>`;
  }).join('');
  drawHistory(g.history); if (abroad) showPage();
}
const bandBase = (h, k, i) => FUEL_ORDER.slice(0, FUEL_ORDER.indexOf(k)).reduce((t, f) => t + (h[i][f] || 0), 0);
function drawHistory(h) {
  const svg = $('history'); if (h.length < 2) { svg.innerHTML = $('history-x').innerHTML = ''; $('history-names').innerHTML = `<span class="none">${gridData?.waiting || gridData?.loading ? 'Loading' : 'No data'}</span>`; return; }
  const W = 1000, H = 300, max = Math.max(...h.map((p) => FUEL_ORDER.reduce((s, k) => s + (p[k] || 0), 0))) * 1.03;
  const x = (i) => (i / (h.length - 1)) * W, y = (v) => H - (v / max) * H;
  const base = h.map(() => 0); let out = '';
  for (const k of FUEL_ORDER) {
    const topLine = h.map((p, i) => base[i] + (p[k] || 0));
    out += `<path fill="${css('--' + k) || css('--text')}" stroke="${css('--card')}" stroke-width="1" vector-effect="non-scaling-stroke" d="M${topLine.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('L')}L${base.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).reverse().join('L')}Z"/>`;
    topLine.forEach((v, i) => { base[i] = v; });
  }
  svg.innerHTML = out;
  // Named where the band is thick enough to hold the word, at the point along the day where it is thickest.
  const names = Object.fromEntries((gridData?.mix || []).map((m) => [m.key, m.label.replace('Pumped storage', 'Pumped').split(',')[0]]));
  let marks = '';
  for (const k of FUEL_ORDER) {
    let best = -1, thick = 0;
    for (let i = Math.round(h.length * 0.04); i < h.length * 0.9; i++) { const v = h[i][k] || 0; if (v > thick) { thick = v; best = i; } }
    if (best >= 0 && thick / max > 0.085) marks += `<span style="left:${((best / (h.length - 1)) * 100).toFixed(1)}%;top:${(100 - ((bandBase(h, k, best) + thick / 2) / max) * 100).toFixed(1)}%">${esc(names[k] || cap1(k))}</span>`;
  }
  $('history-names').innerHTML = marks;
  const t = (p) => clockFmt.format(new Date(p.t));
  $('history-x').innerHTML = [0, .25, .5, .75, 1].map((f) => `<span>${f === 1 && !gridData?.name ? 'now' : t(h[Math.round(f * (h.length - 1))])}</span>`).join('');
}
let hzNow = null;
async function loadFreq() {
  if (!config || !isGrid(shown) || config.panels.frequency === false) return;
  const code = gridOn; let f; try { f = await track('freq', getJson(code === 'gb' ? 'api/freq' : `api/europe/freq?country=${code}`)); } catch { return; }
  if (!f.latest || code !== gridOn) return;
  const ok = f.normal || 0.1, good = f.normal || 0.2; hzNow = f; // other grids are held to their own limits
  $('hz-zone').textContent = f.zone || '';
  const hz = f.latest.hz, off = Math.abs(hz - 50);
  const colour = off < ok ? css('--good') : off < 0.2 ? css('--warn') : css('--bad');
  $('hz').textContent = hz.toFixed(3);
  const note = $('hz-note'); note.style.color = colour;
  const mhz = Math.round((hz - 50) * 1000);
  note.textContent = `${mhz > 0 ? '+' : mhz < 0 ? '−' : '±'}${Math.abs(mhz)} mHz · ${off < ok ? 'Normal' : off < 0.2 ? (hz > 50 ? 'High' : 'Low') : 'Outside limits'}`;
  // A dial from 49.7 to 50.3: green inside the limits, amber beyond, the needle at the reading.
  const cx = 200, cy = 172, R = 150, ang = (v) => ((Math.min(50.32, Math.max(49.68, v)) - 50) / 0.3) * 100 * (Math.PI / 180), pt = (v, r) => `${(cx + r * Math.sin(ang(v))).toFixed(1)},${(cy - r * Math.cos(ang(v))).toFixed(1)}`;
  const arc = (a, b, col) => `<path d="M${pt(a, R)}A${R},${R} 0 0 1 ${pt(b, R)}" fill="none" stroke="${col}" stroke-width="13"/>`;
  $('hz-dial').innerHTML = `${arc(49.7, 50 - good, css('--warn'))}${arc(50 - good, 50 + good, css('--good'))}${arc(50 + good, 50.3, css('--warn'))}
    ${[49.8, 49.9, 50, 50.1, 50.2].map((v) => `<line x1="${pt(v, R - 10).split(',')[0]}" y1="${pt(v, R - 10).split(',')[1]}" x2="${pt(v, R + (v === 50 ? 16 : 10)).split(',')[0]}" y2="${pt(v, R + (v === 50 ? 16 : 10)).split(',')[1]}" stroke="${css('--text')}" stroke-width="${v === 50 ? 3 : 1.5}" opacity=".8"/>`).join('')}
    ${[49.7, 49.8, 50, 50.2, 50.3].map((v) => `<text x="${pt(v, R - 30).split(',')[0]}" y="${+pt(v, R - 30).split(',')[1] + 5}" font-size="15" fill="${css('--dim')}" text-anchor="middle">${v.toFixed(1)}</text>`).join('')}
    <line x1="${cx}" y1="${cy}" x2="${pt(hz, R - 4).split(',')[0]}" y2="${pt(hz, R - 4).split(',')[1]}" stroke="${css('--text')}" stroke-width="5" stroke-linecap="round"/>
    <circle cx="${cx}" cy="${cy}" r="17" fill="${colour}" opacity=".35"/><circle cx="${cx}" cy="${cy}" r="7" fill="${css('--text')}"/>`;
  const pts = f.points, min = Math.min(49.9, ...pts.map((p) => p.hz)), max = Math.max(50.1, ...pts.map((p) => p.hz));
  const at = pts.map((p) => +new Date(p.t)), a0 = at[0], a1 = at.at(-1), ago = (t) => { const m = Math.round((Date.now() - t) / 60e3); return m < 2 ? 'now' : `${m} min ago`; };
  $('hz-from').textContent = a1 - a0 > 60e3 ? ago(a0) : ''; $('hz-to').textContent = ago(a1);
  const sy = (v) => 66 - ((v - min) / (max - min)) * 62;
  $('hz-spark').innerHTML = `<line x1="0" x2="400" y1="${sy(50)}" y2="${sy(50)}" stroke="${css('--dim')}" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/><polyline fill="none" stroke="${css('--accent')}" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" points="${pts.map((p, i) => `${(((at[i] - a0) / (a1 - a0 || 1)) * 400).toFixed(1)},${sy(p.hz).toFixed(1)}`).join(' ')}"/>`;
}

// Trains -------------------------------------------------------------------------------------------------------------
// The board is split-flap: every character sits on its own tile, and a tile that changes flips.
const flapOld = new Map();
function flap(key, text, width, cls = '') {
  const t = String(text).toUpperCase().padEnd(width).slice(0, width), old = flapOld.get(key) || '';
  flapOld.set(key, t);
  return `<span class="${cls}">${[...t].map((ch, i) => `<i${old && old[i] !== ch ? ' class="new"' : ''}>${esc(ch)}</i>`).join('')}</span>`;
}
let boardSample = false, railSample = false;
function sampleNote() {
  const el = $('sample'); el.hidden = !(boardSample || railSample);
  el.textContent = boardSample && railSample ? 'SAMPLE TRAINS · NOT LIVE' : boardSample ? 'SAMPLE BOARD · NOT LIVE' : 'MAP AND FIGURES ARE SAMPLES';
}
// Whose data is on the screen. National Rail is credited only when its board is what is shown, which is not known
// until the board has loaded: so this is called again then.
function credit() {
  const v = shown, darwin = (b) => !!b && !b.sample && b.source !== 'timetable';
  const national = v === 'trains' ? darwin(boardData) : v === 'follow' ? !!follow?.from && darwin(follow) : false;
  $('credit').textContent = v === 'grid' ? 'Contains BMRS data © Elexon Limited copyright and database right · NESO Carbon Intensity (CC BY 4.0) and embedded wind · Sheffield Solar PV_Live · Open-Meteo'
    : v === 'power' ? 'Contains BMRS data © Elexon Limited copyright and database right · NESO (Open Data Licence, CC BY 4.0) · Power Station Dictionary (MIT) · Open-Meteo'
    : ['world', 'europe', 'country', 'countrygrid'].includes(v) ? 'Energy-Charts.info, Fraunhofer ISE (CC BY 4.0) · Elexon BMRS · RTE (Licence Ouverte) · Energinet · Statnett · Natural Earth'
    : v === 'trains' || v === 'follow' || v === 'steam' ? (national ? 'Powered by National Rail Enquiries · ' : '') + 'Network Rail open data (OGL) · Stations: NaPTAN (OGL) · Lines © OpenStreetMap contributors' : '';
}
const drawWhich = (which = config.board) => { for (const b of $('which').children) b.setAttribute('aria-pressed', b.dataset.board === which); };
async function loadTrains() {
  if (!config || shown !== 'trains') return;
  $('stn').textContent = config.station.name; drawWhich();
  const arriving = config.board === 'arrivals';
  let b; try { b = await track('trains', getJson(`api/trains?board=${config.board}`)); } catch { return; }
  if (arriving !== (config.board === 'arrivals')) return; // the other board was chosen meanwhile
  boardData = b; credit();
  $('stn').textContent = b.station?.name || config.station.name;
  // Said only when something is missing: made from the timetable, and no live reports to say what is late.
  $('stn-sub').textContent = [config.destination && !arriving ? `To ${config.destination.name}` : '', b.source === 'timetable' && !b.liveDelays ? 'No live delays' : ''].filter(Boolean).join(' · ');
  boardSample = !!b.sample; sampleNote();
  const rows = $('rows');
  const many = b.services.length > 6, tv = $('view-trains');
  if (tv.classList.contains('many') !== many) { tv.classList.toggle('many', many); drawMap(); } // the map may have changed height
  rows.style.setProperty('--n', Math.max(1, b.services.length)); rows.style.setProperty('--flap', `${Math.min(1.36, 8.2 / b.services.length).toFixed(2)}rem`); // more rows, smaller tiles
  rows.innerHTML = b.services.length
    ? b.services.map((s, i) => `<div class="flap" data-row="${i}">${flap(`t${i}`, s.due, 5)}${flap(`d${i}`, boardName(arriving ? s.origin : s.destination, 17), 17)}${flap(`p${i}`, s.platform || '', 3)}${flap(`e${i}`, s.status === 'ontime' ? ' ON TIME' : s.status === 'cancelled' ? 'CANCELLED' : s.expected.padStart(9), 9, s.status)}</div>`).join('')
    : `<div class="empty">${b.error ? 'Train times are not available at the moment' : 'No trains are due in the next two hours'}</div>`;
  const first = b.services.find((s) => s.status !== 'cancelled');
  const line = [first?.calls?.length ? arriving ? `<b>The ${esc(first.due)} from ${esc(first.origin)}</b>${first.calls.length > 1 ? ` via ${first.calls.slice(1).map((c) => esc(c.name) + (c.time ? ` (${esc(c.time)})` : '')).join(', ')}` : ''}.` : `<b>The ${esc(first.due)} to ${esc(first.destination)}</b> calls at ${first.calls.map((c) => esc(c.name) + (c.time ? ` (${esc(c.time)})` : '')).join(', ')}.${first.coaches ? ` ${first.coaches} coaches.` : ''}` : '', ...(b.messages || []).map(esc)].filter(Boolean).join(' &nbsp; • &nbsp; ');
  const span = $('calls').firstElementChild;
  if (span.dataset.line !== line) { span.dataset.line = line; span.innerHTML = line; $('calls').style.setProperty('--scroll', `${Math.max(20, line.length / 6)}s`); }
}

// The map: every station as a faint dot (which draws Britain's railway by itself), every train a bright one.
let backdrop = null, rail = null, picked = null;
// Dragging a map: how far each has been pulled from where it would sit, in degrees. It eases back after a pause.
const pan = {}, panBack = {};
const shifted = (id, mid) => (pan[id] ? { lat: mid.lat + pan[id].dlat, lon: mid.lon + pan[id].dlon } : mid);
const redraw = { map: () => drawMap(), fmap: () => drawFollow(), smap: () => drawSteam(), pmap: () => drawPower(), emap: () => drawEurope(), cmap: () => drawEurope('cmap') };
let redrawDue = null, lastDrag = 0;
const redrawSoon = (id) => { (redrawDue ||= new Set()).add(id); requestAnimationFrame(() => { const ids = redrawDue; redrawDue = null; ids?.forEach((i) => redraw[i]()); }); };
function recentre(id) {
  clearTimeout(panBack[id]); const from = pan[id]; if (!from) return;
  if (id === 'map' && spot) { spot = null; tzoom = 1; clearTimeout(tzoomBack); }
  const t0 = performance.now(), step = (now) => { const f = Math.min(1, (now - t0) / 500), e = 1 - (1 - f) ** 3; if (f >= 1) delete pan[id]; else pan[id] = { dlat: from.dlat * (1 - e), dlon: from.dlon * (1 - e) }; redraw[id](); mapTools(id); if (f < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
// The two buttons on every map: what it is drawn over, and (once dragged) back to where it was.
function mapTools(id) {
  const box = $(id).parentElement; let el = box.querySelector('.map-tools');
  if (!el) {
    el = document.createElement('div'); el.className = 'map-tools'; el.innerHTML = '<button class="back" hidden></button><button class="layers">Map</button><em class="map-credit"></em>'; box.append(el);
    el.querySelector('.back').addEventListener('click', () => (id === 'pmap' && powerZoomed() ? unfocusPlant(true) : recentre(id)));
    el.querySelector('.layers').addEventListener('click', () => openSheet(`<h1>Map</h1><p class="dim">Background layer</p><div class="sheet-actions">${MAP_LAYERS.map((l) => actBtn(l[0].toUpperCase() + l.slice(1), { do: 'mapLayer', layer: l }, config.mapLayer === l ? 'main' : '')).join('')}</div>`));
  }
  const back = el.querySelector('.back'); const all = id === 'pmap' && powerZoomed(); // zoomed in on the generators: the way back out
  back.hidden = !pan[id] && !all; back.textContent = all ? 'Show all Britain' : id === 'fmap' ? 'Back to the train' : 'Re-centre';
  el.querySelector('.map-credit').textContent = TILES[config.mapLayer]?.credit || '';
}
for (const id of ['map', 'fmap', 'smap', 'pmap', 'emap', 'cmap']) {
  const cv = $(id); let start = null; cv.style.touchAction = 'none';
  cv.addEventListener('pointerdown', (e) => { if (where[id]) { start = { x: e.clientX, y: e.clientY, from: pan[id] || { dlat: 0, dlon: 0 }, moved: false }; try { cv.setPointerCapture(e.pointerId); } catch { /* fine without */ } } });
  cv.addEventListener('pointermove', (e) => {
    if (!start) return; const dx = e.clientX - start.x, dy = e.clientY - start.y, m = where[id];
    if (!start.moved && Math.hypot(dx, dy) < 10) return; // a tap that wobbled, not a drag
    start.moved = true; clearTimeout(panBack[id]);
    pan[id] = { dlat: start.from.dlat + dy / m.ky, dlon: start.from.dlon - dx / m.kx }; redrawSoon(id);
  });
  const end = () => {
    if (start?.moved) { // let go: stay put for half a minute, then go back to the trains
      lastDrag = Date.now(); panBack[id] = setTimeout(() => recentre(id), 30_000); mapTools(id);
      override = { view: shown, until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) };
    }
    start = null;
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
}
// Street, terrain and satellite pictures, fetched as the standard square map tiles and laid under the display's own
// drawing: each tile is placed by its corners, so the trains and stations sit in the right place on it.
const TILES = {
  street: { url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, max: 18, credit: '© OpenStreetMap contributors' },
  terrain: { url: (z, x, y) => `https://${'abc'[(x + y) % 3]}.tile.opentopomap.org/${z}/${x}/${y}.png`, max: 16, credit: '© OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA)' },
  satellite: { url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`, max: 17, credit: 'Imagery © Esri, Maxar, Earthstar Geographics' },
};
const tileCache = new Map();
function tile(url, id) {
  let t = tileCache.get(url);
  if (!t) {
    t = new Image(); t.onload = () => { t.ready = true; redrawSoon(id); }; t.onerror = () => { t.failed = Date.now(); }; t.src = url; tileCache.set(url, t);
    if (tileCache.size > 350) tileCache.delete(tileCache.keys().next().value);
  } else if (t.failed && Date.now() - t.failed > 60_000) { tileCache.delete(url); }
  return t.ready ? t : null;
}
function drawTiles(c, cv, mid, kx, ky, w, h) {
  mapTools(cv.id);
  const layer = TILES[config.mapLayer]; if (!layer) return false;
  let z = Math.max(4, Math.min(layer.max, Math.round(Math.log2((360 * kx) / 256))));
  const lonW = mid.lon - w / 2 / kx, lonE = mid.lon + w / 2 / kx, latN = Math.min(85, mid.lat + h / 2 / ky), latS = Math.max(-85, mid.lat - h / 2 / ky);
  const tx = (lon, n) => ((lon + 180) / 360) * n, ty = (lat, n) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const latOf = (y, n) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  while (z > 4 && (tx(lonE, 2 ** z) - tx(lonW, 2 ** z) + 1) * (ty(latS, 2 ** z) - ty(latN, 2 ** z) + 1) > 60) z--;
  const n = 2 ** z, X = (lon) => w / 2 + (lon - mid.lon) * kx, Y = (lat) => h / 2 - (lat - mid.lat) * ky;
  for (let x = Math.floor(tx(lonW, n)); x <= Math.floor(tx(lonE, n)); x++) for (let y = Math.max(0, Math.floor(ty(latN, n))); y <= Math.min(n - 1, Math.floor(ty(latS, n))); y++) {
    const img = tile(layer.url(z, ((x % n) + n) % n, y), cv.id); if (!img) continue;
    const x0 = X((x / n) * 360 - 180), x1 = X(((x + 1) / n) * 360 - 180), y0 = Y(latOf(y, n)), y1 = Y(latOf(y + 1, n));
    c.drawImage(img, x0, y0, x1 - x0 + 0.5, y1 - y0 + 0.5);
  }
  c.fillStyle = css('--bg'); c.globalAlpha = config.theme === 'light' ? 0.25 : 0.45; c.fillRect(0, 0, w, h); c.globalAlpha = 1; // dimmed, so the trains stand out
  return true;
}
const where = {}; // for each map, how places turn into points on the screen: used to work out what a finger landed on
// Shape as well as colour, so nothing on a map is told apart by colour alone. Each is drawn to look the same size.
const SHAPES = { circle: 0, diamond: 4, triangle: 3, square: 4, down: 3, hexagon: 6 };
function shapePath(c, shape, x, y, r) {
  c.beginPath();
  if (shape === 'circle' || !(shape in SHAPES)) { c.arc(x, y, r, 0, 7); return; }
  const n = SHAPES[shape], R = r * (n === 3 ? 1.45 : shape === 'square' ? 1.3 : 1.25);
  const turn = shape === 'square' ? Math.PI / 4 : shape === 'down' ? Math.PI / 2 : shape === 'hexagon' ? 0 : -Math.PI / 2;
  const cy = n === 3 ? y + (shape === 'down' ? -1 : 1) * R * 0.2 : y; // a triangle's middle sits low of its points
  for (let i = 0; i < n; i++) { const a = turn + (i * 2 * Math.PI) / n; c[i ? 'lineTo' : 'moveTo'](x + Math.cos(a) * R, cy + Math.sin(a) * R); }
  c.closePath();
}
const TRAIN_SHAPE = ['circle', 'diamond', 'triangle', 'square', 'circle', 'circle']; // on time, 5+ late, 15+ late, freight, –, special (ringed)
const FUEL_SHAPE = { gas: 'square', nuclear: 'circle', biomass: 'triangle', hydro: 'diamond', storage: 'down', battery: 'hexagon', other: 'square' };
const DOT = ['#3ddc84', '#ffb648', '#ff5d5d', '#b18cff', '#ff5d5d', '#ffc928']; // the last is a steam or special train
// The train map's own + and −: closer in on what is in the middle, back out again by itself after a pause.
let tzoom = 1, tzoomBack = null;
function zoomTrains(by) {
  tzoom = Math.min(16, Math.max(config.mapArea === 'britain' ? 1 : 0.25, tzoom * by)); clearTimeout(tzoomBack);
  if (tzoom !== 1) { tzoomBack = setTimeout(() => { tzoom = 1; drawMap(); }, 2 * 60e3); override = { view: 'trains', until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) }; }
  drawMap();
}
$('t-in').addEventListener('click', () => zoomTrains(2)); $('t-out').addEventListener('click', () => zoomTrains(0.5));
function drawMap() {
  const cv = $('map'); if (!rail || !backdrop || shown !== 'trains') return;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = w / 432; // one unit is one pixel on the Pi's screen
  const britain = config.mapArea === 'britain';
  const mid = shifted('map', britain ? { lat: 54.6, lon: -3.2 } : rail.centre), halfKm = (britain ? 560 : 85) / tzoom; // half the height shown
  const k = h / 2 / halfKm, kx = 111 * Math.cos((mid.lat * Math.PI) / 180) * k, ky = 111 * k;
  const X = (lon) => w / 2 + (lon - mid.lon) * kx, Y = (lat) => h / 2 - (lat - mid.lat) * ky;
  const inside = (x, y) => x > -5 && x < w + 5 && y > -5 && y < h + 5;
  where.map = { X, Y, kx, ky };
  const layered = drawTiles(c, cv, mid, kx, ky, w, h);
  $('map-area').textContent = britain ? 'Zoom to region' : 'Show all Britain';
  c.strokeStyle = css('--line'); c.lineWidth = (britain ? 0.8 : 1.6) * u; c.lineJoin = 'round'; if (!layered) strokeLines(c, tracksNear(mid.lat, mid.lon, britain ? 700 : 150), X, Y);
  c.fillStyle = css('--dim'); c.globalAlpha = britain ? 0.4 : 0.55;
  const sr = (britain ? 0.8 : 1.6) * u;
  for (const [lat, lon] of backdrop.stations) { const x = X(lon), y = Y(lat); if (inside(x, y)) { c.beginPath(); c.arc(x, y, sr, 0, 7); c.fill(); } }
  c.globalAlpha = 1;
  Object.assign(where.map, { u, r: (britain ? 1.7 : 4.2) * u, britain, w, h });
  c.font = `600 ${12 * u}px system-ui, sans-serif`; c.textBaseline = 'middle';
  const placed = [];
  const home = norm(config.station.name);
  // Zoomed in, every station in view is a candidate for a name, the usual ones first; names that would overlap are left out.
  const close = tzoom >= (britain ? 8 : 2), more = close ? backdrop.stations.filter(([la, lo, n]) => n && inside(X(lo), Y(la))).map(([lat, lon, name]) => ({ name, lat, lon })) : [];
  // The board's own station is always named and ringed, whether or not it is one of the places usually named.
  const own = rail.centre?.name && norm(rail.centre.name) === home ? [{ name: rail.centre.name, lat: rail.centre.lat, lon: rail.centre.lon }] : [];
  for (const o of own) { const x = X(o.lon), y = Y(o.lat); if (inside(x, y)) { c.strokeStyle = css('--accent'); c.lineWidth = 1.5 * u; c.beginPath(); c.arc(x, y, 5 * u, 0, 7); c.stroke(); } }
  if (spot) { const x = X(spot.lon), y = Y(spot.lat), tw = c.measureText(spot.name).width; if (inside(x, y)) { // the one asked for
    c.strokeStyle = css('--text'); c.lineWidth = 2 * u; c.beginPath(); c.arc(x, y, 7 * u, 0, 7); c.stroke();
    placed.push({ x: x - 5 * u, y, tw }); c.fillStyle = css('--bg'); c.globalAlpha = 0.7; c.fillRect(x + 9 * u, y - 7 * u, tw + 4 * u, 14 * u); c.globalAlpha = 1; c.fillStyle = css('--text'); c.fillText(spot.name, x + 11 * u, y); } }
  for (const l of [...own, ...backdrop.labels.filter((l) => !own.length || norm(l.name) !== home), ...more.filter((l) => !own.length || norm(l.name) !== home)]) {
    const x = X(l.lon), y = Y(l.lat), name = l.name.replace(/ (Piccadilly|New Street|Kings Cross|Central|Temple Meads|Lime Street|Forster Square|North|Westgate|St Davids|Manchester Road)$/, '');
    const mine = norm(l.name) === home, tw = c.measureText(mine ? l.name : name).width;
    if (mine && inside(x, y)) { // never left out: it goes to the left of its dot if there is no room on the right
      const lx = x + tw + 8 * u > w ? x - tw - 9 * u : x + 5 * u, ly = Math.min(h - 22 * u, Math.max(14 * u, y));
      placed.push({ x: lx - 5 * u, y: ly, tw });
      c.fillStyle = css('--bg'); c.globalAlpha = 0.6; c.fillRect(lx, ly - 7 * u, tw + 4 * u, 14 * u); c.globalAlpha = 1;
      c.fillStyle = css('--accent'); c.fillText(l.name, lx + 2 * u, ly); continue;
    }
    if (!inside(x, y) || x + tw + 8 * u > w || y < 14 * u || y > h - 22 * u) continue;
    if (britain && tzoom < 4 && !['Leeds', 'London', 'Edinburgh', 'Glasgow', 'Manchester', 'Birmingham', 'Cardiff', 'Newcastle', 'Bristol', 'Inverness', 'Aberdeen', 'Norwich', 'Plymouth', 'Carlisle', 'Skipton'].includes(name) && norm(l.name) !== home) continue;
    if (placed.some((q) => Math.abs(q.y - y) < 13 * u && x < q.x + q.tw + 10 * u && q.x < x + tw + 10 * u)) continue;
    placed.push({ x, y, tw });
    c.fillStyle = css('--bg'); c.globalAlpha = 0.6; c.fillRect(x + 5 * u, y - 7 * u, tw + 4 * u, 14 * u); c.globalAlpha = 1;
    c.fillStyle = norm(l.name) === home ? css('--accent') : css('--text'); c.fillText(name, x + 7 * u, y);
  }
  drawDots();
}
// The trains, on a layer of their own above the map, so they can be moved several times a second without drawing
// the map again. Each comes with where it is and where it will be 40 seconds on: the dot slides between the two.
let railAt = 0;
const dotAt = (t, now) => { const f = Math.min(1.5, Math.max(0, (now - railAt) / 40e3)); return [t[0] + ((t[3] ?? t[0]) - t[0]) * f, t[1] + ((t[4] ?? t[1]) - t[1]) * f]; };
const sprites = new Map();
// A glowing dot, drawn once per colour and size and then stamped: far cheaper than a thousand soft-edged circles.
function sprite(code, r, dpr) {
  const key = `${code}|${r.toFixed(2)}|${dpr}`; if (sprites.has(key)) return sprites.get(key);
  if (sprites.size > 40) sprites.clear();
  const half = Math.ceil(r * 3), cv = document.createElement('canvas'); cv.width = cv.height = Math.ceil(half * 2 * dpr);
  const c = cv.getContext('2d'); c.scale(dpr, dpr); c.fillStyle = c.shadowColor = DOT[code]; c.shadowBlur = r * 1.5; shapePath(c, TRAIN_SHAPE[code], half, half, r); c.fill();
  sprites.set(key, { cv, half }); return sprites.get(key);
}
// A station picked from a train's list of stops: the train map glides there, close in, and rings it until it re-centres.
let spot = null;
async function goToStation(name) {
  backdrop ||= await getJson('api/rail/stations'); const s = backdrop.stations.find((x) => norm(x[2]) === norm(name)); if (!s || !rail) return openStation(name);
  const britain = config.mapArea === 'britain', home = britain ? { lat: 54.6, lon: -3.2 } : rail.centre, from = shifted('map', home), z0 = tzoom, z1 = britain ? 16 : 4, t0 = performance.now(), mine = (spot = { lat: s[0], lon: s[1], name: s[2] });
  clearTimeout(panBack.map); clearTimeout(tzoomBack);
  override = { view: 'trains', until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) };
  const step = (now) => {
    if (spot !== mine) return; const f = Math.min(1, Math.max(0, (now - t0) / 700)), e = 1 - (1 - f) ** 3;
    pan.map = { dlat: from.lat + (mine.lat - from.lat) * e - home.lat, dlon: from.lon + (mine.lon - from.lon) * e - home.lon }; tzoom = z0 * (z1 / z0) ** e;
    drawMap(); if (f < 1) requestAnimationFrame(step); else { mapTools('map'); panBack.map = setTimeout(() => recentre('map'), 2 * 60e3); }
  };
  requestAnimationFrame(step);
}
function drawDots() {
  const cv = $('map-dots'), m = where.map; if (!rail || !m?.r || shown !== 'trains') return;
  const { X, Y, u, r, britain, w, h } = m, dpr = devicePixelRatio || 1, now = Date.now();
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  let ring = picked && !picked.id ? picked : null;
  for (const pass of [0, 3, 1, 2, 5]) for (const t of rail.trains) { // the late ones, then the specials, are drawn last, on top
    const code = t[2]; if (code !== pass) continue;
    const [lat, lon] = dotAt(t, now), x = X(lon), y = Y(lat);
    if (picked?.id && picked.id === t[5]) ring = { lat, lon };
    if (x < -5 || x > w + 5 || y < -5 || y > h + 5) continue;
    const s = sprite(code, r, dpr); c.drawImage(s.cv, x - s.half, y - s.half, s.half * 2, s.half * 2);
    if (code === 5) { c.strokeStyle = DOT[5]; c.lineWidth = 1.5 * u; c.beginPath(); c.arc(x, y, r * 2 + 2 * u, 0, 7); c.stroke(); }
    if (code === 2 && !britain) { c.strokeStyle = DOT[2]; c.globalAlpha = 0.45; c.lineWidth = u; c.beginPath(); c.arc(x, y, r * 2.3, 0, 7); c.stroke(); c.globalAlpha = 1; }
  }
  if (ring) { c.strokeStyle = css('--text'); c.lineWidth = 2 * u; c.beginPath(); c.arc(X(ring.lon), Y(ring.lat), r + 7 * u, 0, 7); c.stroke(); } // the train a finger chose
}
// Twice a second is smooth enough across a county; zoomed right in, where a train covers real distance on screen, four times.
let dotBeat = 0;
setInterval(() => { if (shown === 'trains' && (tzoom >= 4 || dotBeat++ % 2 === 0)) drawDots(); }, 250);
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
async function loadRail() {
  if (!config || shown !== 'trains') return;
  try { backdrop ||= await getJson('api/rail/stations'); rail = await track('rail', getJson('api/rail')); railAt = Date.now() - (rail.age || 0); } catch { return; }
  railSample = !!rail.sample; sampleNote();
  const s = rail.stats, n = (v) => (v == null ? '–' : v.toLocaleString('en-GB'));
  $('s-moving').textContent = n(s.moving);
  const diff = s.movingAnHourAgo == null ? null : s.moving - s.movingAnHourAgo;
  $('s-moving-sub').textContent = diff == null ? '' : `${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${Math.abs(diff)} vs 1 h ago`;
  $('s-ontime').innerHTML = s.onTimePct == null ? '–' : `${s.onTimePct}<sup>%</sup>`; $('s-ontime-sub').textContent = `${n(s.onTime)} of ${n(s.passenger)}`;
  $('s-late').textContent = n(s.late15); $('s-late-sub').textContent = s.avgLate15 ? `avg ${s.avgLate15} min` : '';
  $('s-canx').textContent = n(s.cancelledToday); $('s-canx-sub').textContent = s.cancelledPct == null ? '' : `${s.cancelledPct}% of today`;
  const d = rail.disruption, label = d ? (rail.sample ? 'Sample: ' : '') + d.level : '';
  $('disruption').hidden = $('ticker').hidden = !d;
  if (d) { $('disruption').firstElementChild.textContent = `${label} around ${d.where}`; $('disruption').lastElementChild.textContent = `${d.count} trains 15 minutes or more late`; $('ticker').firstElementChild.textContent = label; $('ticker').lastElementChild.textContent = d.text; }
  drawDay(rail.series); requestAnimationFrame(drawMap);
}
function drawDay(series) {
  const pts = series.map((p, i) => ({ i, t: new Date(p.t).getTime(), p: p.passenger, f: p.freight })).filter((p) => p.p != null);
  if (pts.length < 2) { $('day').innerHTML = ''; return; }
  const W = 1000, H = 120, max = Math.max(...pts.map((p) => p.p + p.f)) * 1.08, now = Date.now();
  const x = (i) => (i / (series.length - 1)) * W, y = (v) => H - (v / max) * H;
  const area = (list, top, base) => (list.length < 2 ? '' : `M${list.map((p) => `${x(p.i).toFixed(1)},${y(top(p)).toFixed(1)}`).join('L')}L${[...list].reverse().map((p) => `${x(p.i).toFixed(1)},${y(base(p)).toFixed(1)}`).join('L')}Z`);
  const past = pts.filter((p) => p.t <= now), ahead = pts.filter((p) => p.t >= now - 10 * 60e3);
  const nowX = x(past.length ? past.at(-1).i : 0);
  $('day').innerHTML = [[past, 1], [ahead, 0.35]].map(([l, o]) => `<path opacity="${o}" fill="#4aa6e8" d="${area(l, (p) => p.p + p.f, (p) => p.f)}"/><path opacity="${o}" fill="#a48bf0" d="${area(l, (p) => p.f, () => 0)}"/>`).join('')
    + `<line x1="${nowX}" x2="${nowX}" y1="0" y2="${H}" stroke="${css('--warn')}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
}

// Railway lines near a point, fetched once per place (none at all is fine: the maps still draw).
const trackCache = new Map();
function tracksNear(lat, lon, km) {
  const key = `${lat.toFixed(1)},${lon.toFixed(1)},${km}`;
  if (!trackCache.has(key)) { trackCache.set(key, []); getJson(`api/rail/tracks?lat=${lat.toFixed(1)}&lon=${lon.toFixed(1)}&km=${km}`).then((j) => trackCache.set(key, j.lines), () => trackCache.delete(key)); }
  return trackCache.get(key);
}
function strokeLines(c, lines, X, Y) {
  c.beginPath();
  for (const l of lines) for (let i = 0; i < l.length; i += 2) { const x = X(l[i + 1]), y = Y(l[i]); if (i) c.lineTo(x, y); else c.moveTo(x, y); }
  c.stroke();
}

// Follow a train -----------------------------------------------------------------------------------------------------
let follow = null, followSkew = 0, zoomMiles = null; // zoomMiles: what the buttons just asked for, until the settings catch up
const ZOOMS = [2, 3, 5, 9, 14, 20, 30, 50, 80, 120, 200];
const milesNow = () => zoomMiles ?? config.followMiles ?? 9;
function zoomBy(dir) {
  const now = milesNow(), next = dir > 0 ? ZOOMS.find((z) => z > now * 1.05) : [...ZOOMS].reverse().find((z) => z < now * 0.95);
  if (!next) return;
  zoomMiles = next; drawFollow();
  fetch('api/follow/zoom', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ miles: next }) }).catch(() => {});
}
$('f-in').addEventListener('click', () => zoomBy(-1));
$('f-out').addEventListener('click', () => zoomBy(1));
async function loadFollow() {
  if (!config?.follow || shown !== 'follow') return;
  try { follow = await track('follow', getJson('api/follow')); followSkew = follow.now - Date.now(); backdrop ||= await getJson('api/rail/stations'); } catch { return; }
  credit(); drawFollow();
}
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function drawFollow() {
  if (shown !== 'follow' || !follow?.configured) return;
  const t = follow.train, now = Date.now() + followSkew;
  $('f-sample').hidden = !follow.sample;
  if (!t) {
    $('f-title').textContent = follow.charter ? 'Steam train' : follow.live ? 'Train' : `${follow.from.name} to ${follow.to.name}`; $('f-where').textContent = follow.charter || follow.live ? follow.error : follow.error ? 'Departures unavailable' : 'Awaiting next departure'; $('f-next').textContent = '';
    $('f-tag').hidden = true; $('f-stop').textContent = '–'; $('f-count').textContent = ''; $('f-calls').innerHTML = ''; $('f-after').textContent = '';
    return;
  }
  const p = trainAt(t.calls, now), next = t.calls[p.next], late = t.lateMin ? `${t.lateMin} min late` : 'On time';
  $('f-title').textContent = t.title;
  $('f-where').textContent = p.state === 'waiting' ? `${late} · at ${t.calls[0].name}` : p.state === 'arrived' ? `Arrived ${next.name}` : p.state === 'at station' ? `${late} · at ${t.calls[p.prev].name}` : `${late} · ${p.frac < 0.5 ? 'leaving' : 'approaching'} ${p.frac < 0.5 ? t.calls[p.prev].name : next.name}`;
  if (t.seen === false && p.state !== 'waiting') $('f-where').textContent = 'No live report · timetable position';
  $('f-next').textContent = [p.state === 'arrived' ? '' : `next: ${t.calls[Math.max(p.next, 1)].name} ${clockFmt.format(t.calls[Math.max(p.next, 1)].t)}`, t.operator, t.coaches ? `${t.coaches} coaches` : ''].filter(Boolean).join(' · ');
  $('f-tag').hidden = p.state === 'arrived';
  $('f-speed').textContent = p.state === 'moving' ? `about ${p.speedMph} mph` : p.state === 'waiting' ? 'at the platform' : 'stopped';
  $('f-late').textContent = late; $('f-late').className = t.lateMin ? 'late' : 'ontime';
  $('f-label').textContent = p.state === 'waiting' ? `Leaves ${t.calls[0].name}` : p.state === 'arrived' ? 'Arrived' : next.stop === false ? 'Next: passes' : 'Next stop';
  $('f-stop').textContent = p.state === 'waiting' ? clockFmt.format(t.calls[0].t) : next.name;
  $('f-count').textContent = p.state === 'arrived' ? (t.special ? 'End of the run' : 'The next train will follow shortly') : `in ${mmss(p.etaMs)}`;
  $('f-count').style.fontSize = p.state === 'arrived' ? '1.2rem' : '';
  $('f-prog').style.width = `${(p.state === 'moving' ? p.frac : p.state === 'arrived' ? 1 : 0) * 100}%`;
  const many = t.calls.length > 11, shownCalls = t.calls.map((c, i) => [c, i]).filter(([c, i]) => !many || c.stop !== false || i === p.next);
  $('f-calls').innerHTML = shownCalls.map(([c, i]) => `<div data-station="${esc(c.name)}" class="f-call ${c.stop === false ? 'pass ' : ''}${i < p.next || p.state === 'arrived' ? 'passed' : i === p.next && p.state !== 'waiting' ? 'next' : ''}"><i></i><span>${esc(c.name)}${c.stop === false ? ' (passes)' : ''}</span><time>${clockFmt.format(c.t)}</time></div>`).join('');
  $('f-after').textContent = follow.after.length ? `Then: ${follow.after.map((a) => a.title).join(', then ')}` : '';

  const cv = $('fmap'), w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const miles = milesNow(), u = h / 630, halfKm = (miles * 1.609) / 2, k = h / 2 / halfKm, kx = 111 * Math.cos((p.lat * Math.PI) / 180) * k, ky = 111 * k;
  const cen = shifted('fmap', p), X = (lon) => w / 2 + (lon - cen.lon) * kx, Y = (lat) => h / 2 - (lat - cen.lat) * ky, tx = X(p.lon), ty = Y(p.lat); // tx, ty: where the train is drawn
  where.fmap = { X, Y, kx, ky, extra: t.calls };
  $('f-tag').style.left = `${tx}px`; $('f-tag').style.top = `${ty}px`;
  const layered = drawTiles(c, cv, cen, kx, ky, w, h);
  c.lineJoin = c.lineCap = 'round';
  c.strokeStyle = css('--line'); c.lineWidth = 2.5 * u; if (!layered) strokeLines(c, tracksNear(cen.lat, cen.lon, halfKm < 15 ? 40 : halfKm < 50 ? 120 : halfKm < 120 ? 300 : 700), X, Y); // every line nearby
  $('f-miles').textContent = `${miles} miles`;
  const route = t.calls.flatMap((s) => [s.lat, s.lon]);
  c.strokeStyle = t.special ? css('--steam') : css('--dim'); c.globalAlpha = 0.55; c.lineWidth = 7 * u; strokeLines(c, [route], X, Y); // this train's journey (a steam train's whole route in gold)
  c.strokeStyle = css('--good'); c.globalAlpha = 0.8; strokeLines(c, [[...t.calls.slice(0, p.prev + 1).flatMap((s) => [s.lat, s.lon]), p.lat, p.lon]], X, Y); c.globalAlpha = 1; // the part done
  // Every station in view is a dot with its name; this train's stops are ringed and named first.
  const far = miles > 30, labels = [], stops = new Set(t.calls.map((s) => norm(s.name))), seen = new Set();
  c.fillStyle = css('--dim'); c.globalAlpha = 0.6;
  for (const [lat, lon, name] of backdrop?.stations || []) {
    const x = X(lon), y = Y(lat); if (x < 0 || x > w || y < 0 || y > h) continue;
    c.beginPath(); c.arc(x, y, (far ? 2 : 3.5) * u, 0, 7); c.fill();
    const key = norm(name); if (stops.has(key) || seen.has(key)) continue; seen.add(key);
    labels.push({ px: x, py: y, x: x + 8 * u, y: y - 10 * u, name, small: true, rank: 1000 + Math.hypot(x - w / 2, y - h / 2) });
  }
  c.globalAlpha = 1; c.textBaseline = 'middle';
  t.calls.forEach((s, i) => {
    const x = X(s.lon), y = Y(s.lat); if (x < -50 || x > w + 50 || y < 0 || y > h) return;
    const done = i < p.next, nextUp = i === p.next, rr = (far ? 5 : 7) * (s.stop === false ? 0.6 : 1) * u;
    c.fillStyle = done ? css('--good') : css('--card'); c.strokeStyle = done ? css('--good') : nextUp ? css('--warn') : css('--text'); c.lineWidth = 3 * u;
    c.beginPath(); c.arc(x, y, rr, 0, 7); c.fill(); c.stroke();
    if (nextUp) { c.lineWidth = 1.5 * u; c.beginPath(); c.arc(x, y, rr + 5 * u, 0, 7); c.stroke(); }
    labels.push({ px: x, py: y, x: x + 12 * u, y: y + 8 * u, name: s.name, small: s.stop === false && i !== p.next, rank: i === p.next ? 0 : (s.stop === false ? 100 : 0) + Math.abs(i - p.next) });
  });
  // Names go on after the dots: the next stop first, then the other stops, then other stations from the middle
  // outwards. One that would sit on another name, the train's tag, the heading or the buttons is left off.
  const headH = $('f-head').offsetHeight;
  const taken = [{ x: tx - 45 * u, y: ty - 30 * u, tw: 330 * u, th: 60 * u }, { x: w - 90 * u, y: h / 2 - 110 * u, tw: 90 * u, th: 220 * u }];
  for (const l of labels.sort((a, b) => a.rank - b.rank)) {
    const size = (l.small ? 13 : 17) * u, th = size * 1.45; c.font = `${l.small ? 500 : 600} ${size}px system-ui, sans-serif`;
    const tw = c.measureText(l.name).width + 8 * u;
    const clear = (x, y) => !(y < headH || x < 0 || x + tw > w || y + th > h || taken.some((q) => x < q.x + q.tw && q.x < x + tw && y < q.y + (q.th || th) && q.y < y + th));
    // A name is tried all round its dot before it is given up on: its usual place, then right, left, below and
    // above; one of this train's own stops also further below and above, clear of the train's tag.
    const g = (l.small ? 8 : 12) * u, far = 36 * u;
    const spots = [[l.x, l.y], [l.px + g, l.py - th / 2], [l.px + g, l.py + 8 * u], [l.px + g, l.py - th - 8 * u], [l.px - tw - g, l.py - th / 2], [l.px - tw - g, l.py + 8 * u], [l.px - tw - g, l.py - th - 8 * u], [l.px - tw / 2, l.py + g], [l.px - tw / 2, l.py - th - g],
      ...(l.small ? [] : [[l.px - tw / 2, l.py + far], [l.px - tw / 2, l.py - th - far]])];
    const spot = spots.find(([x, y]) => clear(x, y)); if (!spot) continue;
    [l.x, l.y] = spot;
    taken.push({ ...l, tw, th });
    c.fillStyle = css('--bg'); c.globalAlpha = 0.7; c.fillRect(l.x, l.y, tw, th); c.globalAlpha = 1;
    c.fillStyle = l.small ? css('--dim') : css('--text'); c.fillText(l.name, l.x + 4 * u, l.y + th / 2);
  }
  // The train: a short bright bar lying along its direction of travel, with a glow and a ring like the map's late trains.
  c.save(); c.translate(tx, ty); c.rotate((((p.bearing ?? 90) - 90) * Math.PI) / 180);
  const colour = t.lateMin >= 15 ? '#ff5d5d' : t.lateMin >= 5 ? '#ffb648' : '#3ddc84';
  c.shadowColor = colour; c.shadowBlur = 22 * u; c.fillStyle = '#f4f7fb'; c.beginPath(); c.roundRect(-26 * u, -7 * u, 52 * u, 14 * u, 7 * u); c.fill();
  c.shadowBlur = 0; c.fillStyle = colour; c.beginPath(); c.roundRect(12 * u, -7 * u, 14 * u, 14 * u, 7 * u); c.fill(); c.restore();
  c.strokeStyle = colour; c.globalAlpha = 0.4; c.lineWidth = 2 * u; c.beginPath(); c.arc(tx, ty, 40 * u, 0, 7); c.stroke(); c.globalAlpha = 1;
}


// Touch --------------------------------------------------------------------------------------------------------------
// A tap opens a sheet of detail over the view; buttons on it change what the display shows (on the display's own
// screen only: anywhere else, such as a TV showing this page, they do nothing and say so).
let sheetTimer = null, sheetAt = 0;
function openSheet(html, stay = 2 * 60_000) {
  if ($('sheet').hidden) sheetAt = Date.now();
  $('sheet-body').innerHTML = html; $('sheet').hidden = false;
  clearTimeout(sheetTimer); sheetTimer = setTimeout(closeSheet, stay);
  override = { view: shown, until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) }; // stay on this view meanwhile
}
function closeSheet() { $('sheet').hidden = true; clearTimeout(sheetTimer); if (picked) { picked = null; drawDots(); } if (pickedPlant != null) { pickedPlant = null; drawPower(); } }
async function act(what) {
  let r; try { r = await (await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) })).json(); } catch { r = null; }
  if (!r?.ok) { openSheet(`<h1>Not changed</h1><p>${esc(r?.message || 'Change on the display or via Claude.')}</p>`); return; }
  if (what.do === 'view') { closeSheet(); await pollConfig(); override = null; tick(); return; }
  if (['theme', 'textSize', 'turn', 'place', 'night'].includes(what.do)) { const view = shown; await pollConfig(); if (what.do === 'place') loadGrid(); override = { view, until: Date.now() + 2 * 60e3 }; tick(); settingsSheet(); return; } // stay on the sheet to see the change
  closeSheet();
  // Following (or stopping) changes the view, and a new board station is shown on the Trains screen; everything else
  // is a change to the screen being looked at, which stays up.
  const view = what.do === 'station' ? 'trains' : shown, moves = what.do === 'follow' || what.do === 'followTrain' || what.do === 'followPlan' || what.do === 'unfollow';
  await pollConfig(); override = moves ? null : { view, until: Date.now() + 10 * 60e3 }; tick(); if (what.do === 'station') choose(view);
  if (what.do === 'station' || what.do === 'board') loadTrains();
}
// Settings: a tap on the clock. Theme, text size, which way up the screen is, and the way into setup.
const TURNS = { landscape: 'Landscape', portrait: 'Portrait', 'landscape-flipped': 'Landscape, flipped', 'portrait-flipped': 'Portrait, flipped' };
function settingsSheet() {
  const pick = (label, what, on) => actBtn(label, what, on ? 'main' : '');
  const cap = (v) => v.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
  openSheet(`<h1>Settings</h1>
    <p class="dim">Show</p><div class="sheet-actions set-show">${pick('Take turns', { do: 'view', view: 'auto' }, config.view === 'auto')}${[...VIEWS.filter((v) => v !== 'follow' && !isAbroad(v)), ...customViews].map((v) => pick(VIEW_NAMES[v] || cap(v), { do: 'view', view: v }, config.view === v)).join('')}</div>
    <div class="set-grid">
      <div><p class="dim">Theme</p><div class="sheet-actions">${THEMES.map((t) => pick(cap(t), { do: 'theme', theme: t }, config.theme === t)).join('')}</div></div>
      <div><p class="dim">Text</p><div class="sheet-actions">${pick('Normal', { do: 'textSize', size: 'normal' }, config.textSize !== 'large')}${pick('Large', { do: 'textSize', size: 'large' }, config.textSize === 'large')}</div></div>
      <div><p class="dim">Screen · ${TURNS[config.orientation] || 'Landscape'}</p><div class="sheet-actions">${actBtn('Turn ↻', { do: 'turn' })}<button id="open-setup">Wifi and accounts</button></div></div>
      <div><p class="dim">Night · ${esc(config.night.from)}–${esc(config.night.to)}</p><div class="sheet-actions">${pick('Off', { do: 'night', mode: 'off' }, !config.night.on)}${pick('Dim', { do: 'night', mode: 'dim' }, config.night.on && config.night.brightness > 0)}${pick('Screen off', { do: 'night', mode: 'dark' }, config.night.on && config.night.brightness === 0)}</div></div>
      <div><p class="dim">Place · ${esc(config.place?.name || '–')} ${esc(config.postcode || '')}</p><div class="sheet-actions"><button id="set-place">Change</button></div></div>
      <div><p class="dim">Help</p><div class="sheet-actions"><button id="set-help">What to ask Claude</button><button id="restore" ${canRestore ? '' : 'hidden'}>Restore</button></div></div>
    </div>
    <p class="dim">Claude extension</p><p id="set-claude" class="keyline">${claudeLine()}</p>
    <p class="dim">Computers allowed to log in</p><div id="set-computers" class="computers">${computersList()}</div>
`, 10 * 60_000); // long enough to copy the key across
  $('set-help').addEventListener('click', () => {
    openSheet(`<h1>Changing this display</h1><p>Ask Claude on the Mac. This display must be switched on.</p>
      <ul class="asks">${['Show departures from Leeds', 'Light theme in the daytime', 'Tell me when a steam train is near', 'Add a screen of power cuts near me', 'What is the display showing?', 'Undo that'].map((t) => `<li>“${t}”</li>`).join('')}</ul>
      <p class="dim">Stuck? Off and on at the wall is safe at any time · a new screen never harms the others</p>
      <div class="sheet-actions"><button id="help-back">Back</button></div>`, 10 * 60_000);
    $('help-back').addEventListener('click', settingsSheet);
  });
  $('restore').addEventListener('click', () => {
    openSheet(`<h1>Restore saved version?</h1><p>Puts the display's last saved software back and restarts it</p><p class="dim">Settings and custom views are kept · changed software is kept aside</p>
      <div class="sheet-actions"><button id="restore-yes" class="main">Restore</button><button id="restore-no">Cancel</button></div>`);
    $('restore-no').addEventListener('click', closeSheet);
    $('restore-yes').addEventListener('click', async () => { try { await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'restore' }) }); } catch { /* still here */ } openSheet('<h1>Restoring…</h1><p class="dim">Back in about a minute</p>'); });
  });
  // The address and key Claude Desktop asks for. Only the display's own screen is told them.
  getJson('api/setup').then((j) => { claudeInfo = j.claude || null; computers = j.computers || []; canRestore = !!j.canRestore; if ($('restore')) $('restore').hidden = !canRestore; const el = $('set-claude'); if (el) el.innerHTML = claudeLine(); const c = $('set-computers'); if (c) c.innerHTML = computersList(); }, () => {});
}
let claudeInfo = null, computers = null, canRestore = false;
const computersList = () => (!computers ? '…' : !computers.length ? 'None' : computers.map((c) => `<div><span>${esc(c.name)}</span><button data-forget="${esc(c.fingerprint)}">Remove</button></div>`).join(''));
$('sheet-body').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-forget]'); if (!b) return;
  if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Remove?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Remove'; } }, 4000); return; }
  try { await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'accessRemove', fingerprint: b.dataset.forget }) }); } catch { return; }
  settingsSheet();
});
const claudeLine = () => (!claudeInfo ? '…' : `Get it: <code>${esc(claudeInfo.address)}:${esc(claudeInfo.port)}/extension</code><br>${claudeInfo.key ? `Key <code>${esc(claudeInfo.key)}</code>` : 'No key set on this machine'}`);
// The two quick buttons beside the clock: next theme, and a quarter turn of the screen.
async function quick(what) {
  const view = shown; try { await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) }); } catch { return; }
  await pollConfig(); override = { view, until: Date.now() + 2 * 60e3 }; tick();
}
$('q-theme').addEventListener('click', () => { if (config) quick({ do: 'theme', theme: THEMES[(THEMES.indexOf(config.theme) + 1) % THEMES.length] }); });
$('q-set').addEventListener('click', () => { if (config) settingsSheet(); });
let clockDown = 0;
$('clock').addEventListener('pointerdown', () => { clockDown = Date.now(); });
$('clock').addEventListener('click', () => { if (config && Date.now() - clockDown < 1500) settingsSheet(); }); // a long hold opens setup instead
// Place: type a town or the first half of a postcode on the setup keyboard, then pick from what is found. It sets
// the weather line and the local carbon figure.
async function findPlace(q) {
  if (!q) return settingsSheet();
  openSheet('<h1>Place</h1><p class="dim">Searching…</p>');
  let r; try { r = await getJson(`api/place/search?q=${encodeURIComponent(q)}`); } catch { r = { places: [], error: 'Change on the display or via Claude.' }; }
  openSheet(`<h1>Place</h1><p class="dim">${r.places.length ? `Matches for “${esc(q)}”` : esc(r.error || `No match for “${esc(q)}”`)}</p>
    <div class="sheet-actions places">${r.places.map((p) => actBtn(`${p.name} · ${p.postcode}${p.area ? ` · ${p.area}` : ''}`, { do: 'place', name: p.name, lat: p.lat, lon: p.lon, postcode: p.postcode })).join('')}<button id="set-place">Search again</button></div>`);
}
$('sheet').addEventListener('click', (e) => { if (e.target.closest('#set-place')) { closeSheet(); document.dispatchEvent(new CustomEvent('gridboard-type', { detail: { title: 'Place', ok: 'Search', hint: 'Town, or first half of postcode', done: findPlace } })); } });
$('sheet').addEventListener('click', (e) => { if (e.target.closest('#open-setup')) { closeSheet(); document.dispatchEvent(new Event('gridboard-setup')); } });
$('sheet-x').addEventListener('click', closeSheet);
// A sheet opens under the finger that asked for it: for a moment it takes no taps, so the second tap of an unsteady
// double tap cannot press whatever has just appeared there. The same for the "Allow this computer?" question.
$('sheet').addEventListener('click', (e) => { if (Date.now() - sheetAt < 450) { e.stopPropagation(); e.preventDefault(); } }, true);
$('ask').addEventListener('click', (e) => { if (Date.now() - askAt < 1200) { e.stopPropagation(); e.preventDefault(); } }, true);
// No browser menu on a long press: there is no keyboard to get out of it with.
addEventListener('contextmenu', (e) => e.preventDefault());
$('sheet').addEventListener('click', (e) => {
  if (e.target === $('sheet')) return closeSheet();
  const g = e.target.closest('[data-goto]'); if (g) { closeSheet(); return goToStation(g.dataset.goto); }
  const f = e.target.closest('[data-ask-follow]');
  if (f) { const q = JSON.parse(f.dataset.askFollow); return openSheet(`<h1>${esc(q.due)} to ${esc(q.to)}</h1><p>From ${esc(q.from)}</p><p class="dim">The display switches to a close-up of this train</p><div class="sheet-actions">${actBtn('Follow', { do: 'follow', from: q.from, to: q.to }, 'main')}<button data-station="${esc(q.from)}">Back</button></div>`); }
  const b = e.target.closest('[data-act],[data-station],[data-steam]'); if (!b) return;
  if (b.dataset.act) act(JSON.parse(b.dataset.act)); else if (b.dataset.station) openStation(b.dataset.station); else { closeSheet(); followSteam(b.dataset.steam); }
});
const actBtn = (label, what, cls = '') => `<button class="${cls}" data-act="${esc(JSON.stringify(what))}">${esc(label)}</button>`;
const sampleBadge = (on) => (on ? ' <span class="badge">SAMPLE · NOT LIVE</span>' : '');

async function openStation(name) {
  openSheet(`<h1>${esc(name)}</h1><p class="dim">Loading…</p>`);
  let d; try { d = await getJson(`api/station?name=${encodeURIComponent(name)}`); } catch { return openSheet(`<h1>${esc(name)}</h1><p>No data</p>`); }
  const b = d.board, st = d.station;
  const rows = !b ? '<p class="dim">No departure board</p>' : b.services.length
    ? `<div class="sheet-rows">${b.services.map((x) => `<button ${d.local ? `data-ask-follow="${esc(JSON.stringify({ from: st.name, to: x.destination, due: x.due }))}"` : ''}><b>${esc(x.due)}</b><span>${esc(x.destination)}</span><span>${x.platform ? 'P' + esc(x.platform) : ''}</span><span class="${x.status}">${x.status === 'ontime' ? 'On time' : esc(x.expected)}</span><i>${d.local ? 'Follow ›' : ''}</i></button>`).join('')}</div>`
    : `<p class="dim">${b.error ? 'Departures unavailable' : 'No departures in next 2 h'}</p>`;
  const steamLines = d.steam.map((x) => `<p>🚂 <b>${esc(x.headcode)} ${esc(x.name || '')}</b> ${x.calls ? 'calls' : 'passes'} ~${clockFmt.format(x.at)}${d.steamSample ? ' <span class="badge">SAMPLE</span>' : ''}</p>`).join('');
  openSheet(`<h1>${esc(st.name)}<small>${esc(st.crs || '')}</small></h1><p class="dim">Departures${sampleBadge(b?.sample)}</p>${rows}${steamLines}
    ${d.local ? `<div class="sheet-actions">${st.crs && !d.home ? actBtn('Set as board station', { do: 'station', name: st.name }, 'main') : ''}${actBtn('Steam alerts here', { do: 'steamSite', name: st.name })}</div>` : ''}`);
}
// A train on the map: a live one is asked for by its id, a sample one by where it is.
async function openTrain(dot) {
  const [lat, lon] = dotAt(dot, Date.now());
  let t; try { t = await getJson(dot[5] ? `api/rail/train?id=${encodeURIComponent(dot[5])}` : `api/rail/train?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); } catch { if (dot[5]) openSheet('<h1>Train</h1><p class="dim">No longer reporting</p>'); return; }
  picked = { id: t.id || null, lat: t.lat, lon: t.lon }; drawDots();
  const kind = { passenger: 'Passenger', freight: 'Freight', special: 'Special' }[t.kind];
  const seen = t.reportedMinAgo == null ? '' : t.reportedMinAgo < 1 ? ' · now' : ` · ${t.reportedMinAgo} min ago`;
  openSheet(`<h1>${esc(t.headcode || kind)}${t.headcode ? `<small>${kind}</small>` : ''}${sampleBadge(t.sample)}</h1>
    ${t.from ? `<p><b>${esc(t.departs)} ${esc(t.from)} to ${esc(t.to)}</b>${t.operator ? ` · ${esc(t.operator)}` : ''}</p>` : ''}
    <p>${t.sample ? 'Near' : 'Last report'} <b>${esc(t.place || 'Unknown')}</b>${seen}</p>
    <p class="${t.lateMin >= 5 ? '' : 'dim'}">${t.lateMin >= 1 ? `<b>${t.lateMin} min late</b>` : 'On time'}${t.next ? ` · next ${esc(t.next.name)} ${esc(t.next.at)}` : ''}</p>
    <div class="sheet-actions">${t.canFollow ? actBtn('Follow ›', { do: 'followTrain', id: t.id }, 'main') : ''}${t.place ? `<button${t.canFollow ? '' : ' class="main"'} data-station="${esc(t.place)}">${esc(t.place)} station ›</button>` : ''}</div>
    ${t.sample || t.canFollow ? '' : '<p class="dim">Timetable not known · cannot follow</p>'}`);
}
// What is under a finger on a map: the nearest of a list of [lat, lon, …] within reach pixels.
function nearest(m, list, x, y, reach) {
  let best = null; for (const it of list) { const d = Math.hypot(m.X(it[1]) - x, m.Y(it[0]) - y); if (d < reach && (!best || d < best.d)) best = { d, it }; }
  return best?.it;
}
for (const id of ['map', 'fmap', 'smap']) $(id).addEventListener('click', (e) => {
  const m = where[id]; if (!m || !backdrop || Date.now() - lastDrag < 400) return;
  const box = e.currentTarget.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top, reach = Math.max(22, box.height / 22);
  if (id === 'smap' && steam) { const c = nearest(m, steam.charters.filter((c) => c.state !== 'unseen').map((c) => [c.lat, c.lon, c]), x, y, reach * 1.3); if (c) return tapCharter(c[2]); }
  if (id === 'fmap' && follow?.train) { // the train itself: its own sheet
    const p = trainAt(follow.train.calls, Date.now() + followSkew);
    if (p && Math.hypot(m.X(p.lon) - x, m.Y(p.lat) - y) < reach * 1.5) return $('f-tag').click();
  }
  if (id === 'map' && rail) { const now = Date.now(), t = nearest(m, rail.trains.map((d) => [...dotAt(d, now), d]), x, y, reach); if (t) return openTrain(t[2]); }
  const s = nearest(m, [...(m.extra || []).map((c) => [c.lat, c.lon, c.name]), ...backdrop.stations], x, y, reach * 1.2);
  if (s) openStation(s[2]);
});
// A tap on a steam train shows what is known about it, with a Follow button when its route is known.
function tapCharter(c) { openCharter(c); }
function openCharter(c) {
  const kind = { yes: 'Steam', likely: 'Likely steam', unknown: 'Special', no: 'Not steam' }[c.steam];
  openSheet(`<h1>${esc(c.headcode)}<small>${esc(c.name || '')}</small>${sampleBadge(steam.sample)}</h1>
    <p><b>${kind}</b>${c.locomotive ? ': ' + esc(c.locomotive) : ''}${c.operator ? ' · ' + esc(c.operator) : ''}</p>
    ${c.from ? `<p>${esc(c.from)} → ${esc(c.to)}</p>` : ''}
    ${c.reported?.place ? `<p>Last report <b>${esc(c.reported.place)}</b> ${clockFmt.format(c.reported.at)} · ${c.lateMin ? `${c.lateMin} min late` : 'on time'}</p>` : ''}
    <p>${c.state === 'unseen' ? 'Planned · no live report' : c.state === 'waiting' ? `Departs ${esc(c.from)} ${clockFmt.format(c.starts)}` : `${c.milesAway} mi from ${esc(steam.site.name)}${c.nextPlace ? ' · next ' + esc(c.nextPlace) : ''}${c.speedMph ? ` · ~${c.speedMph} mph` : ''}`}</p>
    ${c.site && !c.site.passed && c.site.at ? `<p>Passes ${esc(steam.site.name)} <b>~${clockFmt.format(c.site.at)}</b></p>` : ''}
    <div class="sheet-actions">${c.hasRoute !== false ? `<button class="main" data-steam="${esc(c.id)}">Follow</button>` : ''}${c.nextPlace ? `<button data-station="${esc(c.nextPlace)}">${esc(c.nextPlace)} station ›</button>` : ''}</div>`);
}
// Trains screen: a row of the board, the station's name, the map's reach.
$('rows').addEventListener('click', (e) => {
  const s = boardData?.services[e.target.closest('[data-row]')?.dataset.row]; if (!s) return;
  const arriving = !!s.origin;
  const what = s.status === 'cancelled' ? null : !arriving ? { do: 'follow', from: boardData.station.name, to: s.destination } : s.plan ? { do: 'followPlan', plan: s.plan } : null;
  const follow = what ? `<div class="sheet-actions">${actBtn('Follow', what, 'main')}</div>` : '';
  openSheet(`<h1>${esc(s.due)} ${arriving ? `from ${esc(s.origin)}` : `to ${esc(s.destination)}`}${sampleBadge(boardData.sample)}</h1>
    <p>${s.status === 'ontime' ? 'On time' : s.status === 'cancelled' ? '<b>Cancelled</b>' : `Expected <b>${esc(s.expected)}</b>`}${s.platform ? ` · Plat ${esc(s.platform)}` : ''}${s.operator ? ` · ${esc(s.operator)}` : ''}${s.coaches ? ` · ${s.coaches} coaches` : ''}</p>
    ${s.reason ? `<p class="dim">${esc(s.reason)}</p>` : ''}
    ${follow}
    <div class="sheet-rows two">${(s.calls || []).map((c) => `<button data-goto="${esc(c.name)}"><span>${esc(c.name)}</span><span>${esc(c.time || '')}</span></button>`).join('')}</div>`);
});
$('which').addEventListener('click', (e) => { const b = e.target.closest('button')?.dataset.board; if (b && b !== config.board) { drawWhich(b); act({ do: 'board', board: b }); } });
$('stn').addEventListener('click', () => openStation($('stn').textContent));
$('map-area').addEventListener('click', () => { tzoom = 1; spot = null; delete pan.map; clearTimeout(panBack.map); mapTools('map'); act({ do: 'mapArea' }); });
// Follow screen: a stop in the list opens its station; the train's own tag offers to stop following.
$('f-unfollow').addEventListener('click', () => act({ do: 'unfollow' }));
$('f-calls').addEventListener('click', (e) => { const n = e.target.closest('[data-station]')?.dataset.station; if (n) openStation(n); });
$('f-tag').addEventListener('click', () => openSheet(`<h1>${esc($('f-title').textContent)}</h1><p>${esc($('f-where').textContent)}</p><p class="dim">${esc($('f-next').textContent)}</p><div class="sheet-actions">${actBtn('Stop following', { do: 'unfollow' }, 'main')}</div>`));
// Grid screen: a fuel, a cable, a moment in the last 24 hours, and what the two dials mean.
const spark = (vals, colour) => { const max = Math.max(...vals, 1), W = 1000, H = 100; return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path fill="${colour}" opacity=".85" d="M0,${H}L${vals.map((v, i) => `${((i / (vals.length - 1)) * W).toFixed(1)},${(H - (v / max) * H * 0.96).toFixed(1)}`).join('L')}L${W},${H}Z"/></svg>`; };
$('mix').addEventListener('click', (e) => {
  const key = e.target.closest('[data-fuel]')?.dataset.fuel, m = gridData?.mix.find((x) => x.key === key); if (!m) return;
  const h = gridData.history.filter((p) => p[key] != null), vals = h.map((p) => p[key] || 0);
  let detail = '<p class="dim">No history</p>';
  if (vals.length > 2) { const lo = vals.indexOf(Math.min(...vals)), hi = vals.indexOf(Math.max(...vals)); detail = `${spark(vals, css('--' + key) || css('--text'))}<p class="dim">24 h · min ${gw(vals[lo])} GW ${clockFmt.format(new Date(h[lo].t))} · max ${gw(vals[hi])} GW ${clockFmt.format(new Date(h[hi].t))}</p>`; }
  openSheet(`<h1>${esc(m.label)}</h1><p><span class="big">${gw(m.mw)}</span> GW · ${m.pct.toFixed(0)}% of generation</p>${key === 'wind' && gridData.embeddedWindMw ? `<p class="dim">Incl. ${gw(gridData.embeddedWindMw)} GW embedded (NESO estimate)</p>` : ''}${detail}`);
});
$('links').addEventListener('click', (e) => {
  const c = gridData?.interconnectors.find((x) => x.country === e.target.closest('[data-link]')?.dataset.link); if (!c) return;
  const mw = c.mw == null ? null : Math.round(c.mw), [size, unit] = mw == null ? ['–', ''] : flowSize(mw).split(' ');
  openSheet(`<h1>${esc(c.country)}</h1><p><span class="big">${size}</span> ${unit} ${{ in: 'import', out: 'export', idle: '· idle', none: 'No data' }[flowDir(mw)]}</p>
    ${(c.links || []).length ? `<div class="sheet-rows two">${c.links.map((l) => `<div><span>${esc(l.name)}</span><span>${{ none: 'No data', idle: 'idle' }[flowDir(l.mw)] || `${flowSize(l.mw)} ${flowDir(l.mw)}`}</span></div>`).join('')}</div>` : c.at ? `<p class="dim">${c.live ? 'Live' : 'As at'} ${ukTime(c.at)} UK time</p>` : ''}`);
});
$('history').addEventListener('click', (e) => {
  const h = gridData?.history; if (!h?.length) return;
  const box = e.currentTarget.getBoundingClientRect(), p = h[Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (h.length - 1))];
  const parts = FUEL_ORDER.map((k) => [k, p[k] || 0]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]), total = parts.reduce((s, x) => s + x[1], 0);
  const label = (k) => gridData.mix.find((m) => m.key === k)?.label || k;
  openSheet(`<h1>${clockFmt.format(new Date(p.t))}</h1><p><span class="big">${gw(total)}</span> GW generation</p>
    <div class="sheet-rows two">${parts.map(([k, v]) => `<div><span style="color:${css('--' + k) || 'inherit'}">${esc(label(k))}</span><span>${gw(v)} GW · ${((v / total) * 100).toFixed(0)}%</span></div>`).join('')}</div>`);
});
const freqSheet = () => openSheet(`<h1>Grid frequency</h1><p><span class="big">${esc($('hz').textContent)}</span> Hz ${esc($('hz-note').textContent)}</p>
  <p class="dim">Target 50.000 Hz · ${hzNow?.zone && gridData?.name ? `${esc(hzNow.zone)} grid · normal band ${50 - hzNow.normal}–${50 + hzNow.normal}` : 'operational limits 49.8–50.2'} · below 50: demand exceeds generation</p>`);
let carbonEst = false;
const carbonSheet = () => gridData?.name ? openSheet(`<h1>Carbon intensity</h1><p><span class="big">${esc($('ci-nat').textContent)}</span> gCO₂/kWh ${esc(gridData.name)}</p>
  <p class="dim">CO₂ emitted per kWh generated${gridData.dataAt ? `, ${ukTime(gridData.dataAt)} UK time` : ''} · ${carbonEst ? 'estimated from the mix, excluding imports' : 'RTE'}</p>`) : openSheet(`<h1>Carbon intensity</h1><p><span class="big">${esc($('ci-nat').textContent)}</span> gCO₂/kWh Britain · <b>${esc($('ci-reg').textContent)}</b> ${esc($('ci-reg-name').textContent)}</p>
  <p class="dim">CO₂ emitted per kWh consumed, now</p>${carbonEst ? '<p class="dim">NESO figure unavailable · Britain estimated from the mix · no local figure</p>' : ''}`);

// The rotating panel: the last 24 hours, the largest generators and the interconnectors take turns. A tap on its
// heading moves on and holds that page for two minutes.
const PAGES = [['history', 'Last 24 h'], ['producers', 'Largest generators'], ['interconnectors', 'Interconnectors']];
let page = 0, pageHold = 0;
const pagesOn = () => PAGES.filter(([k]) => config?.panels[k] !== false && !(gridData?.name && (k === 'producers' || (k === 'history' && gridData.history.length < 2 && !gridData.waiting && !gridData.loading)))); // what a country has no feed for is left out
function showPage() {
  const on = pagesOn(), deck = $('g-deck'); deck.hidden = !on.length; if (!on.length) return;
  page %= on.length; const [key, title] = on[page];
  for (const el of deck.querySelectorAll('.g-page')) el.hidden = el.dataset.page !== key;
  $('g-title').textContent = key === 'interconnectors' && gridData?.name ? 'Cross-border flows' : key === 'history' && gridData?.name ? '24 h' : title; $('g-dots').innerHTML = on.length > 1 ? on.map((_, i) => `<i class="${i === page ? 'on' : ''}"></i>`).join('') : '';
  if (key === 'producers') drawProducers();
}
setInterval(() => { if (isGrid(shown) && Date.now() > pageHold && $('sheet').hidden) { page++; showPage(); } }, 20_000);
document.querySelector('.g-deck-head').addEventListener('click', () => { page++; pageHold = Date.now() + 2 * 60e3; override = { view: shown, until: Math.max(override?.until || 0, pageHold) }; showPage(); });
function drawProducers() {
  if (!power) return;
  const top = power.plants.filter((p) => p.mw > 0).sort((a, b) => b.mw - a.mw).slice(0, 8), max = Math.max(...top.map((p) => Math.max(p.cap, p.mw)), 1);
  $('producers').innerHTML = top.map((p) => `<button class="prod" data-i="${p.i}"><span>${esc(p.name)}</span><div><u style="width:${(Math.max(p.cap, p.mw) / max) * 100}%;border-color:var(--${p.fuel})"><i style="width:${(p.mw / Math.max(p.cap, p.mw)) * 100}%;background:var(--${p.fuel})"></i></u></div><b>${p.mw.toLocaleString('en-GB')} MW</b></button>`).join('') || '<p class="dim">No data</p>';
  $('g-cut').textContent = `Outline: capacity${power.curtailedMw ? ` · wind curtailed ${pw(power.curtailedMw)}` : ''}`;
}
$('producers').addEventListener('click', (e) => { const i = e.target.closest('[data-i]')?.dataset.i; if (i != null) openPlant(i); });
$('g-freq').addEventListener('click', () => freqSheet());
$('g-carbon').addEventListener('click', () => carbonSheet());

// Steam finder -------------------------------------------------------------------------------------------------------
let steam = null;
const followSteam = (id) => { if (id) fetch('api/steam/follow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).then(() => { override = null; return pollConfig(); }).catch(() => {}); };
$('steam-alert').addEventListener('click', () => followSteam($('steam-alert').dataset.id));
$('s-list').addEventListener('click', (e) => { const c = steam?.charters.find((x) => x.id === e.target.closest('button')?.dataset.id); if (c) tapCharter(c); });
async function loadSteam() {
  if (!config) return;
  try { steam = await getJson('api/steam'); backdrop ||= await getJson('api/rail/stations'); } catch { return; }
  // The alert shows on every view, except while that very train is the one being followed.
  const a = steam.alert, el = $('steam-alert'), following = shown === 'follow' && config.follow?.charter === a?.id;
  el.hidden = !a || following; if (a) { el.dataset.id = a.id; el.firstElementChild.textContent = steam.sample ? 'SAMPLE' : 'STEAM'; el.children[1].textContent = a.text; }
  if (shown !== 'steam') return;
  const list = steam.charters, moving = list.filter((c) => c.state !== 'waiting' && c.state !== 'unseen');
  $('s-sample').hidden = !steam.sample; $('s-site').textContent = `${steam.miles} mi around ${steam.site.name}`;
  const coming = list.filter((c) => c.site && !c.site.passed);
  $('s-summary').innerHTML = `<b>${moving.length}</b> moving · <b>${coming.length}</b> due past ${esc(steam.site.name)} · alerts ${steam.alerts ? 'on' : 'off'}`;
  const kind = { yes: 'Steam', likely: 'Likely steam', unknown: 'Special', no: 'Not steam' };
  $('s-list').innerHTML = list.filter((c) => c.state !== 'unseen' || c.site).slice(0, 7).map((c) => {
    const near = c.site && !c.site.passed ? `Passes ${esc(steam.site.name)} ${c.site.at ? '~' + clockFmt.format(c.site.at) : 'soon'}` : '';
    const where = c.state === 'unseen' ? 'Planned · no live report' : c.state === 'waiting' ? `Departs ${esc(c.from)} ${clockFmt.format(c.starts)}` : `${c.milesAway} mi${c.nextPlace ? ' · next ' + esc(c.nextPlace) : ''}`;
    return `<button class="s-row ${c.steam} ${c.state === 'waiting' || c.state === 'unseen' ? 'waiting' : ''}" data-id="${esc(c.id)}"><code>${esc(c.headcode)}</code><b>${esc(c.name || (c.from ? `${c.from} to ${c.to}` : 'Special train'))}</b>
      <small>${kind[c.steam]}${c.locomotive ? ': ' + esc(c.locomotive) : ''} · ${esc(c.from ? `${c.from} → ${c.to}` : c.operator || 'Route unknown')}</small><small class="${near ? 'near' : ''}">${near || where}</small></button>`;
  }).join('') || '<p>No specials running</p>';
  requestAnimationFrame(drawSteam);
}
function drawSteam() {
  const cv = $('smap'); if (!steam || shown !== 'steam') return;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = Math.min(w, h) / 600, mid = shifted('smap', { lat: 54.4, lon: -3.0 }), k = Math.min(h / 1040, w / 700), kx = 111 * Math.cos((mid.lat * Math.PI) / 180) * k, ky = 111 * k; // all of Britain
  const X = (lon) => w / 2 + (lon - mid.lon) * kx, Y = (lat) => h / 2 - (lat - mid.lat) * ky;
  where.smap = { X, Y, kx, ky };
  const layered = drawTiles(c, cv, mid, kx, ky, w, h);
  c.lineJoin = c.lineCap = 'round';
  c.strokeStyle = css('--line'); c.lineWidth = 0.8 * u; if (!layered) strokeLines(c, tracksNear(mid.lat, mid.lon, 800), X, Y);
  c.fillStyle = css('--dim'); c.globalAlpha = 0.4;
  for (const [lat, lon] of backdrop?.stations || []) { c.beginPath(); c.arc(X(lon), Y(lat), 0.9 * u, 0, 7); c.fill(); }
  c.globalAlpha = 1;
  // The chosen place, with the ring an alert is raised inside.
  const sx = X(steam.site.lon), sy = Y(steam.site.lat);
  c.strokeStyle = css('--accent'); c.lineWidth = 1.5 * u; c.setLineDash([4 * u, 4 * u]); c.beginPath(); c.arc(sx, sy, Math.max(steam.miles * 1.609 * k, 5 * u), 0, 7); c.stroke(); c.setLineDash([]);
  c.fillStyle = css('--accent'); c.beginPath(); c.arc(sx, sy, 3 * u, 0, 7); c.fill();
  const gold = css('--steam'), placed = [];
  for (const t of steam.charters) { // each route: the part done solid, the part to come faint
    if (t.route.length < 2) continue;
    if (t.state === 'unseen') continue;
    c.strokeStyle = gold; c.lineWidth = 2.5 * u; c.globalAlpha = t.state === 'waiting' ? 0.18 : 0.35; strokeLines(c, [t.route.flatMap(([la, lo]) => [la, lo])], X, Y);
    if (t.state !== 'waiting' && t.hasRoute) { c.globalAlpha = 0.9; strokeLines(c, [[...t.route.slice(0, t.done + 1).flatMap(([la, lo]) => [la, lo]), t.lat, t.lon]], X, Y); }
  }
  c.globalAlpha = 1; c.font = `700 ${13 * u}px system-ui, sans-serif`; c.textBaseline = 'middle';
  for (const t of steam.charters) {
    if (t.state === 'unseen') continue;
    const x = X(t.lon), y = Y(t.lat), wait = t.state === 'waiting';
    c.fillStyle = wait ? css('--card') : gold; c.strokeStyle = gold; c.lineWidth = 2 * u; c.shadowColor = gold; c.shadowBlur = wait ? 0 : 12 * u;
    c.beginPath(); c.arc(x, y, 6 * u, 0, 7); c.fill(); c.shadowBlur = 0; c.stroke();
    const label = `${t.headcode}${t.name ? ' ' + t.name.replace(/^The /, '') : ''}`, tw = c.measureText(label).width + 8 * u;
    let lx = x + 10 * u, ly = y - 9 * u; if (lx + tw > w) lx = x - 10 * u - tw;
    if (placed.some((q) => Math.abs(q.y - ly) < 18 * u && lx < q.x + q.tw && q.x < lx + tw)) ly += 20 * u;
    if (placed.some((q) => Math.abs(q.y - ly) < 18 * u && lx < q.x + q.tw && q.x < lx + tw)) continue;
    placed.push({ x: lx, y: ly, tw });
    c.fillStyle = css('--bg'); c.globalAlpha = 0.75; c.fillRect(lx, ly, tw, 18 * u); c.globalAlpha = 1;
    c.fillStyle = wait ? css('--dim') : css('--text'); c.fillText(label, lx + 4 * u, ly + 9 * u);
  }
  c.font = `600 ${13 * u}px system-ui, sans-serif`; c.fillStyle = css('--accent'); c.fillText(steam.site.name, sx + 8 * u, sy + 12 * u);
  placed.push({ x: sx + 4 * u, y: sy + 3 * u, tw: c.measureText(steam.site.name).width + 8 * u });
  // The main stations are named to give the map its bearings, wherever a train's label or the chosen place leaves room.
  c.font = `500 ${11 * u}px system-ui, sans-serif`;
  for (const l of backdrop?.labels || []) {
    const name = l.name.replace(/ (Piccadilly|New Street|Kings Cross|Central|Temple Meads|Lime Street|St Davids)$/, '');
    if (!STEAM_NAMED.has(name) || norm(l.name) === norm(steam.site.name)) continue;
    const x = X(l.lon), y = Y(l.lat), tw = c.measureText(name).width + 6 * u, lx = x + 5 * u, ly = y - 8 * u;
    if (x < 0 || y < 14 * u || lx + tw > w || y > h - 10 * u || placed.some((q) => Math.abs(q.y - ly) < 17 * u && lx < q.x + q.tw && q.x < lx + tw)) continue;
    placed.push({ x: lx, y: ly, tw });
    c.fillStyle = css('--dim'); c.globalAlpha = 0.9; c.beginPath(); c.arc(x, y, 2 * u, 0, 7); c.fill();
    c.fillStyle = css('--bg'); c.globalAlpha = 0.6; c.fillRect(lx, ly, tw, 16 * u); c.globalAlpha = 1;
    c.fillStyle = css('--dim'); c.fillText(name, lx + 3 * u, ly + 8 * u);
  }
}
const STEAM_NAMED = new Set(['London', 'Edinburgh', 'Glasgow', 'Manchester', 'Birmingham', 'Cardiff', 'Newcastle', 'Bristol', 'Inverness', 'Aberdeen', 'Norwich', 'Plymouth', 'Carlisle', 'Leeds', 'York', 'Liverpool', 'Sheffield', 'Exeter', 'Southampton', 'Preston', 'Crewe', 'Fort William', 'Holyhead', 'Penzance', 'Perth', 'Dundee', 'Nottingham', 'Oxford', 'Cambridge', 'Brighton', 'Swansea', 'Shrewsbury', 'Lancaster', 'Scarborough', 'Hull', 'Lincoln', 'Peterborough', 'Doncaster', 'Skipton']);

// Power map ----------------------------------------------------------------------------------------------------------
// Every power station and wind farm sized by what it is putting out, the cables abroad, each region shaded by how
// clean its electricity is, and the wind blowing across it all.
let power = null, outlines = null, pzoomBack = null;
const P_HOME = { lat: 55.15, lon: -2.6, z: 1 };
let pcam = { ...P_HOME }, pfly = null;      // where the map is looking, and the move in progress
const pOnly = new Set();                    // fuels picked in the key: none picked shows everything
const pShown = (p) => !pOnly.size || pOnly.has(p.fuel) || (pOnly.has('cut') && p.fuel === 'wind' && p.cut >= 20);
const powerZoomed = () => pcam.z > 1.01 || pickedPlant != null;
function flyTo(to) {
  const from = { ...pcam }, t0 = performance.now(); delete pan.pmap; clearTimeout(panBack.pmap); pfly = t0;
  const step = (now) => { if (pfly !== t0) return; const f = Math.min(1, (now - t0) / 600), e = 1 - (1 - f) ** 3; pcam = { lat: from.lat + (to.lat - from.lat) * e, lon: from.lon + (to.lon - from.lon) * e, z: from.z * (to.z / from.z) ** e }; drawPower(); mapTools('pmap'); if (f < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
const FUEL_NAME = { gas: 'Gas', nuclear: 'Nuclear', biomass: 'Biomass', hydro: 'Hydro', storage: 'Pumped storage', wind: 'Wind', battery: 'Battery', other: 'Other' };
const CI_COLOUR = { 'very low': '#3ddc84', low: '#8fc15c', moderate: '#f6c945', high: '#ef7d45', 'very high': '#ff5d5d' };
const CUT = '#b18cff';
const pw = (mw) => (Math.abs(mw) >= 1000 ? `${(mw / 1000).toFixed(1)} GW` : `${Math.round(mw)} MW`);
const cap1 = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());
async function loadPower() {
  if (shown !== 'power') return;
  if (await fetchPower()) { drawPowerSide(); drawPower(); }
}
async function fetchPower() { try { outlines ||= await getJson('api/power/regions'); power = await track('power', getJson('api/power')); return true; } catch { return false; } }
function drawPowerSide() {
  if (!power) return;
  const on = power.plants.filter((p) => p.mw > 0 && pShown(p)).sort((a, b) => b.mw - a.mw), wind = power.plants.filter((p) => p.fuel === 'wind').reduce((s, p) => s + p.mw, 0);
  const picked = [...pOnly].map((k) => (k === 'cut' ? 'Curtailed' : FUEL_NAME[k])).join(' + ');
  $('p-summary').innerHTML = `<b>${on.length}</b> ${picked ? esc(picked) + ' ' : ''}sites generating · <b>${pw(on.reduce((s, p) => s + p.mw, 0))}</b><br>Wind <b>${pw(wind)}</b>${power.curtailedMw ? ` · curtailed <b style="color:${CUT}">${pw(power.curtailedMw)}</b>` : ''}`;
  for (const b of document.querySelectorAll('.p-key [data-f]')) b.classList.toggle('off', pOnly.size > 0 && !pOnly.has(b.dataset.f));
  $('p-list').innerHTML = on.slice(0, 9).map((p) => `<button class="p-row" data-i="${p.i}"><i class="sh-${FUEL_SHAPE[p.fuel] || (p.fuel === 'wind' ? 'circle' : 'square')}" style="background:var(--${p.fuel})"></i><span>${esc(p.name)} <small>${esc(FUEL_NAME[p.fuel] || '')}</small></span><b>${pw(p.mw)}</b></button>`).join('') || '<p class="dim">None generating</p>';
}
function drawPower() {
  const cv = $('pmap'); if (!power || !outlines || shown !== 'power') return;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = Math.min(w, h) / 600, pzoom = pcam.z, mid = shifted('pmap', pcam), k = Math.min(h / 1210, w / 900) * pzoom, kx = 111 * Math.cos((mid.lat * Math.PI) / 180) * k, ky = 111 * k;
  const X = (lon) => w / 2 + (lon - mid.lon) * kx, Y = (lat) => h / 2 - (lat - mid.lat) * ky;
  where.pmap = { X, Y, kx, ky, w, h };
  const layered = drawTiles(c, cv, mid, kx, ky, w, h);
  // Regions, shaded by carbon intensity where the figures are in.
  const info = new Map(power.regions.map((r) => [r.id, r]));
  c.lineJoin = 'round'; c.lineWidth = 1 * u; c.strokeStyle = css('--bg');
  for (const r of outlines) {
    const col = CI_COLOUR[info.get(r.id)?.index];
    c.fillStyle = col || css('--dim'); c.globalAlpha = col ? (layered ? 0.22 : 0.3) : (layered ? 0.08 : 0.16);
    c.beginPath(); for (const g of r.rings) { for (let i = 0; i < g.length; i += 2) (i ? c.lineTo(X(g[i + 1]), Y(g[i])) : c.moveTo(X(g[i + 1]), Y(g[i]))); c.closePath(); }
    c.fill(); c.globalAlpha = 0.9; c.stroke();
  }
  c.globalAlpha = 1;
  // Cloud: a soft haze where the sky is covered.
  for (const [lat, lon, , , cloud] of power.skies) {
    if (cloud < 40) continue; const x = X(lon), y = Y(lat), r = 95 * k, g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(160,175,200,${(0.11 * cloud) / 100})`); g.addColorStop(1, 'rgba(160,175,200,0)'); c.fillStyle = g; c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // Cables abroad: thicker with more power, dashed, coloured by which way it is going.
  const placed = [], say = (text, sub, x, y, colour) => {
    c.font = `700 ${13 * u}px system-ui, sans-serif`; const tw = Math.max(c.measureText(text).width, sub ? c.measureText(sub).width : 0) + 8 * u, th = (sub ? 32 : 18) * u;
    let lx = Math.min(w - tw - 2, Math.max(2, x)), ly = y;
    if (placed.some((q) => lx < q.x + q.tw && q.x < lx + tw && ly < q.y + q.th && q.y < ly + th)) ly += th + 2 * u;
    if (placed.some((q) => lx < q.x + q.tw && q.x < lx + tw && ly < q.y + q.th && q.y < ly + th)) return;
    placed.push({ x: lx, y: ly, tw, th });
    c.fillStyle = css('--bg'); c.globalAlpha = 0.7; c.fillRect(lx, ly, tw, th); c.globalAlpha = 1; c.textBaseline = 'middle';
    c.fillStyle = css('--text'); c.fillText(text, lx + 4 * u, ly + 9 * u);
    if (sub) { c.font = `600 ${12 * u}px system-ui, sans-serif`; c.fillStyle = colour || css('--dim'); c.fillText(sub, lx + 4 * u, ly + 23 * u); }
  };
  c.lineCap = 'round';
  for (const cb of power.cables) {
    const [la, lo, la2, lo2] = cb.at, dir = { in: 'in', out: 'out' }[flowDir(cb.mw)] || '';
    cb.colour = dir === 'in' ? css('--wind') : dir === 'out' ? CUT : css('--dim');
    c.strokeStyle = cb.colour; c.lineWidth = (2 + Math.min(6, Math.abs(cb.mw) / 250)) * u; c.setLineDash([9 * u, 8 * u]); c.globalAlpha = dir ? 0.9 : 0.5;
    c.beginPath(); c.moveTo(X(lo), Y(la)); c.lineTo(X(lo2), Y(la2)); c.stroke();
  }
  c.setLineDash([]); c.globalAlpha = 1;
  // Stations and wind farms, small first so the large sit on top.
  const size = (mw) => Math.max(3, Math.sqrt(Math.max(0, mw)) * 0.27) * u * Math.sqrt(pzoom);
  for (const p of power.plants.filter(pShown).sort((a, b) => a.mw - b.mw)) {
    const x = X(p.lon), y = Y(p.lat); if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
    const col = css('--' + p.fuel) || css('--other'), on = p.mw > 0, s = size(p.mw);
    if (p.fuel === 'wind') { // a turbine: three blades
      c.strokeStyle = col; c.globalAlpha = on ? 0.95 : 0.3; c.lineWidth = Math.max(1.2 * u, s * 0.28);
      for (let b = 0; b < 3; b++) { const a = -Math.PI / 2 + (b * 2 * Math.PI) / 3; c.beginPath(); c.moveTo(x, y); c.lineTo(x + Math.cos(a) * s * 1.15, y + Math.sin(a) * s * 1.15); c.stroke(); }
    } else {
      c.globalAlpha = on ? 0.95 : 0.55; c.fillStyle = col; c.strokeStyle = col; c.lineWidth = 1.4 * u;
      shapePath(c, FUEL_SHAPE[p.fuel] || 'square', x, y, s); if (on) c.fill(); else c.stroke();
      if (on) { c.strokeStyle = css('--bg'); c.lineWidth = 1 * u; c.stroke(); }
    }
    c.globalAlpha = 1;
    if (p.cut >= 20 && p.fuel === 'wind') { c.strokeStyle = CUT; c.lineWidth = 2 * u; c.beginPath(); c.arc(x, y, s * 1.25 + 4 * u, 0, 7); c.stroke(); }
    if (pickedPlant === p.i) { c.strokeStyle = css('--text'); c.lineWidth = 2 * u; c.beginPath(); c.arc(x, y, s * 1.4 + 6 * u, 0, 7); c.stroke(); }
  }
  // Names: the cables, then the largest stations for which there is room.
  for (const cb of power.cables) { const x = X(cb.at[3]), y = Y(cb.at[2]); say(cb.name, { none: 'No data', idle: 'idle' }[flowDir(cb.mw)] || `${pw(Math.abs(cb.mw))} ${flowDir(cb.mw)}`, x > w / 2 ? x + 4 * u : x - 80 * u, y - 16 * u, cb.colour); }
  let named = 0; const focus = power.plants.find((p) => p.i === pickedPlant && shown === 'power');
  if (focus) say(focus.name, pw(focus.mw), X(focus.lon) + size(focus.mw) + 10 * u, Y(focus.lat) - 9 * u);
  for (const p of power.plants.filter(pShown).sort((a, b) => b.mw - a.mw)) {
    if (named >= 6 * pzoom || p.mw < (pOnly.size ? 20 : 300) / pzoom) break; const x = X(p.lon), y = Y(p.lat); if (p === focus || x < 0 || y < 0 || x > w || y > h) continue;
    const before = placed.length; say(p.name, pw(p.mw), x + size(p.mw) + 4 * u, y - 9 * u); if (placed.length > before) named++;
  }
}
// The wind: streaks drifting the way it blows, faster where it is stronger. Drawn on its own sheet over the map.
const streaks = [];
setInterval(() => {
  const cv = $('psky'), m = where.pmap; if (shown !== 'power' || !power?.skies.length || !m || document.hidden) return;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  while (streaks.length < 110) streaks.push({ x: Math.random() * w, y: Math.random() * h, age: Math.random() * 40 });
  c.strokeStyle = css('--text'); c.lineCap = 'round'; c.lineWidth = 1.1;
  for (const s of streaks) {
    const lat = (m.Y(0) - s.y) / m.ky, lon = (s.x - m.X(0)) / m.kx; // the place under this streak
    let near = power.skies[0], best = Infinity; for (const g of power.skies) { const d = (g[0] - lat) ** 2 + ((g[1] - lon) * 0.6) ** 2; if (d < best) { best = d; near = g; } }
    const to = ((near[3] + 180) * Math.PI) / 180, v = 0.5 + near[2] * 0.16, dx = Math.sin(to) * v, dy = -Math.cos(to) * v; // blowing towards
    c.globalAlpha = Math.min(0.32, 0.06 + near[2] / 120) * Math.min(1, s.age / 6, (40 - s.age) / 6);
    c.beginPath(); c.moveTo(s.x, s.y); c.lineTo(s.x - dx * 5, s.y - dy * 5); c.stroke();
    s.x += dx; s.y += dy; s.age += 1;
    if (s.age > 40 || s.x < -10 || s.y < -10 || s.x > w + 10 || s.y > h + 10) { s.x = Math.random() * w; s.y = Math.random() * h; s.age = 0; }
  }
}, 80);
let pickedPlant = null;
const insideRing = (g, lat, lon) => { let inside = false; for (let i = 0, j = g.length - 2; i < g.length; j = i, i += 2) { if ((g[i] > lat) !== (g[j] > lat) && lon < ((g[j + 1] - g[i + 1]) * (lat - g[i])) / (g[j] - g[i]) + g[i + 1]) inside = !inside; } return inside; };
async function openPlant(i) {
  const p = power?.plants.find((x) => x.i === +i); if (!p) return;
  pickedPlant = p.i; drawPower();
  const head = plantHead(p);
  const foot = '<p class="dim">Planned output, adjusted for control room instructions</p>';
  openSheet(`${head}<p class="dim">Loading…</p>`);
  let d; try { d = await getJson(`api/power/plant?i=${p.i}`); } catch { d = null; }
  if (pickedPlant !== p.i || $('sheet').hidden) return;
  openSheet(`${head}${plantChart(p, d)}${foot}`);
}
const plantChart = (p, d) => { const vals = (d?.history || []).map((x) => Math.max(0, x.mw)); return vals.length > 2 ? `${spark(vals, css('--' + p.fuel) || css('--text'))}<p class="dim">24 h · min ${pw(Math.min(...vals))} · max ${pw(Math.max(...vals))}</p>` : '<p class="dim">No history</p>'; };
const plantHead = (p) => `<h1>${esc(p.name)}<small>${FUEL_NAME[p.fuel] || ''}</small></h1><p><span class="big">${pw(p.mw).split(' ')[0]}</span> ${pw(p.mw).split(' ')[1]}${p.cap ? ` · ${Math.round((p.mw / p.cap) * 100)}% of ${pw(p.cap)}` : ''}</p>
    ${p.cut >= 1 ? `<p style="color:${CUT}">${p.fuel === 'wind' ? 'Curtailed' : 'Instructed down'} ${pw(p.cut)}</p>` : ''}`;
// On the power map a tapped station is flown to and described beside the map, so the map stays in view.
async function focusPlant(i) {
  const p = power?.plants.find((x) => x.i === +i); if (!p) return;
  pickedPlant = p.i; flyTo({ lat: p.lat, lon: p.lon, z: Math.max(pcam.z, 5) }); holdPower(3 * 60e3);
  const el = $('p-detail'), body = (chart) => `<button id="p-back" aria-label="Back to the list">✕</button>${plantHead(p)}${chart}<p class="dim">Planned output, adjusted for control room instructions</p>`;
  el.hidden = false; $('p-listcard').hidden = true; el.innerHTML = body('<p class="dim">Loading…</p>');
  let d; try { d = await getJson(`api/power/plant?i=${p.i}`); } catch { d = null; }
  if (pickedPlant === p.i && !el.hidden) el.innerHTML = body(plantChart(p, d));
}
function unfocusPlant(home = true) { pickedPlant = null; $('p-detail').hidden = true; $('p-listcard').hidden = false; if (home) flyTo(P_HOME); else drawPower(); }
function holdPower(ms) { clearTimeout(pzoomBack); pzoomBack = setTimeout(() => unfocusPlant(true), ms); override = { view: 'power', until: Math.max(override?.until || 0, Date.now() + ms) }; }
$('p-detail').addEventListener('click', (e) => { if (e.target.closest('#p-back')) unfocusPlant(true); });
function openRegion(r) {
  openSheet(`<h1>${esc(r.name)}<small>${esc(r.operator || '')}</small></h1>${r.intensity == null ? '<p class="dim">Carbon intensity unavailable</p>' : `<p><span class="big">${r.intensity}</span> gCO₂/kWh · <b style="color:${CI_COLOUR[r.index] || 'inherit'}">${esc(cap1(r.index))}</b></p>
    <div class="sheet-rows two">${r.mix.slice(0, 8).map((m) => `<div><span>${esc(cap1(m.fuel))}</span><span>${m.perc.toFixed(0)}%</span></div>`).join('')}</div>`}`);
}
const openCable = (cb) => { const [size, unit] = cb.mw == null ? ['–', ''] : pw(Math.abs(cb.mw)).split(' '); openSheet(`<h1>${esc(cb.name)}<small>${esc(cb.country)}</small></h1><p><span class="big">${size}</span> ${unit} ${{ in: 'import', out: 'export', idle: '· idle', none: 'No data' }[flowDir(cb.mw)]}</p>`); };
$('pmap').addEventListener('click', (e) => {
  const m = where.pmap; if (!m || !power || Date.now() - lastDrag < 400) return;
  const box = e.currentTarget.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top, reach = Math.max(20, box.height / 26);
  // A station that is generating wins over an idle one next to it.
  let best = null; for (const p of power.plants.filter(pShown)) { const d = Math.hypot(m.X(p.lon) - x, m.Y(p.lat) - y) - (p.mw > 0 ? 6 : 0); if (d < reach && (!best || d < best.d)) best = { d, p }; }
  if (best) return focusPlant(best.p.i);
  for (const cb of power.cables) { // anywhere along a cable
    const ax = m.X(cb.at[1]), ay = m.Y(cb.at[0]), bx = m.X(cb.at[3]), by = m.Y(cb.at[2]), t = Math.min(1.25, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    if (Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y) < reach * 1.2) return openCable(cb);
  }
  const lat = (m.Y(0) - y) / m.ky, lon = (x - m.X(0)) / m.kx;
  const hit = outlines.find((r) => r.rings.some((g) => insideRing(g, lat, lon)));
  if (hit) openRegion(power.regions.find((r) => r.id === hit.id));
});
$('p-list').addEventListener('click', (e) => { const i = e.target.closest('[data-i]')?.dataset.i; if (i != null) focusPlant(i); });
document.querySelector('.p-key').addEventListener('click', (e) => { const f = e.target.closest('[data-f]')?.dataset.f; if (!f) return; if (pOnly.has(f)) pOnly.delete(f); else pOnly.add(f); drawPowerSide(); drawPower(); });
function zoomPower(by) {
  const z = Math.min(16, Math.max(1, pcam.z * by)), c = shifted('pmap', pcam); // zoom about what is in the middle now
  if (z <= 1) { unfocusPlant(true); clearTimeout(pzoomBack); return; }
  flyTo({ lat: c.lat, lon: c.lon, z }); holdPower(2 * 60e3);
}
$('p-in').addEventListener('click', () => zoomPower(2)); $('p-out').addEventListener('click', () => zoomPower(0.5));

// Europe -------------------------------------------------------------------------------------------------------------
// Each country coloured by whether it is sending electricity abroad or bringing it in, and an arrow over every border.
let europe = null, euLand = null, country = /^[a-z]{2}$/.test(wasCountry || '') ? wasCountry : 'gb'; // country: the one last looked at
const E_HOME = { lat: 51.6, lon: 11.5 };
const E_COS = Math.cos((E_HOME.lat * Math.PI) / 180); // how much narrower a degree east is than one north, there
let ecam = { ...E_HOME, z: 1 };                       // c, when set, is used in place of E_COS
const euName = (code) => (code === 'gb' ? 'Britain' : null) || europe?.countries.find((c) => c.code === code)?.name || code.toUpperCase();
const ukTime = (t) => clockFmt.format(t);
const inOut = (mw) => (mw == null ? '–' : Math.abs(mw) < 10 ? 'balanced' : `${pw(Math.abs(mw))} ${mw > 0 ? 'in' : 'out'}`);
const euCss = (name) => getComputedStyle($('view-europe')).getPropertyValue(name).trim(); // a little darker than elsewhere on the light theme, as it colours words here
const inOutColour = (mw) => (mw >= 10 ? euCss('--wind') : mw <= -10 ? euCss('--export') : css('--dim'));
async function loadEurope() {
  if (!['world', 'europe', 'country', 'countrygrid'].includes(shown)) return;
  try { euLand ||= await getJson('api/europe/outlines'); europe = await track('europe', getJson('api/europe')); } catch { return; }
  glook = null; drawWorldSide(); drawEuropeSide(); drawCountrySide(); if (!eflight) drawEurope(); drawEurope('cmap');
}
function drawEuropeSide() {
  if (!europe) return;
  const known = europe.countries.filter((c) => c.demandMw != null), live = europe.countries.filter((c) => c.live).map((c) => c.name), old = europe.countries.filter((c) => !c.live && c.at).map((c) => c.at);
  $('e-summary').innerHTML = `Demand <b>${pw(known.reduce((s, c) => s + c.demandMw, 0))}</b> · ${known.length} countries<br>Live: ${live.length > 4 ? `${live.length} countries` : live.map(esc).join(', ') || 'none'}<br>${old.length ? `Others: as at ${[...new Set([ukTime(Math.min(...old)), ukTime(Math.max(...old))])].join('–')}` : 'Others: loading'}${europe.loading ? `<br><em>Loading ${Math.round((europe.loading.done / europe.loading.of) * 100)}%</em>` : ''}`;
  const net = europe.countries.filter((x) => x.netMw != null), row = (x) => `<button class="p-row" data-c="${x.code}"><i class="sh-${x.netMw > 0 ? 'down' : 'triangle'}" style="background:${inOutColour(x.netMw)}"></i><span>${esc(x.name)}</span><b>${pw(Math.abs(x.netMw))}</b></button>`;
  const list = (title, l) => `<h2>${title}</h2>${l.slice(0, 4).map(row).join('') || '<p class="dim">Loading</p>'}`;
  $('e-list').innerHTML = `<div>${list('Largest exporters', net.filter((x) => x.netMw <= -10).sort((a, b) => a.netMw - b.netMw))}</div><div>${list('Largest importers', net.filter((x) => x.netMw >= 10).sort((a, b) => b.netMw - a.netMw))}</div>`;
}
// One country: its own Grid screen, from the figures behind the map of Europe. (Britain's Grid is far more detailed.)
function drawCountrySide(early) {
  const c = europe?.countries.find((x) => x.code === country); if (!c || (shown !== 'country' && !early)) return;
  const num = (id, mw) => { const g = mw != null && Math.abs(mw) >= 1000; $(id).textContent = mw == null ? '–' : g ? (Math.abs(mw) / 1000).toFixed(1) : String(Math.round(Math.abs(mw))); $(id).nextElementSibling.textContent = mw == null ? '' : g ? 'GW' : 'MW'; };
  num('c-demand', c.demandMw); num('c-gen', c.genMw); num('c-net', c.netMw);
  $('c-name').textContent = c.name; $('c-at').textContent = c.at ? `${c.live ? 'Live' : 'As at'} ${ukTime(c.at)}` : 'No figures of its own';
  const top = c.mix[0]; $('c-top').textContent = top ? `${top.label} ${Math.round(top.pct)}%` : '';
  $('c-dir').textContent = c.netMw == null ? '' : Math.abs(c.netMw) < 10 ? 'Balanced' : c.netMw > 0 ? '▼ Importing' : '▲ Exporting'; $('c-net').style.color = c.netMw == null ? '' : inOutColour(c.netMw);
  $('c-mixcard').hidden = !c.mix.length; $('c-mixat').textContent = c.mixAt ? `${c.mixAt === c.at && c.live ? 'Live' : 'As at'} ${ukTime(c.mixAt)}` : '';
  const slim = mixBar($('c-mix'), c.mix.map((m) => ({ ...m, share: m.pct }))); $('c-note').textContent = slim ? `Also ${slim}` : '';
  const flows = europe.flows.filter((f) => f.from === c.code || f.to === c.code).map((f) => ({ other: f.from === c.code ? f.to : f.from, net: f.to === c.code ? f.mw : -f.mw, live: f.live }));
  $('c-borders').innerHTML = flows.length ? flows.slice(0, 9).map((f) => `<button data-c="${f.other}"><span>${esc(euName(f.other))}</span><b style="color:${inOutColour(f.net)}">${Math.abs(f.net) < 10 ? 'idle' : inOut(f.net)}</b></button>`).join('') : `<p class="dim">${europe.loading ? 'Loading' : 'No figures'}</p>`;
}
// Where the map sits to show one country and its neighbours.
function frameOf(code, { w, h } = emapSize()) {
  const rings = euLand?.find((r) => r.id === code)?.rings || [], size = (g) => { let a = 90, b = -90, l = 180, r = -180; for (let i = 0; i < g.length; i += 2) { a = Math.min(a, g[i]); b = Math.max(b, g[i]); l = Math.min(l, g[i + 1]); r = Math.max(r, g[i + 1]); } return { a, b, l, r, area: (b - a) * (r - l) }; };
  const all = rings.map(size), most = Math.max(...all.map((x) => x.area), 0), main = all.filter((x) => x.area > most * 0.2); if (!main.length) return { ...E_HOME, z: 1 };
  const a = Math.min(...main.map((x) => x.a)), b = Math.max(...main.map((x) => x.b)), l = Math.min(...main.map((x) => x.l)), r = Math.max(...main.map((x) => x.r)), kx = 111 * Math.cos((E_HOME.lat * Math.PI) / 180);
  return { lat: (a + b) / 2, lon: (l + r) / 2, z: Math.min(5, Math.max(1.3, Math.min((h * 0.5) / (111 * (b - a)), (w * 0.4) / (kx * (r - l))) / Math.min(h / 3650, w / 3300))) };
}
const emapSize = () => { const cv = $(shown === 'country' ? 'cmap' : 'emap'); return { w: cv.clientWidth || 850, h: cv.clientHeight || 630 }; };
// Changing from one map to another without a jump: the first is brought to exactly where the second will have the same
// places, and then one fades into the other (the whole screen, by the browser's own cross-fade where it has one).
function fade(swap) {
  if (!document.startViewTransition || document.hidden) { swap(); return Promise.resolve(); }
  const t = document.startViewTransition(swap); for (const p of [t.ready, t.finished]) p.catch(() => {}); return t.updateCallbackDone;
}
// Where the map on another screen sits and what it shows: looked at by laying that screen out for an instant, which is
// never painted.
function mapOn(view) {
  const other = shown !== view, here = $('view-' + shown), there = $('view-' + view);
  if (other) { here.hidden = true; there.hidden = false; if (view === 'country') drawCountrySide(true); }
  const box = $({ power: 'pmap', country: 'cmap' }[view]).getBoundingClientRect(); if (other) { there.hidden = true; here.hidden = false; }
  if (view === 'power') { const at = shown === 'power' ? shifted('pmap', pcam) : P_HOME; return { box, lat: at.lat, lon: at.lon, k: Math.min(box.height / 1210, box.width / 900) * (shown === 'power' ? pcam.z : 1), c: Math.cos((at.lat * Math.PI) / 180) }; }
  const f = frameOf(country, { w: box.width, h: box.height }); return { box, ...shifted('cmap', f), k: Math.min(box.height / 3650, box.width / 3300) * f.z, c: E_COS };
}
// The view of Europe that puts every place at the same spot on the screen as that map does.
function matching(m) {
  const b = $('emap').getBoundingClientRect(), dx = m.box.left + m.box.width / 2 - b.left - b.width / 2, dy = m.box.top + m.box.height / 2 - b.top - b.height / 2;
  return { lat: m.lat + dy / (111 * m.k), lon: m.lon - dx / (111 * m.c * m.k), z: m.k / Math.min(b.height / 3650, b.width / 3300), c: m.c };
}
let eflight = 0;
function flyEurope(to, ms, done) {
  const from = { ...shifted('emap', ecam), z: ecam.z, c: ecam.c ?? E_COS }, t0 = performance.now(), me = ++eflight; delete pan.emap;
  const step = (now) => { if (eflight !== me) return; if (shown !== 'europe') { eflight = 0; return; } const f = Math.min(1, Math.max(0, (now - t0) / ms)), e = ease(f); ecam = { lat: from.lat + (to.lat - from.lat) * e, lon: from.lon + (to.lon - from.lon) * e, z: from.z * (to.z / from.z) ** e, c: from.c + ((to.c ?? E_COS) - from.c) * e }; drawEurope(); if (f < 1) return requestAnimationFrame(step); eflight = 0; done?.(); };
  requestAnimationFrame(step);
}
// The map of Europe, or (cmap) the same map close in on one country, with only its own borders picked out.
function drawEurope(id = 'emap') {
  const cv = $(id); if (!europe || !euLand || shown !== (id === 'cmap' ? 'country' : 'europe')) return;
  const pick = id === 'cmap' ? country : null, cam = pick ? frameOf(pick) : ecam;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const u = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16, big = config.textSize === 'large' ? 1.2 : 1;
  const mid = shifted(id, cam), k = Math.min(h / 3650, w / 3300) * cam.z, kx = 111 * (cam.c ?? E_COS) * k, ky = 111 * k;
  const X = (lon) => w / 2 + (lon - mid.lon) * kx, Y = (lat) => h / 2 - (lat - mid.lat) * ky;
  where[id] = { X, Y, kx, ky, w, h };
  const layered = drawTiles(c, cv, mid, kx, ky, w, h), info = new Map(europe.countries.map((x) => [x.code, x]));
  c.lineJoin = 'round'; c.lineWidth = 1 * u; c.strokeStyle = css('--bg');
  for (const r of euLand) {
    const n = info.get(r.id)?.netMw, on = n != null && Math.abs(n) >= 10;
    c.fillStyle = on ? inOutColour(n) : css('--dim'); c.globalAlpha = on ? 0.22 + Math.min(0.33, Math.abs(n) / 22000) : layered ? 0.08 : 0.16;
    c.beginPath(); for (const g of r.rings) { for (let i = 0; i < g.length; i += 2) (i ? c.lineTo(X(g[i + 1]), Y(g[i])) : c.moveTo(X(g[i + 1]), Y(g[i]))); c.closePath(); }
    c.fill(); c.globalAlpha = 0.9; c.stroke();
    if (r.id === pick) { c.globalAlpha = 1; c.strokeStyle = css('--text'); c.lineWidth = 2 * u; c.stroke(); c.strokeStyle = css('--bg'); c.lineWidth = 1 * u; }
  }
  // Arrows, the way the power is going: wider with more of it, broken where the figure is hours old.
  c.lineCap = 'butt';
  for (const f of [...europe.flows].reverse()) {
    const a = info.get(f.from), b = info.get(f.to), mine = pick && (f.from === pick || f.to === pick); if (!a || !b || f.mw < 10) continue;
    const x1 = X(a.lon), y1 = Y(a.lat), x2 = X(b.lon), y2 = Y(b.lat), len = Math.hypot(x2 - x1, y2 - y1), dx = (x2 - x1) / len, dy = (y2 - y1) / len;
    const wide = (1.5 + Math.min(7, f.mw / 550)) * u, head = wide * 1.3 + 4 * u, s = len * 0.2, e = len * 0.8;
    c.strokeStyle = c.fillStyle = mine ? inOutColour(f.to === pick ? f.mw : -f.mw) : css('--text'); c.globalAlpha = mine ? 1 : pick ? 0.15 : 0.8;
    c.lineWidth = wide; c.setLineDash(f.live ? [] : [5 * u, 3 * u]);
    c.beginPath(); c.moveTo(x1 + dx * s, y1 + dy * s); c.lineTo(x1 + dx * Math.max(s, e - head), y1 + dy * Math.max(s, e - head)); c.stroke(); c.setLineDash([]);
    c.beginPath(); c.moveTo(x1 + dx * e, y1 + dy * e); c.lineTo(x1 + dx * (e - head) - dy * head * 0.75, y1 + dy * (e - head) + dx * head * 0.75); c.lineTo(x1 + dx * (e - head) + dy * head * 0.75, y1 + dy * (e - head) - dx * head * 0.75); c.closePath(); c.fill();
  }
  c.globalAlpha = 1; c.textBaseline = 'middle'; c.textAlign = 'center';
  // Names, the chosen country first, then those moving the most, for as long as there is room.
  const placed = [], beside = new Map(pick ? europe.flows.filter((f) => f.from === pick || f.to === pick).map((f) => [f.from === pick ? f.to : f.from, f]) : []);
  const rank = (x) => (x.code === pick ? 1e9 : beside.has(x.code) ? 1e6 + beside.get(x.code).mw : 0) + Math.abs(x.netMw || 0);
  for (const x of [...europe.countries].sort((a, b) => rank(b) - rank(a))) {
    const f = beside.get(x.code), sub = f ? (f.mw < 10 ? 'idle' : `${f.to === pick ? 'sends' : 'gets'} ${pw(f.mw)}`) : pick && x.code !== pick ? '' : x.netMw == null ? '' : inOut(x.netMw);
    if (pick ? x.code !== pick && !f : x.netMw == null) continue;
    c.font = `700 ${15 * u * big}px system-ui, sans-serif`; const tw = Math.max(c.measureText(x.name).width, c.measureText(sub).width) + 8 * u, th = 35 * u * big;
    const lx = X(x.lon) - tw / 2, ly = Y(x.lat) - th / 2; if (lx < 2 || ly < 2 || lx + tw > w - 2 || ly + th > h - 2) continue;
    if (placed.some((q) => lx < q.x + q.tw && q.x < lx + tw && ly < q.y + q.th && q.y < ly + th)) continue;
    placed.push({ x: lx, y: ly, tw, th });
    c.fillStyle = css('--bg'); c.globalAlpha = 0.72; c.fillRect(lx, ly, tw, th); c.globalAlpha = 1;
    c.fillStyle = css('--text'); c.fillText(x.name, lx + tw / 2, ly + th * 0.28);
    c.font = `600 ${15 * u * big}px system-ui, sans-serif`; c.fillStyle = f ? css('--text') : inOutColour(x.netMw || 0); c.fillText(sub, lx + tw / 2, ly + th * 0.74);
  }
  c.textAlign = 'start';
}
$('emap').addEventListener('click', (e) => { if (!eflight) tapCountry(e, 'emap'); });
$('cmap').addEventListener('click', (e) => tapCountry(e, 'cmap'));
function tapCountry(e, id) {
  const m = where[id]; if (!m || !europe || Date.now() - lastDrag < 400) return;
  const box = $(id).getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top, lat = (m.Y(0) - y) / m.ky, lon = (x - m.X(0)) / m.kx;
  let hit = euLand.find((r) => r.rings.some((g) => insideRing(g, lat, lon)))?.id;
  if (!europe.countries.some((c) => c.code === hit)) hit = [...europe.countries].map((c) => [Math.hypot(m.X(c.lon) - x, m.Y(c.lat) - y), c.code]).filter(([d]) => d < box.height / 16).sort((a, b) => a[0] - b[0])[0]?.[1];
  if (hit && !(id === 'cmap' && hit === country)) openCountry(hit);
}
$('view-europe').addEventListener('click', (e) => { const c = e.target.closest('[data-c]')?.dataset.c; if (c && !eflight) openCountry(c); });
$('view-country').addEventListener('click', (e) => { const c = e.target.closest('[data-c]')?.dataset.c; if (c) openCountry(c); });
let euZoomBack = null;
function zoomEurope(by) {
  if (eflight) return; const z = Math.min(6, Math.max(1, ecam.z * by)); clearTimeout(euZoomBack);
  if (z === 1) { delete pan.emap; ecam = { ...E_HOME, z }; } else { ecam = { ...ecam, z }; euZoomBack = setTimeout(() => { ecam = { ...E_HOME, z: 1 }; drawEurope(); }, 2 * 60e3); override = { view: 'europe', until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) }; }
  drawEurope();
}
$('e-in').addEventListener('click', () => zoomEurope(1.6)); $('e-out').addEventListener('click', () => zoomEurope(1 / 1.6));

// The globe -----------------------------------------------------------------------------------------------------------
// The way into Power: turn it, tap a region, then a country. Regions with no feed say so.
let world = null, gcam = { lat: 28, lon: 10, z: 1 }, gspinAt = 0, gflight = 0, glast = 0, gcost = 5, glook = null, glookAt = 0, gnote = null, gdrag = null, gmap = null;
const REGIONS = [
  { name: 'Europe', lat: 50, lon: 12, view: 'europe', holds: (p) => p.lat > 35 && p.lat < 73 && p.lon > -26 && p.lon < 42 },
  { name: 'N America', lat: 45, lon: -100, holds: (p) => p.lat > 12 && p.lon < -50 && p.lon > -170 }, { name: 'S America', lat: -15, lon: -60, holds: (p) => p.lat <= 12 && p.lat > -58 && p.lon < -32 && p.lon > -92 },
  { name: 'Africa', lat: 5, lon: 20, holds: (p) => p.lat <= 37 && p.lat > -36 && p.lon > -20 && p.lon < 52 }, { name: 'Oceania', lat: -25, lon: 135, holds: (p) => p.lat <= -10 && p.lat > -50 && p.lon > 110 },
  { name: 'Asia', lat: 45, lon: 95, holds: (p) => p.lat > -10 && p.lon >= 40 },
];
const inPower = (v) => ['world', 'europe', 'country', 'countrygrid', 'grid', 'power'].includes(v);
const ease = (f) => (f < 0.5 ? 4 * f ** 3 : 1 - (-2 * f + 2) ** 3 / 2);
const holdView = (view, ms = 10 * 60e3) => { override = { view, until: Date.now() + ms }; tick(); choose(view); };
// A screen picked is saved as the one to show, so it stays until another is picked (and comes back after a power cut).
// The hold above covers the moment before it is saved, and a timetable of screens that says otherwise just now.
let chosen = Promise.resolve();
function choose(view) {
  const place = isAbroad(view) ? country : null; if (config.view === view && (!place || config.country === place)) return;
  choosing++;
  chosen = chosen.then(async () => {
    try {
      const r = await (await fetch('api/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'choose', view, ...(place ? { country: place } : {}) }) })).json();
      if (r?.ok && r.version === version + 1) { version = r.version; config = { ...config, view, ...(place ? { country: place } : {}) }; } // nothing else has changed: no need to read it all again
    } catch { /* not the display's own screen, or it is restarting: the hold still applies */ }
    choosing--;
  });
}
const globeSize = () => { const cv = $('gmap'), w = cv.clientWidth, h = cv.clientHeight; return { w, h, R: Math.min(w, h) * 0.44, near: (Math.min(h / 3650, w / 3300) * 111 * 180) / Math.PI }; }; // near: as large as the map of Europe is drawn
async function loadWorld() {
  if (shown !== 'world') return;
  try { world ||= prepWorld(await getJson('api/world')); } catch { return; }
  requestAnimationFrame(globeFrame);
}
function globeFrame(now) {
  if (shown !== 'world' || !world) return;
  if (gflight || gdrag || now - glast > Math.min(160, Math.max(45, gcost * 3))) { // while it only turns, up to 20 pictures a second, and fewer if they take long: never more than a third of the time
    const dt = Math.min(200, now - glast); glast = now;
    if (!gflight && !gdrag && Date.now() > gspinAt && $('sheet').hidden) { gcam.lon = ((gcam.lon - (dt / 1000) * 6 + 540) % 360) - 180; gcam.lat += (22 - gcam.lat) * 0.01; } // once a minute, the way the Earth turns
    if (!document.hidden) { const t = performance.now(); drawWorld(); gcost += (performance.now() - t - gcost) * 0.1; }
  }
  requestAnimationFrame(globeFrame);
}
function drawWorld() {
  const cv = $('gmap'), { w, h, R: small, near } = globeSize(), dpr = devicePixelRatio || 1; if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  if (!glook || Date.now() - glookAt > 3000) { // the theme's colours and each country's, looked up now and then rather than for every picture
    glookAt = Date.now(); const theme = document.documentElement.dataset.theme, light = theme === 'light', amber = theme === 'amber', fills = new Map();
    for (const x of europe?.countries || []) if (x.netMw != null && Math.abs(x.netMw) >= 10) fills.set(x.code, { colour: inOutColour(x.netMw), alpha: 0.45 + Math.min(0.4, Math.abs(x.netMw) / 18000), where: (lat, lon) => lat > 34 && lat < 72.5 && lon > -12 && lon < 45 });
    glook = { fills, text: css('--text'), dim: css('--dim'), bg: css('--bg'), accent: css('--accent'), sea: light ? '#d5e6f3' : amber ? '#2a1f0e' : '#1f3a66', seaEdge: light ? '#a9c6dd' : amber ? '#120d06' : '#0c1730', land: light ? '#f4f2ea' : amber ? '#5b4520' : '#5a6d90', line: light ? '#7fa0ba' : amber ? '#7a5c26' : '#5b7bb0', glow: light ? '#8fb9da' : amber ? '#b07a1e' : '#4d8fe0', night: light ? 'rgba(40,55,90,.28)' : 'rgba(0,0,0,.3)' };
  }
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  const R = small * (near / small) ** Math.max(0, gcam.z - 1), cx = w / 2, cy = h / 2; gmap = { R, cx, cy, tags: [] }; // z: 1 the whole globe, 2 as close as the map of Europe
  drawGlobe(c, world, gcam, cx, cy, R, glook);
  if (gcam.z > 1.02) return;
  const u = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 * (config.textSize === 'large' ? 1.2 : 1), turn = turner(gcam), at = [0, 0, 0];
  c.textAlign = 'center'; c.textBaseline = 'middle';
  for (const r of REGIONS) {
    turn(...direction(r.lat, r.lon), at); if (at[2] < 0.3) continue;
    let x = cx + at[0] * R; const y = cy - at[1] * R, live = !!r.view, note = gnote?.region === r && Date.now() < gnote.until ? 'No feed yet' : null;
    c.font = `${live ? 750 : 600} ${(live ? 19 : 15) * u}px system-ui, sans-serif`; const label = live ? `${r.name} ›` : note || r.name, tw = c.measureText(label).width + 22 * u, th = (live ? 38 : 26) * u;
    if (live) x -= tw / 2 + R * 0.2; // beside Europe, over the Atlantic, not on top of it
    c.globalAlpha = Math.min(1, (at[2] - 0.3) * 5); c.beginPath(); c.roundRect(x - tw / 2, y - th / 2, tw, th, th / 2);
    c.fillStyle = live ? glook.accent : glook.bg; if (!live) c.globalAlpha *= 0.72; c.fill(); c.fillStyle = live ? glook.bg : note ? glook.text : glook.dim; c.globalAlpha = Math.min(1, (at[2] - 0.3) * 5); c.fillText(label, x, y + 0.5 * u);
    gmap.tags.push({ r, x, y, tw, th });
  }
  c.globalAlpha = 1; c.textAlign = 'start';
}
// Turns and closes in (or backs away) over a second or two. The time decides where it has got to, so a slow machine
// shows fewer pictures, not a longer journey.
function flyGlobe(to, ms, done) {
  const from = { ...gcam }, turnBy = ((to.lon - from.lon + 540) % 360) - 180, t0 = performance.now(), me = ++gflight;
  const step = (now) => {
    if (gflight !== me) return; if (shown !== 'world') { gflight = 0; return; }
    const f = Math.min(1, Math.max(0, (now - t0) / ms)), e = ease(f), z = ease(Math.max(0, Math.min(1, to.z > from.z ? (f - 0.25) / 0.75 : f / 0.75)));
    gcam = { lat: from.lat + (to.lat - from.lat) * e, lon: ((from.lon + turnBy * e + 540) % 360) - 180, z: from.z + (to.z - from.z) * z };
    if (f < 1) return requestAnimationFrame(step);
    gflight = 0; done?.();
  };
  requestAnimationFrame(step);
}
function openGlobe() { // from a region or country it starts close in and backs away; from anywhere else it is simply there
  const close = ['europe', 'country', 'countrygrid', 'grid', 'power'].includes(shown);
  gflight = 0; gspinAt = Date.now() + (close ? 3500 : 1500);
  fade(() => { gcam = close ? { ...E_HOME, z: 2 } : { lat: 22, lon: 10, z: 1 }; holdView('world'); if (world) drawWorld(); }).then(() => { if (close) flyGlobe({ lat: 28, lon: 11.5, z: 1 }, 1500); });
}
function openEurope(then) {
  if (shown === 'world' && world) return flyGlobe({ ...E_HOME, z: 2 }, 1700, () => fade(() => { ecam = { ...E_HOME, z: 1 }; holdView('europe'); }).then(() => then?.()));
  const from = ['country', 'power'].includes(shown) && europe && euLand ? mapOn(shown) : null;
  delete pan.emap; clearTimeout(euZoomBack);
  fade(() => { ecam = { ...E_HOME, z: 1 }; holdView('europe'); if (from) { ecam = matching(from); drawEurope(); } }).then(() => { if (then) then(); else if (from) flyEurope({ ...E_HOME, z: 1 }, 800); });
}
function openCountry(code) { // Britain opens at Generators
  if (shown === 'world') return openEurope(() => setTimeout(() => shown === 'europe' && openCountry(code), 250));
  const view = code === 'gb' ? 'power' : 'country', ready = code === 'gb' ? fetchPower() : null; country = code;
  const land = async () => {
    await Promise.race([ready, new Promise((r) => setTimeout(r, 2500))]); // its figures are fetched on the way there
    if (shown !== was) return; // something else was chosen meanwhile
    fade(() => { if (code === 'gb') { pickedPlant = null; $('p-detail').hidden = true; $('p-listcard').hidden = false; pfly = null; pcam = { ...P_HOME }; delete pan.pmap; mapTools('pmap'); } holdView(view); ecam = { ...E_HOME, z: 1 }; delete pan.emap; });
  };
  const was = shown;
  if (shown === 'europe' && euLand) return flyEurope(matching(mapOn(view)), 800, land);
  land();
}
const gtap = (e) => { const b = $('gmap').getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
$('gmap').style.touchAction = 'none';
$('gmap').addEventListener('pointerdown', (e) => { if (gflight || !gmap) return; gdrag = { ...gtap(e), lat: gcam.lat, lon: gcam.lon, moved: false }; try { $('gmap').setPointerCapture(e.pointerId); } catch { /* fine without */ } });
$('gmap').addEventListener('pointermove', (e) => {
  if (!gdrag) return; const p = gtap(e), dx = p.x - gdrag.x, dy = p.y - gdrag.y; if (!gdrag.moved && Math.hypot(dx, dy) < 10) return;
  gdrag.moved = true; const k = 180 / Math.PI / gmap.R; gcam = { z: 1, lat: Math.max(-75, Math.min(75, gdrag.lat + dy * k)), lon: ((gdrag.lon - dx * k + 540) % 360) - 180 };
});
$('gmap').addEventListener('pointercancel', () => { gdrag = null; });
$('gmap').addEventListener('pointerup', (e) => {
  const d = gdrag; gdrag = null; if (!d) return;
  gspinAt = Date.now() + 15e3; override = { view: 'world', until: Math.max(override?.until || 0, Date.now() + 2 * 60e3) };
  if (d.moved) return;
  const p = gtap(e), tag = gmap.tags.find((t) => Math.abs(p.x - t.x) < t.tw / 2 + 6 && Math.abs(p.y - t.y) < Math.max(t.th / 2, 24)), spot = placeAt(gcam, (p.x - gmap.cx) / gmap.R, (gmap.cy - p.y) / gmap.R);
  const region = tag?.r || (spot && REGIONS.find((r) => r.holds(spot))); if (!region) return;
  if (region.view) return openEurope();
  gnote = { region, until: Date.now() + 4000 }; flyGlobe({ lat: region.lat, lon: region.lon, z: 1 }, 700);
});
function drawWorldSide() {
  if (!europe) return;
  const known = europe.countries.filter((c) => c.demandMw != null).sort((a, b) => b.demandMw - a.demandMw), top = known.slice(0, 6), gb = known.find((c) => c.code === 'gb');
  if (gb && !top.includes(gb)) top[top.length - 1] = gb;
  $('w-regions').innerHTML = `<button class="p-row" data-region="europe"><i class="sh-circle" style="background:var(--accent)"></i><span>Europe<small>${known.length} countries</small></span><b>${pw(known.reduce((s, c) => s + c.demandMw, 0))}</b></button><p class="dim">No feed yet: ${REGIONS.filter((r) => !r.view).map((r) => r.name).join(', ')}</p>`;
  $('w-list').innerHTML = `<h2>Demand</h2>${top.map((x) => `<button class="p-row" data-c="${x.code}"><i class="sh-${x.netMw == null || Math.abs(x.netMw) < 10 ? 'circle' : x.netMw > 0 ? 'down' : 'triangle'}" style="background:${inOutColour(x.netMw)}"></i><span>${esc(x.name)}</span><b>${pw(x.demandMw)}</b></button>`).join('') || '<p class="dim">Loading</p>'}`;
}
$('view-world').addEventListener('click', (e) => {
  if (gflight) return; if (e.target.closest('[data-region]')) return openEurope();
  const c = e.target.closest('[data-c]')?.dataset.c; if (c) openCountry(c);
});

function refreshAll() { loadGrid(); loadAbroad(); loadFreq(); loadTrains(); loadRail(); loadFollow(); loadSteam(); loadPower(); loadEurope(); }
setInterval(loadPower, 60_000);
setInterval(loadEurope, 60_000);
setInterval(loadSteam, 20_000);
setInterval(tick, 1000);
setInterval(pollConfig, 10_000);
// A page left open for months gathers what no test will find. Once a night, in the small hours, it starts afresh:
// only when nobody is using it, and only if the display's program is there to serve it again.
const pageSince = Date.now();
setInterval(async () => {
  if (Date.now() - pageSince < 20 * 3600e3 || new Date().getHours() !== 4 || !$('sheet').hidden || !$('setup').hidden || asking) return;
  try { if ((await getJson('healthz')).ok) location.reload(); } catch { /* not now: tried again in five minutes */ }
}, 5 * 60e3);
setInterval(() => { loadGrid(); loadAbroad(); }, 60_000);
setInterval(loadFreq, 15_000);
setInterval(loadTrains, 30_000);
setInterval(loadRail, 20_000);
setInterval(loadFollow, 20_000);
setInterval(drawFollow, 1000);
addEventListener('resize', () => { if (gridData && isGrid(shown)) drawGrid(gridData); if (shown === 'country') drawCountrySide(); drawMap(); drawPower(); drawEurope(); drawEurope('cmap'); });
tick(); pollConfig();
