// The MCP tools the display's owner uses from Claude. Three kinds: settings (always safe, always undoable), custom
// views (new screens written as one HTML page each, kept apart from the built-in ones) and looking at the screen.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { VIEWS, PANELS, THEMES, DAYS, ORIENTATIONS, MAP_LAYERS, londonNow, resolveView } from '../public/shared.js';
import { findStation, STATIONS } from './stations.js';
import { gridSnapshot, frequency } from './sources.js';
import { departures } from './trains.js';
import { followSnapshot } from './follow.js';
import { steamSnapshot } from './charters.js';
import { powerSnapshot } from './power.js';
import { placeOf } from './national.js';
import { trainAt } from '../public/shared.js';

const INSTRUCTIONS = `This is a small desk display (7-inch touch screen on a Raspberry Pi, 1280×720 landscape or 720×1280 portrait) that shows Britain's live power grid and a railway departure board.
Its owner changes it by asking you. Use the set_* tools for settings; every change shows on the screen within about ten seconds and can be reversed with undo.
After a change, call preview to check what the screen shows and tell the owner in plain words what changed.
For something the built-in views cannot do, write a custom view: read view_guide first, save it with save_view, show it with set_view, and look at it with preview. Custom views cannot damage the built-in ones; if one looks wrong, fix it, restore_view or delete_view.
Times in schedules are UK local time, 24-hour.
Almost everything the owner asks for is a setting or a custom view. Only changing the display's own program (a new background feed, a fix to a built-in view, an update) needs a login to the display itself: see allow_computer. Do not reach for that when a custom view would do.`;

export const VIEW_GUIDE = `# Writing a custom view

A custom view is ONE self-contained HTML document (inline CSS and JavaScript, no build step, at most 400 KB) saved with save_view. The display shows it full-screen below the top bar, in a sandboxed frame.

## The screen
- 1280×720 touch screen, which its owner may turn to portrait (720×1280): lay out with flexible CSS (flex, grid, vw/vh, @media (orientation: portrait)) so it works both ways. It is viewed from about a metre away by someone aged 80: large type (body text 28px or more, key figures 80px+), strong contrast, nothing fiddly. The frame gets about 1280×650 in landscape, 720×1210 in portrait.
- Use the whole frame, no scrolling. Set html,body { margin:0; height:100%; overflow:hidden }.
- Follow the theme: the frame is loaded with ?theme=dark|light|amber&accent=%23rrggbb in its address. Dark background #0b1220, text #e8eef7; light background #f4f1ea, text #1b2430; amber is #ffb000 on #0a0a0a.
- It runs for weeks without a reload: refresh data on a timer (setInterval), never rely on a page reload, and survive a failed fetch by keeping the last good data on screen.

## Data
The Pi serves these (fetch them with a relative address like "/api/grid"; they allow any origin):
- /api/grid → { dataAt, totalMw, exportsMw, mix:[{key,label,mw,pct}] (wind, solar, gas, nuclear, biomass, hydro, storage, imports, other), interconnectors:[{country,mw,links:[{name,mw}]}] (positive = importing), carbon:{national:{forecast,actual,index,estimate (only when NESO's service is down: worked out from the mix; say it is an estimate)},region:{name,forecast,index}|null}, history:[{t, wind, solar, gas, ...}] (24 h, half-hourly, MW), weather:{place,tempC,windMph,windDeg,cloudPct,rainMm,code}, stale:[] }. Refresh every 60 s or slower.
- /api/freq → { latest:{t,hz}, points:[{t,hz}] } (20 minutes at 15-second steps). Refresh every 15 s or slower.
- /api/trains?station=SKI&to=LDS&rows=8 → { station:{crs,name}, services:[{due,expected,status (ontime|late|cancelled|unknown),destination,platform,operator,coaches,reason,calls:[{name,time}]}], messages:[], sample } (sample:true means made-up trains because no rail key is installed: say so on screen). Refresh every 30 s or slower.
- /api/rail → the national picture: { sample, centre:{name,lat,lon}, trains:[[lat,lon,code,lat2,lon2,id]] (code 0 on time, 1 5+ min late, 2 15+ min late, 3 freight; lat2,lon2 is where it will be 40 seconds after the positions were worked out, age ms ago, so a view can move the dot between the two), stats:{moving,movingAnHourAgo,passenger,onTime,onTimePct,late15,avgLate15,cancelledToday,cancelledPct}, series:[{t,passenger,freight}] (today, every 10 min), disruption:{level,where,count,text}|null }. /api/rail/stations → { stations:[[lat,lon]], labels:[{name,lat,lon}] } for drawing a map. Refresh /api/rail every 20 s or slower.
- /api/follow → the train being followed (after follow_train): { configured, sample, now, train:{title,operator,lateMin,calls:[{name,lat,lon,t}]} } with t in epoch ms.
- /api/power → the power map's data: { plants:[{i,name,lat,lon,fuel (gas|nuclear|biomass|hydro|storage|wind|battery),cap,mw,cut}] (cut = MW a unit has been told to turn down), curtailedMw, cables:[{name,country,mw,at:[lat,lon,lat2,lon2]}], regions:[{id,name,operator,intensity,index}], skies:[[lat,lon,windMph,windDeg,cloudPct]] }. /api/power/regions → [{id, rings:[[lat,lon,lat,lon,…]]}], the outlines of the 14 electricity regions, for drawing a map of Britain. Refresh /api/power every 60 s or slower.
- /api/config → the current settings.
A view can only reach the outside world over https (never http, and never anything on the home network), and can read from the display only the /api routes listed here: the display's own controls (wifi, keys, allowing a computer in) are closed to views. A view may also fetch other free, key-less public APIs that allow cross-origin requests (Open-Meteo for weather and tides, the Carbon Intensity API, the Environment Agency flood and river-level API, and live power cuts from the two network operators that need no key: https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/records?limit=100 (Yorkshire and the North East: fields include area, postcode, lat, lng, totalconfirmedpowercut, reason, estimatedtimetillresolution) and https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/records?limit=100 (London, East and South East). The other four operators need a key, so a power cuts view covers only those regions and must say so on screen). No API keys or personal details in a view. No external scripts or fonts: everything inline. The one exception for images: photographs from Wikipedia (https://en.wikipedia.org/api/rest_v1/page/summary/<Article_title> → { extract, thumbnail:{source} }, no key) may be shown with an <img>, credited on screen to Wikipedia / Wikimedia Commons; if no article clearly matches, show no photograph rather than a wrong one, and the view must still work when the image fails to load. The display does not know which actual unit or locomotive is working a train (only headcode, operator and journey), so a picture of a train is of the kind normally used and must say so; a steam special tagged with its locomotive is the exception.

## Not available
No cookies or localStorage (the frame is sandboxed), no pop-ups, no sound unless the owner asks.

## Working method
save_view → set_view → preview (a photograph of the screen) → adjust. Keep the name short and lower-case ("tides", "river-levels").`;

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });

// A photograph of the screen, taken on the Pi itself (grim, under Wayland). Null anywhere that can't do it.
const screenshot = () => new Promise((resolve) => {
  if (process.platform !== 'linux') return resolve(null);
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || 'wayland-0' };
  execFile('grim', ['-t', 'jpeg', '-q', '70', '-'], { env, encoding: 'buffer', maxBuffer: 8e6, timeout: 8000 }, (err, out) => resolve(err || !out?.length ? null : out));
});

export function createMcp({ store, device, access }) {
  const server = new McpServer({ name: 'gridboard', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const viewNames = () => ['auto', ...VIEWS, ...store.listCustom()];
  const done = (r, say) => (r.error ? fail(r.error) : text(`${say} It will show on the screen within about ten seconds. (Say "undo" to reverse it.)`));
  const tool = (name, description, shape, handler, extra = {}) => server.registerTool(name, { description, inputSchema: shape, annotations: extra }, handler);

  tool('get_config', 'The display\'s current settings, the views it has, and whether the screen is switched on and listening.', {}, async () => {
    const s = store.get();
    return text({ settings: s.config, views: viewNames(), customViews: store.customInfo(), lastChange: { at: s.updatedAt, what: s.what || null }, canUndo: s.history.length > 0, screen: device.status(s.version), ukTimeNow: londonNow().hhmm });
  }, { readOnlyHint: true });

  if (access) {
    tool('allow_computer', `Ask the display to let this computer log in to it over SSH, which is only needed to change the display's own program (not for settings or custom views). Send this computer's PUBLIC key: the single line in ~/.ssh/id_ed25519.pub (if there is none, make one with: ssh-keygen -t ed25519). NEVER send a private key, and never ask the owner for a password: none is needed. The display then asks on its own screen, naming the computer; tell the owner to look at the display and tap Allow, within five minutes, then call computer_access to see the answer. Nothing can be allowed without that tap. You need a shell on this computer to read the key and to use the login afterwards (the Code tab in Claude Desktop, or Claude Code); if you have none, say so instead of calling this.`,
      { computer_name: z.string().describe('What the owner calls this computer, e.g. "Dad\'s Mac". Shown on the display.'), public_key: z.string().describe('The one line from the .pub file.') },
      async ({ computer_name, public_key }) => {
        const r = access.request({ name: computer_name, key: public_key });
        if (r.error) return fail(r.error);
        if (r.already) return text(`This computer is already allowed. Log in with: ssh ${r.user}@${r.address}`);
        return text(`The display is now asking "Allow ${r.name} to log in?" on its screen (it can take ten seconds to appear). Ask the owner to tap Allow on the display within ${r.minutes} minutes, then call computer_access. Key fingerprint, should they want to compare: ${r.fingerprint}`);
      });
    tool('computer_access', 'Whether the display is waiting for the owner to answer allow_computer, what they last answered, which computers are allowed to log in, and how to log in. Removing a computer is done on the display itself (tap the clock).', {}, async () => {
      const s = access.status();
      return text({ ...s, login: `ssh ${s.login.user}@${s.login.address}`, onceIn: 'The program is plain files in /opt/gridboard: edit them in place over SSH (no build step, no repository; do not introduce either, and do not ask the owner to use git or GitHub). Its settings and custom views are in /var/lib/gridboard. After a change: sudo systemctl restart gridboard, then check with preview. THE WAY BACK: the display keeps its last saved program. If a change goes wrong run: sudo gridboard-restore (the changed files are kept in /opt/gridboard-changed); the display also does this by itself if the program will not start, and the owner can tap the clock, then Restore. Once the owner is happy with a change, run: sudo gridboard-restore --save, so that it becomes the saved program. Never change /etc/gridboard/env or read the files of secrets.' });
    }, { readOnlyHint: true });
  }

  tool('set_view', 'Choose what the screen shows when no schedule rule applies: "grid", "power" (the power station map), "trains", "steam", a custom view by name, or "auto" to take turns. With "auto", rotate_seconds sets how long each stays up and rotate_views which views take turns.',
    { view: z.string(), rotate_seconds: z.number().optional(), rotate_views: z.array(z.string()).optional() },
    async ({ view, rotate_seconds, rotate_views }) => done(store.update({ view, ...(rotate_seconds ? { rotateSeconds: rotate_seconds } : {}), ...(rotate_views ? { rotateViews: rotate_views } : {}) }, `view → ${view}`), `The default view is now "${view}".`));

  tool('set_schedule', `Replace the timetable of views. Each rule shows one view between two UK times (24-hour HH:MM; a window may cross midnight), optionally only on some days (${DAYS.join(', ')}). The first rule that matches wins; outside every rule the default view shows. Pass an empty list to clear the schedule. Example: trains 06:30–09:30 on weekdays, grid 18:00–23:00 every day.`,
    { rules: z.array(z.object({ from: z.string(), to: z.string(), view: z.string(), days: z.array(z.enum(DAYS)).optional() })) },
    async ({ rules }) => done(store.update({ schedule: rules }, 'schedule'), rules.length ? `The schedule now has ${rules.length} rule${rules.length > 1 ? 's' : ''}.` : 'The schedule is cleared.'));

  tool('set_station', 'Choose the railway station whose departures are shown, by name or three-letter code, and optionally show only trains calling at one destination ("to"). Pass to: "" to show all trains again. rows is how many trains to list (3–10). map chooses what the train map shows: "region" (about 50 miles around the station) or "britain".',
    { station: z.string().optional(), to: z.string().optional(), rows: z.number().int().optional(), map: z.enum(['region', 'britain']).optional() },
    async ({ station, to, rows, map }) => {
      const patch = {}; const notes = [];
      for (const [field, q] of [['station', station], ['destination', to]]) {
        if (q === undefined) continue;
        if (field === 'destination' && q === '') { patch.destination = null; continue; }
        const f = findStation(q);
        if (!f.station) return fail(f.matches.length ? `"${q}" could be: ${f.matches.map((m) => `${m.name} (${m.crs})`).join(', ')}. Which one?` : `I don't know a station called "${q}". Give its three-letter National Rail code instead (it is on nationalrail.co.uk).`);
        if (f.unverified) notes.push(`${f.station.crs} is not in my list, so check the board shows the right place.`);
        patch[field] = f.station;
      }
      if (rows !== undefined) patch.trainRows = rows;
      if (map) patch.mapArea = map;
      if (!Object.keys(patch).length) return fail('Say which station, destination or number of rows to set.');
      const r = store.update(patch, 'station');
      const c = store.get().config;
      return done(r, `Departures are from ${c.station.name}${c.destination ? `, trains calling at ${c.destination.name} only` : ''}. ${notes.join(' ')}`);
    });

  tool('follow_train', 'Follow a train along a journey, e.g. "follow the train between Skipton and Leeds": the screen switches to a close-up map that travels with the next train from one station to the other, with its next stop, a countdown, how late it is and the stops still to come. When that train arrives the screen picks up the next one. Give station names or three-letter codes. zoom_miles optionally sets how many miles the map shows from top to bottom.',
    { from: z.string(), to: z.string(), zoom_miles: z.number().optional() },
    async ({ from, to, zoom_miles }) => {
      const ends = {};
      for (const [k, q] of [['from', from], ['to', to]]) {
        const f = findStation(q);
        if (!f.station) return fail(f.matches.length ? `"${q}" could be: ${f.matches.map((m) => `${m.name} (${m.crs})`).join(', ')}. Which one?` : `I don't know a station called "${q}". Give its three-letter National Rail code instead.`);
        ends[k] = f.station;
      }
      const r = store.update({ follow: ends, view: 'follow', ...(zoom_miles ? { followMiles: zoom_miles } : {}) }, `follow ${ends.from.name} to ${ends.to.name}`);
      if (r.error) return fail(r.error);
      const snap = await followSnapshot(store.get().config).catch(() => null);
      const t = snap?.train;
      return text(`The screen is now following trains from ${ends.from.name} to ${ends.to.name}. ${t ? `First up: the ${t.title}${t.lateMin ? `, running ${t.lateMin} minutes late` : ''}.` : 'No train on that journey is showing on the departure board at the moment; the screen will pick one up when it appears. Check there are direct trains between the two.'}${snap?.sample ? ' (These are SAMPLE trains: the rail key is not installed yet.)' : ''} Say "stop following" to go back.`);
    });
  tool('set_follow_zoom', 'Zoom the follow-a-train map in or out: miles is how much of the country the map shows from top to bottom (e.g. "zoom out to 20 miles" → 20). Small numbers are close in (5 shows a few stations), large ones far out (100 shows the north of England). The + and − buttons on the screen change the same setting.',
    { miles: z.number() },
    async ({ miles }) => done(store.update({ followMiles: miles }, 'follow map zoom'), `The follow map now shows ${miles} miles from top to bottom.`));
  const steamNote = (snap) => (snap.sample ? ' (These are SAMPLE charters: the Network Rail login is not installed yet.)' : ` (Live: routes from today's Network Rail schedule${snap.schedule?.error ? ', which could not be fetched: ' + snap.schedule.error : ''}; positions are worked out from the timetable and the last reported delay.)`);
  tool('power_stations', 'The power map: what the largest power stations and wind farms are putting out now, which wind farms have been told to turn down (curtailed), the cables abroad, and the carbon intensity of each region. Station figures are planned output adjusted for control room instructions, not metered. Show the map with set_view "power".', {},
    async () => {
      const p = await powerSnapshot(), on = p.plants.filter((x) => x.mw > 0).sort((a, b) => b.mw - a.mw);
      return text({ generating: on.length, largest: on.slice(0, 25).map((x) => ({ name: x.name, fuel: x.fuel, mw: x.mw, capacityMw: x.cap })), curtailedWind: p.plants.filter((x) => x.fuel === 'wind' && x.cut >= 20).map((x) => ({ name: x.name, mw: x.mw, curtailedMw: x.cut })), cables: p.cables.map((c) => ({ name: c.name, country: c.country, mw: c.mw })), regions: p.regions.map((r) => ({ name: r.name, gCO2perKWh: r.intensity ?? null, index: r.index ?? null })), unavailable: p.stale });
    }, { readOnlyHint: true });
  tool('steam_trains', 'The steam finder: list the steam and special charter trains running now or soon, how far each is from the chosen place, and when it will pass. Each is marked steam (tagged by the owner), likely steam (an operator that mostly runs steam), or special (a charter that may be diesel): the rail data says a train is a charter, never what is pulling it.', {},
    async () => {
      const snap = steamSnapshot(store.get().config), hm = (t) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' });
      const lines = snap.charters.map((c) => `- ${c.headcode} ${c.name || ''} (id ${c.id}): ${{ yes: 'STEAM', likely: 'likely steam', unknown: 'special, traction unknown', no: 'not steam' }[c.steam]}${c.locomotive ? `, ${c.locomotive}` : ''}${c.operator ? `, ${c.operator}` : ''}; ${c.from ? `${c.from} to ${c.to}; ` : ''}${c.state === 'waiting' ? `leaves at ${hm(c.starts)}` : c.state === 'unseen' ? 'planned to be running but not reported by the live feed (may not be running)' : `${c.state}, ${c.milesAway} miles from ${snap.site.name}`}${c.site && !c.site.passed && c.site.at ? `; passes within ${c.site.closestMiles} miles of ${snap.site.name} about ${hm(c.site.at)}` : ''}`);
      return text(`Watching ${snap.miles} miles around ${snap.site.name}; alerts ${snap.alerts ? 'on' : 'off'}.${snap.alert ? ` ALERT showing: ${snap.alert.text}.` : ''}\n${lines.join('\n') || 'No charter trains are running.'}\n${steamNote(snap)}`);
    }, { readOnlyHint: true });
  tool('set_steam_alert', 'Choose where the steam finder watches: a banner appears on the screen when a steam or special train is within the distance of the place, or will pass it within the hour. place is a station or town name (e.g. "Skipton", "Settle"); miles is how near counts (default 10); alerts false turns the banner off.',
    { place: z.string().optional(), miles: z.number().optional(), alerts: z.boolean().optional() },
    async ({ place, miles, alerts }) => {
      const patch = {};
      if (place) { const p = placeOf(place); if (!p) return fail(`I don't know a station called "${place}". Try the nearest railway station.`); patch.site = { name: p.name, lat: p.lat, lon: p.lon }; }
      if (miles != null) patch.miles = miles; if (alerts != null) patch.alerts = alerts;
      const r = store.update({ steam: patch }, 'steam alert'); const st = store.get().config.steam;
      return done(r, `Watching for steam trains within ${st.miles} miles of ${st.site.name}; alerts ${st.alerts ? 'on' : 'off'}.`);
    });
  tool('tag_steam_train', 'Mark a charter train by its headcode (e.g. 1Z52) as steam, with the locomotive\'s name ("60103 Flying Scotsman"), or as not steam (a diesel charter, which then raises no alert). Use when the owner knows what is hauling a train, e.g. from the tour operator. remove true clears the tag.',
    { headcode: z.string(), steam: z.boolean().optional(), locomotive: z.string().optional(), remove: z.boolean().optional() },
    async ({ headcode, steam, locomotive, remove }) => {
      const tags = { ...store.get().config.steam.tags }, h = headcode.toUpperCase().trim();
      if (remove) delete tags[h]; else tags[h] = { steam: steam !== false, locomotive: locomotive || '' };
      return done(store.update({ steam: { tags } }, 'steam tag'), remove ? `${h} is no longer tagged.` : `${h} is tagged as ${steam === false ? 'not steam' : `steam${locomotive ? ` (${locomotive})` : ''}`}.`);
    });
  tool('follow_steam_train', 'Follow a steam or special train on the close-up map, with its whole route highlighted in gold, the places it passes and a countdown to the next. train is its headcode or id from steam_trains; leave it out to follow the one nearest the chosen place that is on the move.',
    { train: z.string().optional(), zoom_miles: z.number().optional() },
    async ({ train, zoom_miles }) => {
      const snap = steamSnapshot(store.get().config), q = train?.toUpperCase().trim();
      const c = q ? snap.charters.find((x) => x.id.toUpperCase() === q) || snap.charters.filter((x) => x.headcode === q).sort((a, b) => (a.state === 'waiting') - (b.state === 'waiting'))[0] : snap.charters.find((x) => x.state !== 'waiting' && x.state !== 'unseen' && x.hasRoute) || snap.charters.find((x) => x.hasRoute);
      if (!c) return fail(q ? `No charter called ${q} is running. Use steam_trains to see what is.` : 'No steam or special trains are running at the moment.');
      if (!c.hasRoute) return fail(`${c.headcode} is not in today's schedule (a very late plan), so its route is not known. The steam view shows where it is and the way it has come.`);
      const r = store.update({ follow: { charter: c.id }, view: 'follow', ...(zoom_miles ? { followMiles: zoom_miles } : {}) }, `follow ${c.headcode}`);
      return done(r, `The screen is now following ${c.headcode} ${c.name || ''}, ${c.from} to ${c.to}${c.state === 'unseen' ? ' (not yet reported by the live feed, so it may not be running)' : ''}.${steamNote(snap)} Say "stop following" to go back.`);
    });
  tool('stop_following', 'Stop following a train and go back to taking turns between the grid and the trains.', {}, async () => done(store.update({ follow: null, ...(store.get().config.view === 'follow' ? { view: 'auto' } : {}) }, 'stop following'), 'No longer following a train.'));

  tool('set_panels', `Show or hide parts of the grid view. Panels: ${PANELS.join(', ')}. Only the ones you name change.`,
    { panels: z.record(z.string(), z.boolean()) },
    async ({ panels }) => done(store.update({ panels }, 'panels'), 'The grid view panels are updated.'));

  tool('set_appearance', `Change how the display looks: theme (${THEMES.join(', ')}), accent colour (#rrggbb, or "" for the theme's own), text_size (normal or large), the line of text along the bottom (message; "" removes it), what the train maps are drawn over (map_layer: plain is the display's own dark map; street, terrain and satellite fetch map pictures from the internet), and which way up the screen is (orientation: landscape or portrait; the -flipped versions are the same shape the other way up, for when the picture is upside down).`,
    { map_layer: z.enum(MAP_LAYERS).optional(), orientation: z.enum(ORIENTATIONS).optional(), theme: z.enum(THEMES).optional(), accent: z.string().optional(), text_size: z.enum(['normal', 'large']).optional(), message: z.string().optional() },
    async ({ map_layer, orientation, theme, accent, text_size, message }) => done(store.update({ ...(map_layer ? { mapLayer: map_layer } : {}), ...(orientation ? { orientation } : {}), ...(theme ? { theme } : {}), ...(accent !== undefined ? { accent: accent || null } : {}), ...(text_size ? { textSize: text_size } : {}), ...(message !== undefined ? { message } : {}) }, 'appearance'), 'The appearance is updated.'));

  tool('set_location', 'Set where the display lives: the first half of the postcode (for the local carbon-intensity figure) and/or the place for the weather line (name with latitude and longitude).',
    { postcode: z.string().optional(), place_name: z.string().optional(), lat: z.number().optional(), lon: z.number().optional() },
    async ({ postcode, place_name, lat, lon }) => done(store.update({ ...(postcode ? { postcode } : {}), ...(place_name ? { place: { name: place_name, lat, lon } } : {}) }, 'location'), 'The location is updated.'));

  tool('undo', 'Reverse the most recent settings change (up to 20 steps back, one per call).', {}, async () => { const r = store.undo(); if (r.error) return fail(r.error); return text(/^deleted view/.test(r.undone || '') ? 'The settings are back to how they were before that view was deleted, but a deleted view itself cannot be brought back.' : `Undone: ${r.undone || 'the last change'}.`); });
  tool('reset_to_defaults', 'Put every setting back to how the display arrived. Custom views are kept. Can be undone.', {}, async () => done(store.reset(), 'All settings are back to their defaults.'), { destructiveHint: true });

  tool('preview', 'Look at the display: a photograph of the screen as it is now (when the display can take one), with what it is showing and the live figures behind it.', {}, async () => {
    const s = store.get(), c = s.config;
    const showing = device.status(s.version);
    const view = showing.view || resolveView(c);
    const lines = [`Screen: ${showing.summary}`, `View due now: ${resolveView(c)} (UK time ${londonNow().hhmm}).`];
    try {
      if (view === 'steam') {
        const snap = steamSnapshot(c);
        lines.push(`Steam finder${snap.sample ? ' (SAMPLE charters)' : ''}: ${snap.charters.length} charters; ${snap.alert ? 'alert: ' + snap.alert.text : 'no alert'}.`);
      } else if (view === 'follow') {
        const snap = await followSnapshot(c), t = snap.train, p = t && trainAt(t.calls, Date.now());
        lines.push(t ? `Following the ${t.title}${snap.sample ? ' (SAMPLE train)' : ''}: ${p.state === 'waiting' ? `leaves ${t.calls[0].name} in ${Math.round(p.etaMs / 60e3)} min` : p.state === 'arrived' ? 'arrived' : `${p.state}, next stop ${t.calls[p.next].name} in ${Math.round(p.etaMs / 60e3)} min, about ${p.speedMph} mph`}, ${t.lateMin ? t.lateMin + ' min late' : 'on time'}.` : 'Following, but no train on that journey is on the departure board just now.');
      } else if (view === 'trains') {
        const b = await departures({ station: c.station, destination: c.destination, rows: c.trainRows });
        lines.push(`${b.station.name} departures${b.sample ? ' (SAMPLE trains: no rail key installed)' : ''}:`, ...b.services.map((x) => `  ${x.due} ${x.destination} plat ${x.platform || '-'} ${x.expected}`));
      } else {
        const [g, f] = await Promise.all([gridSnapshot(c), frequency()]);
        lines.push(`Grid: ${(g.totalMw / 1000).toFixed(1)} GW; ${g.mix.filter((m) => m.mw).map((m) => `${m.label} ${m.pct.toFixed(0)}%`).join(', ')}; ${f.latest ? f.latest.hz.toFixed(3) + ' Hz' : 'no frequency'}; ${g.carbon.national ? (g.carbon.national.actual ?? g.carbon.national.forecast ?? `about ${g.carbon.national.estimate} (estimated: NESO's figure is unavailable)`) + ' gCO2/kWh' : ''}`);
      }
    } catch (e) { lines.push(`(Live figures unavailable: ${e.message})`); }
    const shot = await screenshot();
    return { content: [...(shot ? [{ type: 'image', data: shot.toString('base64'), mimeType: 'image/jpeg' }] : []), { type: 'text', text: lines.join('\n') + (shot ? '' : '\n(No photograph: this machine cannot capture its screen.)') }] };
  }, { readOnlyHint: true });

  // Custom views ---------------------------------------------------------------------------------------------------
  tool('view_guide', 'How to write a custom view for this display: screen size, style, the data it can read. Read this before save_view.', {}, async () => text(VIEW_GUIDE), { readOnlyHint: true });
  tool('list_views', 'The built-in views and the custom views that have been added.', {}, async () => text({ builtIn: VIEWS, custom: store.customInfo(), stationsKnownByName: STATIONS.length }), { readOnlyHint: true });
  tool('read_view', 'The HTML of a custom view, to change it.', { name: z.string() }, async ({ name }) => { const h = store.readCustom(name); return h == null ? fail(`There is no custom view called "${name}".`) : text(h); }, { readOnlyHint: true });
  tool('save_view', 'Add a custom view, or replace one of the same name (the version it replaces is kept for restore_view). html is one complete self-contained HTML document: see view_guide. It does not appear until chosen with set_view or a schedule.',
    { name: z.string(), html: z.string() },
    async ({ name, html }) => { const r = store.saveCustom(name, html); return r.error ? fail(r.error) : text(`Saved the view "${name}". Use set_view to show it, then preview to check it.`); });
  tool('restore_view', 'Swap a custom view back to the version before its last save.', { name: z.string() }, async ({ name }) => { const r = store.restoreCustom(name); return r.error ? fail(r.error) : text(`"${name}" is back to its earlier version.`); });
  tool('delete_view', 'Remove a custom view for good. It is taken out of the schedule and rotation too.', { name: z.string() }, async ({ name }) => { const r = store.deleteCustom(name); return r.error ? fail(r.error) : text(`Deleted the view "${name}".`); }, { destructiveHint: true });
  return server;
}

// One stateless exchange: a fresh server per request, as JSON (no event stream to hold open on a small machine).
export async function handleMcp(req, res, body, deps) {
  const server = createMcp(deps);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
