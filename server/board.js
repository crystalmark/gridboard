// A departure board without National Rail's own service: the timetable of every train (Network Rail's SCHEDULE
// feed, server/schedule.js) filtered to one station, with each train's lateness from the live train-movements feed
// (server/national.js). Used when there is no Rail Data Marketplace key, or that service cannot be reached.
//
// What it cannot know, and National Rail's board can: a platform changed on the day, the reason for a delay, the
// number of coaches, and a forecast for a train that has not yet started. Times here are the advertised time plus
// how late the train was at its last report.
import { departuresFrom } from './schedule.js';
import { liveByUid, operatorName } from './national.js';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hhmm = (ms) => clock.format(ms);
// 4, 12M or A. At small stations the timetable may name the track instead (DPL, URL, SGL): no use to a passenger.
const PLATFORM = /^(\d{1,2}[A-Z]?|[A-Z])$/;

// → the same shape as normaliseBoard (server/trains.js), with source: 'timetable'; null if no timetable is held.
export function timetableBoard({ station, destination, rows = 6 }, now = Date.now(), planned = departuresFrom(station.crs, now - 90 * 60e3, now + 3 * 3600e3), live = liveByUid()) {
  if (!planned) return null;
  const services = [];
  for (const p of planned) {
    if (destination && !p.calls.some((c) => c.crs === destination.crs)) continue;
    // The same schedule number runs every day: the live train is this one only if its timetable starts when ours does.
    const l = (live.by.get(p.uid) || []).find((x) => x.start == null || Math.abs(x.start - p.start) < 3 * 3600e3);
    const cancelled = live.cancelled.has(p.uid) && !l && p.start > now - 20 * 3600e3 && new Date(p.start).toDateString() === new Date(now).toDateString();
    if (l && l.at != null && l.at > p.i) continue;                     // reported further along: it has left
    const late = l ? l.late : 0, expected = p.due + late * 60e3;
    if (!cancelled && expected < now - 60e3 && !(l && l.at != null && l.at < p.i && now - l.seenAt < 30 * 60e3)) continue; // gone, or never heard of and past its time
    if (cancelled && p.due < now - 5 * 60e3) continue;
    if (p.due > now + 2 * 3600e3 && services.length) continue;
    const running = l && l.at != null && l.at < p.i && expected < now; // overdue but known to be on its way
    services.push({
      due: hhmm(p.due), expected: cancelled ? 'Cancelled' : late >= 1 || running ? hhmm(Math.max(expected, running ? now + 60e3 : 0)) : 'On time',
      status: cancelled ? 'cancelled' : late >= 1 || running ? 'late' : 'ontime',
      destination: p.calls.at(-1).name, platform: PLATFORM.test(p.platform) ? p.platform : '', operator: operatorName(p.atoc), coaches: null, reason: '',
      calls: p.calls.map((c) => ({ name: c.name, crs: c.crs, time: hhmm(c.t + (cancelled ? 0 : late * 60e3)) })),
    });
    if (services.length >= rows) break;
  }
  return { station, generatedAt: new Date(now).toISOString(), services, messages: [], sample: false, source: 'timetable', liveDelays: !!live.connected };
}
