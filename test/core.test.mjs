import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, mergeConfig, resolveView } from '../public/shared.js';
import { buildMix } from '../server/sources.js';
import { normaliseBoard, sampleBoard } from '../server/trains.js';
import { findStation } from '../server/stations.js';
import { openStore } from '../server/store.js';
import { parseNetworks, splitTerse } from '../server/wifi.js';

const at = (iso) => new Date(iso);

test('schedule: a rule wins inside its window, on its days, across midnight, in UK time', () => {
  const c = { ...DEFAULT_CONFIG, view: 'grid', schedule: [
    { from: '06:30', to: '09:30', view: 'trains', days: ['mon', 'tue', 'wed', 'thu', 'fri'] },
    { from: '22:00', to: '06:00', view: 'trains' },
  ] };
  assert.equal(resolveView(c, at('2026-12-21T07:00:00Z')), 'trains'); // Monday morning
  assert.equal(resolveView(c, at('2026-12-19T07:00:00Z')), 'grid');   // Saturday
  assert.equal(resolveView(c, at('2026-12-21T09:30:00Z')), 'grid');   // the end is exclusive
  assert.equal(resolveView(c, at('2026-12-21T23:10:00Z')), 'trains');
  assert.equal(resolveView(c, at('2026-12-22T05:59:00Z')), 'trains');
  assert.equal(resolveView(c, at('2026-07-06T05:45:00Z')), 'trains'); // 06:45 BST
});
test('auto takes turns', () => {
  const c = { ...DEFAULT_CONFIG, view: 'auto', rotateSeconds: 60 };
  const a = resolveView(c, at('2026-12-19T12:00:10Z')), b = resolveView(c, at('2026-12-19T12:01:10Z'));
  assert.notEqual(a, b); assert.deepEqual([a, b].sort(), ['grid', 'trains']);
});
test('settings are checked and say what is wrong', () => {
  assert.match(mergeConfig(DEFAULT_CONFIG, { view: 'tides' }).error, /Unknown view/);
  assert.equal(mergeConfig(DEFAULT_CONFIG, { view: 'tides' }, ['tides']).config.view, 'tides');
  assert.match(mergeConfig(DEFAULT_CONFIG, { schedule: [{ from: '6am', to: '09:00', view: 'grid' }] }).error, /HH:MM/);
  assert.match(mergeConfig(DEFAULT_CONFIG, { panels: { maps: true } }).error, /Unknown panel/);
  assert.match(mergeConfig(DEFAULT_CONFIG, { colour: 'red' }).error, /Unknown setting/);
  const r = mergeConfig(DEFAULT_CONFIG, { panels: { history: false } });
  assert.equal(r.config.panels.history, false); assert.equal(r.config.panels.mix, true);
  assert.equal(DEFAULT_CONFIG.panels.history, true, 'defaults are not mutated');
});
test('mix: gas is CCGT+OCGT, imports are net of exports, exports never show as negative supply', () => {
  const rows = Object.entries({ WIND: 8000, CCGT: 9000, OCGT: 5, NUCLEAR: 4000, INTFR: 1500, INTIRL: -450, INTEW: -150, INTNSL: 1000 }).map(([fuelType, generation]) => ({ fuelType, generation }));
  const m = buildMix(rows, 3000);
  const mw = Object.fromEntries(m.mix.map((x) => [x.key, x.mw]));
  assert.equal(mw.gas, 9005); assert.equal(mw.solar, 3000); assert.equal(mw.imports, 1900);
  assert.equal(m.totalMw, 8000 + 9005 + 4000 + 3000 + 1900);
  assert.equal(m.interconnectors.find((c) => c.country === 'Ireland').mw, -600);
  const gaps = buildMix([{ fuelType: 'INTEW', generation: 0 }, { fuelType: 'INTIRL', generation: -17 }]).interconnectors, of = (n) => gaps.find((c) => c.country === n);
  assert.deepEqual(of('Ireland').links.map((l) => l.mw), [-17, 0, null], 'a cable missing from the feed is not a cable at 0'); assert.equal(of('Ireland').mw, -17); assert.equal(of('France').mw, null);
  const exporting = buildMix([{ fuelType: 'WIND', generation: 20000 }, { fuelType: 'INTFR', generation: -2000 }]);
  assert.equal(exporting.mix.find((x) => x.key === 'imports').mw, 0); assert.equal(exporting.exportsMw, 2000);
});
test('departure board from Darwin-shaped JSON', () => {
  const b = normaliseBoard({ crs: 'SKI', locationName: 'Skipton', nrccMessages: [{ Value: '<p>Engineering work this weekend.</p>' }], trainServices: [
    { std: '14:15', etd: 'On time', platform: '2', operator: 'Northern', destination: [{ locationName: 'Leeds', crs: 'LDS' }], subsequentCallingPoints: [{ callingPoint: [{ locationName: 'Keighley', crs: 'KEI', st: '14:28', et: 'On time' }] }] },
    { std: '14:24', etd: '14:31', destination: [{ locationName: 'Carlisle' }] },
    { std: '14:45', etd: 'Cancelled', isCancelled: true, cancelReason: 'A fault with the signalling system', destination: [{ locationName: 'Leeds' }] },
  ] });
  assert.deepEqual(b.services.map((s) => s.status), ['ontime', 'late', 'cancelled']);
  assert.deepEqual(b.services[0].calls, [{ name: 'Keighley', crs: 'KEI', time: '14:28' }]);
  assert.equal(b.messages[0], 'Engineering work this weekend.'); assert.equal(b.sample, false);
  assert.equal(sampleBoard({ crs: 'SKI', name: 'Skipton' }, 6).sample, true);
  assert.ok(sampleBoard({ crs: 'SKI', name: 'Skipton' }, 4, new Date(), { crs: 'LDS', name: 'Leeds' }).services.every((s) => s.destination === 'Leeds'));
});
test('stations by name, code and ambiguity', () => {
  assert.equal(findStation('leeds').station.crs, 'LDS'); assert.equal(findStation('ski').station.name, 'Skipton');
  assert.equal(findStation('brad').matches.length, 2); assert.equal(findStation('XYZ').unverified, true);
  assert.equal(findStation('Nowhere Parkway').matches.length, 0);
});
test('store: changes, undo, custom views and what happens when a view in use is deleted', () => {
  const s = openStore(mkdtempSync(path.join(tmpdir(), 'gridboard-')));
  assert.match(s.update({ view: 'tides' }).error, /Unknown view/);
  assert.match(s.saveCustom('Grid', '<p>x</p>').error, /lower-case/); assert.match(s.saveCustom('grid', '<p>x</p>').error, /cannot be/);
  assert.ok(s.saveCustom('tides', '<p>one</p>').ok); assert.ok(s.saveCustom('tides', '<p>two</p>').ok);
  assert.ok(s.restoreCustom('tides').ok); assert.equal(s.readCustom('tides'), '<p>one</p>');
  assert.ok(s.update({ view: 'tides', schedule: [{ from: '08:00', to: '09:00', view: 'tides' }] }).state);
  const v = s.get().version;
  assert.ok(s.deleteCustom('tides').ok);
  assert.equal(s.get().config.view, 'grid'); assert.deepEqual(s.get().config.schedule, []); assert.ok(s.get().version > v);
  s.update({ theme: 'amber' }, 'theme'); assert.equal(s.undo().undone, 'theme'); assert.equal(s.get().config.theme, 'dark');
  assert.equal(s.customPath('../etc'), null);
});
test('wifi list: escaped colons, duplicates, hidden networks', () => {
  assert.deepEqual(splitTerse('no:My\\:Net:70:WPA2'), ['no', 'My:Net', '70', 'WPA2']);
  const n = parseNetworks('no:Home:40:WPA2\nyes:Home:55:WPA2\nno::80:WPA2\nno:Cafe:90:\nno:Home:99:WPA2\n');
  assert.deepEqual(n.map((x) => [x.ssid, x.active, x.secure]), [['Home', true, true], ['Cafe', false, false]]);
  const s = parseNetworks('no:Loud:90:WPA2\nno:Old:20:WPA2\n', new Map([['Old', 'uuid']]));
  assert.deepEqual(s.map((x) => [x.ssid, x.saved]), [['Old', true], ['Loud', false]], 'a network joined before is marked, and comes first');
});

import { trainAt } from '../public/shared.js';
import { journey, clockToMs } from '../server/follow.js';
import { applyTrust, summarise } from '../server/national.js';

test('follow: a board service becomes a journey with a place and time for every stop', () => {
  const now = Date.parse('2026-12-19T14:00:00Z');
  const svc = { due: '14:15', expected: '14:19', status: 'late', destination: 'Leeds', operator: 'Northern', calls: [{ name: 'Keighley', time: '14:28' }, { name: 'Nowhere Halt', time: '' }, { name: 'Shipley', time: '14:40' }, { name: 'Leeds', crs: 'LDS', time: '14:55' }, { name: 'York', time: '15:30' }] };
  const j = journey(svc, { crs: 'SKI', name: 'Skipton' }, { crs: 'LDS', name: 'Leeds' }, now);
  assert.equal(j.lateMin, 4); assert.deepEqual(j.calls.map((c) => c.name), ['Skipton', 'Keighley', 'Nowhere Halt', 'Shipley', 'Leeds']);
  assert.ok(j.calls.every((c) => Number.isFinite(c.lat) && Number.isFinite(c.t)));
  assert.equal(j.calls[2].t, (j.calls[1].t + j.calls[3].t) / 2, 'an unknown stop sits between its neighbours');
  assert.equal(journey({ ...svc, status: 'cancelled' }, { crs: 'SKI', name: 'Skipton' }, { crs: 'LDS', name: 'Leeds' }, now), null);
  assert.equal(journey(svc, { crs: 'SKI', name: 'Skipton' }, { crs: 'CAR', name: 'Carlisle' }, now), null, 'does not call there');
  assert.equal(clockToMs('00:10', Date.parse('2026-12-19T23:50:00Z')) - Date.parse('2026-12-19T23:50:00Z'), 20 * 60e3, 'past midnight is tomorrow');
});
test('follow: where the train is', () => {
  const t0 = 1e12, calls = [{ name: 'A', lat: 54, lon: -2, t: t0 }, { name: 'B', lat: 54, lon: -1.8, t: t0 + 600e3 }, { name: 'C', lat: 54, lon: -1.6, t: t0 + 1200e3 }];
  assert.equal(trainAt(calls, t0 - 5000).state, 'waiting');
  const mid = trainAt(calls, t0 + 300e3);
  assert.equal(mid.state, 'moving'); assert.equal(mid.next, 1); assert.ok(Math.abs(mid.lon - -1.9) < 1e-9); assert.ok(mid.speedMph > 40 && mid.speedMph < 125); assert.ok(Math.abs(mid.bearing - 90) < 1);
  assert.equal(trainAt(calls, t0 + 610e3).state, 'at station'); assert.equal(trainAt(calls, t0 + 610e3).next, 2);
  assert.equal(trainAt(calls, t0 + 1300e3).state, 'arrived');
});
test('national picture: TRUST messages and the summary', () => {
  const st = { trains: new Map(), stanox: new Map([['1', ['LEEDS', 'Leeds', 53.7956, -1.548]]]), cancelled: new Set(), seen: new Set() };
  const mv = (id, extra = {}) => applyTrust(st, { header: { msg_type: '0003' }, body: { train_id: id, loc_stanox: '1', variation_status: 'LATE', timetable_variation: '20', train_terminated: 'false', ...extra } });
  for (const id of ['171A01M1', '171A02M1', '171A03M1', '172B04M1', '176C05M1']) mv(id);
  mv('179Z99M1', { loc_stanox: '999' });                       // never seen at a station: not on the map
  mv('171A01M1', { train_terminated: 'true' });                // finished
  applyTrust(st, { header: { msg_type: '0002' }, body: { train_id: '171A02M1' } });
  assert.equal(st.trains.size, 3); assert.equal(st.cancelled.size, 1); assert.equal(st.trains.get('176C05M1').freight, true);
  const trains = [...Array(5)].map(() => ({ lat: 53.8, lon: -1.55, late: 20, freight: false }));
  const s = summarise([...trains, { lat: 51.5, lon: -0.1, late: 0, freight: false }, { lat: 51.5, lon: -0.1, late: 0, freight: true }], { cancelledToday: 3, seenToday: 100, series: [], sample: false });
  assert.equal(s.stats.moving, 7); assert.equal(s.stats.passenger, 6); assert.equal(s.stats.late15, 5); assert.equal(s.stats.onTimePct, 17); assert.equal(s.stats.cancelledPct, 3);
  assert.equal(s.disruption.where, 'Leeds'); assert.deepEqual(s.trains.at(-1), [51.5, -0.1, 3, 51.5, -0.1, null]);
});

import { openSecrets, secret, saveSecrets, clearSecrets } from '../server/secrets.js';
import { statSync } from 'node:fs';
test('rail logins: kept in a private file, only the known names, cleared on reset', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gridboard-'));
  openSecrets(dir); assert.equal(secret('RAIL_API_KEY'), process.env.RAIL_API_KEY || '');
  saveSecrets({ RAIL_API_KEY: ' abc123 ' }); assert.equal(secret('RAIL_API_KEY'), 'abc123');
  assert.equal(statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
  assert.throws(() => saveSecrets({ GRIDBOARD_KEY: 'x' }));
  openSecrets(dir); assert.equal(secret('RAIL_API_KEY'), 'abc123', 'survives a restart');
  clearSecrets(); assert.equal(secret('RAIL_API_KEY'), process.env.RAIL_API_KEY || '');
});

import { sampleCharters, approach, steamSnapshot } from '../server/charters.js';
test('steam finder: sample charters, how near a route comes, the alert, tags', () => {
  const now = Date.UTC(2026, 11, 19, 14, 0), cfg = structuredClone(DEFAULT_CONFIG);
  cfg.steam.site = { name: 'Skipton', lat: 53.9587, lon: -2.0259 };
  const all = sampleCharters(now); assert.ok(all.length >= 4);
  const dalesman = all.find((c) => c.headcode === '1Z52'); assert.ok(dalesman, 'a Dalesman is around');
  const ap = approach(dalesman.route, cfg.steam.site); assert.ok(ap.miles < 1, 'it goes through Skipton');
  // Ten minutes before it reaches Skipton there is an alert; tagged as a diesel there is none.
  const at = ap.at - 10 * 60e3, snap = steamSnapshot(cfg, at);
  assert.ok(snap.sample && snap.alert && /Skipton/.test(snap.alert.text), JSON.stringify(snap.alert));
  assert.match(snap.alert.text, /likely/);
  const r = mergeConfig(cfg, { steam: { tags: { '1Z52': { steam: true, locomotive: '45699 Galatea' } } } }); assert.ok(!r.error, r.error);
  assert.match(steamSnapshot(r.config, at).alert.text, /Steam train 45699 Galatea/);
  const d = mergeConfig(cfg, { steam: { tags: { '1Z52': { steam: false } }, alerts: true } }).config;
  assert.ok(!/1Z52/.test(steamSnapshot(d, at).alert?.text || ''));
  assert.ok(mergeConfig(cfg, { steam: { miles: 500 } }).error);
  assert.ok(!mergeConfig(cfg, { follow: { charter: dalesman.id }, view: 'follow' }).error);
});

import { findStation as anyStation } from '../server/stations.js';
import { sampleBoard as anyBoard } from '../server/trains.js';
import { stationNamed } from '../server/national.js';
test('touch: any station in Britain can be opened, with a board of its own', () => {
  assert.equal(anyStation('Settle').station.crs, 'SET');
  assert.equal(anyStation('Ribblehead').station.name, 'Ribblehead');
  assert.equal(stationNamed('Skipton').crs, 'SKI');
  const b = anyBoard({ crs: 'SET', name: 'Settle' }, 4, new Date());
  assert.equal(b.services.length, 4); assert.ok(b.sample && b.services.every((s) => s.destination && s.destination !== 'Settle'));
});

import { parseSchedule } from '../server/schedule.js';
import { liveCharters } from '../server/charters.js';
test('schedule feed: a special becomes a route, and joins its live train', () => {
  const loc = (type, tiploc, extra) => ({ location_type: type, tiploc_code: tiploc, ...extra });
  const line = { JsonScheduleV1: { CIF_train_uid: 'U12345', CIF_stp_indicator: 'N', schedule_start_date: '2026-12-19', schedule_end_date: '2026-12-19', schedule_days_runs: '0000010', atoc_code: 'WR', transaction_type: 'Create',
    schedule_segment: { signalling_id: '1Z52', schedule_location: [loc('LO', 'SKPT', { departure: '2330' }), loc('LI', 'NOWHERE', { pass: '2340' }), loc('LI', 'KEIGHLY', { pass: '2345H' }), loc('LT', 'LEEDS', { arrival: '0015' })] } } };
  const r = parseSchedule(line);
  assert.equal(r.headcode, '1Z52'); assert.deepEqual(r.route.map((p) => p.name), ['Skipton', 'Keighley', 'Leeds']);
  assert.deepEqual(r.route.map((p) => p.stop), [true, false, true]);
  assert.equal(r.route[2].m, 24 * 60 + 15, 'past midnight keeps counting');
  assert.equal(parseSchedule({ JsonScheduleV1: { ...line.JsonScheduleV1, schedule_segment: { ...line.JsonScheduleV1.schedule_segment, signalling_id: '2H45' } } }), null);
  const t0 = Date.UTC(2026, 11, 19, 14, 0), planned = [{ uid: 'U12345', headcode: '1Z52', operator: 'West Coast Railways', route: [{ name: 'Skipton', lat: 53.96, lon: -2.03, stop: true, t: t0 }, { name: 'Leeds', lat: 53.8, lon: -1.55, stop: true, t: t0 + 40 * 60e3 }] }];
  const live = [{ id: '321Z52MK19', uid: 'U12345', headcode: '1Z52', place: 'Skipton', lat: 53.96, lon: -2.03, late: 6, seenAt: t0, trail: [] }, { id: '881Z99MK19', uid: null, headcode: '1Z99', place: 'York', lat: 53.96, lon: -1.09, late: 0, seenAt: t0, trail: [] }];
  const out = liveCharters(t0 + 10 * 60e3, live, planned);
  assert.equal(out.length, 2); assert.ok(out[0].seen && out[0].route[1].t === t0 + 46 * 60e3, 'late running pushes the times back');
  assert.equal(out[1].route, null, 'one the schedule does not know still shows');
});

import { parseVstp, addVstp, specialsToday, _state as sched } from '../server/schedule.js';
test('VSTP feed: a late-planned special is added, and a deletion removes it', () => {
  const now = Date.UTC(2026, 11, 19, 14, 0), at = (tiploc, extra) => ({ scheduled_arrival_time: ' ', scheduled_departure_time: ' ', scheduled_pass_time: ' ', ...extra, location: { tiploc: { tiploc_id: tiploc } } });
  const msg = (type) => ({ VSTPCIFMsgV1: { schedule: { transaction_type: type, CIF_train_uid: ' 50319', CIF_stp_indicator: 'N', schedule_start_date: '2026-12-19', schedule_end_date: '2026-12-19', schedule_days_runs: '0000010',
    schedule_segment: [{ signalling_id: '1Z47', atoc_code: 'WR', schedule_location: [at('LEEDS', { scheduled_departure_time: '150000' }), at('KEIGHLY', { scheduled_pass_time: '152030' }), at('SKPT', { scheduled_arrival_time: '153500' })] }] } } });
  const r = parseVstp(msg('Create'));
  assert.equal(r.uid, '50319'); assert.deepEqual(r.route.map((p) => [p.name, p.m, p.stop]), [['Leeds', 900, true], ['Keighley', 920.5, false], ['Skipton', 935, true]]);
  sched.list = []; sched.vstp = []; sched.gone = []; sched.dir = null;
  assert.ok(addVstp(msg('Create'), now)); assert.equal(specialsToday(now).find((x) => x.uid === '50319').headcode, '1Z47');
  assert.ok(addVstp(msg('Delete'), now)); assert.equal(specialsToday(now).length, 0);
  assert.equal(addVstp({ junk: 1 }, now), false);
});

test('map layer setting', () => {
  assert.equal(mergeConfig(DEFAULT_CONFIG, { mapLayer: 'terrain' }).config.mapLayer, 'terrain');
  assert.ok(mergeConfig(DEFAULT_CONFIG, { mapLayer: 'moon' }).error);
});

import { settlement, levelAt, plantOutput, PLANTS, REGIONS } from '../server/power.js';
test('power map: settlement periods, levels, instructions and the reference files', () => {
  assert.deepEqual(settlement(new Date('2026-12-20T19:05:00Z')), { date: '2026-12-20', period: 39 });
  assert.deepEqual(settlement(new Date('2026-07-01T23:40:00Z')), { date: '2026-07-02', period: 2 }); // summer time
  const row = (u, from, to, a, b, n) => ({ nationalGridBmUnit: u, timeFrom: from, timeTo: to, levelFrom: a, levelTo: b, acceptanceNumber: n });
  assert.equal(levelAt([row('X', '2026-12-20T19:00:00Z', '2026-12-20T19:30:00Z', 100, 200)], Date.parse('2026-12-20T19:15:00Z')), 150);
  const wind = PLANTS.findIndex((p) => p.fuel === 'wind'), u = PLANTS[wind].units[0], t = Date.parse('2026-12-20T19:10:00Z');
  const plan = [row(u, '2026-12-20T19:00:00Z', '2026-12-20T19:30:00Z', 80, 80)];
  assert.equal(plantOutput(plan, [], t)[wind].mw, 80);
  const told = plantOutput(plan, [row(u, '2026-12-20T19:05:00Z', '2026-12-20T19:20:00Z', 30, 30, 2), row(u, '2026-12-20T19:05:00Z', '2026-12-20T19:20:00Z', 60, 60, 1)], t)[wind];
  assert.equal(told.mw, 30); assert.equal(told.cut, 50); // the newest instruction wins
  assert.equal(REGIONS.length, 14); assert.ok(REGIONS.every((r) => r.rings.length && r.name));
  assert.ok(PLANTS.length > 150 && PLANTS.every((p) => p.lat > 49 && p.lat < 61.5 && p.lon > -9 && p.lon < 3 && p.units.length));
});

import { buildMix as mixOf, embeddedAt } from '../server/sources.js';
test('embedded wind is added to wind and to demand', () => {
  const rows = [{ fuelType: 'WIND', generation: 9000 }, { fuelType: 'CCGT', generation: 12000 }];
  const plain = mixOf(rows), full = mixOf(rows, 0, 2100);
  assert.equal(full.mix.find((m) => m.key === 'wind').mw, 11100); assert.equal(full.totalMw - plain.totalMw, 2100);
  const at = new Map([[Date.parse('2026-12-20T19:30:00Z'), 1993]]); // stamped at the half hour's end
  assert.equal(embeddedAt(at, '2026-12-20T19:05:00Z'), 1993); assert.equal(embeddedAt(at, '2026-12-20T19:30:00Z'), 0); assert.equal(embeddedAt(undefined, Date.now()), 0);
});

import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { readSchedules, findSchedule, _index } from '../server/schedule.js';
import { whereIs, trainById, trainJourney } from '../server/national.js';
test('moving trains: every timetable is kept, and a train runs along its own between reports', async () => {
  const loc = (type, tiploc, extra) => ({ location_type: type, tiploc_code: tiploc, ...extra });
  const sch = (uid, head, from, to, locs, stp = 'P') => JSON.stringify({ JsonScheduleV1: { CIF_train_uid: uid, CIF_stp_indicator: stp, schedule_start_date: from, schedule_end_date: to, schedule_days_runs: '1111111', atoc_code: 'NT', transaction_type: 'Create', schedule_segment: { signalling_id: head, schedule_location: locs } } });
  const run = [loc('LO', 'SKPT', { departure: '1000' }), loc('LI', 'KEIGHLY', { arrival: '1010', departure: '1011' }), loc('LT', 'LEEDS', { arrival: '1030' })];
  const file = [sch('A1', '2H45', '2026-12-14', '2026-12-26', run), sch('A2', '2H45', '2026-06-01', '2026-06-30', run), sch('A3', '2H45', '2026-12-14', '2026-12-26', run.map((l, i) => ({ ...l, ...(i ? {} : { departure: '1600' }) }))), sch('A4', '1Z52', '2026-12-14', '2026-12-26', run)].join('\n');
  const { list, all } = await readSchedules(Readable.from([gzipSync(file)]), ['2026-12-19']);
  assert.deepEqual(all.map((r) => r.uid).sort(), ['A1', 'A3', 'A4'], 'a train for another month is passed over');
  assert.deepEqual(list.map((r) => r.uid), ['A4'], 'the specials are still kept in full');
  sched.all = all; _index();
  const ten = Date.UTC(2026, 11, 19, 10, 0);
  assert.equal(findSchedule({ uid: null, headcode: '2H45', tiploc: 'SKPT', at: ten + 4 * 60e3 }).uid, 'A1', 'by headcode, the one due there then');
  assert.equal(findSchedule({ uid: null, headcode: '2H45', tiploc: 'SKPT', at: ten + 3 * 3600e3 }), null, 'not one hours away');
  assert.equal(findSchedule({ uid: 'A3', headcode: '2H45', tiploc: 'KEIGHLY', at: ten + 11 * 60e3 }).uid, 'A3', 'by schedule number when the feed gave one');
  // The live feed reports it leaving Skipton 5 minutes late, then arriving at Keighley.
  const geo = (name) => { const p = findSchedule({ uid: 'A1', tiploc: 'SKPT', at: ten }).route.find((x) => x.name === name); return [name, name, p.lat, p.lon]; };
  const st = { trains: new Map(), stanox: new Map([['1', ['SKPT', ...geo('Skipton').slice(1)]], ['2', ['KEIGHLY', ...geo('Keighley').slice(1)]]]), cancelled: new Set(), seen: new Set(), match: findSchedule };
  const mv = (stanox, type, at) => applyTrust(st, { header: { msg_type: '0003' }, body: { train_id: '172H45MK19', loc_stanox: stanox, event_type: type, variation_status: 'LATE', timetable_variation: '5', train_terminated: 'false' } }, at);
  const left = ten + 5 * 60e3; mv('1', 'DEPARTURE', left);
  const t = () => st.trains.get('172H45MK19'), sk = geo('Skipton'), ke = geo('Keighley');
  assert.equal(t().plan.uid, 'A1');
  assert.deepEqual(whereIs(t(), left), { lat: sk[2], lon: sk[3] });
  const half = whereIs(t(), left + 5.5 * 60e3); // half of the eleven minutes to Keighley
  assert.ok(Math.abs(half.lat - (sk[2] + ke[2]) / 2) < 1e-9 && Math.abs(half.lon - (sk[3] + ke[3]) / 2) < 1e-9);
  const far = whereIs(t(), left + 60 * 60e3), cap = whereIs(t(), left + 10 * 60e3);
  assert.deepEqual(far, cap, 'with no further report it runs on ten minutes and no more');
  mv('2', 'ARRIVAL', left + 10 * 60e3);
  assert.deepEqual(whereIs(t(), left + 12 * 60e3), { lat: ke[2], lon: ke[3] }, 'arrived: it waits at the platform');
  mv('2', 'DEPARTURE', left + 12 * 60e3);
  assert.notDeepEqual(whereIs(t(), left + 14 * 60e3), { lat: ke[2], lon: ke[3] }, 'and sets off when it reports leaving');
});

import * as fsx from 'node:fs';
import * as osx from 'node:os';
import * as nodePath from 'node:path';
import * as storeX from '../server/store.js';
import * as secretsX from '../server/secrets.js';
const { writeFileSync: put, readFileSync: get, existsSync: there } = fsx;
test('power cut: a file damaged mid-write is replaced by the copy from the last good start', () => {
  const dir = fsx.mkdtempSync(nodePath.join(osx.tmpdir(), 'gridboard-'));
  let store = storeX.openStore(dir); store.update({ theme: 'amber' }, 'test');
  store = storeX.openStore(dir);                                         // a good start: the spare copy is taken
  assert.ok(there(nodePath.join(dir, 'config.json.bak')));
  assert.ok(!there(nodePath.join(dir, 'config.json.tmp')), 'nothing half-written is left behind');
  put(nodePath.join(dir, 'config.json'), get(nodePath.join(dir, 'config.json'), 'utf8').slice(0, 200)); // the plug is pulled mid-write
  assert.equal(storeX.openStore(dir).get().config.theme, 'amber', 'settings survive');
  put(nodePath.join(dir, 'config.json'), ''); put(nodePath.join(dir, 'config.json.bak'), '{');
  assert.equal(storeX.openStore(dir).get().config.theme, 'dark', 'both gone: defaults, not a crash');
  secretsX.openSecrets(dir); secretsX.saveSecrets({ NR_FEED_USER: 'someone' }); secretsX.openSecrets(dir);
  put(nodePath.join(dir, 'secrets.json'), '{"NR_FE'); secretsX.openSecrets(dir);
  assert.equal(secretsX.secret('NR_FEED_USER'), 'someone', 'the rail login survives too');
});

import * as srcX from '../server/sources.js';
test('carbon estimate: output times NESO factors over everything generated and imported', () => {
  const rows = [{ fuelType: 'CCGT', generation: 10000 }, { fuelType: 'NUCLEAR', generation: 5000 }, { fuelType: 'WIND', generation: 9000 }, { fuelType: 'INTFR', generation: 2000 }, { fuelType: 'INTNED', generation: -1000 }];
  assert.equal(srcX.estimateCarbon(rows, 1000, 3000), Math.round((10000 * 394 + 2000 * 53) / 30000)); // the export is left out
  assert.equal(srcX.estimateCarbon([]), null);
});

import * as zipX from '../server/zip.js';
import * as cpX from 'node:child_process';
test('extension download: a zip that unpacks, with this display as the default address', () => {
  const dir = fsx.mkdtempSync(nodePath.join(osx.tmpdir(), 'gb-ext-'));
  const file = nodePath.join(dir, 'gridboard.mcpb');
  fsx.writeFileSync(file, zipX.extensionFile(new URL('../extension', import.meta.url).pathname, 'desk.local'));
  cpX.execFileSync('unzip', ['-q', file, '-d', nodePath.join(dir, 'out')]); // unzip checks every file's checksum
  assert.equal(JSON.parse(fsx.readFileSync(nodePath.join(dir, 'out/manifest.json'))).user_config.address.default, 'desk.local');
  assert.deepEqual(fsx.readFileSync(nodePath.join(dir, 'out/server/index.js')), fsx.readFileSync(new URL('../extension/server/index.js', import.meta.url)));
});

import * as accessX from '../server/access.js';
test('allow this computer: asked, allowed by the screen, listed, removed; private and damaged keys refused', () => {
  const dir = fsx.mkdtempSync(nodePath.join(osx.tmpdir(), 'gb-acc-'));
  const file = nodePath.join(dir, '.ssh', 'authorized_keys'), pub = nodePath.join(dir, 'k');
  cpX.execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'someone@mac', '-f', pub]);
  const key = fsx.readFileSync(pub + '.pub', 'utf8');
  const a = accessX.openAccess(file, { user: 'pi', address: 'gridboard.local' });
  assert.match(a.request({ name: 'x', key: fsx.readFileSync(pub, 'utf8') }).error, /PRIVATE/);
  assert.ok(a.request({ name: 'x', key: 'ssh-ed25519 AAAAnotakey' }).error);
  assert.ok(a.request({ name: 'x', key: key.trim() + '\nssh-ed25519 AAAA evil' }).error); // one line only
  assert.equal(a.ask(), null);
  const r = a.request({ name: "Dad's Mac <b>", key });
  assert.equal(r.asked, true); assert.equal(r.name, "Dad's Mac b");
  assert.equal(cpX.execFileSync('ssh-keygen', ['-lf', pub + '.pub'], { encoding: 'utf8' }).split(' ')[1], r.fingerprint);
  assert.equal(a.answer('wrong', true).ok, false); assert.deepEqual(a.list(), []); // nothing without the right tap
  assert.equal(a.answer(a.ask().id, true).ok, true);
  assert.deepEqual(a.list().map((c) => c.name), ["Dad's Mac b"]);
  assert.equal(fsx.statSync(file).mode & 0o777, 0o600);
  assert.equal(cpX.execFileSync('ssh-keygen', ['-lf', file], { encoding: 'utf8' }).split(' ')[1], r.fingerprint); // OpenSSH reads it
  assert.equal(a.request({ name: 'again', key }).already, true);
  a.remove(r.fingerprint); assert.deepEqual(a.list(), []);
  a.request({ name: 'No', key }); a.answer(a.ask().id, false);
  assert.deepEqual(a.list(), []); assert.equal(a.status().lastAnswer.result, 'declined');
});

test("a display's home: its own station and place replace the defaults, and a bad file is ignored", () => {
  const dir = fsx.mkdtempSync(nodePath.join(osx.tmpdir(), 'gb-home-')), file = nodePath.join(dir, 'home.json');
  const before = structuredClone(DEFAULT_CONFIG);
  assert.equal(before.station.crs, 'YRK'); assert.equal(storeX.useHome(file), false);
  fsx.writeFileSync(file, JSON.stringify({ station: { crs: 'nope' }, theme: 'amber' })); assert.equal(storeX.useHome(file), false);
  assert.deepEqual(DEFAULT_CONFIG, before);
  fsx.writeFileSync(file, JSON.stringify({ station: { crs: 'LDS', name: 'Leeds' }, place: { name: 'Leeds', lat: 53.8, lon: -1.55 }, postcode: 'LS1', steam: { site: { name: 'Leeds', lat: 53.79, lon: -1.55 } }, theme: 'amber' }));
  try {
    assert.equal(storeX.useHome(file), true);
    const s = storeX.openStore(nodePath.join(dir, 'data'));
    assert.equal(s.get().config.station.name, 'Leeds'); assert.equal(s.get().config.postcode, 'LS1');
    assert.equal(s.get().config.steam.site.name, 'Leeds'); assert.equal(s.get().config.steam.miles, before.steam.miles);
    assert.equal(s.get().config.theme, before.theme, 'only the place is taken from the file');
  } finally { Object.assign(DEFAULT_CONFIG, before); }
});

import * as schedX from '../server/schedule.js';
import * as streamX from 'node:stream';
import * as zlibX from 'node:zlib';
test('timetable download that breaks off: an error, not a crash; a damaged file too', async () => {
  const whole = zlibX.gzipSync(Buffer.from('{"JsonTimetableV1":{}}\n'.repeat(5000)));
  const cut = new streamX.Readable({ read() {} });
  cut.push(whole.subarray(0, 200)); setTimeout(() => cut.destroy(new Error('terminated')), 20);
  await assert.rejects(schedX.readSchedules(cut, ['2026-12-21']), /broke off/);
  await assert.rejects(schedX.readSchedules(streamX.Readable.from([Buffer.from('this is not a gzip file at all')]), ['2026-12-21']), /header|broke off/);
  const ok = await schedX.readSchedules(streamX.Readable.from([whole]), ['2026-12-21']); assert.equal(ok.lines, 5000);
});
test('custom views: ten saves kept, any of them can come back, and so can a deleted view', () => {
  const s = openStore(mkdtempSync(path.join(tmpdir(), 'gridboard-')));
  for (let i = 1; i <= 13; i++) assert.ok(s.saveCustom('tides', `<p>${i}</p>`).ok);
  assert.equal(s.customInfo()[0].earlierVersions, 10);
  assert.ok(s.restoreCustom('tides', 3).ok); assert.equal(s.readCustom('tides'), '<p>10</p>');
  assert.ok(s.restoreCustom('tides').ok); assert.equal(s.readCustom('tides'), '<p>13</p>'); // going back is itself reversible
  assert.match(s.restoreCustom('tides', 11).error, /only 10/);
  assert.ok(s.deleteCustom('tides').ok); assert.deepEqual(s.listCustom(), []); assert.deepEqual(s.deletedViews(), ['tides']);
  assert.ok(s.restoreCustom('tides').undeleted); assert.equal(s.readCustom('tides'), '<p>13</p>'); assert.deepEqual(s.deletedViews(), []);
  assert.match(s.restoreCustom('nothing').error, /no deleted one/);
});
test('following a train: the screen goes back to what it showed before, and a train finishing is not an undo step', () => {
  const s = openStore(mkdtempSync(path.join(tmpdir(), 'gridboard-')));
  s.saveCustom('tides', '<p>x</p>'); s.update({ view: 'tides' }, 'view');
  const ends = { from: { crs: 'YRK', name: 'York' }, to: { crs: 'LDS', name: 'Leeds' } };
  assert.ok(s.follow(ends, 'follow').state); assert.equal(s.get().config.view, 'follow'); assert.equal(s.get().config.viewBefore, 'tides');
  s.follow({ ...ends, to: { crs: 'HGT', name: 'Harrogate' } }, 'follow another'); assert.equal(s.get().config.viewBefore, 'tides');
  s.unfollow(); assert.equal(s.get().config.view, 'tides'); assert.equal(s.get().config.follow, null); assert.equal(s.get().config.viewBefore, null);
  // The view it would go back to has since been deleted: the grid instead.
  s.follow(ends, 'follow'); s.deleteCustom('tides'); s.follow(ends, 'follow'); s.unfollow(); assert.equal(s.get().config.view, 'grid');
  // A finished train clears itself quietly: undo then reverses the owner's last change, not the display's.
  s.update({ theme: 'amber' }, 'theme'); s.follow(ends, 'follow'); const steps = s.get().history.length;
  s.unfollow('train finished', { quiet: true }); assert.equal(s.get().history.length, steps); assert.equal(s.get().config.follow, null);
  assert.equal(s.undo().undone, 'follow'); assert.equal(s.get().config.follow, null); assert.equal(s.get().config.theme, 'amber');
});
test('extension with the display switched off: still greets Claude, offers display_status, and says what to check', async () => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('node:net');
  const port = await new Promise((resolve) => { const n = createServer().listen(0, '127.0.0.1', () => { const { port } = n.address(); n.close(() => resolve(port)); }); }); // a port with nothing on it
  const run = (lines) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['extension/server/index.js'], { env: { ...process.env, GRIDBOARD_ADDRESS: `127.0.0.1:${port}`, GRIDBOARD_KEY: 'k', GRIDBOARD_CACHE: mkdtempSync(path.join(tmpdir(), 'gridboard-ext-')) } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => resolve(out.trim().split('\n').map((l) => JSON.parse(l))));
    p.stdin.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  });
  const r = await run([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'display_status', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'set_theme', arguments: { theme: 'light' } } },
  ]);
  assert.equal(r.length, 4);
  assert.ok(r[0].result.serverInfo); assert.match(r[0].result.instructions, /display_status/);
  assert.deepEqual(r[1].result.tools.map((t) => t.name), ['display_status']);
  assert.match(r[2].result.content[0].text, /127\.0\.0\.1/); assert.ok(!r[2].result.isError);
  assert.equal(r[3].result.isError, true); assert.match(r[3].result.content[0].text, /switch|wifi|wait/i);
});
test('months of running: the data cache keeps only what is still being asked for', async () => {
  const { cached, sweep } = await import('../server/sources.js');
  const day = 86400e3, t0 = Date.now(), real = Date.now;
  try {
    let size = 0;
    // A year of half-hours, each asked for under its own key (as the power map does), plus one key used throughout.
    for (let p = 0; p < 365 * 48; p++) {
      Date.now = () => t0 + p * 30 * 60e3;
      await cached(`test-pn:${p}`, 4 * 60e3, async () => new Array(100).fill(p));
      await cached('test-steady', 60e3, async () => p);
      size = Math.max(size, sweep(Date.now()));
    }
    assert.ok(size < 40, `cache grew to ${size}`);
    assert.equal((await cached('test-steady', 60e3, async () => 'x')).value !== undefined, true);
    Date.now = () => t0 + 366 * day; assert.ok(sweep(Date.now()) < 5);
  } finally { Date.now = real; }
});
test('live trains: activations are dropped a day after their day ends', async () => {
  const { applyTrust } = await import('../server/national.js');
  const state = { trains: new Map(), stanox: new Map([['1', ['YORK', 'York', 53.96, -1.09]]]), cancelled: new Set(), seen: new Set(), uids: new Map(), uidsBefore: new Map([['OLD', 'C99999']]) };
  applyTrust(state, { header: { msg_type: '0001' }, body: { train_id: '121A00MX21', train_uid: 'C12345 ' } });
  applyTrust(state, { header: { msg_type: '0003' }, body: { train_id: '121A00MX21', loc_stanox: '1' } });
  assert.equal(state.trains.get('121A00MX21').uid, 'C12345');
  applyTrust(state, { header: { msg_type: '0003' }, body: { train_id: 'OLD', loc_stanox: '1' } }); // activated yesterday, still running
  assert.equal(state.trains.get('OLD').uid, 'C99999');
});
test('night dimming: inside its hours (across midnight, UK time) the screen is dimmed; the backlight is set to match', async () => {
  const { brightnessAt } = await import('../public/shared.js');
  const c = { ...DEFAULT_CONFIG, night: { on: true, from: '22:30', to: '06:30', brightness: 25 } };
  assert.equal(brightnessAt(c, at('2026-12-21T23:00:00Z')), 25); assert.equal(brightnessAt(c, at('2026-12-21T03:00:00Z')), 25);
  assert.equal(brightnessAt(c, at('2026-12-21T06:30:00Z')), 100); assert.equal(brightnessAt(c, at('2026-12-21T12:00:00Z')), 100);
  assert.equal(brightnessAt(c, at('2026-07-01T21:45:00Z')), 25); // 22:45 in summer time
  assert.equal(brightnessAt({ ...c, night: { ...c.night, on: false } }, at('2026-12-21T23:00:00Z')), 100);
  assert.deepEqual(mergeConfig(c, { night: { brightness: 0 } }, []).config.night, { on: true, from: '22:30', to: '06:30', brightness: 0 });
  assert.match(mergeConfig(c, { night: { from: '25:00' } }, []).error, /HH:MM/); assert.match(mergeConfig(c, { night: { brightness: 140 } }, []).error, /percentage/);
  // A pretend panel: 31 steps of brightness, as the Touch Display 2 has.
  const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'gridboard-bl-')); mkdirSync(path.join(root, 'panel'));
  writeFileSync(path.join(root, 'panel', 'max_brightness'), '31\n'); writeFileSync(path.join(root, 'panel', 'brightness'), '31\n');
  process.env.GRIDBOARD_BACKLIGHT = root;
  const { dimNow, canDim } = await import('../server/screen.js');
  const read = () => readFileSync(path.join(root, 'panel', 'brightness'), 'utf8');
  assert.equal(canDim(), true);
  dimNow(25); assert.equal(read(), '8'); dimNow(1); assert.equal(read(), '1'); dimNow(0); assert.equal(read(), '0'); dimNow(100); assert.equal(read(), '31');
});
test('departure board from the timetable: advertised times, booked platforms, live lateness, trains that have left', async () => {
  const { departuresFrom } = await import('../server/schedule.js');
  const { timetableBoard } = await import('../server/board.js');
  const loc = (type, tiploc, extra) => ({ location_type: type, tiploc_code: tiploc, ...extra });
  const sch = (uid, head, locs) => JSON.stringify({ JsonScheduleV1: { CIF_train_uid: uid, CIF_stp_indicator: 'P', schedule_start_date: '2026-12-14', schedule_end_date: '2026-12-26', schedule_days_runs: '1111111', atoc_code: 'NT', transaction_type: 'Create', schedule_segment: { signalling_id: head, schedule_location: locs } } });
  const run = (dep, mid, arr, plat) => [loc('LO', 'SKPT', { departure: dep + 'H', public_departure: dep, platform: plat }), loc('LI', 'KEIGHLY', { arrival: mid, departure: mid, public_arrival: mid, public_departure: mid, platform: '2' }), loc('LT', 'LEEDS', { arrival: arr, public_arrival: arr, platform: '5' })];
  const freight = [loc('LO', 'SKPT', { departure: '1002' }), loc('LT', 'LEEDS', { arrival: '1040' })];
  const file = [sch('B1', '2H45', run('1000', '1010', '1030', '3')), sch('B2', '2H47', run('1030', '1040', '1100', '2')), sch('B3', '2H49', run('1100', '1110', '1130', 'DPL')), sch('B4', '6M11', freight), sch('B5', '2H51', run('1015', '1025', '1045', '12M'))].join('\n');
  const { all } = await readSchedules(Readable.from([gzipSync(file)]), ['2026-12-19']);
  sched.all = all; _index();
  const ten = Date.UTC(2026, 11, 19, 10, 0), station = { crs: 'SKI', name: 'Skipton' };
  const planned = departuresFrom('SKI', ten - 90 * 60e3, ten + 3 * 3600e3);
  assert.deepEqual(planned.map((p) => p.uid), ['B1', 'B5', 'B2', 'B3'], 'the freight train is not advertised');
  assert.deepEqual(planned[0].calls.map((c) => [c.name, c.crs]), [['Keighley', 'KEI'], ['Leeds', 'LDS']]);
  assert.equal(planned[0].due, ten, 'the advertised time, not the working one half a minute later');
  const start = planned[0].start;
  const live = { connected: true, cancelled: new Set(['B2']), by: new Map([
    ['B1', [{ late: 0, at: 1, start, seenAt: ten }]],                         // already at Keighley: gone
    ['B5', [{ late: 7, at: 0, start: planned[1].start, seenAt: ten }]],       // at Skipton, 7 late
  ]) };
  const b = timetableBoard({ station, rows: 6 }, ten + 2 * 60e3, planned, live);
  assert.equal(b.source, 'timetable'); assert.equal(b.sample, false);
  assert.deepEqual(b.services.map((s) => [s.due, s.expected, s.status, s.platform, s.destination]), [['10:15', '10:22', 'late', '12M', 'Leeds'], ['10:30', 'Cancelled', 'cancelled', '2', 'Leeds'], ['11:00', 'On time', 'ontime', '', 'Leeds']]);
  assert.deepEqual(b.services[0].calls.map((c) => c.time), ['10:32', '10:52'], 'calling times move with the lateness');
  assert.equal(timetableBoard({ station, destination: { crs: 'KEI', name: 'Keighley' }, rows: 6 }, ten, planned, live).services.length, 3);
  assert.equal(timetableBoard({ station, destination: { crs: 'YRK', name: 'York' }, rows: 6 }, ten, planned, live).services.length, 0);
  assert.equal(departuresFrom('ZZZ', ten, ten + 1), null);
  // Arrivals from the same timetable: where each comes from, the stops before, and none that are already in.
  const { arrivalsAt } = await import('../server/schedule.js');
  const due = arrivalsAt('LDS', ten - 90 * 60e3, ten + 3 * 3600e3), leeds = { crs: 'LDS', name: 'Leeds' };
  assert.deepEqual(due.map((p) => [p.uid, p.due - ten, p.platform]), [['B1', 30 * 60e3, '5'], ['B5', 45 * 60e3, '5'], ['B2', 60 * 60e3, '5'], ['B3', 90 * 60e3, '5']]);
  assert.deepEqual(due[0].calls.map((c) => c.name), ['Skipton', 'Keighley']);
  assert.deepEqual(arrivalsAt('SKI', ten - 90 * 60e3, ten + 3 * 3600e3), [], 'a train that starts here does not arrive');
  const on = { connected: true, cancelled: new Set(['B2']), by: new Map([['B1', [{ late: 0, at: 2, start, seenAt: ten }]], ['B5', [{ id: 'L5', late: 7, at: 1, start: due[1].start, seenAt: ten }]]]) };
  const ab = timetableBoard({ station: leeds, rows: 6, arriving: true }, ten + 29 * 60e3, due, on);
  assert.equal(ab.board, 'arrivals');
  assert.deepEqual(ab.services.map((s) => [s.due, s.expected, s.origin, s.plan]), [['10:45', '10:52', 'Skipton', 'B5|2026-12-19'], ['11:00', 'Cancelled', 'Skipton', 'B2|2026-12-19'], ['11:30', 'On time', 'Skipton', 'B3|2026-12-19']]);
  // Following one of them: its timetable until it reports, then the live train; nothing once it is over.
  const { plannedJourney } = await import('../server/board.js'), { plannedTrain } = await import('../server/schedule.js');
  const run3 = plannedJourney('B3|2026-12-19', ten, plannedTrain('B3|2026-12-19'), on);
  assert.equal(run3.title, '11:00 Skipton to Leeds'); assert.equal(run3.seen, false); assert.equal(run3.calls.length, 3);
  assert.equal(plannedJourney('B5|2026-12-19', ten, plannedTrain('B5|2026-12-19'), on, (id) => id), 'L5');
  assert.equal(plannedJourney('B3|2026-12-19', ten + 2 * 3600e3, plannedTrain('B3|2026-12-19'), on), null); assert.equal(plannedTrain('B3|2020-01-01'), null);
  assert.deepEqual(mergeConfig(DEFAULT_CONFIG, { follow: { plan: 'C12345|2026-12-19' } }).config.follow, { plan: 'C12345|2026-12-19' });
  assert.match(mergeConfig(DEFAULT_CONFIG, { board: 'both' }).error, /arrivals/);
});
test('Europe: each source read, one figure per border, live over old, arrows the way power goes', async () => {
  const { parsePower, parseFlows, parseNordic, parseFrance, parseDanish, britain, combine } = await import('../server/europe.js');
  const now = Date.UTC(2026, 11, 21, 21, 0), ago = (h) => new Date(now - h * 3600e3).toISOString();
  const series = ['Nuclear', 'Fossil brown coal / lignite', 'Fossil hard coal', 'Hydro pumped storage', 'Hydro pumped storage consumption', 'Load', 'Cross border electricity trading'].map((name, i) => ({ id: 's' + i, name }));
  const row = (h, v) => ({ timestamp: ago(h), values: Object.fromEntries(v.map((x, i) => ['s' + i, x])) });
  const de = parsePower({ series, data: [row(4, [1, 1, 1, 1, 1, 1, 1]), row(3, [0, 9000, 6000, 300, -140, 60000, 7000]), row(2, [null, null, null, null, null, 61000, null])] });
  assert.equal(de.at, now - 3 * 3600e3, 'a row only part filled in is not used');
  assert.deepEqual([de.demandMw, de.genMw, de.mix.map((m) => m.key)], [60000, 15300, ['coal', 'storage']]);
  assert.equal(parsePower({ series, data: [] }), null);
  const flows = parseFlows('de', { unit: 'GW', series: [{ id: 'a', name: 'Denmark' }, { id: 'b', name: 'Czech Republic' }, { id: 'sum', name: 'sum' }], data: [{ timestamp: ago(3), values: { a: 0.58, b: -2, sum: -1.4 } }, { timestamp: ago(2), values: { a: null, b: null, sum: null } }] });
  assert.deepEqual(flows.map((f) => [f.from, f.to, f.mw]), [['dk', 'de', 580], ['cz', 'de', -2000]]);
  const nordic = parseNordic({ MeasuredAt: now, ProductionData: [{ countryCode: null }, { countryCode: 'DK', value: '2 397' }], ConsumptionData: [{ countryCode: 'DK', value: '4 969' }], NetExchangeData: [{ countryCode: 'DK', value: '2 571' }] });
  assert.deepEqual(nordic.get('dk'), { at: now, genMw: 2397, demandMw: 4969, netMw: 2571 });
  const reading = (gen, hydro) => parseNordic({ MeasuredAt: now, ProductionData: [{ countryCode: 'NO', value: gen }], ConsumptionData: [{ countryCode: 'NO', value: '18 324' }], NetExchangeData: [], HydroData: [{ countryCode: 'NO', value: hydro }] }).size;
  assert.deepEqual([reading('19 010', '18 500'), reading('1 231', '1 200'), reading('12 000', '18 500')], [1, 0, 0], 'a broken reading is dropped');
  const danish = parseDanish({ Minutes1UTC: '2026-12-21T20:59:00', Exchange_Sum: 1, Exchange_DK1_DK2: 5, Exchange_DK1_DE: -700, Exchange_DK2_DE: -159, Exchange_Bornholm_SE: 15 });
  assert.deepEqual(danish.map((f) => [f.from, f.mw]), [['de', -859], ['se', 15]]);
  const gb = britain({ totalMw: 40000, exportsMw: 0, dataAt: ago(0), mix: [{ key: 'gas', mw: 37000 }, { key: 'imports', mw: 3000 }], interconnectors: [{ country: 'France', mw: 3000 }] });
  assert.deepEqual([gb.country.genMw, gb.country.demandMw, gb.country.netMw], [37000, 40000, 3000]);
  const fr = parseFrance({ date_heure: ago(0), consommation: 59206, ech_physiques: -12444, nucleaire: 49244 });
  const e = combine({ power: new Map([['de', de], ['pl', { ...de, at: now - 20 * 3600e3 }]]), flows, nordic, france: fr, danish, gb }, now);
  const f = e.flows.find((x) => x.from === 'dk' && x.to === 'de'); assert.deepEqual([f.mw, f.live], [859, true], 'the live figure replaces the old one');
  assert.equal(e.flows.filter((x) => [x.from, x.to].sort().join() === 'de,dk').length, 1);
  assert.ok(e.flows.every((x) => x.mw >= 0));
  const later = combine({ power: new Map(), flows: [], nordic }, now + 73 * 60e3).countries.find((c) => c.code === 'dk');
  assert.deepEqual([later.live, later.demandMw], [false, 4969], 'an hour old is shown, but not called live');
  const at = (code) => e.countries.find((c) => c.code === code);
  assert.deepEqual([at('de').live, at('de').netMw], [false, -1141]); assert.equal(at('fr').netMw, -12444); assert.equal(at('dk').live, true);
  assert.equal(at('pl'), undefined, 'figures from yesterday are not shown');
  assert.ok(mergeConfig(DEFAULT_CONFIG, { rotateViews: ['grid', 'europe'] }).config);
});

test('every built-in view is in the menu once, with a name', async () => {
  const { MENU, VIEWS, VIEW_NAMES } = await import('../public/shared.js');
  assert.deepEqual(MENU.flatMap((g) => g.views).sort(), [...VIEWS].sort());
  for (const v of VIEWS) assert.ok(VIEW_NAMES[v]);
  for (const g of MENU) assert.ok(g.views.includes(g.first));
});
test('a border that has not reported yet is not taken for an idle one', async () => {
  const { parseFlows } = await import('../server/europe.js'), at = (i) => new Date(Date.UTC(2026, 11, 21, 6) + i * 15 * 60e3).toISOString();
  const run = (v) => parseFlows('fr', { unit: 'GW', series: [{ id: 'x', name: 'Italy' }], data: v.map((x, i) => ({ timestamp: at(i), values: { x } })) })[0];
  const late = run([-3, -3.4, 0, 0]); assert.equal(late.mw, -3400); assert.equal(late.at, Date.parse(at(1)));
  assert.equal(run([-3, ...Array(12).fill(0)]).mw, 0); assert.equal(run([0, 0, 0]).mw, 0); assert.equal(run([-3, 1.2]).mw, 1200);
});
test('a country Grid: its own mix with net imports, carbon, 24 hours, and which mains frequency it shares', async () => {
  const { parsePower, gridOf, combine, zoneOf, thin, gramsOf } = await import('../server/europe.js');
  const now = Date.UTC(2026, 11, 21, 21), names = ['Fossil gas', 'Wind onshore', 'Solar', 'Load', 'Cross border electricity trading', 'Renewable share of load'];
  const j = { series: names.map((name, i) => ({ id: 's' + i, name })), data: Array.from({ length: 112 }, (_, i) => ({ timestamp: new Date(now - (28 - i / 4) * 3600e3).toISOString(), values: { s0: 3000, s1: 1000 + i, s2: 0, s3: 5000, s4: i % 2 ? 900 : -50, s5: 20 } })) };
  const p = parsePower(j); assert.ok(p.history.length >= 47 && p.history.length <= 49 && p.history.at(-1).t - p.history[0].t <= 24 * 3600e3); assert.ok(p.history.every((h) => !('solar' in h) && h.gas === 3000));
  const snap = combine({ power: new Map([['es', p]]), flows: [{ from: 'fr', to: 'es', mw: 800, at: now - 3600e3 }] }, now), g = gridOf('es', snap, p, null);
  assert.equal(g.demandMw, 5000); assert.ok(g.scheduled && g.netMw === 900); assert.equal(g.mix.find((m) => m.key === 'imports').mw, 900); assert.ok(Math.abs(g.mix.reduce((s, m) => s + m.pct, 0) - 100) < 1e-6);
  const live = gridOf('es', { ...snap, countries: snap.countries.map((c) => (c.code === 'es' ? { ...c, at: now + 3600e3, live: true, netMw: -700 } : c)) }, p, null);
  assert.ok(live.netMw === -700 && !live.scheduled && live.mix.find((m) => m.key === 'imports').mw === 900);
  assert.deepEqual(g.interconnectors.map((i) => [i.country, i.mw]), [['France', 800]]);
  assert.equal(g.carbon.national.estimate, Math.round((3000 * 394) / 4111)); assert.equal(gramsOf([]), null); assert.equal(gridOf('xx', snap, null, null), null);
  assert.deepEqual(['fr', 'ee', 'no', 'ie', 'gb', 'zz'].map(zoneOf), ['continental', 'continental', 'nordic', null, null, null]);
  const { joinHz } = await import('../server/europe.js'), hz = (a, n) => Array.from({ length: n }, (_, i) => ({ t: 1e9 + (a + i) * 1000, hz: 50 }));
  const one = joinHz([], hz(0, 61), 0), two = joinHz(one, hz(40, 61), 0); assert.ok(two.length > one.length && two.every((p, i) => !i || p.t > two[i - 1].t)); assert.equal(joinHz(two, hz(900, 61), 0)[0].t, 1e9 + 900e3);
  assert.deepEqual(thin([{ t: 0, hz: 50 }, { t: 1, hz: 50 }, { t: 15e3, hz: 0 }, { t: 16e3, hz: 50.01 }, { t: 17e3, hz: 49.99 }].map((x) => ({ ...x, t: x.t + 1e6 }))).map((x) => x.hz), [50, 50.01, 49.99]);
});
test('the country shown is a code, and Britain has its own screens', () => {
  assert.equal(mergeConfig(DEFAULT_CONFIG, { view: 'country', country: 'es' }).config.country, 'es');
  for (const bad of ['gb', 'Spain', '', 7]) assert.ok(mergeConfig(DEFAULT_CONFIG, { country: bad }).error);
});
test('globe: a tap finds the place that was drawn there, and night falls on the right side', async () => {
  const { turner, placeAt, direction, sunAt, prepWorld } = await import('../public/globe.js');
  for (const cam of [{ lat: 28, lon: 10 }, { lat: -40, lon: 175 }]) for (const [lat, lon] of [[51.5, -0.1], [48.9, 2.4], [-33.9, 151.2], [-41, 174]]) {
    const v = turner(cam)(...direction(lat, lon), [0, 0, 0]); if (v[2] < 0.05) continue;
    const p = placeAt(cam, v[0], v[1]); assert.ok(Math.abs(p.lat - lat) < 1e-6 && Math.abs(((p.lon - lon + 540) % 360) - 180) < 1e-6, `${lat},${lon}`);
  }
  assert.equal(placeAt({ lat: 0, lon: 0 }, 0.9, 0.9), null);
  const noon = sunAt(Date.UTC(2026, 11, 21, 12)), june = sunAt(Date.UTC(2026, 5, 21, 0));
  assert.ok(Math.abs(noon.lat + 23.4) < 0.2 && Math.abs(noon.lon) < 1.5, 'midwinter noon at Greenwich'); assert.ok(Math.abs(june.lat - 23.4) < 0.2 && Math.abs(june.lon) > 178, 'midsummer midnight');
  const [w] = prepWorld([{ id: 'x', name: 'X', rings: [[0, 0, 0, 10, 10, 10, 10, 0]] }]); assert.ok(w.rings[0].reach > 0.1 && w.rings[0].reach < 0.2);
});
test('departure board: long station names are shortened, never cut off', async () => {
  const { boardName } = await import('../public/shared.js');
  const { readFileSync } = await import('node:fs');
  for (const [name, want] of [['Leeds', 'Leeds'], ['London Kings Cross', 'London Kings X'], ['Manchester Piccadilly', 'Manchester Picc'], ['Sheffield via Pontefract Baghill', 'Sheffield'],
    ['Bradford Forster Square', "B'ford Forster Sq"], ['Birmingham New Street', 'Birmingham New St'], ['Leeds via York', 'Leeds via York'], ['', '']]) assert.equal(boardName(name, 17), want);
  assert.notEqual(boardName('Wakefield Westgate', 17), boardName('Wakefield Kirkgate', 17));
  const all = JSON.parse(readFileSync(new URL('../server/data/stations-geo.json', import.meta.url)));
  for (const s of Array.isArray(all) ? all : Object.values(all)[0]) { const b = boardName(s[1], 17); assert.ok(b && b.length <= 17, `${s[1]}: ${b}`); }
});

test('what the trains have reported survives a restart', async () => {
  const { packReports, unpackReports, GEO, dayStart } = await import('../server/national.js');
  const now = Date.UTC(2026, 11, 22, 19, 30), day = Date.UTC(2026, 11, 22), [a, b] = GEO;
  const route = [a, b].map((g, i) => ({ name: g[1], lat: g[2], lon: g[3], stop: true, t: now + i * 600e3 })), plan = { uid: 'C1', headcode: '2H27', route };
  assert.equal(dayStart(now + 137), day); assert.equal(dayStart(now + 60411), day); // the same midnight at every moment of the day
  const fresh = (match) => ({ trains: new Map(), cancelled: new Set(), seen: new Set(), slots: new Map(), yesterday: new Map(), day: 0, match });
  const before = { ...fresh(), day, uids: new Map([['x', 'C1']]), cancelled: new Set(['z']), slots: new Map([[3, { passenger: 5, freight: 1 }]]) };
  before.trains.set('x', { lat: a[2], lon: a[3], late: 4, seenAt: now, headcode: '2H27', uid: 'C1', place: a[1], plan, anchor: { i: 0, t: now, from: now } });
  before.trains.set('y', { lat: b[2], lon: b[3], late: 0, seenAt: now, headcode: '1A01', uid: null, place: b[1] });
  const saved = JSON.parse(JSON.stringify(packReports(before, now))); assert.ok(!JSON.stringify(saved).includes('route'));
  const after = fresh((q) => (q.uid === 'C1' && q.tiploc === a[0] ? plan : null)); assert.equal(unpackReports(after, saved, now + 20e3), true);
  assert.deepEqual(after.trains.get('x'), before.trains.get('x')); assert.deepEqual(after.trains.get('y'), before.trains.get('y'));
  assert.equal(after.uids.get('x'), 'C1'); assert.ok(after.cancelled.has('z')); assert.equal(after.slots.get(3).passenger, 5);
  // Its timetable gone: the train is kept at its last report, without a place along a timetable.
  const lost = fresh(() => null); unpackReports(lost, saved, now); assert.equal(lost.trains.get('x').anchor, undefined);
  // Off for an hour: the day's counts, but not the trains. Another day: nothing.
  const later = fresh(() => plan); unpackReports(later, saved, now + 3600e3); assert.equal(later.trains.size, 0); assert.ok(later.cancelled.has('z'));
  assert.equal(unpackReports(fresh(), saved, now + 86400e3), false);
});

test('cancelled today counts only trains the public could have caught, and only today\'s', async () => {
  const { passengerDay, applyTrust } = await import('../server/national.js');
  const now = Date.UTC(2026, 11, 23, 8, 40), ads = new Set(['P1', 'P2', 'P3']);
  const st = { trains: new Map(), stanox: new Map(), cancelled: new Set(), seen: new Set(), uids: new Map([['171A01MP23', 'P1'], ['172A02MP23', 'P2'], ['175Q03MP23', 'E1'], ['171A03MP22', 'P3']]), advertised: () => ads };
  const say = (type, id) => applyTrust(st, { header: { msg_type: type }, body: { train_id: id } }, now);
  for (const id of ['171A01MP23', '175Q03MP23', '171A03MP22', '656X99MP23']) say('0002', id); // a passenger train, an empty one, yesterday's, freight
  st.seen.add('172A02MP23'); st.seen.add('171A01MP23'); // one that ran, and the cancelled one seen before it was stopped short
  assert.deepEqual(passengerDay(st, now), { cancelledToday: 1, seenToday: 2 });
  say('0005', '171A01MP23'); assert.equal(passengerDay(st, now).cancelledToday, 0); // reinstated
  assert.equal(passengerDay({ ...st, advertised: () => null }, now).cancelledToday, null); // no timetable: not known, not 0
});

test('the screen last chosen stays, through a restart and through undoing something else', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gridboard-')), s = openStore(dir);
  assert.equal(s.get().config.view, 'grid'); // a new display does not switch by itself
  s.update({ view: 'auto' }, 'take turns'); s.update({ theme: 'amber' }, 'theme'); const steps = s.get().history.length;
  assert.ok(s.choose('trains').state); assert.equal(s.get().history.length, steps); assert.equal(openStore(dir).get().config.view, 'trains');
  assert.equal(s.undo().undone, 'theme'); assert.equal(s.get().config.theme, 'dark'); assert.equal(s.get().config.view, 'trains');
  s.choose('countrygrid', 'de'); assert.equal(s.get().config.country, 'de'); assert.match(s.choose('nonsense').error, /Unknown view/);
  // Back to the followed train from the menu: when it finishes, the screen chosen before it returns.
  const ends = { from: { crs: 'YRK', name: 'York' }, to: { crs: 'LDS', name: 'Leeds' } };
  s.follow(ends, 'follow'); s.choose('steam'); s.choose('follow'); s.unfollow(); assert.equal(s.get().config.view, 'steam');
  s.follow(ends, 'follow'); s.choose('trains'); s.unfollow(); assert.equal(s.get().config.view, 'trains');
});
