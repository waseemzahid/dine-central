import { badRequest } from './errors.js';

const DAY = 24 * 60 * 60 * 1000;

/** How far `timeZone` is ahead of UTC at a moment, in ms (Asia/Karachi: +5h). */
function offsetMs(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

/** Midnight to midnight of a calendar date in the restaurant's time zone, as UTC instants. */
export function dayRange(date: string, timeZone: string): { from: Date; to: Date } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw badRequest('Date must look like 2026-12-05');
  const midnightUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const start = (t: number) => t - offsetMs(new Date(t), timeZone);
  return { from: new Date(start(midnightUtc)), to: new Date(start(midnightUtc + DAY)) };
}

/** Today's date (YYYY-MM-DD) in the restaurant's time zone. */
export function today(timeZone: string, at = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
}
