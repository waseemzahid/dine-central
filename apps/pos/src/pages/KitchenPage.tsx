import { KITCHEN_ROLES, type KitchenStep } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon, type IconName } from '../components/icons';
import { printKot } from '../lib/print';
import { SoldOutSheet } from '../components/pos/SoldOutSheet';
import { Toasts, toast } from '../components/pos/Toasts';
import { initials } from '../components/ui';
import { patch, post } from '../lib/api';
import { useCan } from '../lib/billing';
import { AllergyNote } from '../components/pos/GuestPanel';
import { clock as timeOfDay } from '../lib/board';
import { orderPlace, useKots, type Kot } from '../lib/orders';
import { onLive, upsertKot, useLive } from '../lib/realtime';
import { useSession } from '../lib/session';
import { chimeNewTicket, soundReady, unlockSound } from '../lib/sound';
import { Logo } from '../components/Logo';
import { tr, dateLocale } from '../lib/i18n';
import { LanguagePicker } from '../components/LanguagePicker';

/** Minutes after which a ticket counts as running late (amber at WARN, red at LATE). */
const WARN_MIN = 10;
const LATE_MIN = 15;

type Filter = 'ALL' | 'NEW' | 'PREPARING' | 'READY' | 'DONE';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'ALL', label: tr('All') },
  { id: 'NEW', label: tr('New') },
  { id: 'PREPARING', label: tr('Cooking') },
  { id: 'READY', label: tr('Ready') },
  { id: 'DONE', label: tr('Done') },
];

const BAND: Record<string, { cls: string; label: string; icon: IconName }> = {
  NEW: { cls: 'bg-brand-600', label: tr('New'), icon: 'bell' },
  PREPARING: { cls: 'bg-amber-500', label: tr('Cooking'), icon: 'flame' },
  READY: { cls: 'bg-emerald-600', label: tr('Ready'), icon: 'check' },
  SERVED: { cls: 'bg-stone-500', label: tr('Served'), icon: 'check' },
  VOIDED: { cls: 'bg-red-700', label: tr('Voided'), icon: 'ban' },
};

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return m >= 60
    ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });

/**
 * Day 10: the Kitchen Display. Tickets arrive live with a chime, oldest first, with a timer
 * that turns red when food runs late. Tap a dish to mark it ready, or move the whole ticket
 * New → Cooking → Ready → Served. Every tap goes straight back to the waiters' tills.
 */
export function KitchenPage() {
  const session = useSession((s) => s.session);
  const qc = useQueryClient();
  const active = useKots('active');
  const done = useKots('done');
  const online = useLive((s) => s.online);
  const now = useNow(1000);
  const canSoldOut = useCan('menu.soldOut');
  const [soldOut, setSoldOut] = useState(false);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [sound, setSound] = useState(() => localStorage.getItem('kds-sound') !== 'off');
  const [started, setStarted] = useState(soundReady);
  const [fresh, setFresh] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  // New ticket: chime and glow for a few seconds.
  useEffect(
    () =>
      onLive('kot:new', (k) => {
        if (sound) chimeNewTicket();
        setFresh((f) => [...f, k.id]);
        setTimeout(() => setFresh((f) => f.filter((id) => id !== k.id)), 8000);
      }),
    [sound],
  );

  const tickets = active.data ?? [];
  const counts = {
    ALL: tickets.length,
    NEW: tickets.filter((k) => k.status === 'NEW').length,
    PREPARING: tickets.filter((k) => k.status === 'PREPARING').length,
    READY: tickets.filter((k) => k.status === 'READY').length,
    DONE: done.data?.length ?? 0,
  };
  const late = tickets.filter(
    (k) => k.status !== 'READY' && now - new Date(k.createdAt).getTime() > LATE_MIN * 60_000,
  ).length;
  const shown =
    filter === 'DONE'
      ? (done.data ?? [])
      : filter === 'ALL'
        ? tickets
        : tickets.filter((k) => k.status === filter);

  // Average time from ticket to ready, over tickets served in the last 3 hours.
  const avgMin = useMemo(() => {
    const times = (done.data ?? [])
      .filter((k) => k.readyAt)
      .map((k) => new Date(k.readyAt!).getTime() - new Date(k.createdAt).getTime());
    return times.length
      ? Math.round(times.reduce((a, b) => a + b, 0) / times.length / 60_000)
      : null;
  }, [done.data]);

  async function move(path: string, status: KitchenStep, key: string) {
    setBusy(key);
    try {
      upsertKot(qc, await patch<Kot>(path, { status }));
      void qc.invalidateQueries({ queryKey: ['kots', 'done'] });
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  function toggleSound() {
    const next = !sound;
    setSound(next);
    localStorage.setItem('kds-sound', next ? 'on' : 'off');
    if (next) {
      unlockSound();
      chimeNewTicket();
    }
  }

  if (session && !(KITCHEN_ROLES as readonly string[]).includes(session.user.role)) {
    return (
      <p className="p-10 text-center">
        {tr('The kitchen display is for kitchen and floor staff.')}
      </p>
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-espresso text-stone-100 [background-image:radial-gradient(50rem_30rem_at_100%_-10%,rgb(232_89_12/0.18),transparent_60%)]">
      {/* ───── Header ───── */}
      <header className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-white/10 px-5 py-3.5">
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-ember">
            <Icon name="chef" size={22} />
          </span>
          <div className="leading-tight">
            <Logo tone="dark" className="h-8" />
            <p className="text-[10px] font-semibold tracking-[0.22em] text-stone-400">
              {tr('KITCHEN DISPLAY')}
            </p>
          </div>
        </div>

        <nav className="flex gap-1.5 rounded-full bg-white/5 p-1" aria-label={tr('Filter tickets')}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`flex min-h-10 items-center gap-2 rounded-full px-4 text-sm font-bold transition ${
                filter === f.id ? 'bg-white text-ink' : 'text-stone-300 hover:bg-white/10'
              }`}
            >
              {tr(f.label)}
              <span
                className={`num rounded-full px-1.5 text-xs ${
                  filter === f.id
                    ? 'bg-ink text-white'
                    : f.id === 'NEW' && counts.NEW
                      ? 'bg-brand-600 text-white'
                      : 'bg-white/10'
                }`}
              >
                {counts[f.id]}
              </span>
            </button>
          ))}
        </nav>

        <div className="ms-auto flex items-center gap-2.5">
          <Stat
            icon="clock"
            label={tr('Avg to ready')}
            value={avgMin === null ? '–' : `${avgMin} min`}
          />
          <Stat icon="alert" label={tr('Late')} value={String(late)} hot={late > 0} />
          <span className="num hidden rounded-2xl bg-white/5 px-3.5 py-2 text-lg font-extrabold tracking-tight md:block">
            {new Date(now).toLocaleTimeString(dateLocale, {
              hour: 'numeric',
              minute: '2-digit',
              second: '2-digit',
            })}
          </span>
          <button
            onClick={toggleSound}
            aria-label={sound ? tr('Mute new-ticket chime') : tr('Turn on new-ticket chime')}
            className={`flex size-11 items-center justify-center rounded-2xl transition ${
              sound ? 'bg-white/10 text-white' : 'bg-red-500/20 text-red-300'
            }`}
          >
            <Icon name={sound ? 'volume' : 'volumeOff'} size={20} />
          </button>
          <span
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${
              online ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${online ? 'animate-pulse bg-emerald-400' : 'bg-amber-400'}`}
            />
            {online ? tr('Live') : tr('Offline')}
          </span>
          {canSoldOut && (
            <button
              onClick={() => setSoldOut(true)}
              className="flex min-h-11 items-center gap-1.5 rounded-2xl bg-white/10 px-3.5 text-sm font-bold hover:bg-white/15"
            >
              <Icon name="ban" size={16} /> {tr('Sold out')}
            </button>
          )}
          {session?.user.role !== 'CHEF' && (
            <Link
              to="/pos"
              className="flex min-h-11 items-center gap-1.5 rounded-2xl bg-white/10 px-3.5 text-sm font-bold hover:bg-white/15"
            >
              <Icon name="arrowLeft" size={16} /> {tr('POS')}
            </Link>
          )}
          <LanguagePicker dark />
          <SwitchStaff name={session?.user.name ?? ''} />
        </div>
      </header>
      {soldOut && <SoldOutSheet onClose={() => setSoldOut(false)} />}

      <div className="flex min-h-0 flex-1">
        {/* ───── Tickets ───── */}
        <main className="min-w-0 flex-1 overflow-y-auto p-5">
          {active.isLoading && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-72 animate-pulse rounded-[22px] bg-white/5" />
              ))}
            </div>
          )}
          {!active.isLoading && shown.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center text-stone-400">
              <span className="flex size-24 items-center justify-center rounded-full bg-white/5 text-brand-500">
                <Icon name="chef" size={44} />
              </span>
              <p className="mt-5 text-2xl font-extrabold text-white">
                {filter === 'DONE' ? tr('Nothing served yet') : tr('All caught up')}
              </p>
              <p className="mt-1">
                {filter === 'DONE'
                  ? tr('Served tickets from the last 3 hours show here.')
                  : tr('New tickets appear here the moment a waiter taps Send to kitchen.')}
              </p>
            </div>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] items-start gap-4">
            {shown.map((k) => (
              <Ticket
                key={k.id}
                kot={k}
                now={now}
                fresh={fresh.includes(k.id)}
                busy={busy}
                onTicket={(status) => move(`/kots/${k.id}`, status, k.id)}
                onLine={(lineId, status) => move(`/kots/${k.id}/items/${lineId}`, status, lineId)}
              />
            ))}
          </div>
        </main>

        {/* ───── All day: what to cook across every open ticket ───── */}
        <AllDay tickets={tickets} />
      </div>

      {!started && (
        <div className="fixed inset-0 z-50 flex animate-fade items-center justify-center bg-espresso/95 p-6 text-center backdrop-blur">
          <div className="max-w-md">
            <span className="mx-auto flex size-24 items-center justify-center rounded-[28px] bg-brand-600 text-white shadow-ember">
              <Icon name="chef" size={46} />
            </span>
            <h1 className="mt-6 text-4xl font-extrabold tracking-tight">
              {tr('Ready for service?')}
            </h1>
            <p className="mt-2 text-stone-300">
              {tr(
                'Tickets arrive here live. Start the screen so it can chime when a new one comes in.',
              )}
            </p>
            <button
              onClick={() => {
                unlockSound();
                setStarted(true);
              }}
              className="mt-7 min-h-16 w-full rounded-2xl bg-brand-600 text-xl font-extrabold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.99]"
            >
              {tr('Start kitchen screen')}
            </button>
            <button
              onClick={() => {
                setSound(false);
                localStorage.setItem('kds-sound', 'off');
                setStarted(true);
              }}
              className="mt-3 text-sm font-semibold text-stone-400 hover:text-white"
            >
              {tr('Start without sound')}
            </button>
          </div>
        </div>
      )}
      <Toasts />
    </div>
  );
}

function Stat(props: { icon: IconName; label: string; value: string; hot?: boolean }) {
  return (
    <span
      className={`hidden items-center gap-2 rounded-2xl px-3 py-1.5 lg:flex ${
        props.hot ? 'bg-red-500/20 text-red-200' : 'bg-white/5 text-stone-300'
      }`}
    >
      <Icon name={props.icon} size={16} />
      <span className="leading-tight">
        <span className="block text-[10px] font-semibold tracking-wider uppercase opacity-70">
          {tr(props.label)}
        </span>
        <span className="num text-sm font-extrabold text-white">{props.value}</span>
      </span>
    </span>
  );
}

function SwitchStaff({ name }: { name: string }) {
  const { session, clear } = useSession();
  return (
    <button
      onClick={async () => {
        if (session)
          await post('/auth/logout', { refreshToken: session.refreshToken }).catch(() => {});
        clear();
      }}
      title={tr('Sign out / switch staff')}
      className="flex items-center gap-2 rounded-2xl py-1 pe-2 ps-1 hover:bg-white/10"
    >
      <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold">
        {initials(name)}
      </span>
      <Icon name="logout" size={18} className="text-stone-400" />
    </button>
  );
}

function Ticket(props: {
  kot: Kot;
  now: number;
  fresh: boolean;
  busy: string | null;
  onTicket: (s: KitchenStep) => void;
  onLine: (lineId: string, s: KitchenStep) => void;
}) {
  const { kot: k, now } = props;
  const finished = k.status === 'SERVED' || k.status === 'VOIDED';
  // The clock stops when the food is ready: it shows how long the kitchen took.
  const stop = k.readyAt ? new Date(k.readyAt).getTime() : now;
  const secs = (stop - new Date(k.createdAt).getTime()) / 1000;
  const mins = secs / 60;
  const band = BAND[k.status];
  const late = !finished && k.status !== 'READY' && mins >= LATE_MIN;
  const warn = !finished && k.status !== 'READY' && mins >= WARN_MIN;
  const busy = props.busy === k.id;
  const live = k.items.filter((i) => i.status !== 'VOIDED');
  const readyLines = live.filter((i) => i.status === 'READY' || i.status === 'SERVED').length;

  return (
    <article
      aria-label={tr('KOT {0}', [k.kotNo])}
      className={`flex flex-col overflow-hidden rounded-[22px] bg-white text-ink shadow-[0_18px_40px_-14px_rgb(0_0_0/0.6)] transition ${
        props.fresh ? 'animate-pop ring-4 ring-brand-400' : late ? 'ring-4 ring-red-500' : ''
      } ${finished ? 'opacity-75 grayscale-[0.4]' : ''}`}
    >
      <header className={`px-4 pt-3 pb-3.5 text-white ${band.cls}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="text-[26px] leading-none font-extrabold tracking-tight">
              #{k.kotNo}
            </span>
            <span className="flex items-center gap-1 rounded-full bg-black/15 px-2 py-0.5 text-[11px] font-bold tracking-wide uppercase">
              <Icon name={band.icon} size={12} /> {tr(band.label)}
            </span>
          </span>
          <span
            className={`num flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[15px] font-extrabold ${
              late
                ? 'animate-pulse bg-white text-red-600'
                : warn
                  ? 'bg-white/90 text-amber-700'
                  : 'bg-black/15'
            }`}
          >
            <Icon name="clock" size={14} />
            {clock(secs)}
          </span>
        </div>
        <p className="mt-1.5 text-[17px] leading-tight font-extrabold">
          {orderPlace(k)}
          {k.type === 'DINE_IN' && k.guests ? (
            <span className="font-semibold opacity-80">
              {' '}
              · {k.guests} {tr('guests')}
            </span>
          ) : null}
        </p>
        <p className="text-xs font-medium opacity-85">
          {tr('Order #')}
          {k.orderNo} · {k.sentBy.split(' ')[0]} · {time(k.createdAt)}
        </p>
      </header>
      {k.dueAt && k.type !== 'DINE_IN' && (
        <p className="flex items-center gap-1.5 bg-sand px-4 py-1.5 text-sm font-bold">
          <Icon name="clock" size={15} /> {k.type === 'TAKEAWAY' ? tr('Pickup') : tr('Deliver by')}{' '}
          {timeOfDay(k.dueAt)}
        </p>
      )}
      {k.allergies && <AllergyNote text={k.allergies} className="rounded-none px-4 text-base" />}

      {live.length > 1 && !finished && (
        <div className="h-1.5 bg-stone-100">
          <div
            className="h-full bg-emerald-500 transition-all duration-500"
            style={{ width: `${(readyLines / live.length) * 100}%` }}
          />
        </div>
      )}

      <ul className="divide-y divide-dashed divide-line px-2 py-1">
        {k.items.map((i) => {
          const voided = i.status === 'VOIDED';
          const done = i.status === 'READY' || i.status === 'SERVED';
          return (
            <li key={i.id}>
              <button
                disabled={voided || finished || props.busy === i.id}
                onClick={() => props.onLine(i.id, done ? 'PREPARING' : 'READY')}
                aria-label={`${i.name} ${done ? 'ready' : 'not ready'}`}
                className="flex w-full items-start gap-3 rounded-xl px-2 py-2.5 text-start transition hover:bg-cream disabled:hover:bg-transparent"
              >
                <span
                  className={`num flex size-9 shrink-0 items-center justify-center rounded-xl text-lg font-extrabold ${
                    voided
                      ? 'bg-red-50 text-red-400'
                      : done
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-ink text-white'
                  }`}
                >
                  {i.quantity}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={`block text-[17px] leading-snug font-bold ${
                      voided
                        ? 'text-red-400 line-through'
                        : done
                          ? 'text-stone-400 line-through'
                          : ''
                    }`}
                  >
                    {i.name}
                    {i.variantName && <span className="text-brand-600"> · {i.variantName}</span>}
                  </span>
                  {(i.modifiers.length > 0 || i.contents.length > 0) && (
                    <span
                      className={`block text-sm ${done || voided ? 'text-stone-400' : 'text-stone-600'}`}
                    >
                      {[...i.contents, ...i.modifiers].join(' · ')}
                    </span>
                  )}
                  {i.note && !voided && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2 py-0.5 text-sm font-bold text-amber-900">
                      <Icon name="note" size={13} /> {i.note}
                    </span>
                  )}
                  {voided && (
                    <span className="mt-0.5 block text-xs font-bold text-red-600 uppercase">
                      {tr('Void ·')} {i.voidReason}
                    </span>
                  )}
                </span>
                {!voided && (
                  <span
                    className={`mt-1 flex size-7 shrink-0 items-center justify-center rounded-full border-2 transition ${
                      done
                        ? 'border-emerald-500 bg-emerald-500 text-white'
                        : 'border-stone-200 text-transparent'
                    }`}
                  >
                    <Icon name="check" size={15} strokeWidth={3} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>

      <footer className="mt-auto flex gap-2 p-3 pt-1">
        {k.status === 'NEW' && (
          <button
            disabled={busy}
            onClick={() => props.onTicket('PREPARING')}
            className="flex min-h-13 flex-1 items-center justify-center gap-2 rounded-2xl bg-amber-500 text-[17px] font-extrabold text-white transition hover:bg-amber-600 active:scale-[.98] disabled:opacity-50"
          >
            <Icon name="flame" size={19} /> {tr('Start cooking')}
          </button>
        )}
        {k.status === 'PREPARING' && (
          <button
            disabled={busy}
            onClick={() => props.onTicket('READY')}
            className="flex min-h-13 flex-1 items-center justify-center gap-2 rounded-2xl bg-emerald-600 text-[17px] font-extrabold text-white transition hover:bg-emerald-700 active:scale-[.98] disabled:opacity-50"
          >
            <Icon name="check" size={19} strokeWidth={2.6} /> {tr('Mark ready')}
          </button>
        )}
        {k.status === 'READY' && (
          <>
            <button
              disabled={busy}
              onClick={() => props.onTicket('PREPARING')}
              aria-label={tr('Undo ready')}
              className="flex min-h-13 items-center justify-center rounded-2xl bg-sand px-4 text-stone-600 hover:bg-line disabled:opacity-50"
            >
              <Icon name="undo" size={18} />
            </button>
            <button
              disabled={busy}
              onClick={() => props.onTicket('SERVED')}
              className="flex min-h-13 flex-1 items-center justify-center gap-2 rounded-2xl bg-ink text-[17px] font-extrabold text-white transition hover:bg-espresso-700 active:scale-[.98] disabled:opacity-50"
            >
              {tr('Served · clear')}
            </button>
          </>
        )}
        {k.status === 'SERVED' && (
          <button
            disabled={busy}
            onClick={() => props.onTicket('READY')}
            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-sand font-bold text-stone-700 hover:bg-line"
          >
            <Icon name="undo" size={16} /> {tr('Bring back')}
          </button>
        )}
        <button
          onClick={() => printKot(k.id)}
          aria-label={tr('Print KOT {0}', [k.kotNo])}
          className="flex min-h-12 items-center justify-center rounded-2xl bg-sand px-4 text-stone-600 hover:bg-line"
        >
          <Icon name="printer" size={18} />
        </button>
      </footer>
    </article>
  );
}

/** "All day": every dish still to cook, added up across tickets, so the line can batch. */
function AllDay({ tickets }: { tickets: Kot[] }) {
  const rows = useMemo(() => {
    const sum = new Map<string, number>();
    for (const k of tickets)
      for (const i of k.items)
        if (i.status === 'NEW' || i.status === 'PREPARING') {
          const key = i.variantName ? `${i.name} · ${i.variantName}` : i.name;
          sum.set(key, (sum.get(key) ?? 0) + i.quantity);
        }
    return [...sum].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [tickets]);
  const total = rows.reduce((a, [, n]) => a + n, 0);

  return (
    <aside className="hidden w-[270px] shrink-0 flex-col border-s border-white/10 bg-black/15 xl:flex">
      <div className="px-5 pt-5 pb-3">
        <p className="text-[11px] font-semibold tracking-[0.2em] text-stone-400">{tr('ALL DAY')}</p>
        <p className="mt-1 text-2xl font-extrabold">
          <span className="num text-brand-500">{total}</span> {tr('to cook')}
        </p>
      </div>
      <ul className="flex-1 space-y-1.5 overflow-y-auto px-3 pb-5">
        {rows.length === 0 && (
          <li className="px-2 text-sm text-stone-400">{tr('Nothing waiting. Nice work.')}</li>
        )}
        {rows.map(([name, n]) => (
          <li key={name} className="flex items-center gap-3 rounded-2xl bg-white/5 px-3 py-2.5">
            <span className="num flex size-9 items-center justify-center rounded-xl bg-brand-600 text-lg font-extrabold text-white">
              {n}
            </span>
            <span className="text-[15px] leading-tight font-semibold">{name}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}
