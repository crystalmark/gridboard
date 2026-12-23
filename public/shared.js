// Logic shared by the display (browser) and the server/tests (Node): defaults, validation and "which view now?".
export const VIEWS = ['world', 'europe', 'country', 'countrygrid', 'grid', 'power', 'trains', 'steam', 'follow'];
// The menu at the top: two groups. Power is a journey: the globe, a region, then a country's own screens.
export const MENU = [
  { label: 'Power', first: 'world', views: ['world', 'europe', 'country', 'countrygrid', 'grid', 'power'] },
  { label: 'Trains', first: 'trains', views: ['trains', 'steam', 'follow'] },
];
export const VIEW_NAMES = { world: 'Globe', europe: 'Europe', country: 'Map', countrygrid: 'Grid', grid: 'Grid', power: 'Generators', trains: 'Station', steam: 'Steam', follow: 'Following' }; // as written on the screen
export const PANELS = ['mix', 'frequency', 'carbon', 'interconnectors', 'history', 'producers', 'weather'];
export const THEMES = ['dark', 'light', 'amber'];
export const ORIENTATIONS = ['landscape', 'portrait', 'landscape-flipped', 'portrait-flipped'];
export const MAP_LAYERS = ['plain', 'street', 'terrain', 'satellite'];
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
// The display's data routes a custom view (and Claude, through read_data) may read. Nothing else on the display.
export const VIEW_MAY_READ = /^\/api\/(grid|freq|power|power\/regions|power\/plant|world|europe|europe\/grid|europe\/freq|europe\/outlines|trains|rail|rail\/stations|rail\/tracks|rail\/train|follow|steam|station|config)(\?[^#]*)?$/;

export const DEFAULT_CONFIG = {
  view: 'grid',                    // the screen last chosen: a built-in or custom view, or 'auto' (take turns)
  rotateSeconds: 60,               // how long each view stays up when view is 'auto'
  rotateViews: ['grid', 'trains'], // what 'auto' takes turns between
  schedule: [],                    // [{ from: '06:30', to: '09:30', view: 'trains', days: ['mon', ...] }] first match wins
  country: 'fr',                   // which country 'country' and 'countrygrid' show (Britain has 'grid' and 'power' instead)
  station: { crs: 'YRK', name: 'York' },
  destination: null,               // { crs, name }: only show trains calling there
  viewBefore: null,                // what `view` was before a train was followed, to go back to afterwards
  follow: null,                    // { from: {crs,name}, to: {crs,name} } a journey, { charter: id } a steam special, { train: id } one live train,
                                   // or { plan: 'C12345|2026-12-22' } one train of the timetable
  steam: { site: { name: 'York', lat: 53.958, lon: -1.0932 }, miles: 10, alerts: true, tags: {} }, // the steam finder
  followMiles: 9,                  // how many miles the follow map shows from top to bottom
  board: 'departures',             // the station board on the Trains screen: 'departures' | 'arrivals'
  trainRows: 6,
  mapArea: 'region',               // the train map: 'region' (about 50 miles around the station) or 'britain'
  panels: { mix: true, frequency: true, carbon: true, interconnectors: true, history: true, producers: true, weather: true },
  orientation: 'landscape',        // 'landscape' | 'portrait' | 'landscape-flipped' | 'portrait-flipped' (flipped = the other way up)
  mapLayer: 'plain',               // what the maps are drawn over: 'plain' | 'street' | 'terrain' | 'satellite'
  theme: 'dark',
  accent: null,                    // '#rrggbb' or null for the theme's own
  textSize: 'normal',              // 'normal' | 'large'
  postcode: 'YO1',                 // outward postcode for the regional carbon figure
  place: { name: 'York', lat: 53.959, lon: -1.082 }, // for the weather line
  night: { on: true, from: '22:30', to: '06:30', brightness: 25 }, // dimmed between these UK times: percent of full, 0 = screen off
  message: '',                     // a line of text along the bottom of the screen
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
export const isCustomName = (s) => typeof s === 'string' && NAME.test(s) && !VIEWS.includes(s) && s !== 'auto';

// Returns { config } with the patch merged over `current`, or { error } saying what is wrong in plain words.
export function mergeConfig(current, patch, customViews = []) {
  const c = structuredClone(current);
  const viewOk = (v) => VIEWS.includes(v) || customViews.includes(v);
  const bad = (m) => ({ error: m });
  for (const [k, v] of Object.entries(patch || {})) {
    switch (k) {
      case 'view':
        if (v !== 'auto' && !viewOk(v)) return bad(`Unknown view "${v}". Choose from: auto, ${[...VIEWS, ...customViews].join(', ')}.`);
        c.view = v; break;
      case 'country':
        if (typeof v !== 'string' || !/^[a-z]{2}$/.test(v) || v === 'gb') return bad('country must be a two-letter country code such as fr. For Britain use the view "grid".');
        c.country = v; break;
      case 'rotateSeconds':
        if (!Number.isFinite(v) || v < 10 || v > 3600) return bad('rotateSeconds must be between 10 and 3600.');
        c.rotateSeconds = Math.round(v); break;
      case 'rotateViews':
        if (!Array.isArray(v) || v.length < 2 || !v.every(viewOk)) return bad(`rotateViews needs at least two of: ${[...VIEWS, ...customViews].join(', ')}.`);
        c.rotateViews = [...new Set(v)]; break;
      case 'schedule': {
        if (!Array.isArray(v) || v.length > 20) return bad('schedule must be a list of up to 20 rules.');
        const rules = [];
        for (const r of v) {
          if (!r || !HHMM.test(r.from) || !HHMM.test(r.to)) return bad('Each schedule rule needs "from" and "to" as 24-hour HH:MM, e.g. 06:30.');
          if (r.view !== 'auto' && !viewOk(r.view)) return bad(`Schedule rule has unknown view "${r.view}".`);
          const days = r.days == null ? null : r.days;
          if (days && (!Array.isArray(days) || !days.length || !days.every((d) => DAYS.includes(d)))) return bad(`Schedule days must be from: ${DAYS.join(', ')}.`);
          rules.push({ from: r.from, to: r.to, view: r.view, ...(days ? { days } : {}) });
        }
        c.schedule = rules; break;
      }
      case 'station': case 'destination':
        if (k === 'destination' && v === null) { c.destination = null; break; }
        if (!v || !/^[A-Z]{3}$/.test(v.crs) || typeof v.name !== 'string' || !v.name.trim()) return bad(`${k} needs a three-letter station code and a name.`);
        c[k] = { crs: v.crs, name: v.name.trim().slice(0, 40) }; break;
      case 'trainRows':
        if (!Number.isInteger(v) || v < 3 || v > 10) return bad('trainRows must be a whole number from 3 to 10.');
        c.trainRows = v; break;
      case 'viewBefore': c.viewBefore = v === 'auto' || (typeof v === 'string' && v !== 'follow' && viewOk(v)) ? v : null; break;
      case 'follow':
        if (v === null) { c.follow = null; break; }
        if (typeof v?.charter === 'string' && /^[\w-]{2,20}$/.test(v.charter)) { c.follow = { charter: v.charter }; break; }
        if (typeof v?.train === 'string' && /^[0-9A-Z]{10}$/.test(v.train)) { c.follow = { train: v.train }; break; }
        if (typeof v?.plan === 'string' && /^[A-Z0-9]{2,8}\|\d{4}-\d\d-\d\d$/.test(v.plan)) { c.follow = { plan: v.plan }; break; }
        for (const end of ['from', 'to']) if (!v?.[end] || !/^[A-Z]{3}$/.test(v[end].crs) || typeof v[end].name !== 'string') return bad('follow needs a "from" and a "to" station, each with a three-letter code and a name.');
        if (v.from.crs === v.to.crs) return bad('The two ends of the journey must be different stations.');
        c.follow = { from: { crs: v.from.crs, name: v.from.name.slice(0, 40) }, to: { crs: v.to.crs, name: v.to.name.slice(0, 40) } }; break;
      case 'steam': {
        const n = { ...c.steam, ...v };
        if (!n.site || typeof n.site.name !== 'string' || !(Math.abs(n.site.lat) <= 90) || !(Math.abs(n.site.lon) <= 180)) return bad('The steam finder needs a place with a name, lat and lon.');
        if (!Number.isFinite(n.miles) || n.miles < 1 || n.miles > 100) return bad('The steam alert distance must be between 1 and 100 miles.');
        const tags = {};
        for (const [h, t] of Object.entries(n.tags || {})) { if (!/^[0-9][A-Z][0-9]{2}$/.test(h)) return bad('A train is tagged by its headcode, e.g. 1Z52.'); tags[h] = { steam: t.steam !== false, locomotive: String(t.locomotive || '').slice(0, 60) }; }
        if (Object.keys(tags).length > 50) return bad('Too many tagged trains: remove some.');
        c.steam = { site: { name: n.site.name.slice(0, 40), lat: +n.site.lat, lon: +n.site.lon }, miles: Math.round(n.miles), alerts: !!n.alerts, tags }; break;
      }
      case 'followMiles':
        if (!Number.isFinite(v) || v < 1 || v > 300) return bad('The follow map can show between 1 and 300 miles.');
        c.followMiles = Math.round(v * 10) / 10; break;
      case 'mapLayer':
        if (!MAP_LAYERS.includes(v)) return bad(`mapLayer must be one of: ${MAP_LAYERS.join(', ')}.`);
        c.mapLayer = v; break;
      case 'board':
        if (!['departures', 'arrivals'].includes(v)) return bad('board must be "departures" or "arrivals".');
        c.board = v; break;
      case 'mapArea':
        if (!['region', 'britain'].includes(v)) return bad('mapArea must be "region" or "britain".');
        c.mapArea = v; break;
      case 'panels':
        for (const [p, on] of Object.entries(v || {})) {
          if (!PANELS.includes(p)) return bad(`Unknown panel "${p}". Panels are: ${PANELS.join(', ')}.`);
          c.panels[p] = !!on;
        }
        break;
      case 'orientation':
        if (!ORIENTATIONS.includes(v)) return bad(`orientation must be one of: ${ORIENTATIONS.join(', ')}.`);
        c.orientation = v; break;
      case 'theme':
        if (!THEMES.includes(v)) return bad(`Unknown theme "${v}". Themes are: ${THEMES.join(', ')}.`);
        c.theme = v; break;
      case 'accent':
        if (v !== null && !/^#[0-9a-fA-F]{6}$/.test(v)) return bad('accent must be a colour like #ffcc00, or null.');
        c.accent = v; break;
      case 'textSize':
        if (!['normal', 'large'].includes(v)) return bad('textSize must be "normal" or "large".');
        c.textSize = v; break;
      case 'postcode':
        if (typeof v !== 'string' || !/^[A-Z]{1,2}\d[A-Z\d]?$/.test(v.toUpperCase())) return bad('postcode must be the first half of a postcode, e.g. BD23.');
        c.postcode = v.toUpperCase(); break;
      case 'place':
        if (!v || typeof v.name !== 'string' || !(Math.abs(v.lat) <= 90) || !(Math.abs(v.lon) <= 180)) return bad('place needs name, lat and lon.');
        c.place = { name: v.name.trim().slice(0, 40), lat: +v.lat, lon: +v.lon }; break;
      case 'night': {
        const n = { ...c.night, ...v };
        if (!HHMM.test(n.from) || !HHMM.test(n.to)) return bad('Night needs "from" and "to" as 24-hour HH:MM, e.g. 22:30.');
        if (n.from === n.to) return bad('Night cannot start and end at the same time.');
        if (!Number.isFinite(n.brightness) || n.brightness < 0 || n.brightness > 100) return bad('Night brightness is a percentage, 0 (screen off) to 100.');
        c.night = { on: n.on !== false, from: n.from, to: n.to, brightness: Math.round(n.brightness) }; break;
      }
      case 'message':
        if (typeof v !== 'string' || v.length > 140) return bad('message must be text of at most 140 characters.');
        c.message = v; break;
      default: return bad(`Unknown setting "${k}".`);
    }
  }
  return { config: c };
}

// The clock the schedule runs on is always UK time, whatever the device thinks its time zone is.
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function londonNow(date = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return { day: p.weekday.toLowerCase().slice(0, 3), hhmm: `${p.hour}:${p.minute}` };
}

// How bright the screen should be at `date`, as a percentage: the night setting inside its hours (which may cross
// midnight), otherwise full.
export function brightnessAt(config, date = new Date()) {
  const n = config.night; if (!n || n.on === false) return 100;
  const { hhmm } = londonNow(date), inside = n.from <= n.to ? hhmm >= n.from && hhmm < n.to : hhmm >= n.from || hhmm < n.to;
  return inside ? n.brightness : 100;
}

// Which view should be on screen at `date`? A schedule rule whose window covers the time wins (windows may cross
// midnight: 22:00–06:00); otherwise the default view. 'auto' takes turns through rotateViews.
export function resolveView(config, date = new Date()) {
  const { day, hhmm } = londonNow(date);
  let view = config.view;
  for (const r of config.schedule || []) {
    if (r.days && !r.days.includes(day)) continue;
    const inside = r.from <= r.to ? hhmm >= r.from && hhmm < r.to : hhmm >= r.from || hhmm < r.to;
    if (inside) { view = r.view; break; }
  }
  const usable = (v) => v !== 'follow' || !!config.follow; // nothing to follow: not a view
  if (view !== 'auto') return usable(view) ? view : 'grid';
  const list = (config.rotateViews?.length ? config.rotateViews : ['grid', 'trains']).filter(usable);
  if (!list.length) return 'grid';
  return list[Math.floor(date.getTime() / 1000 / (config.rotateSeconds || 60)) % list.length];
}

// Where is a train, given the times it is expected at each stop? calls: [{ name, lat, lon, t }] in order, t in
// epoch ms. Between stops it accelerates away and brakes in (a smooth curve), which also gives a believable speed.
// An estimate from the timetable and reported delay, not a measurement: the screen says "about".
export function trainAt(calls, now, dwellMs = 30_000) {
  const last = calls.length - 1;
  if (calls.length < 2) return null;
  const at = (i, state, extra = {}) => ({ state, lat: calls[i].lat, lon: calls[i].lon, speedMph: 0, frac: 0, bearing: null, ...extra });
  if (now < calls[0].t) return at(0, 'waiting', { next: 0, prev: 0, etaMs: calls[0].t - now });
  if (now >= calls[last].t) return at(last, 'arrived', { next: last, prev: last, etaMs: 0 });
  let i = 1; while (calls[i].t <= now) i++;
  const a = calls[i - 1], b = calls[i], through = a.stop === false || b.stop === false; // a place it passes without stopping
  const depart = Math.min(a.t + (i > 1 && a.stop !== false ? dwellMs : 0), b.t - 1);
  const bearing = (Math.atan2((b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 180) / Math.PI;
  if (now < depart) return at(i - 1, 'at station', { next: i, prev: i - 1, etaMs: b.t - now, bearing });
  const f = (now - depart) / (b.t - depart), ease = through ? f : f * f * (3 - 2 * f);
  const km = Math.hypot((b.lat - a.lat) * 111, (b.lon - a.lon) * 111 * Math.cos((a.lat * Math.PI) / 180)) * 1.15; // lines are not straight
  const speedMph = Math.min(125, (km / ((b.t - depart) / 3600e3)) * (through ? 1 : 6 * f * (1 - f)) * 0.621);
  return { state: 'moving', next: i, prev: i - 1, frac: ease, etaMs: b.t - now, lat: a.lat + (b.lat - a.lat) * ease, lon: a.lon + (b.lon - a.lon) * ease, speedMph: Math.round(speedMph), bearing };
}

// A station name for the split-flap board, which has a fixed number of tiles: shortened a step at a time, the way
// station boards do it, and only as far as it needs to be. What tells two stations apart is usually the last word
// (Wakefield Westgate, Wakefield Kirkgate), so the first word gives way before that one does.
const BOARD_NAMES = {
  'Bradford Forster Square': "B'ford Forster Sq", 'Bristol Temple Meads': "B'stol Temple Mds", 'Burley-in-Wharfedale': "Burley-in-W'dale",
  'Horton-in-Ribblesdale': "Horton-in-R'dale", 'London Liverpool Street': 'Liverpool Street', 'London Blackfriars': 'Blackfriars',
  'London Fenchurch Street': 'Fenchurch Street', 'London Waterloo East': 'Waterloo East', 'Manchester Oxford Road': "M'chester Oxf Rd",
  'Milton Keynes Central': 'Milton Keynes', 'Bolton-Upon-Dearne': 'Bolton-on-Dearne', 'Walton-on-the-Naze': 'Walton-on-Naze',
  'Harrow-on-the-Hill': 'Harrow-on-Hill', 'St Annes-on-the-Sea': 'St Annes-on-Sea', 'Chapel-en-le-Frith': 'Chapel-le-Frith',
  'Birchington-on-Sea': 'Birchington', 'Welwyn Garden City': 'Welwyn Gdn City', 'Letchworth Garden City': 'Letchworth GC',
  'Southampton Airport Parkway': "S'hampton Airport", 'Oxenholme Lake District': 'Oxenholme', 'Penrith North Lakes': 'Penrith',
  'Stratford-upon-Avon Parkway': 'Stratford-on-A Pk', 'Worcester Foregate Street': 'Worc. Foregate St', 'Birkenhead Hamilton Square': 'Hamilton Square',
  'Manchester Victoria': 'Manchester Vic', 'Stansted Mountfitchet': 'Stansted Mountf.', 'Lichfield Trent Valley': 'Lichfield Trent V', 'Lichfield Trent Valley High Level': 'Lichfield Trent V',
  'Ashchurch for Tewkesbury': 'Ashchurch', 'Glenrothes with Thornton': 'Glenrothes', 'Greenhithe for Bluewater': 'Greenhithe', 'Sankey for Penketh': 'Sankey', 'Kirkby in Ashfield': 'Kirkby-in-Ashf.',
  'Dunfermline Queen Margaret': 'Dunfermline QM', 'Portsmouth & Southsea': "Portsmouth&S'sea", 'Portsmouth Harbour': 'Portsmouth Hbr', 'Prestwick Intl Airport': 'Prestwick Airport', 'Windsor & Eton Riverside': 'Windsor Riverside',
  'Burnley Manchester Road': "Burnley M'chester", 'Smethwick Galton Bridge': 'Galton Bridge', 'Smethwick Galton Bridge High Level': 'Galton Bridge HL', 'Ascott-under-Wychwood': 'Ascott-u-Wychwd', 'Blackpool Pleasure Beach': 'Blackpool Pl Bch',
};
const SHORTER = [
  [/ \([^()]*\)$/, ''], [/ (Loop Line|LL|Station)$/, ''], [/-upon-/, '-on-'],
  [/\b(Kings|Charing) Cross$/, '$1 X'], [/ Pancras International$/, ' Pancras'], [/ International$/, ' Intl'], [/ Piccadilly$/, ' Picc'],
  [/ Street\b/, ' St'], [/ Road\b/, ' Rd'], [/ Square$/, ' Sq'], [/ Junction\b/, ' Jn'], [/ Interchange$/, ' Int'], [/ Parkway$/, ' Pkwy'],
  [/ Terminals? /, ' T'], [/ North Western$/, ' NW'], [/ Low Level$/, ' LL'], [/ High Level$/, ' HL'], [/ Central$/, ' Ctl'], [/ (and|&) /g, '&'],
  [/^Birmingham\b/, "B'ham"], [/^Manchester\b/, "M'chester"], [/^Liverpool\b/, "L'pool"],
];
export function boardName(name, width) {
  let t = String(name || '').trim().replace(/ via .*$/i, (via) => (String(name).trim().length > width ? '' : via));
  if (t.length <= width) return t;
  t = BOARD_NAMES[t] || t;
  for (const [from, to] of SHORTER) { if (t.length <= width) return t; t = t.replace(from, to); }
  if (t.length <= width) return t;
  if (t.includes('&')) return boardName(t.slice(0, t.lastIndexOf('&')), width); // two places in one name: the first
  const words = t.split(' '), room = width - (t.length - words[0].length) - 1;
  if (words.length > 1 && room >= 3) return `${words[0].slice(0, room).replace(/[aeiou]+$/, '')}. ${words.slice(1).join(' ')}`;
  while (t.length > width && t.includes(' ')) t = t.slice(0, t.lastIndexOf(' ')); // whole words off the end
  return t.slice(0, width);
}
