// Setup, on the display's own screen: wifi, then the two free rail logins, then "all set". A display given away with
// its logins already in it (pi/reset-for-gift.sh) asks for the wifi and nothing else. It opens by itself until
// it has been gone through once (as on the day the display is unwrapped), whenever there is no network, and when a
// finger is held on the clock for three seconds. Every step can be skipped; what is skipped shows sample trains.
// The kiosk has no keyboard, so this has its own.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const asked = new URLSearchParams(location.search);
const demo = asked.has('wifidemo') ? `demo=1${asked.has('wifionly') ? '&wifionly=1' : ''}` : '';
const api = (path, q = '') => `${path}?${[demo, q].filter(Boolean).join('&')}`;
const getJson = async (path, q) => (await fetch(api(path, q), { cache: 'no-store' })).json();
const postJson = async (path, body) => { try { return await (await fetch(api(path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); } catch { return { ok: false, message: 'Something went wrong. Try again.' }; } };

const STEPS = [['wifi', 'Wifi'], ['rail', 'Departures'], ['nr', 'Train map'], ['done', 'Finish']];
let open = false, step = 'wifi', wifi = null, setup = null, busy = false, typing = false;
let offlineFor = 0, byItself = false; // how many checks in a row found no wifi; whether setup opened without being asked
const show = (pane) => {
  for (const p of ['setup-list', 'setup-entry', 'setup-info', 'setup-done', 'setup-busy']) $(p).hidden = p !== pane;
  $('steps').hidden = !!setup?.wifiOnly;
  const ok = { wifi: wifi?.connected, rail: setup?.departures, nr: setup?.map };
  $('steps').innerHTML = STEPS.map(([k, label]) => `<span class="${k === step ? 'on' : ''} ${ok[k] ? 'ok' : ''}">${label}</span>`).join('');
};
const working = (text) => { $('busy-text').textContent = text; show('setup-busy'); };

// When to appear ------------------------------------------------------------------------------------------------------
async function check() {
  if (busy || typing) return;
  try { wifi = await getJson('api/wifi'); setup = await getJson('api/setup'); } catch { return; }
  if (wifi.supported === undefined || setup.done === undefined) return;   // not the display's own screen
  const offline = wifi.supported && !wifi.connected;
  offlineFor = offline ? offlineFor + 1 : 0;
  // Wifi that drops for a moment (the router restarting, the Pi still joining at switch-on) must not put the setup
  // screen up: it has to be gone for four checks running, about half a minute. And if setup did open by itself and
  // the wifi then comes back, it goes away again.
  if (open && byItself && wifi.connected && setup.done && step === 'wifi') return close();
  if (!open && !setup.done && (wifi.supported || demo)) { open = true; byItself = false; $('setup').hidden = false; go(offline || demo || setup.wifiOnly ? 'wifi' : 'rail'); }
  else if (!open && offlineFor >= 4) { open = true; byItself = true; $('setup').hidden = false; go('wifi'); }
  else if (open && step === 'wifi') drawWifi();
}
function close() { open = false; byItself = false; typed.clear(); $('setup').hidden = true; $('steps').style.visibility = ''; }
// The wifi was all that was wanted: setup is finished, and the display starts.
async function wifiWasAll() { busy = true; await postJson('api/setup/done', {}); working('Connected'); setTimeout(() => { busy = false; close(); if (!demo) location.reload(); }, 1500); }
function go(to) { step = to; ({ wifi: drawWifi, rail: () => info('rail'), nr: () => info('nr'), done: drawDone })[to](); }

// Wifi ---------------------------------------------------------------------------------------------------------------
function drawWifi() {
  show('setup-list');
  $('wifi-skip').hidden = !wifi.connected;
  $('setup-lead').textContent = wifi.connected ? `Connected to ${wifi.ssid || 'the network'}. Tap another network to change, or carry on.` : 'Tap your home wifi network.';
  $('nets').innerHTML = wifi.networks.length
    ? wifi.networks.map((n, i) => `<button data-i="${i}">${esc(n.ssid)}<small>${n.active ? 'connected · ' : n.saved ? 'saved · ' : ''}${n.signal > 66 ? 'strong' : n.signal > 33 ? 'fair' : 'weak'}${n.secure ? '' : ' · open'}</small></button>`).join('')
    : '<div class="none">Looking for wifi networks…</div>';
}
$('nets').addEventListener('click', (e) => {
  const net = wifi?.networks[e.target.closest('button')?.dataset.i]; if (!net) return;
  const join = async (password) => {
    busy = true; working(`Joining ${net.ssid}…`);
    const r = await postJson('api/wifi/join', { ssid: net.ssid, password });
    busy = false;
    if (!r.ok) { if (net.secure && (!net.saved || password || r.refused)) return ask(r.message, true, password); drawWifi(); $('setup-lead').textContent = r.message; return; }
    try { wifi = await getJson('api/wifi'); setup = await getJson('api/setup'); } catch { /* next check will catch up */ }
    if (setup?.wifiOnly) return wifiWasAll();
    go(setup?.done ? 'done' : 'rail');
  };
  const ask = (msg, bad, was) => entry({ title: `Password for ${net.ssid}`, ok: 'Join', value: was, hint: msg || 'It is usually on a sticker on the back of the wifi box. Capital letters matter.', bad, back: drawWifi, done: join });
  if (net.secure && !net.saved) ask(); else join(null); // a saved network's password is kept on the display
});
$('rescan').addEventListener('click', async () => { $('nets').innerHTML = '<div class="none">Looking for wifi networks…</div>'; try { wifi = await getJson('api/wifi', 'rescan=1'); } catch { /* keep the old list */ } drawWifi(); });
$('wifi-skip').addEventListener('click', () => (setup?.wifiOnly ? wifiWasAll() : setup?.done ? close() : go('rail'))); // set up already: straight back to the display

// The two rail logins ----------------------------------------------------------------------------------------------------
const INFO = {
  rail: {
    title: 'Live departures', site: 'raildata.org.uk', go: 'I have a key: type it in', next: 'nr', have: () => setup.departures, live: 'Departures: ready',
    text: 'Live train times need a free key:',
    steps: ['Register at raildata.org.uk', 'Subscribe to "Live Departure Board"', 'Type the key in here'],
  },
  nr: {
    title: 'The map of every train', site: 'publicdatafeeds.networkrail.co.uk', go: 'I have an account: sign in', next: 'done', have: () => setup.map, live: 'Train map: ready',
    text: 'The map of every train needs a free Network Rail account:',
    steps: ['Create an account at publicdatafeeds.networkrail.co.uk', 'Subscribe to "Train Movements"', 'Sign in here'],
  },
};
function info(which) {
  const d = INFO[which];
  $('info-title').textContent = d.title; $('info-text').textContent = d.text;
  $('info-steps').innerHTML = d.steps.map((s) => `<li>${esc(s)}</li>`).join('');
  $('info-state').textContent = d.have() ? d.live : 'Sample trains until then';
  $('info-qr').src = api('api/setup/qr', `site=${which}`); $('info-url').textContent = d.site;
  $('info-go').textContent = d.go; $('info-skip').textContent = d.have() ? 'Carry on' : 'Skip for now';
  show('setup-info');
}
$('info-skip').addEventListener('click', () => go(INFO[step].next));
$('info-go').addEventListener('click', () => (step === 'rail' ? railKey() : nrUser()));
const saved = async (path, body, label, retry) => {
  busy = true; working(label); const r = await postJson(path, body); busy = false;
  if (!r.ok) return retry(r.message);
  try { setup = await getJson('api/setup'); } catch { /* shown as it was */ }
  working(r.message); setTimeout(() => go(INFO[step].next), 2200);
};
const railKey = (msg, was) => entry({ title: 'Your Live Departure Board key', ok: 'Save', value: was, hint: msg || 'Type the key exactly as the website shows it. Capital letters matter.', bad: !!msg, back: () => info('rail'), done: (key) => saved('api/setup/rail', { key }, 'Checking the key…', (m) => railKey(m, key)) });
const nrUser = (msg, was = '') => entry({ title: 'Network Rail account: e-mail address', ok: 'Next', value: was, hint: msg || 'The e-mail address the account was made with.', bad: !!msg, back: () => info('nr'),
  done: (user) => entry({ title: 'Network Rail account: password', ok: 'Sign in', hint: `For ${user}. Capital letters matter.`, back: () => nrUser('', user), done: (pass) => saved('api/setup/nr', { user, pass }, 'Signing in to Network Rail…', (m) => nrUser(m, user)) }) });

// Finish ---------------------------------------------------------------------------------------------------------------
function drawDone() {
  const li = (ok, yes, no) => `<li>${ok ? '✓ ' + yes : '○ ' + no}</li>`;
  $('done-list').innerHTML = li(wifi?.connected, `Wifi: ${wifi?.ssid ? esc(wifi.ssid) : 'connected'}`, 'Wifi: not connected')
    + '<li>✓ Power grid: ready</li>'
    + li(setup?.departures || setup?.map, setup?.departures ? 'Departures: ready' : 'Departures: from the timetable · rail key adds platform changes', 'Departures: rail key required')
    + li(setup?.map, 'Train map: ready', 'Train map: Network Rail account required');
  $('done-claude').innerHTML = setup?.claude?.key ? `Claude extension: address <code>${esc(setup.claude.address)}</code> and key <code>${esc(setup.claude.key)}</code>` : '';
  show('setup-done');
}
$('done-go').addEventListener('click', async () => { await postJson('api/setup/done', {}); close(); location.replace(location.pathname + location.search.replace(/[?&]wifidemo/, '')); });
$('done-back').addEventListener('click', () => go('wifi'));
$('done-turn').addEventListener('click', () => postJson('api/setup/turn', {}));

// The keyboard ----------------------------------------------------------------------------------------------------------
const LAYERS = {
  lower: ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm@.'],
  upper: ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM@.'],
  symbols: ['!"£$%^&*()', '-_=+[]{};:', "'#~,<>/?\\|", '`€'],
};
let field = null, layer = 'lower';
const typed = new Map(); // what was typed under each heading, so a wrong answer or a tap on Back does not mean typing it all again
function entry({ title, ok, hint, bad, value, back, done }) {
  field = { title, value: value ?? typed.get(title) ?? '', back, done }; layer = 'lower'; typing = true;
  $('entry-title').textContent = title; $('entry-ok').textContent = ok;
  $('entry-msg').textContent = hint; $('entry-msg').className = bad ? 'bad' : '';
  drawKeys(); show('setup-entry');
}
function drawKeys() {
  $('pass').textContent = field.value; $('pass').scrollLeft = $('pass').scrollWidth; // a long key: the end being typed stays in view
  const rows = LAYERS[layer].map((r) => [...r].map((k) => `<button data-k="${esc(k)}">${esc(k)}</button>`));
  rows[3].unshift(`<button class="wide${layer === 'upper' ? ' on' : ''}" data-act="shift">CAPITALS</button>`);
  rows[3].push('<button class="wide" data-act="del">⌫ Rub out</button>');
  rows.push([`<button class="wide${layer === 'symbols' ? ' on' : ''}" data-act="sym">${layer === 'symbols' ? 'abc' : '# + = symbols'}</button>`, '<button class="space" data-k=" ">space</button>', '<button class="wide" data-act="back">← Back</button>']);
  $('keys').innerHTML = rows.map((r) => `<div>${r.join('')}</div>`).join('');
}
$('keys').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('button'); if (!b || !field) return;
  e.preventDefault();
  const act = b.dataset.act;
  if (act === 'shift') layer = layer === 'upper' ? 'lower' : 'upper';
  else if (act === 'sym') layer = layer === 'symbols' ? 'lower' : 'symbols';
  else if (act === 'del') field.value = field.value.slice(0, -1);
  else if (act === 'back') { const f = field; typed.set(f.title, f.value); field = null; typing = false; return f.back(); }
  else if (field.value.length < 200) field.value += b.dataset.k;
  drawKeys();
});
$('entry-ok').addEventListener('click', () => { if (!field) return; const f = field; field = null; typing = false; f.done(f.value); });

// Hold the clock for three seconds to open setup by hand (a different wifi, a new key).
let hold = null;
const openSetup = async () => { try { wifi = await getJson('api/wifi'); setup = await getJson('api/setup'); } catch { return; } if (setup.done === undefined) return; open = true; $('setup').hidden = false; go('done'); };
$('clock').addEventListener('pointerdown', () => { hold = setTimeout(openSetup, 3000); });
document.addEventListener('gridboard-setup', openSetup); // the Setup button on the settings sheet
// Anything else that needs typing (the place, on the settings sheet) borrows the keyboard: detail { title, ok, hint, done(value) }.
document.addEventListener('gridboard-type', (e) => {
  const d = e.detail; open = true; $('setup').hidden = false;
  entry({ title: d.title, ok: d.ok, hint: d.hint, back: close, done: (v) => { close(); d.done(v.trim()); } });
  $('steps').style.visibility = 'hidden';
});
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('clock').addEventListener(ev, () => clearTimeout(hold));

check();
setInterval(check, 8000);
