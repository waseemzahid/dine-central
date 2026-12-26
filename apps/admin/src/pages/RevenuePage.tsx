import {
  MAX_REPORT_DAYS,
  PAYMENT_METHOD_LABEL,
  addDays,
  daysBetween,
  type OrderType,
  type PaymentMethod,
} from '@dine/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BarList,
  CHANNEL_LOOK,
  HourHeatmap,
  SplitBar,
  TrendChart,
  hourText,
} from '../components/charts';
import { Icon } from '../components/icons';
import {
  Card,
  Change,
  Failed,
  PageHead,
  ROLE_LABEL,
  Tabs,
  Tile,
  dayText,
  hoursText,
  localToday,
} from '../components/page';
import { api, download } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { tr, dateLocale } from '../lib/i18n';

interface Totals {
  bills: number;
  guests: number;
  subtotal: number;
  discount: number;
  net: number;
  serviceCharge: number;
  tax: number;
  deliveryCharge: number;
  total: number;
  averageTicket: number;
  refunded: number;
  tips: number;
}
interface Report {
  from: string;
  to: string;
  today: string;
  totals: Totals;
  previous: Totals & { from: string; to: string };
  days: {
    date: string;
    bills: number;
    guests: number;
    total: number;
    refunded: number;
    channels: Partial<Record<OrderType, number>>;
  }[];
  channels: { type: OrderType; bills: number; total: number; averageTicket: number }[];
  modes: {
    method: PaymentMethod;
    count: number;
    received: number;
    refunded: number;
    net: number;
    tips: number;
  }[];
  dishes: {
    id: string;
    name: string;
    size: string | null;
    category: string;
    quantity: number;
    gross: number;
    net: number;
    cost: number;
    costBp: number | null;
  }[];
  slow: { id: string; name: string; category: string; quantity: number }[];
  foodCost: { cost: number; net: number; bp: number | null; coveredBp: number };
  hours: { day: number; hour: number; bills: number; total: number }[];
  staff: {
    id: string;
    name: string;
    role: string;
    orders: number;
    sales: number;
    averageTicket: number;
    tips: number;
    delivered: number;
    minutes: number;
    voids: number;
    voidedPaisa: number;
    discounts: number;
  }[];
}

const TABS = [
  ['overview', 'Overview'],
  ['dishes', 'Dishes and food cost'],
  ['hours', 'Busy hours'],
  ['staff', 'Staff sales'],
] as const;
type Tab = (typeof TABS)[number][0];

const PRESETS = [
  ['1', 'Today'],
  ['7', '7 days'],
  ['30', '30 days'],
  ['90', '90 days'],
  ['month', 'This month'],
] as const;

const percent = (bp: number) => `${(bp / 100).toFixed(1)}%`;

/**
 * Revenue and analysis (Days 29-30). The range sits in the address, so a report can be
 * bookmarked or sent to a partner. Everything on the page comes from one answer.
 */
export function RevenuePage() {
  const [params, setParams] = useSearchParams();
  const today = localToday();
  const tab: Tab = TABS.find(([id]) => id === params.get('tab'))?.[0] ?? 'overview';
  const to = params.get('to') ?? today;
  const from = params.get('from') ?? addDays(today, -29);
  const set = (next: Record<string, string>) =>
    setParams({ ...Object.fromEntries(params), ...next }, { replace: true });

  const q = useQuery({
    queryKey: ['report', from, to],
    queryFn: () => api<Report>(`/reports/sales?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
    refetchInterval: to >= today ? 60_000 : false,
  });
  const r = q.data;

  return (
    <div>
      <PageHead kicker={tr('Revenue')} title={tr('Revenue and reports')}>
        <Export from={from} to={to} />
      </PageHead>
      <RangePicker from={from} to={to} onChange={(range) => set(range)} />
      <div className="mt-4">
        <Tabs tabs={TABS} value={tab} onChange={(id) => set({ tab: id })} />
      </div>
      <Failed error={q.error} />
      {!r && !q.error && <div className="mt-6 h-96 animate-pulse rounded-[28px] bg-white" />}
      {r && (
        <div className={`mt-5 transition-opacity ${q.isPlaceholderData ? 'opacity-50' : ''}`}>
          {tab === 'overview' && <Overview r={r} />}
          {tab === 'dishes' && <Dishes r={r} />}
          {tab === 'hours' && <Hours r={r} />}
          {tab === 'staff' && <StaffSales r={r} />}
        </div>
      )}
    </div>
  );
}

function RangePicker(props: {
  from: string;
  to: string;
  onChange: (r: { from: string; to: string }) => void;
}) {
  const today = localToday();
  const rangeOf = (id: string) => ({
    from: id === 'month' ? `${today.slice(0, 8)}01` : addDays(today, 1 - Number(id)),
    to: today,
  });
  // A preset wins over "this month" on the days they are the same range.
  const on = PRESETS.find(([id]) => props.to === today && rangeOf(id).from === props.from)?.[0];
  const date =
    'h-10 min-w-0 rounded-full border border-line bg-white px-3 text-sm font-semibold outline-none focus:border-brand-400';
  const pick = (key: 'from' | 'to', v: string) => {
    if (!v) return;
    const next = { from: props.from, to: props.to, [key]: v };
    if (next.from > next.to) next[key === 'from' ? 'to' : 'from'] = v;
    if (daysBetween(next.from, next.to) > MAX_REPORT_DAYS) {
      if (key === 'from') next.to = addDays(next.from, MAX_REPORT_DAYS - 1);
      else next.from = addDays(next.to, 1 - MAX_REPORT_DAYS);
    }
    props.onChange(next);
  };
  return (
    <div className="mt-5 flex flex-wrap items-center gap-2" role="group" aria-label={tr('Days')}>
      {PRESETS.map(([id, label]) => (
        <button
          key={id}
          aria-pressed={on === id}
          onClick={() => props.onChange(rangeOf(id))}
          className={`min-h-10 rounded-full px-3.5 text-sm font-bold ${
            on === id ? 'bg-brand-600 text-white' : 'border border-line bg-white hover:bg-sand'
          }`}
        >
          {label}
        </button>
      ))}
      <span className="flex items-center gap-1.5">
        <input
          type="date"
          aria-label={tr('From')}
          value={props.from}
          max={today}
          onChange={(e) => pick('from', e.target.value)}
          className={date}
        />
        <span className="text-sm text-muted">{tr('to')}</span>
        <input
          type="date"
          aria-label={tr('To')}
          value={props.to}
          max={today}
          onChange={(e) => pick('to', e.target.value)}
          className={date}
        />
      </span>
    </div>
  );
}

function Export({ from, to }: { from: string; to: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function get(format: 'xlsx' | 'pdf') {
    setBusy(format);
    setError(null);
    try {
      await download(`/reports/export?from=${from}&to=${to}&format=${format}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div>
      <div className="flex gap-2">
        {(
          [
            ['xlsx', 'Excel'],
            ['pdf', 'PDF'],
          ] as const
        ).map(([format, label]) => (
          <button
            key={format}
            disabled={!!busy}
            onClick={() => void get(format)}
            className="flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-white px-4 text-sm font-bold hover:bg-sand disabled:opacity-50"
          >
            <Icon name="note" size={16} />
            {busy === format ? tr('Preparing…') : label}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Overview (Day 29) ─────────────────────────

function Overview({ r }: { r: Report }) {
  const money = useMoney();
  const t = r.totals;
  const one = r.days.length === 1;
  const before = one ? `than ${dayText(r.previous.from)}` : `than the ${r.days.length} days before`;
  const best = r.days.reduce((a, d) => (d.total > a.total ? d : a), r.days[0]);

  // A single day is drawn by the hour; more than one by the day.
  const points = one
    ? r.hours.length
      ? Array.from(
          {
            length:
              Math.max(...r.hours.map((h) => h.hour)) - Math.min(...r.hours.map((h) => h.hour)) + 1,
          },
          (_, i) => {
            const hour = Math.min(...r.hours.map((h) => h.hour)) + i;
            const rows = r.hours.filter((h) => h.hour === hour);
            const bills = rows.reduce((a, h) => a + h.bills, 0);
            return {
              key: String(hour),
              label: hourText(hour),
              title: tr('Orders from {0}', [hourText(hour)]),
              value: rows.reduce((a, h) => a + h.total, 0),
              more: [{ label: tr('Bills'), value: String(bills) }],
            };
          },
        )
      : []
    : r.days.map((d) => ({
        key: d.date,
        label: dayText(d.date),
        title: dayText(d.date, { weekday: 'long' }),
        value: d.total,
        more: [
          ...(Object.keys(CHANNEL_LOOK) as OrderType[]).map((c) => ({
            label: CHANNEL_LOOK[c].label,
            value: money(d.channels[c] ?? 0),
            color: CHANNEL_LOOK[c].color,
          })),
          { label: tr('Bills'), value: String(d.bills) },
        ],
      }));

  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Tile
          dark
          wide
          label={tr('Net sales')}
          value={money(t.total)}
          testId="total"
          sub={<Change now={t.total} before={r.previous.total} than={before} dark />}
        />
        <Tile
          label={tr('Bills paid')}
          value={t.bills.toLocaleString(dateLocale)}
          sub={<Change now={t.bills} before={r.previous.bills} than={before} />}
        />
        <Tile
          label={tr('Average bill')}
          value={money(t.averageTicket)}
          sub={`${t.guests.toLocaleString(dateLocale)} guests served`}
        />
        <Tile
          wide
          label={tr('Refunded')}
          value={money(t.refunded)}
          sub={t.tips ? `${money(t.tips)} in tips on top` : 'on top of the sales above'}
        />
      </dl>

      <Card
        title={one ? tr('Sales by hour') : tr('Sales by day')}
        note={
          t.bills === 0
            ? tr('No bills were paid in these days.')
            : one
              ? tr('By when the order came in')
              : tr('Best day: {0}, {1}{2}', [
                  dayText(best.date, { weekday: 'long' }),
                  money(best.total),
                  r.to === r.today ? '. Today is not over yet.' : '',
                ])
        }
      >
        {points.length > 0 && t.bills > 0 && (
          <TrendChart
            points={points}
            format={money}
            label={tr('Net sales {0}, {1} in total', [one ? 'by hour' : 'by day', money(t.total)])}
          />
        )}
        {!one && t.bills > 0 && <DayTable r={r} />}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={tr('Dine-in, takeaway, delivery')}>
          <SplitBar
            label={tr('Share of net sales by channel')}
            format={money}
            parts={r.channels.map((c) => ({
              key: c.type,
              label: CHANNEL_LOOK[c.type].label,
              color: CHANNEL_LOOK[c.type].color,
              value: c.total,
              note: tr('{0} bills, {1} on average', [c.bills, money(c.averageTicket)]),
            }))}
          />
        </Card>
        <Card title={tr('How guests paid')} note={tr('After refunds, by the day the money moved')}>
          <BarList
            empty={tr('No money taken in these days.')}
            format={money}
            rows={r.modes
              .filter((m) => m.count || m.refunded)
              .sort((a, b) => b.net - a.net)
              .map((m) => ({
                key: m.method,
                label: PAYMENT_METHOD_LABEL[m.method],
                note: tr('{0} payment{1}{2}', [
                  m.count,
                  m.count === 1 ? '' : 's',
                  m.refunded ? `, ${money(m.refunded)} refunded` : '',
                ]),
                value: m.net,
              }))}
          />
        </Card>
      </div>

      <Card title={tr('From menu prices to net sales')}>
        <dl className="num max-w-lg space-y-2 text-sm">
          <Line label={tr('Food and drink at menu prices')} value={money(t.subtotal)} />
          <Line label={tr('Discounts')} value={`− ${money(t.discount)}`} />
          <Line label={tr('Tax collected')} value={money(t.tax)} />
          <Line label={tr('Service charge')} value={money(t.serviceCharge)} />
          <Line label={tr('Delivery charges')} value={money(t.deliveryCharge)} />
          {t.total !== t.subtotal - t.discount + t.tax + t.serviceCharge + t.deliveryCharge && (
            <Line
              label={tr('Tax already inside menu prices')}
              value={`− ${money(
                t.subtotal - t.discount + t.tax + t.serviceCharge + t.deliveryCharge - t.total,
              )}`}
            />
          )}
          <div className="flex justify-between border-t border-dashed border-line pt-2 text-base font-extrabold">
            <dt>{tr('Net sales')}</dt>
            <dd>{money(t.total)}</dd>
          </div>
        </dl>
      </Card>
    </div>
  );
}

const Line = ({ label, value }: { label: string; value: string }) => (
  <div className="flex justify-between gap-4">
    <dt className="text-muted">{label}</dt>
    <dd className="font-semibold">{value}</dd>
  </div>
);

/** The chart's numbers as a table, for reading one off or copying. */
function DayTable({ r }: { r: Report }) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="text-sm font-semibold text-brand-600"
      >
        {open ? tr('Hide the table') : tr('Show as a table')}
      </button>
      {open && (
        <div className="mt-3 max-h-96 overflow-auto">
          <table className="num w-full min-w-[560px] text-end text-sm">
            <thead className="sticky top-0 bg-white text-xs text-muted">
              <tr>
                <th className="pb-2 text-start font-semibold">{tr('Day')}</th>
                <th className="pb-2 font-semibold">{tr('Bills')}</th>
                {Object.values(CHANNEL_LOOK).map((c) => (
                  <th key={c.label} className="pb-2 font-semibold">
                    {tr(c.label)}
                  </th>
                ))}
                <th className="pb-2 font-semibold">{tr('Net sales')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {[...r.days].reverse().map((d) => (
                <tr key={d.date}>
                  <td className="py-2 text-start font-semibold">
                    {dayText(d.date, { weekday: 'short' })}
                  </td>
                  <td>{d.bills}</td>
                  {(Object.keys(CHANNEL_LOOK) as OrderType[]).map((c) => (
                    <td key={c}>{money(d.channels[c] ?? 0)}</td>
                  ))}
                  <td className="font-bold">{money(d.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Dishes and food cost (Days 29-30) ─────────────────────────

function Dishes({ r }: { r: Report }) {
  const money = useMoney();
  const [all, setAll] = useState(false);
  // Sizes of one dish are one seller.
  const sold = new Map<string, { id: string; name: string; quantity: number; gross: number }>();
  for (const d of r.dishes) {
    const s = sold.get(d.id) ?? { id: d.id, name: d.name, quantity: 0, gross: 0 };
    s.quantity += d.quantity;
    s.gross += d.gross;
    sold.set(d.id, s);
  }
  const best = [...sold.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 8);
  const f = r.foodCost;
  const rows = all ? r.dishes : r.dishes.slice(0, 15);
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Tile
          dark
          wide
          label={tr('Food cost')}
          value={f.bp === null ? 'No data' : percent(f.bp)}
          testId="food-cost"
          sub="of sales without tax"
        />
        <Tile
          label={tr('Spent on ingredients')}
          value={money(f.cost)}
          sub="at the cost when used"
        />
        <Tile
          label={tr('Left after food')}
          value={money(f.net - f.cost)}
          sub="for rent, pay and profit"
        />
        <Tile
          wide
          label={tr('Recipes cover')}
          value={percent(f.coveredBp)}
          sub={f.coveredBp < 9950 ? 'of food sales; the rest has no recipe' : 'of food sales'}
        />
      </dl>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={tr('Best sellers')} note={tr('By how many were sold')}>
          <BarList
            empty={tr('Nothing was sold in these days.')}
            format={(v) => v.toLocaleString(dateLocale)}
            rows={best.map((d) => ({
              key: d.id,
              label: d.name,
              note: money(d.gross),
              value: d.quantity,
            }))}
          />
        </Card>
        <Card
          title={tr('Slow movers')}
          note={tr('Sold less than half as often as the average dish')}
        >
          {!r.slow.length && <p className="text-muted">{tr('Every dish sells well.')}</p>}
          <ul className="num divide-y divide-line text-sm">
            {r.slow.map((d) => (
              <li key={d.id} className="flex justify-between gap-3 py-2.5">
                <span className="min-w-0 truncate">
                  <b>{d.name}</b> <span className="text-muted">{d.category}</span>
                </span>
                <span className={d.quantity ? 'shrink-0' : 'shrink-0 font-bold text-red-600'}>
                  {d.quantity ? tr('{0} sold', [d.quantity]) : tr('never sold')}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <Card
        title={tr('Every dish')}
        note={tr(
          "Food cost is what the recipe's ingredients cost when the dish was cooked, against its price without tax and after discount.",
        )}
      >
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[640px] text-end text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="pb-2 text-start font-semibold">{tr('Dish')}</th>
                <th className="pb-2 font-semibold">{tr('Sold')}</th>
                <th className="pb-2 font-semibold">{tr('Menu price sales')}</th>
                <th className="pb-2 font-semibold">{tr('Without tax')}</th>
                <th className="pb-2 font-semibold">{tr('Food cost')}</th>
                <th className="pb-2 font-semibold">{tr('Cost %')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((d) => (
                <tr key={d.id + (d.size ?? '')}>
                  <td className="py-2.5 text-start">
                    <b>{d.name}</b>
                    {d.size && ` (${d.size})`}
                    <span className="block text-xs text-muted">{d.category}</span>
                  </td>
                  <td>{d.quantity}</td>
                  <td>{money(d.gross)}</td>
                  <td>{money(d.net)}</td>
                  <td>{d.costBp === null ? '' : money(d.cost)}</td>
                  <td>
                    {d.costBp === null ? (
                      <span className="text-muted">{tr('no recipe')}</span>
                    ) : (
                      <CostPill bp={d.costBp} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.dishes.length > 15 && (
          <button
            onClick={() => setAll(!all)}
            className="mt-3 text-sm font-semibold text-brand-600"
          >
            {all ? tr('Show fewer') : tr('Show all {0}', [r.dishes.length])}
          </button>
        )}
      </Card>
    </div>
  );
}

/** Same limits as the margins in Inventory: about a third is usual, over half needs a look. */
function CostPill({ bp }: { bp: number }) {
  const tone =
    bp <= 3500
      ? 'bg-emerald-50 text-emerald-800'
      : bp <= 5000
        ? 'bg-amber-50 text-amber-900'
        : 'bg-red-50 text-red-700';
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 font-bold ${tone}`}>
      {percent(bp)}
      {bp > 5000 && tr(' high')}
    </span>
  );
}

// ───────────────────────── Busy hours (Day 30) ─────────────────────────

function Hours({ r }: { r: Report }) {
  const money = useMoney();
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  for (const d of r.days) weekdays[new Date(`${d.date}T12:00:00`).getDay()] += 1;
  const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const top = [...r.hours]
    .map((h) => ({ ...h, usual: h.bills / Math.max(1, weekdays[h.day]) }))
    .sort((a, b) => b.usual - a.usual)
    .slice(0, 5);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1.6fr_1fr]">
      <Card title={tr('When orders come in')} note={tr('Plan the roster around the dark squares')}>
        <HourHeatmap cells={r.hours} weekdays={weekdays} format={money} />
      </Card>
      <Card title={tr('Busiest hours')}>
        <ul className="num divide-y divide-line text-sm">
          {top.map((h) => (
            <li key={`${h.day}-${h.hour}`} className="flex justify-between gap-3 py-2.5">
              <b>
                {LONG[h.day]} {hourText(h.hour)}
              </b>
              <span className="text-end">
                {h.usual.toFixed(1)} {tr('orders')}
                <span className="block text-xs text-muted">
                  {money(Math.round(h.total / Math.max(1, weekdays[h.day])))} {tr('usually')}
                </span>
              </span>
            </li>
          ))}
          {!top.length && <li className="text-muted">{tr('No orders in these days.')}</li>}
        </ul>
      </Card>
    </div>
  );
}

// ───────────────────────── Staff sales (Days 27 and 30) ─────────────────────────

function StaffSales({ r }: { r: Report }) {
  const money = useMoney();
  const sellers = r.staff.filter((s) => s.sales > 0);
  return (
    <div className="space-y-5">
      <Card
        title={tr('Sales by staff member')}
        note={tr('Whoever took the order gets the sale and the tip')}
      >
        <BarList
          empty={tr('Nobody sold anything in these days.')}
          format={money}
          rows={sellers.map((s) => ({
            key: s.id,
            label: s.name,
            note: tr('{0} order{1}', [s.orders, s.orders === 1 ? '' : 's']),
            value: s.sales,
          }))}
        />
      </Card>
      <Card title={tr('Everyone')}>
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[760px] text-end text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="pb-2 text-start font-semibold">{tr('Name')}</th>
                <th className="pb-2 font-semibold">{tr('Orders served')}</th>
                <th className="pb-2 font-semibold">{tr('Sales')}</th>
                <th className="pb-2 font-semibold">{tr('Average bill')}</th>
                <th className="pb-2 font-semibold">{tr('Tips')}</th>
                <th className="pb-2 font-semibold">{tr('Delivered')}</th>
                <th className="pb-2 font-semibold">{tr('Hours')}</th>
                <th className="pb-2 font-semibold">{tr('Voids')}</th>
                <th className="pb-2 font-semibold">{tr('Discounts')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.staff.map((s) => (
                <tr key={s.id}>
                  <td className="py-2.5 text-start">
                    <b>{s.name}</b>
                    <span className="block text-xs text-muted">{tr(ROLE_LABEL[s.role])}</span>
                  </td>
                  <td>{s.orders || ''}</td>
                  <td className="font-bold">{s.sales ? money(s.sales) : ''}</td>
                  <td>{s.sales ? money(s.averageTicket) : ''}</td>
                  <td>{s.tips ? money(s.tips) : ''}</td>
                  <td>{s.delivered || ''}</td>
                  <td>{s.minutes ? hoursText(s.minutes) : ''}</td>
                  <td title={s.voids ? money(s.voidedPaisa) : undefined}>{s.voids || ''}</td>
                  <td>{s.discounts || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
