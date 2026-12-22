// The MCP tools the display's owner uses from Claude. Three kinds: settings (always safe, always undoable), custom
// views (new screens written as one HTML page each, kept apart from the built-in ones) and looking at the screen.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { brightnessAt, VIEW_MAY_READ, VIEWS, PANELS, THEMES, DAYS, ORIENTATIONS, MAP_LAYERS, londonNow, resolveView } from '../public/shared.js';
import { findStation, STATIONS } from './stations.js';
import { gridSnapshot, frequency } from './sources.js';
import { departures, arrivals } from './trains.js';
import { followSnapshot } from './follow.js';
import { steamSnapshot } from './charters.js';
import { europeSnapshot, codeOf, PLACES } from './europe.js';
import { powerSnapshot } from './power.js';
import { placeOf } from './national.js';
import { trainAt } from '../public/shared.js';

const INSTRUCTIONS = `This is a small desk display (7-inch touch screen on a Raspberry Pi, 1280×720 landscape or 720×1280 portrait) that shows Britain's live power grid and a railway departure board.
Its owner changes it by asking you. Use the set_* tools for settings; every change shows on the screen within about ten seconds and can be reversed with undo.
After a change, call preview to check what the screen shows and tell the owner in plain words what changed.
For something the built-in views cannot do, write a custom view: read view_guide first, check the data with read_data, save it with save_view, show it with set_view, and look at it with preview, which also reports the view's own errors. Custom views cannot damage the built-in ones; if one looks wrong, fix it, restore_view (each view keeps its last ten saves, and a deleted view can be brought back) or delete_view.
The owner is 80 and is not a programmer: no jargon, no code in replies unless asked, and never ask them to open a terminal, edit a file or use GitHub. If a tool says the display cannot be reached, call display_status (if you have it) and pass on what it says to check.
Times in schedules are UK local time, 24-hour.
Almost everything the owner asks for is a setting or a custom view. Only changing the display's own program (a new background feed, a fix to a built-in view, an update) needs a login to the display itself: see allow_computer. Do not reach for that when a custom view would do.`;

export const VIEW_GUIDE = `# Writing a custom view

A custom view is ONE self-contained HTML document (inline CSS and JavaScript, no build step, at most 400 KB) saved with save_view. The display shows it full-screen below the top bar, in a sandboxed frame.

## The screen
- 1280×720 touch screen, which its owner may turn to portrait (720×1280): lay out with flexible CSS (flex, grid, vw/vh, @media (orientation: portrait)) so it works both ways. It is viewed from about a metre away by someone aged 80: large type (body text 28px or more, key figures 80px+), strong contrast, nothing fiddly. The frame gets about 1280×650 in landscape, 720×1210 in portrait.
- Never colour alone: a state shown by colour (late, off, high) also gets a word or a different shape, as the built-in views do.
- Use the whole frame, no scrolling. Set html,body { margin:0; height:100%; overflow:hidden }.
- Follow the theme: the frame is loaded with ?theme=dark|light|amber&accent=%23rrggbb in its address. Dark background #0b1220, text #e8eef7; light background #f4f1ea, text #1b2430; amber is #ffb000 on #0a0a0a.
- It runs for weeks without a reload: refresh data on a timer (setInterval), never rely on a page reload, and survive a failed fetch by keeping the last good data on screen.

## Data
The display serves these (fetch them with a relative address like "/api/grid"). Before writing code against one, call read_data to see what it returns right now. Any figure can be null when its source is down (NESO's carbon service often is): write x ?? "–", never assume a number, and check an array has rows before using row 0.
- /api/grid → { dataAt, totalMw, exportsMw, embeddedWindMw, mix:[{key,label,mw,pct}] (wind, solar, gas, nuclear, biomass, hydro, storage, imports, other), interconnectors:[{country,mw,links:[{name,mw}]}] (positive = importing, 0 = idle, null = no reading), carbon:{national:{forecast,actual,index,estimate (only when NESO's service is down: worked out from the mix; say it is an estimate)},region:{name,forecast,index}|null} (forecast, actual and index are null while the estimate is in use; region is null when NESO is down), history:[{t, wind, solar, gas, ...}] (24 h, half-hourly, MW), weather:{place,tempC,windMph,windDeg,cloudPct,rainMm,code}, stale:[] (names of the parts that are out of date, e.g. "carbon") }. Refresh every 60 s or slower.
- /api/freq → { latest:{t,hz}, points:[{t,hz}] } (20 minutes at 15-second steps). Refresh every 15 s or slower.
- /api/trains?station=SKI&to=LDS&rows=8 (departures, or with &board=arrivals the trains due in: those have origin, and calls are the stops before this one) → { station:{crs,name}, services:[{due,expected,status (ontime|late|cancelled|unknown),destination,platform,operator,coaches,reason,calls:[{name,time}]}], messages:[], sample, source } (sample:true means made-up trains because no rail login is installed: say so on screen; source:"timetable" means real trains from the timetable with live lateness, where coaches is null and reason is empty). Refresh every 30 s or slower.
- /api/rail → the national picture: { sample, centre:{name,lat,lon}, trains:[[lat,lon,code,lat2,lon2,id]] (code 0 on time, 1 5+ min late, 2 15+ min late, 3 freight, 4 cancelled, 5 steam or special; id can be null; lat2,lon2 is where it will be 40 seconds after the positions were worked out, age ms ago, so a view can move the dot between the two), stats:{moving,movingAnHourAgo,passenger,onTime,onTimePct,late15,avgLate15,cancelledToday,cancelledPct}, series:[{t,passenger,freight}] (today, every 10 min), disruption:{level,where,count,maxLate,text}|null, age (ms since the positions were worked out) } (movingAnHourAgo and cancelledPct are null until there is enough history). /api/rail/train?id=<id> → one train: { headcode, operator, from, to, departs, place, lat, lon, lateMin, kind, next:{name,at}, canFollow } (404 once it has finished). /api/rail/tracks?lat=53.96&lon=-2.02&km=20 → { lines:[[lat,lon,lat2,lon2]] }, the railway near a point.. /api/rail/stations → { stations:[[lat,lon]], labels:[{name,lat,lon}] } for drawing a map. Refresh /api/rail every 20 s or slower.
- /api/follow → the train being followed (after follow_train): { configured (false, with nothing else, when no train is being followed), sample, now, train:{title,operator,lateMin,calls:[{name,lat,lon,t}]} } with t in epoch ms; train is null when none on that journey is showing.
- /api/power → the power map's data: { plants:[{i,name,lat,lon,fuel (gas|nuclear|biomass|hydro|storage|wind|battery),cap,mw,cut,reported}] (cut = MW a unit has been told to turn down), curtailedMw, cables:[{name,country,mw,at:[lat,lon,lat2,lon2]}], regions:[{id,name,operator,intensity,index}] (intensity and index are missing when NESO is down), skies:[[lat,lon,windMph,windDeg,cloudPct]] }. /api/power/regions → [{id, rings:[[lat,lon,lat,lon,…]]}], the outlines of the 14 electricity regions, for drawing a map of Britain. /api/power/plant?i=<i> → { name, fuel, cap, units, history:[{t,mw}] (24 h), stale }. Refresh /api/power every 60 s or slower.
- /api/europe → { now, countries:[{code,name,lat,lon,live,at,genMw,demandMw,netMw (positive = importing),mix:[{key,label,mw,pct}],mixAt}], flows:[{from,to,mw,at,live}] (from and to are country codes; power is going from → to), loading:{done,of}|null (it takes about 15 minutes after a restart to hear of every country), stale:[] }. at is epoch ms: figures marked live are under 45 minutes old, the rest up to six hours, so show the time. Any figure can be null. /api/europe/grid?country=fr → one country in the same form as /api/grid, plus name, demandMw, genMw, netMw (scheduled trade when scheduled is true, otherwise metered) and zone; its carbon is per kWh generated, times are epoch ms, history is up to 24 h of {t, <fuel>: MW}. /api/europe/freq?country=fr → { zone, normal (Hz either side of 50), latest:{t,hz}, points }, zone null where none is published. /api/world → the whole world's outlines, coarser, in the same form with a name. /api/europe/outlines → [{id (country code), rings:[[lat,lon,lat,lon,…]]}]. Refresh every 60 s or slower.
- /api/steam → steam and special trains: { sample, now, site:{name,lat,lon}, miles, charters:[{id,headcode,name,operator,locomotive,title,state (waiting|unseen|moving|…),lat,lon,lateMin,from,to,starts (epoch ms),nextPlace,milesAway,hasRoute,route:[[lat,lon]]}] (name, operator and locomotive are often null), alert:{text}|null }. Refresh every 60 s or slower.
- /api/station?name=Leeds → { station:{name,lat,lon,crs}, board:{ as /api/trains }, steam:[] } for any station by name or code.
- /api/config → { version, config:{ theme, accent, textSize, orientation, view, station:{crs,name}, destination, place:{name,lat,lon}, postcode, steam:{site,miles}, follow, message, … }, customViews:[] }. The settings are under .config, not at the top. Use place for "where the display lives" instead of writing a town into the view.
A view can only reach the outside world over https (never http, and never anything on the home network), and can read from the display only the /api routes listed here: the display's own controls (wifi, keys, allowing a computer in) are closed to views. A view may also fetch other free, key-less public APIs that allow cross-origin requests (Open-Meteo for weather and tides, the Carbon Intensity API, the Environment Agency flood and river-level API, and live power cuts from the two network operators that need no key: https://northernpowergrid.opendatasoft.com/api/explore/v2.1/catalog/datasets/live-power-cuts-data/records?limit=100 (Yorkshire and the North East: fields include area, postcode (a list), lat, lng, totalconfirmedpowercut, reason, natureofoutage, estimatedtimetillresolution, loggedtime) and https://ukpowernetworks.opendatasoft.com/api/explore/v2.1/catalog/datasets/ukpn-live-faults/records?limit=100 (London, East and South East: fields include incidentreference, powercuttype, nocustomeraffected, postcodesaffected (one string), incidentcategorycustomerfriendlydescription, estimatedrestorationdate (often null), operatingzone, geopoint:{lat,lon}). Both answer { total_count, results:[…] } with at most 100 rows a request and often more cuts than that: ask only for those near the display by adding &where=within_distance(geopoint, geom'POINT(<lon> <lat>)', 40km) (longitude first), or page with &offset=100. The other four operators need a key, so a power cuts view covers only those regions and must say so on screen). No API keys or personal details in a view. No external scripts or fonts: everything inline. The one exception for images: photographs from Wikipedia (https://en.wikipedia.org/api/rest_v1/page/summary/<Article_title> → { extract, thumbnail:{source} }, no key) may be shown with an <img>, credited on screen to Wikipedia / Wikimedia Commons; if no article clearly matches, show no photograph rather than a wrong one, and the view must still work when the image fails to load. The display does not know which actual unit or locomotive is working a train (only headcode, operator and journey), so a picture of a train is of the kind normally used and must say so; a steam special tagged with its locomotive is the exception.

## Not available
No cookies or localStorage (the frame is sandboxed), no pop-ups, no sound unless the owner asks.

## Working method
read_data for each route the view will use → save_view → set_view → preview → adjust. preview gives a photograph of the screen where the display can take one, and always lists what the view itself has reported since it was saved: script errors with their line, addresses it could not fetch or was refused, images that did not load. "No errors reported" plus a photograph that looks right is the test; a blank screen with no errors usually means the script is waiting on data that never came.
Every save keeps the one before (the last ten), so a change that makes things worse is one restore_view away: say so to the owner rather than rewriting from memory.
Keep the name short and lower-case ("tides", "river-levels"). To add the view alongside the others rather than in place of them, use set_view with view "auto" and rotate_views listing every view that should take a turn.`;

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });

// A photograph of the screen, taken on the Pi itself (grim, under Wayland). Null anywhere that can't do it.
// PNG, because the grim in Raspberry Pi OS (Trixie) is built without JPEG. A picture too big to hand to Claude (it takes
// about 1 MB, and text encoding adds a third) is taken again at a smaller scale: a satellite map does not squeeze well.
const PHOTO_MAX = 700_000;
const screenshot = async () => { for (const scale of ['1', '0.7', '0.45']) { const out = await grim(scale); if (!out || out.length <= PHOTO_MAX) return out; } return null; };
const grim = (scale) => new Promise((resolve) => {
  if (process.platform !== 'linux') return resolve(null);
  const env = { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || 'wayland-0' };
  execFile('grim', ['-s', scale, '-'], { env, encoding: 'buffer', maxBuffer: 8e6, timeout: 8000 }, (err, out) => resolve(err || !out?.length ? null : out));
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
    tool('computer_access', 'Whether the display is waiting for the owner to answer allow_computer, what they last answered, which computers are allowed to log in, and how to log in. Removing a computer is done on the display itself (tap ⚙).', {}, async () => {
      const s = access.status();
      return text({ ...s, login: `ssh ${s.login.user}@${s.login.address}`, onceIn: 'FIRST read /opt/gridboard/CLAUDE.md on the display: it says how the program is laid out and the rules for changing it. In short: the program is plain files in /opt/gridboard, edited in place over SSH (no build step, no repository; do not introduce either, and do not ask the owner to use git or GitHub). Settings and custom views are in /var/lib/gridboard. After a change: sudo systemctl restart gridboard, then check with preview. THE WAY BACK: the display keeps its last saved program. If a change goes wrong run: sudo gridboard-restore (the changed files are kept in a dated /opt/gridboard-changed-… folder, so the work is not lost); the display also does this by itself if the program will not start, and the owner can tap ⚙ on the screen, then Restore. Once the owner is happy with a change, run: sudo gridboard-restore --save, so that it becomes the saved program. A key for a new feed goes in /etc/gridboard/extra.env; never change /etc/gridboard/env or read the files of secrets.' });
    }, { readOnlyHint: true });
  }

  tool('set_view', 'Choose what the screen shows when no schedule rule applies: "grid" (Britain), "power" (the map of power stations in Britain), "world" (a turning globe from which a region is chosen), "europe" (imports and exports between European countries), "country" (one European country: demand, generation, mix and borders on a map; say which with country), "countrygrid" (the Grid screen of that country screen: demand, carbon intensity, mix, mains frequency, 24 hours), "trains", "steam", a custom view by name, or "auto" to take turns. On the screen itself the menu has two groups: Power (a trail, Globe › Europe › the country last looked at, with Grid and Generators, which is "power", for Britain, or Grid and Map for any other) and Trains (Departures, which is "trains"; Steam; Following); custom views come after them. Naming one view shows only that view, all the time; to add a view to the ones already taking turns, use "auto" with rotate_views. With "auto", rotate_seconds sets how long each stays up and rotate_views which views take turns.',
    { view: z.string(), country: z.string().optional(), rotate_seconds: z.number().optional(), rotate_views: z.array(z.string()).optional() },
    async ({ view, country, rotate_seconds, rotate_views }) => {
      const code = country == null ? null : codeOf(country) || (PLACES.has(country.toLowerCase()) ? country.toLowerCase() : null);
      if (country != null && !code) return fail(`There are no figures for "${country}". Countries: ${[...PLACES.values()].map((p) => p.name).join(', ')}.`);
      if (code === 'gb' && ['country', 'countrygrid'].includes(view)) view = 'grid';
      if (code && code !== 'gb' && view === 'grid') view = 'countrygrid';
      return done(store.update({ view, ...(code && code !== 'gb' ? { country: code } : {}), ...(rotate_seconds ? { rotateSeconds: rotate_seconds } : {}), ...(rotate_views ? { rotateViews: rotate_views } : {}) }, `view → ${view}`), `The default view is now "${view}"${['country', 'countrygrid'].includes(view) ? ` (${PLACES.get(store.get().config.country)?.name})` : ''}.`);
    });

  tool('set_schedule', `Replace the timetable of views. Each rule shows one view between two UK times (24-hour HH:MM; a window may cross midnight), optionally only on some days (${DAYS.join(', ')}). The first rule that matches wins; outside every rule the default view shows. Pass an empty list to clear the schedule. Example: trains 06:30–09:30 on weekdays, grid 18:00–23:00 every day.`,
    { rules: z.array(z.object({ from: z.string(), to: z.string(), view: z.string(), days: z.array(z.enum(DAYS)).optional() })) },
    async ({ rules }) => done(store.update({ schedule: rules }, 'schedule'), rules.length ? `The schedule now has ${rules.length} rule${rules.length > 1 ? 's' : ''}.` : 'The schedule is cleared.'));

  tool('set_station', 'Choose the railway station whose departures are shown, by name or three-letter code, and optionally show only trains calling at one destination ("to"). Pass to: "" to show all trains again. rows is how many trains to list (3–10). map chooses what the train map shows: "region" (about 50 miles around the station) or "britain". board chooses "departures" or "arrivals" (arrivals list every train due in; "to" does not apply to them).',
    { station: z.string().optional(), to: z.string().optional(), rows: z.number().int().optional(), map: z.enum(['region', 'britain']).optional(), board: z.enum(['departures', 'arrivals']).optional() },
    async ({ station, to, rows, map, board }) => {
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
      if (board) patch.board = board; else if (to) patch.board = 'departures'; // trains to somewhere are departures
      if (!Object.keys(patch).length) return fail('Say which station, destination or number of rows to set.');
      const r = store.update(patch, 'station');
      const c = store.get().config;
      return done(r, c.board === 'arrivals' ? `Arrivals at ${c.station.name}. ${notes.join(' ')}` : `Departures are from ${c.station.name}${c.destination ? `, trains calling at ${c.destination.name} only` : ''}. ${notes.join(' ')}`);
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
      const r = store.follow(ends, `follow ${ends.from.name} to ${ends.to.name}`, zoom_miles ? { followMiles: zoom_miles } : {});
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
      const r = store.follow({ charter: c.id }, `follow ${c.headcode}`, zoom_miles ? { followMiles: zoom_miles } : {});
      return done(r, `The screen is now following ${c.headcode} ${c.name || ''}, ${c.from} to ${c.to}${c.state === 'unseen' ? ' (not yet reported by the live feed, so it may not be running)' : ''}.${steamNote(snap)} Say "stop following" to go back.`);
    });
  tool('stop_following', 'Stop following a train and go back to what the screen was showing before.', {}, async () => done(store.unfollow(), 'No longer following a train.'));

  tool('set_panels', `Show or hide parts of the grid view. Panels: ${PANELS.join(', ')}. Only the ones you name change.`,
    { panels: z.record(z.string(), z.boolean()) },
    async ({ panels }) => done(store.update({ panels }, 'panels'), 'The grid view panels are updated.'));

  tool('set_appearance', `Change how the display looks: theme (${THEMES.join(', ')}), accent colour (#rrggbb, or "" for the theme's own), text_size (normal or large), the line of text along the bottom (message; "" removes it), what the train maps are drawn over (map_layer: plain is the display's own dark map; street, terrain and satellite fetch map pictures from the internet), and which way up the screen is (orientation: landscape or portrait; the -flipped versions are the same shape the other way up, for when the picture is upside down).`,
    { map_layer: z.enum(MAP_LAYERS).optional(), orientation: z.enum(ORIENTATIONS).optional(), theme: z.enum(THEMES).optional(), accent: z.string().optional(), text_size: z.enum(['normal', 'large']).optional(), message: z.string().optional() },
    async ({ map_layer, orientation, theme, accent, text_size, message }) => done(store.update({ ...(map_layer ? { mapLayer: map_layer } : {}), ...(orientation ? { orientation } : {}), ...(theme ? { theme } : {}), ...(accent !== undefined ? { accent: accent || null } : {}), ...(text_size ? { textSize: text_size } : {}), ...(message !== undefined ? { message } : {}) }, 'appearance'), 'The appearance is updated.'));

  tool('set_location', 'Set where the display lives: the first half of the postcode (for the local carbon-intensity figure) and/or the place for the weather line (name with latitude and longitude).',
    { postcode: z.string().optional(), place_name: z.string().optional(), lat: z.number().optional(), lon: z.number().optional() },
    async ({ postcode, place_name, lat, lon }) => done(store.update({ ...(postcode ? { postcode } : {}), ...(place_name ? { place: { name: place_name, lat, lon } } : {}) }, 'location'), 'The location is updated.'));

  tool('set_night', 'Night dimming: between two UK times (24-hour HH:MM; the hours may cross midnight) the screen is dimmed to a percentage of full brightness, 0 meaning the screen is off. A touch on the display brings it back to full for two minutes. on: false keeps it at full brightness all night. Only the values given are changed.',
    { on: z.boolean().optional(), from: z.string().optional(), to: z.string().optional(), brightness: z.number().min(0).max(100).optional() },
    async (v) => { const r = store.update({ night: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) }, 'night dimming'); if (r.error) return fail(r.error); const n = store.get().config.night; return done(r, n.on ? `From ${n.from} to ${n.to} the screen is ${n.brightness === 0 ? 'off' : `dimmed to ${n.brightness}%`}.` : 'Night dimming is off: the screen stays at full brightness.'); });
  tool('undo', 'Reverse the most recent settings change (up to 20 steps back, one per call).', {}, async () => { const r = store.undo(); if (r.error) return fail(r.error); return text(/^deleted view/.test(r.undone || '') ? 'The settings are back to how they were before that view was deleted. The view itself comes back with restore_view.' : `Undone: ${r.undone || 'the last change'}.`); });
  tool('reset_to_defaults', 'Put every setting back to how the display arrived. Custom views are kept. Can be undone.', {}, async () => done(store.reset(), 'All settings are back to their defaults.'), { destructiveHint: true });

  tool('preview', 'Look at the display: a photograph of the screen as it is now (when the display can take one), with what it is showing and the live figures behind it.', {}, async () => {
    const s = store.get(), c = s.config;
    const showing = device.status(s.version);
    const due = resolveView(c);
    const view = !VIEWS.includes(due) ? due : showing.view || due; // a custom view due now is the one being worked on, even if the screen has not caught up
    const lines = [`Screen: ${showing.summary}`, `View due now: ${due} (UK time ${londonNow().hhmm}).`];
    if (showing.on && showing.view !== due && c.view !== 'auto') lines.push(`The screen has not switched to "${due}" yet: it checks every ten seconds (or the owner has tapped another tab, which lasts two minutes). Preview again shortly.`);
    if (brightnessAt(c) < 100) lines.push(`Night dimming is in force (${c.night.from}–${c.night.to}): the screen is ${c.night.brightness === 0 ? 'off' : `at ${c.night.brightness}%`} unless someone has just touched it. A photograph is not darkened.`);
    try {
      if (view === 'steam') {
        const snap = steamSnapshot(c);
        lines.push(`Steam finder${snap.sample ? ' (SAMPLE charters)' : ''}: ${snap.charters.length} charters; ${snap.alert ? 'alert: ' + snap.alert.text : 'no alert'}.`);
      } else if (view === 'country' || view === 'countrygrid') {
        const code = showing.country && showing.view === view ? showing.country : c.country, x = (await europeSnapshot(c)).countries.find((y) => y.code === code);
        lines.push(x ? `${x.name}: demand ${x.demandMw ?? '?'} MW, generation ${x.genMw ?? '?'} MW, net ${x.netMw == null ? '?' : `${Math.abs(x.netMw)} MW ${x.netMw > 0 ? 'in' : 'out'}`}; mix ${x.mix.map((m) => `${m.label} ${Math.round(m.pct)}%`).join(', ') || 'not known'}.` : `No figures for ${code} yet.`);
      } else if (view === 'europe' || view === 'world') {
        const e = await europeSnapshot(c), gw1 = (mw) => (Math.abs(mw) / 1000).toFixed(1);
        lines.push(`Europe${e.loading ? ` (still loading: ${e.loading.done} of ${e.loading.of})` : ''}: ${e.countries.filter((x) => x.netMw != null).sort((x, y) => x.netMw - y.netMw).map((x) => `${x.name} ${gw1(x.netMw)} GW ${x.netMw > 0 ? 'in' : 'out'}${x.live ? '' : ` (as at ${new Date(x.at).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' })})`}`).join(', ')}.`);
      } else if (view === 'follow') {
        const snap = await followSnapshot(c), t = snap.train, p = t && trainAt(t.calls, Date.now());
        lines.push(t ? `Following the ${t.title}${snap.sample ? ' (SAMPLE train)' : ''}: ${p.state === 'waiting' ? `leaves ${t.calls[0].name} in ${Math.round(p.etaMs / 60e3)} min` : p.state === 'arrived' ? 'arrived' : `${p.state}, next stop ${t.calls[p.next].name} in ${Math.round(p.etaMs / 60e3)} min, about ${p.speedMph} mph`}, ${t.lateMin ? t.lateMin + ' min late' : 'on time'}.` : 'Following, but no train on that journey is on the departure board just now.');
      } else if (view === 'trains') {
        const due = c.board === 'arrivals', b = due ? arrivals({ station: c.station, rows: c.trainRows }) : await departures({ station: c.station, destination: c.destination, rows: c.trainRows });
        lines.push(due ? `${b.station.name} arrivals${b.sample ? ' (SAMPLE trains)' : ' (timetable with live lateness)'}:` : `${b.station.name} departures${b.sample ? ' (SAMPLE trains: no rail key installed)' : b.source === 'timetable' ? ' (from the timetable with live lateness: no National Rail key is installed, so no platform changes, delay reasons or coach counts)' : ''}:`, ...b.services.map((x) => `  ${x.due} ${due ? `from ${x.origin}` : x.destination} plat ${x.platform || '-'} ${x.expected}`));
      } else if (!VIEWS.includes(view)) {
        let n = device.notes?.(view) || { loadedAt: 0, notes: [] };
        // A view that has only just loaded has not had time to report its errors: give it a few seconds.
        if (n.loadedAt && Date.now() - n.loadedAt < 5000) { await new Promise((r) => setTimeout(r, 5000 - (Date.now() - n.loadedAt))); n = device.notes(view); }
        lines.push(`Custom view "${view}": ${n.loadedAt ? `loaded on the screen ${Math.max(0, Math.round((Date.now() - n.loadedAt) / 1000))} seconds ago` : 'the screen has not reported loading it since it was saved (wait ten seconds and preview again; if it still has not, the HTML may be broken)'}.`);
        lines.push(n.notes.length ? `The view reported ${n.notes.length} problem${n.notes.length > 1 ? 's' : ''}:` : 'No errors reported by the view.', ...n.notes.map((x) => `  ${x.times > 1 ? x.times + '× ' : ''}${x.text}`));
      } else {
        const [g, f] = await Promise.all([gridSnapshot(c), frequency()]);
        lines.push(`Grid: ${(g.totalMw / 1000).toFixed(1)} GW; ${g.mix.filter((m) => m.mw).map((m) => `${m.label} ${m.pct.toFixed(0)}%`).join(', ')}; ${f.latest ? f.latest.hz.toFixed(3) + ' Hz' : 'no frequency'}; ${g.carbon.national ? (g.carbon.national.actual ?? g.carbon.national.forecast ?? `about ${g.carbon.national.estimate} (estimated: NESO's figure is unavailable)`) + ' gCO2/kWh' : ''}`);
      }
    } catch (e) { lines.push(`(Live figures unavailable: ${e.message})`); }
    const shot = await screenshot();
    return { content: [...(shot ? [{ type: 'image', data: shot.toString('base64'), mimeType: 'image/png' }] : []), { type: 'text', text: lines.join('\n') + (shot ? '' : '\n(No photograph: this machine cannot capture its screen.)') }] };
  }, { readOnlyHint: true });

  // Custom views ---------------------------------------------------------------------------------------------------
  tool('view_guide', 'How to write a custom view for this display: screen size, style, the data it can read. Read this before save_view.', {}, async () => text(VIEW_GUIDE), { readOnlyHint: true });
  tool('list_views', 'The built-in views, the custom views that have been added (with how many earlier versions each has kept), and deleted views that restore_view can bring back.', {}, async () => text({ builtIn: VIEWS, custom: store.customInfo(), deleted: store.deletedViews(), takingTurns: store.get().config.view === 'auto' ? store.get().config.rotateViews : null, stationsKnownByName: STATIONS.length }), { readOnlyHint: true });
  tool('read_view', 'The HTML of a custom view, to change it.', { name: z.string() }, async ({ name }) => { const h = store.readCustom(name); return h == null ? fail(`There is no custom view called "${name}".`) : text(h); }, { readOnlyHint: true });
  tool('read_data', 'What one of the display\'s data routes returns right now, exactly as a custom view would receive it (long lists are cut to their first rows). Use it before writing a view, and when a view shows blanks. path is one of the routes in view_guide, e.g. "/api/grid", "/api/trains?station=LDS&rows=4", "/api/config".',
    { path: z.string() },
    async ({ path: p }) => {
      if (!p.startsWith('/')) p = '/' + p;
      if (!VIEW_MAY_READ.test(p) || p.includes('..')) return fail(`A view cannot read "${p}". The routes it can read are listed in view_guide.`);
      let r; try { r = await device.read(p); } catch (e) { return fail(`The display's program did not answer for ${p}: ${e.message}`); }
      let j; try { j = JSON.parse(r.body); } catch { return fail(`${p} answered ${r.status} with something that is not JSON.`); }
      // Enough of each list to see its shape, with the real length noted.
      const cut = (v, depth = 0) => (Array.isArray(v) ? (v.length > 4 && !(depth > 1 && v.every((x) => typeof x !== 'object')) ? [...v.slice(0, 3).map((x) => cut(x, depth + 1)), `… ${v.length - 3} more (${v.length} in all)`] : v.map((x) => cut(x, depth + 1))) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x, depth + 1)])) : v);
      const out = JSON.stringify(cut(j), null, 1);
      return { content: [{ type: 'text', text: `${p} → ${r.status}\n${out.length > 14000 ? out.slice(0, 14000) + '\n… (cut short)' : out}` }], isError: r.status >= 400 };
    }, { readOnlyHint: true });
  tool('save_view', 'Add a custom view, or replace one of the same name (the last ten saves are kept for restore_view). html is one complete self-contained HTML document: see view_guide. It does not appear until chosen with set_view or a schedule.',
    { name: z.string(), html: z.string() },
    async ({ name, html }) => {
      const r = store.saveCustom(name, html); if (r.error) return fail(r.error);
      device.clearNotes?.(name);
      const c = store.get().config, turns = [...new Set([...c.rotateViews, name])];
      const shown = c.view === name || (c.view === 'auto' && c.rotateViews.includes(name)) || c.schedule.some((x) => x.view === name);
      return text(`Saved the view "${name}".${shown ? ' The screen reloads it within about ten seconds.' : ` It is not on the screen yet. To add it alongside the others: set_view {"view":"auto","rotate_views":${JSON.stringify(turns)}}. To show only it: set_view {"view":"${name}"} (ask the owner which they want; replacing everything is rarely it).`} Then call preview: it shows the screen and any errors the view reports.${r.isNew ? '' : ' If this made it worse, restore_view puts back the save before.'}`);
    });
  tool('restore_view', 'Put a custom view back to an earlier save (back: 1 is the save before this one, 2 the one before that; ten are kept), or bring back a deleted view. What is on show now is kept first, so this can itself be reversed.', { name: z.string(), back: z.number().int().min(1).max(10).optional() },
    async ({ name, back }) => { const r = store.restoreCustom(name, back || 1); if (r.error) return fail(r.error); device.clearNotes?.(name); return text(r.undeleted ? `"${name}" is back. It is not on the screen until chosen with set_view.` : `"${name}" is back to its earlier version. Call preview to check it.`); });
  tool('delete_view', 'Remove a custom view. It is taken out of the schedule and rotation too. restore_view can bring the view back (until another of the same name is deleted).', { name: z.string() }, async ({ name }) => { const r = store.deleteCustom(name); return r.error ? fail(r.error) : text(`Deleted the view "${name}". (restore_view brings it back.)`); }, { destructiveHint: true });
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
