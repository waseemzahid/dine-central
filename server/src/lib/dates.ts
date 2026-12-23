import { badRequest } from './errors.js';
import { prisma } from './prisma.js';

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

const MIN = 60 * 1000;
/** A moment so many minutes after midnight of `date` in restaurant time. */
export const atMinute = (date: string, minute: number, timeZone: string) =>
  new Date(dayRange(date, timeZone).from.getTime() + minute * MIN);

/** "6:30 PM" in restaurant time, for messages and the activity log. */
export const clockText = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .format(at)
    .replace(/\s/g, ' '); // newer Node versions put a narrow no-break space before AM / PM

/** Which clock the restaurant lives by. */
export async function timezoneOf(restaurantId: string) {
  const s = await prisma.restaurantSettings.findUnique({
    where: { restaurantId },
    select: { timezone: true },
  });
  return s?.timezone ?? 'Europe/London';
}
