// A departure board without National Rail's own service: the timetable of every train (Network Rail's SCHEDULE
// feed, server/schedule.js) filtered to one station, with each train's lateness from the live train-movements feed
// (server/national.js). Used when there is no Rail Data Marketplace key, or that service cannot be reached.
//
// What it cannot know, and National Rail's board can: a platform changed on the day, the reason for a delay, the
// number of coaches, and a forecast for a train that has not yet started. Times here are the advertised time plus
// how late the train was at its last report.
import { departuresFrom, arrivalsAt, plannedTrain } from './schedule.js';
import { liveByUid, operatorName, trainJourney } from './national.js';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hhmm = (ms) => clock.format(ms);
// 4, 12M or A. At small stations the timetable may name the track instead (DPL, URL, SGL): no use to a passenger.
const PLATFORM = /^(\d{1,2}[A-Z]?|[A-Z])$/;

// → the same shape as normaliseBoard (server/trains.js), with source: 'timetable'; null if no timetable is held.
// With arriving, the trains due in instead: each has its origin, and `calls` are the stops before this one.
export function timetableBoard({ station, destination, rows = 6, arriving = false }, now = Date.now(), planned = (arriving ? arrivalsAt : departuresFrom)(station.crs, now - 90 * 60e3, now + 3 * 3600e3), live = liveByUid()) {
  if (!planned) return null;
  const services = [];
  for (const p of planned) {
    if (destination && !p.calls.some((c) => c.crs === destination.crs)) continue;
    // The same schedule number runs every day: the live train is this one only if its timetable starts when ours does.
    const l = (live.by.get(p.uid) || []).find((x) => x.start == null || Math.abs(x.start - p.start) < 3 * 3600e3);
    const cancelled = live.cancelled.has(p.uid) && !l && p.start > now - 20 * 3600e3 && new Date(p.start).toDateString() === new Date(now).toDateString();
    if (l && l.at != null && (l.at > p.i || (arriving && l.at === p.i))) continue; // reported further along: it has left (or, for arrivals, reported here: it is in)
    const late = l ? l.late : 0, expected = p.due + late * 60e3;
    if (!cancelled && expected < now - 60e3 && !(l && l.at != null && l.at < p.i && now - l.seenAt < 30 * 60e3)) continue; // gone, or never heard of and past its time
    if (cancelled && p.due < now - 5 * 60e3) continue;
    if (p.due > now + 2 * 3600e3 && services.length) continue;
    const running = l && l.at != null && l.at < p.i && expected < now; // overdue but known to be on its way
    services.push({
      due: hhmm(p.due), expected: cancelled ? 'Cancelled' : late >= 1 || running ? hhmm(Math.max(expected, running ? now + 60e3 : 0)) : 'On time',
      status: cancelled ? 'cancelled' : late >= 1 || running ? 'late' : 'ontime',
      ...(arriving ? { origin: p.calls[0].name, destination: station.name, plan: `${p.uid}|${p.date}` } : { destination: p.calls.at(-1).name }), platform: PLATFORM.test(p.platform) ? p.platform : '', operator: operatorName(p.atoc), coaches: null, reason: '',
      calls: p.calls.map((c) => ({ name: c.name, crs: c.crs, time: hhmm(c.t + (cancelled ? 0 : late * 60e3)) })),
    });
    if (services.length >= rows) break;
  }
  return { station, board: arriving ? 'arrivals' : 'departures', generatedAt: new Date(now).toISOString(), services, messages: [], sample: false, source: 'timetable', liveDelays: !!live.connected };
}

// The whole journey of one train off the board, for the follow screen. Once it reports live, that is what is shown;
// before that (it has not set off, or the display has only just started listening) its timetable, marked as such.
// null when it has finished, or is not in the timetable held.
export function plannedJourney(key, now = Date.now(), plan = plannedTrain(key), live = liveByUid(), running = trainJourney) {
  if (!plan) return null;
  const first = plan.route[0], last = plan.route.at(-1), l = (live.by.get(plan.uid) || []).find((x) => x.start == null || Math.abs(x.start - first.t) < 3 * 3600e3);
  if (l?.at != null) return running(l.id, now);
  const late = Math.max(0, l?.late || 0); if (now > last.t + late * 60e3 + 90e3) return null;
  return { key, title: `${hhmm(first.t)} ${first.name} to ${last.name}`, headcode: plan.headcode, operator: operatorName(plan.atoc) || null, lateMin: late, seen: false,
    calls: plan.route.map((c) => ({ name: c.name, lat: c.lat, lon: c.lon, stop: c.stop, t: c.t + late * 60e3 })) };
}
