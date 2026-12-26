import {
  PAYMENT_METHOD_LABEL,
  showAmount,
  type PaymentMethod,
  type TableState,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/icons';
import { Expiring, StatePill } from '../components/inventory/Stock';
import { useAlerts } from '../components/inventory/data';
import { Card, Change, Failed, ROLE_LABEL, Tile, dayText, timeText } from '../components/page';
import { api } from '../lib/api';
import { useCan, useMe } from '../lib/me';
import { useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';
import { tr } from '../lib/i18n';

interface Dashboard {
  date: string;
  at: string;
  /** The day closing report's numbers, from the same place on the server. */
  sales: {
    total: number;
    bills: number;
    guests: number;
    averageTicket: number;
    discount: number;
    refunded: number;
    tips: number;
    unpaidBills: number;
    unpaidTotal: number;
    openOrders: number;
    modes: { method: PaymentMethod; net: number }[];
    yesterday: { total: number; bills: number };
  } | null;
  floor: {
    id: string;
    name: string;
    tables: {
      id: string;
      label: string;
      state: TableState;
      order: {
        since: string;
        waiter: string;
        guests: number | null;
        guestName: string | null;
        readyCount: number;
        billTotal: number | null;
      } | null;
      reservation: { guestName: string; startsAt: string } | null;
    }[];
  }[];
  kitchen: {
    new: number;
    preparing: number;
    ready: number;
    late: number;
    oldestMin: number | null;
  };
  delivery: { new: number; preparing: number; ready: number; onTheWay: number; done: number };
  atWork: { name: string; role: string; since: string }[];
  bookings: number;
}

/** The same colours as the map on the till. */
const TABLE_LOOK: Record<TableState, { label: string; tile: string; dot: string }> = {
  FREE: {
    label: tr('Free'),
    tile: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    dot: 'bg-emerald-500',
  },
  OCCUPIED: {
    label: tr('Occupied'),
    tile: 'border-red-600 bg-red-600 text-white',
    dot: 'bg-red-600',
  },
  RESERVED: {
    label: tr('Reserved'),
    tile: 'border-blue-300 bg-blue-50 text-blue-900',
    dot: 'bg-blue-500',
  },
  BILL_PRINTED: {
    label: tr('Bill out'),
    tile: 'border-amber-400 bg-amber-400 text-amber-950',
    dot: 'bg-amber-400',
  },
};

/**
 * The whole restaurant on one screen, made for the owner's phone first (Day 28): money, tables,
 * kitchen, deliveries, people and stock. Refreshes by itself while it is on screen.
 */
export function DashboardPage() {
  const money = useMoney();
  const name = useSession((s) => s.session?.user.name.split(' ')[0]);
  const can = useCan();
  const stock = useMe().data?.access.features.includes('inventory');
  const q = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => api<Dashboard>('/dashboard'),
    refetchInterval: 10_000,
  });
  const d = q.data;
  const s = d?.sales;
  const modes = s?.modes.filter((m) => m.net !== 0) ?? [];
  const tables = d?.floor.flatMap((a) => a.tables) ?? [];
  const busy = tables.filter((t) => t.state === 'OCCUPIED' || t.state === 'BILL_PRINTED').length;

  return (
    <div>
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">
            {d ? dayText(d.date, { weekday: 'long' }) : tr('Dashboard')}
          </p>
          <h1 className="text-3xl font-extrabold tracking-tight">
            {tr('Today')}
            {name && `, ${name}`}
          </h1>
        </div>
        {d && <Freshness at={q.dataUpdatedAt} failing={!!q.error} />}
      </div>
      <Failed error={!d && q.error} />
      {!d && !q.error && <div className="mt-6 h-96 animate-pulse rounded-[28px] bg-white" />}

      {d && (
        <div className="mt-5 space-y-5">
          {s && (
            <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
              <section className="rounded-[28px] bg-espresso p-6 text-white shadow-card">
                <p className="text-sm font-semibold text-stone-300">{tr('Net sales')}</p>
                <p
                  className="mt-1 text-[44px] leading-none font-extrabold tracking-tight sm:text-[56px]"
                  data-testid="sales"
                >
                  {money(s.total)}
                </p>
                <p className="mt-3 min-h-5 text-sm text-stone-300">
                  <Change
                    now={s.total}
                    before={s.yesterday.total}
                    than={tr('than yesterday by this time')}
                    dark
                  />
                </p>
                <dl className="num mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-white/10 pt-4 text-sm">
                  {modes.map((m) => (
                    <div key={m.method}>
                      <dt className="text-stone-400">{tr(PAYMENT_METHOD_LABEL[m.method])}</dt>
                      <dd className="font-bold">{money(m.net)}</dd>
                    </div>
                  ))}
                  {!modes.length && (
                    <p className="text-stone-400">{tr('No money taken yet today.')}</p>
                  )}
                </dl>
              </section>
              <dl className="grid grid-cols-2 gap-4">
                <Tile
                  label={tr('Bills paid')}
                  value={String(s.bills)}
                  testId="bills"
                  sub={tr(s.openOrders === 1 ? '{0} order open' : '{0} orders open', [
                    s.openOrders,
                  ])}
                />
                <Tile
                  label={tr('Guests served')}
                  value={String(s.guests)}
                  testId="guests"
                  sub={tr(d.bookings === 1 ? '{0} booking to come' : '{0} bookings to come', [
                    d.bookings,
                  ])}
                />
                <Tile label={tr('Average bill')} value={money(s.averageTicket)} testId="average" />
                <Tile
                  label={tr('Not paid yet')}
                  value={money(s.unpaidTotal)}
                  sub={tr(s.unpaidBills === 1 ? '{0} bill printed' : '{0} bills printed', [
                    s.unpaidBills,
                  ])}
                />
              </dl>
            </div>
          )}

          <Card title={tr('Tables')} note={tr('{0} of {1} in use', [busy, tables.length])}>
            <ul className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {(Object.keys(TABLE_LOOK) as TableState[]).map((k) => (
                <li key={k} className="flex items-center gap-1.5">
                  <span className={`size-2.5 rounded-full ${TABLE_LOOK[k].dot}`} />
                  {tr(TABLE_LOOK[k].label)}
                  <b className="num">{tables.filter((t) => t.state === k).length}</b>
                </li>
              ))}
            </ul>
            <div className="space-y-4" data-testid="floor">
              {d.floor.map((a) => (
                <div key={a.id}>
                  <p className="mb-2 text-sm font-semibold text-muted">{a.name}</p>
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
                    {a.tables.map((t) => (
                      <TableTile key={t.id} table={t} />
                    ))}
                  </ul>
                </div>
              ))}
              {!tables.length && (
                <p className="text-muted">
                  {tr('Set up your tables under')}{' '}
                  <Link to="/reservations" className="font-semibold text-brand-600">
                    {tr('Reservations')}
                  </Link>
                  .
                </p>
              )}
            </div>
          </Card>

          <div className="grid gap-5 lg:grid-cols-3">
            <Card
              title={tr('Kitchen')}
              note={
                d.kitchen.oldestMin === null
                  ? tr('Nothing waiting')
                  : tr('Oldest ticket {0} min', [d.kitchen.oldestMin])
              }
            >
              <Steps
                steps={[
                  ['New', d.kitchen.new],
                  ['Cooking', d.kitchen.preparing],
                  ['Ready', d.kitchen.ready],
                ]}
              />
              {d.kitchen.late > 0 && (
                <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
                  {d.kitchen.late} {tr('running late (over 15 min)')}
                </p>
              )}
            </Card>
            <Card
              title={tr('Takeaway and delivery')}
              note={tr('{0} handed over today', [d.delivery.done])}
              action={<Link to="/delivery">{tr('Open')}</Link>}
            >
              <Steps
                steps={[
                  ['New', d.delivery.new],
                  ['Cooking', d.delivery.preparing],
                  ['Ready', d.delivery.ready],
                  ['On the way', d.delivery.onTheWay],
                ]}
              />
            </Card>
            <Card
              title={tr('At work now')}
              count={d.atWork.length}
              action={can('staff.manage') && <Link to="/staff?tab=attendance">{tr('Hours')}</Link>}
            >
              {!d.atWork.length && (
                <p className="text-sm text-muted">
                  {tr('Nobody is clocked in. Staff clock in with their PIN on the sign-in page.')}
                </p>
              )}
              <ul className="divide-y divide-line text-sm">
                {d.atWork.map((w) => (
                  <li key={w.name + w.since} className="flex justify-between gap-3 py-2">
                    <span className="truncate">
                      <b>{w.name}</b>{' '}
                      <span className="text-muted">{ROLE_LABEL[w.role] ?? w.role}</span>
                    </span>
                    <span className="num text-muted">
                      {tr('since')} {timeText(w.since)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
          {can('inventory.manage') && stock && <StockCards />}
        </div>
      )}
    </div>
  );
}

/** "Live", or how old the numbers are when the connection dropped. */
function Freshness({ at, failing }: { at: number; failing: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(t);
  }, []);
  const old = failing || now - at > 45_000;
  return (
    <span
      className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap ${
        old ? 'bg-amber-100 text-amber-900' : 'bg-emerald-50 text-emerald-700'
      }`}
    >
      <span
        className={`size-1.5 rounded-full ${old ? 'bg-amber-500' : 'animate-pulse bg-emerald-500'}`}
      />
      {old ? tr('From {0}', [timeText(new Date(at).toISOString())]) : tr('Live')}
    </span>
  );
}

function TableTile({ table: t }: { table: Dashboard['floor'][number]['tables'][number] }) {
  const money = useMoney();
  const look = TABLE_LOOK[t.state];
  const since = t.order
    ? Math.max(0, Math.floor((Date.now() - Date.parse(t.order.since)) / 60_000))
    : 0;
  const detail =
    t.state === 'BILL_PRINTED' && t.order?.billTotal
      ? money(t.order.billTotal)
      : t.order
        ? since < 60
          ? `${since} min`
          : `${Math.floor(since / 60)}h ${since % 60}m`
        : t.reservation
          ? timeText(t.reservation.startsAt)
          : look.label;
  return (
    <li
      title={[
        look.label,
        t.order && `served by ${t.order.waiter}`,
        t.order?.guestName ?? t.reservation?.guestName,
      ]
        .filter(Boolean)
        .join(', ')}
      className={`rounded-2xl border px-3 py-2 ${look.tile}`}
    >
      <p className="flex items-baseline justify-between text-base font-extrabold">
        {tr(t.label)}
        {!!t.order?.guests && (
          <span
            className="num flex items-center gap-0.5 text-xs font-semibold"
            aria-label={tr('{0} guests', [t.order.guests])}
          >
            <Icon name="guests" size={12} />
            {t.order.guests}
          </span>
        )}
      </p>
      <p className="num truncate text-xs">{detail}</p>
      <p className="sr-only">{tr(look.label)}</p>
    </li>
  );
}

function Steps({ steps }: { steps: [string, number][] }) {
  return (
    <dl className="grid auto-cols-fr grid-flow-col gap-2 text-center">
      {steps.map(([label, n]) => (
        <div key={label} className={`rounded-2xl py-3 ${n ? 'bg-brand-50' : 'bg-cream'}`}>
          <dd className={`text-2xl font-extrabold ${n ? '' : 'text-stone-400'}`}>{n}</dd>
          <dt className="text-xs text-muted">{label}</dt>
        </div>
      ))}
    </dl>
  );
}

/** What is running out and what must be used soon (Day 24). */
function StockCards() {
  const alerts = useAlerts();
  const a = alerts.data;
  if (!a) return <Failed error={alerts.error} />;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Card
        title={tr('Low stock')}
        count={a.low.length}
        action={<Link to="/inventory?tab=purchases&new=order">{tr('Order more')}</Link>}
      >
        {a.low.length === 0 && <p className="text-muted">{tr('Nothing is low.')}</p>}
        <ul className="num divide-y divide-line text-sm">
          {a.low.slice(0, 8).map((i) => (
            <li key={i.id} className="flex items-center gap-3 py-2.5">
              <span className="min-w-0 flex-1">
                <b className="block truncate">{i.name}</b>
                <span className={i.stock < 0 ? 'font-bold text-red-600' : 'text-muted'}>
                  {showAmount(i.stock, i.unit)}
                  {i.lowStock !== null && tr(' · warn at {0}', [showAmount(i.lowStock, i.unit)])}
                </span>
              </span>
              <StatePill item={i} />
            </li>
          ))}
        </ul>
        {a.low.length > 8 && (
          <Link to="/inventory" className="text-sm font-semibold text-brand-600">
            {tr('and')} {a.low.length - 8} {tr('more')}
          </Link>
        )}
      </Card>
      <Card title={tr('Expiring soon')} count={a.expiring.length}>
        {a.expiring.length === 0 && (
          <p className="text-muted">
            {tr('Nothing expires in the next')} {a.warnDays}{' '}
            {tr('days. Dates come from the goods you receive.')}
          </p>
        )}
        <Expiring lots={a.expiring} />
      </Card>
    </div>
  );
}
