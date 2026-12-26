import { minToTime } from '@dine/shared';
import { useEffect, useState } from 'react';
import { post } from '../lib/api';
import { Icon } from './icons';
import { tr, dateLocale } from '../lib/i18n';

interface ClockCard {
  name: string;
  role: string;
  clockedInAt: string | null;
  today: string;
  shifts: { id: string; date: string; startMin: number; endMin: number; note: string | null }[];
}

const time = (d: string | Date) =>
  new Date(d).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });
const dayName = (date: string, today: string) =>
  date === today
    ? 'Today'
    : new Date(`${date}T12:00:00`).toLocaleDateString(dateLocale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      });
const worked = (ms: number) => `${Math.floor(ms / 3600_000)} h ${Math.floor(ms / 60_000) % 60} min`;

/**
 * Clock in and out (Day 27), right after the PIN and without signing in to the till. Also shows
 * the person's shifts of the coming week.
 */
export function ClockPanel(props: { slug: string; pin: string; onDone: () => void }) {
  const [card, setCard] = useState<ClockCard | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { slug, pin, onDone } = props;

  useEffect(() => {
    let live = true;
    post<ClockCard>('/attendance/lookup', { restaurantSlug: slug, pin })
      .then((c) => live && setCard(c))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [slug, pin]);

  // The next person should not find this one's card: back to the PIN pad by itself.
  useEffect(() => {
    const t = setTimeout(onDone, done || error ? 5_000 : 30_000);
    return () => clearTimeout(t);
  }, [done, error, onDone]);

  async function clock(action: 'IN' | 'OUT') {
    setBusy(true);
    try {
      const r = await post<ClockCard & { clockIn: string; clockOut: string | null }>(
        '/attendance/clock',
        { restaurantSlug: slug, pin, action },
      );
      setDone(
        r.clockOut
          ? `Clocked out at ${time(r.clockOut)}. You worked ${worked(Date.parse(r.clockOut) - Date.parse(r.clockIn))}.`
          : `Clocked in at ${time(r.clockIn)}. Have a good shift.`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (error)
    return (
      <div className="mt-8 text-center">
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 font-medium text-red-700">
          {error}
        </p>
        <button onClick={onDone} className="mt-4 min-h-12 px-6 font-semibold text-brand-600">
          {tr('Try again')}
        </button>
      </div>
    );
  if (!card) return <div className="mt-8 h-72 animate-pulse rounded-3xl bg-sand" />;
  const at = card.clockedInAt;
  return (
    <div className="mt-6 animate-rise rounded-[28px] bg-white p-6 shadow-card ring-1 ring-line">
      <p className="text-2xl font-extrabold tracking-tight">{card.name}</p>
      <p className="text-sm text-muted">
        {at && !done
          ? tr('At work since {0}, {1}', [time(at), worked(Date.now() - Date.parse(at))])
          : card.role[0] + card.role.slice(1).toLowerCase()}
      </p>
      {done ? (
        <div className="mt-5 flex items-center gap-3 rounded-2xl bg-emerald-50 p-4 font-semibold text-emerald-900">
          <Icon name="check" size={24} className="shrink-0" />
          {done}
        </div>
      ) : (
        <button
          disabled={busy}
          onClick={() => void clock(at ? 'OUT' : 'IN')}
          className={`mt-5 flex min-h-16 w-full items-center justify-center gap-2 rounded-2xl text-xl font-extrabold text-white transition active:scale-[.99] disabled:opacity-50 ${
            at ? 'bg-ink' : 'bg-brand-600 shadow-ember'
          }`}
        >
          <Icon name="clock" size={22} /> {at ? tr('Clock out') : tr('Clock in')}
        </button>
      )}
      <p className="mt-6 text-sm font-bold">{tr('Your next 7 days')}</p>
      {card.shifts.length === 0 && (
        <p className="mt-1 text-sm text-muted">{tr('Nothing planned yet.')}</p>
      )}
      <ul className="num mt-1 divide-y divide-line text-sm">
        {card.shifts.map((s) => (
          <li key={s.id} className="flex justify-between gap-3 py-2">
            <span className={s.date === card.today ? 'font-bold' : ''}>
              {dayName(s.date, card.today)}
              {s.note && <span className="font-normal text-muted"> · {s.note}</span>}
            </span>
            <b>
              {minToTime(s.startMin)} – {minToTime(s.endMin)}
            </b>
          </li>
        ))}
      </ul>
      <button onClick={onDone} className="mt-4 min-h-11 w-full font-semibold text-muted">
        {done ? tr('Done') : tr('Not me')}
      </button>
    </div>
  );
}
