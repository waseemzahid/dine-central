import { chairSpots, zoneOf, type TableState } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useCart } from '../../lib/cart';
import { useFloor, useMoney, type FloorArea, type FloorTable } from '../../lib/menu';
import { since, type Order } from '../../lib/orders';
import { timeOf, useSeat } from '../../lib/reservations';
import { Icon } from '../icons';
import { Modal } from '../ui';
import { BookingsView } from './BookingsView';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Colours of the live map: free green, occupied red, reserved blue, bill printed amber. */
export const STATE_LOOK: Record<
  TableState,
  { label: string; tile: string; plan: string; dot: string }
> = {
  FREE: {
    label: tr('Free'),
    tile: 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:border-emerald-400',
    plan: 'border-emerald-400 bg-white text-emerald-900',
    dot: 'bg-emerald-500',
  },
  OCCUPIED: {
    label: tr('Occupied'),
    tile: 'border-red-300 bg-red-500 text-white shadow-[0_10px_24px_-12px_rgb(220_38_38/.8)]',
    plan: 'border-red-600 bg-red-500 text-white',
    dot: 'bg-red-500',
  },
  RESERVED: {
    label: tr('Reserved'),
    tile: 'border-blue-300 bg-blue-50 text-blue-900 hover:border-blue-400',
    plan: 'border-blue-400 bg-blue-100 text-blue-950',
    dot: 'bg-blue-500',
  },
  BILL_PRINTED: {
    label: tr('Bill printed'),
    tile: 'border-amber-300 bg-amber-400 text-amber-950',
    plan: 'border-amber-500 bg-amber-400 text-amber-950',
    dot: 'bg-amber-400',
  },
};

/**
 * Tables (Days 16–17): the live table map and the day's bookings, in the till's middle
 * column. Whatever is tapped (a table's order, a seated booking) opens in the order panel.
 */
export function FloorView(props: {
  onOpened: () => void;
  tab: 'map' | 'bookings';
  onTab: (t: 'map' | 'bookings') => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-[26px] font-extrabold tracking-tight">{tr('Tables')}</h1>
          <p className="text-sm text-muted">
            {tr('Live from every till · tap a table to open it')}
          </p>
        </div>
        <div role="tablist" className="ms-auto flex rounded-full bg-sand p-1">
          {(
            [
              ['map', 'Table map'],
              ['bookings', 'Bookings'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={props.tab === id}
              onClick={() => props.onTab(id)}
              className={`min-h-10 rounded-full px-5 text-sm font-bold ${props.tab === id ? 'bg-ink text-white' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {props.tab === 'map' ? (
        <TableMap onOpened={props.onOpened} />
      ) : (
        <BookingsView onOpened={props.onOpened} />
      )}
    </div>
  );
}

/** How this till likes its tables: drawn, or as a list. */
const LOOK_KEY = 'dine.tables';

function TableMap({ onOpened }: { onOpened: () => void }) {
  const floor = useFloor();
  const [picked, setPicked] = useState<FloorTable | null>(null);
  const [floorId, setFloorId] = useState<string | null>(null);
  const [look, setLook] = useState<'plan' | 'list'>(() =>
    localStorage.getItem(LOOK_KEY) === 'list' ? 'list' : 'plan',
  );
  const shown = floor.data?.find((a) => a.id === floorId) ?? floor.data?.[0];
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000); // "12 min" stays current
    return () => clearInterval(t);
  }, []);

  const all = floor.data?.flatMap((a) => a.tables) ?? [];
  const count = (s: TableState) => all.filter((t) => t.state === s).length;

  return (
    <div className="-me-2 min-h-0 flex-1 overflow-y-auto pt-4 pe-2 pb-8">
      <div className="flex flex-wrap gap-2" aria-label={tr('Table counts')}>
        {(Object.keys(STATE_LOOK) as TableState[]).map((s) => (
          <span
            key={s}
            className="flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold"
          >
            <span className={`size-2.5 rounded-full ${STATE_LOOK[s].dot}`} />
            {tr(STATE_LOOK[s].label)}
            <span className="num rounded-full bg-sand px-1.5 text-xs">{count(s)}</span>
          </span>
        ))}
        <span
          className="ms-auto flex rounded-full bg-sand p-1"
          role="radiogroup"
          aria-label={tr('View')}
        >
          {(['plan', 'list'] as const).map((v) => (
            <button
              key={v}
              role="radio"
              aria-checked={look === v}
              onClick={() => {
                localStorage.setItem(LOOK_KEY, v);
                setLook(v);
              }}
              className={`min-h-10 rounded-full px-4 text-sm font-bold ${look === v ? 'bg-white text-ink shadow-card' : 'text-muted'}`}
            >
              {v === 'plan' ? tr('Floor plan') : tr('List')}
            </button>
          ))}
        </span>
      </div>

      {floor.isLoading && <div className="mt-6 h-64 animate-pulse rounded-3xl bg-white" />}
      {floor.data?.length === 0 && (
        <p className="mt-10 text-center text-muted">
          {tr('No tables yet. An owner or manager adds them in Back office → Floor plan.')}
        </p>
      )}

      {look === 'plan' && shown && (
        <>
          {floor.data!.length > 1 && (
            <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label={tr('Floors')}>
              {floor.data!.map((a) => {
                const busy = a.tables.filter((t) => t.order).length;
                const ready = a.tables.some((t) => t.order && t.order.readyCount > 0);
                return (
                  <button
                    key={a.id}
                    role="tab"
                    aria-selected={a.id === shown.id}
                    onClick={() => setFloorId(a.id)}
                    className={`flex min-h-11 items-center gap-2 rounded-full border px-5 text-sm font-bold ${
                      a.id === shown.id
                        ? 'border-ink bg-ink text-white'
                        : 'border-line bg-white text-muted'
                    }`}
                  >
                    {a.name}
                    <span className="num text-xs opacity-70">
                      {busy}/{a.tables.length}
                    </span>
                    {ready && (
                      <span
                        className="size-2 rounded-full bg-emerald-500"
                        title={tr('Food is ready')}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <FloorPlan area={shown} onTap={setPicked} />
        </>
      )}

      {look === 'list' &&
        floor.data?.map((area) => (
          <section key={area.id} className="mt-6" aria-label={area.name}>
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold tracking-wider text-muted uppercase">
              {area.name}
              <span className="h-px flex-1 bg-line" />
            </h2>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
              {area.tables.map((t) => (
                <Tile key={t.id} table={t} onTap={() => setPicked(t)} />
              ))}
            </div>
          </section>
        ))}

      {picked && (
        <TableActions
          table={all.find((t) => t.id === picked.id) ?? picked}
          place={placeOf(floor.data ?? [], picked.id)}
          onClose={() => setPicked(null)}
          onOpened={() => {
            setPicked(null);
            onOpened();
          }}
        />
      )}
    </div>
  );
}

/** Soft colours of the portions, the same as on the back office's plan. */
const ZONE_TINT = [
  'border-amber-300 bg-amber-100/50 text-amber-900',
  'border-emerald-300 bg-emerald-100/50 text-emerald-900',
  'border-sky-300 bg-sky-100/50 text-sky-900',
  'border-rose-300 bg-rose-100/50 text-rose-900',
  'border-violet-300 bg-violet-100/50 text-violet-900',
];

/** One floor as the owner drew it. It fills the width; on a small screen it scrolls instead. */
function FloorPlan({ area, onTap }: { area: FloorArea; onTap: (t: FloorTable) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const cell = Math.min(60, Math.max(26, width / area.planW));
  const at = (r: { x: number; y: number; w: number; h: number }) => ({
    left: r.x * cell,
    top: r.y * cell,
    width: r.w * cell,
    height: r.h * cell,
  });
  return (
    <div className="mt-4 rounded-[28px] border border-line bg-white p-3">
      <div ref={box} className="overflow-x-auto rounded-2xl">
        <div
          className="relative rounded-2xl bg-cream"
          data-testid="plan"
          style={{ width: area.planW * cell, height: area.planH * cell }}
        >
          {area.zones.map((z, i) => (
            <div
              key={z.id}
              style={at(z)}
              className={`absolute rounded-2xl border-2 border-dashed text-xs font-bold ${ZONE_TINT[i % ZONE_TINT.length]}`}
            >
              <span className="pointer-events-none absolute top-1 start-1 z-10 max-w-[calc(100%-8px)] truncate rounded-full bg-white/80 px-2.5 py-0.5">
                {z.name}
              </span>
            </div>
          ))}
          {area.tables.map((t) => (
            <PlanTable key={t.id} table={t} cell={cell} style={at(t)} onTap={() => onTap(t)} />
          ))}
          {!area.tables.length && (
            <p className="absolute inset-0 flex items-center justify-center text-muted">
              {tr('No tables on this floor.')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function PlanTable(props: {
  table: FloorTable;
  cell: number;
  style: React.CSSProperties;
  onTap: () => void;
}) {
  const { table: t, cell } = props;
  const look = STATE_LOOK[t.state];
  const roomy = t.w >= 3 && t.h >= 3;
  const time = t.order
    ? since(t.order.since)
    : t.reservation
      ? timeOf(t.reservation.startsAt)
      : null;
  const who = t.order
    ? `#${t.order.orderNo} · ${t.order.guests ?? '–'}`
    : t.reservation
      ? t.reservation.guestName.split(' ')[0]
      : null;
  return (
    <button
      onClick={props.onTap}
      data-state={t.state}
      aria-label={tr('Table {0}, {1}', [t.label, look.label])}
      style={props.style}
      className="absolute transition active:scale-[.96]"
    >
      {chairSpots(t).map((c, i) => (
        <span
          key={i}
          className={`absolute rounded-[4px] ${look.dot} ${t.state === 'FREE' ? 'opacity-35' : 'opacity-70'}`}
          style={{
            width: cell * 0.56,
            height: cell * 0.3,
            left: c.x * cell,
            top: c.y * cell,
            transform: `translate(-50%, -50%) rotate(${c.turn}deg)`,
          }}
        />
      ))}
      <span
        className={`absolute flex flex-col items-center justify-center overflow-hidden border-2 leading-tight ${look.plan} ${
          t.shape === 'ROUND' ? 'rounded-full' : 'rounded-xl'
        }`}
        style={{ inset: cell * 0.3 }}
      >
        <span
          className="font-extrabold whitespace-nowrap"
          style={{
            fontSize: Math.min(20, Math.max(8, ((t.w - 0.9) * cell) / (t.label.length * 0.68))),
          }}
        >
          {tr(t.label)}
        </span>
        {roomy && who && <span className="max-w-[86%] truncate text-[11px] font-bold">{who}</span>}
        <span
          className={`num font-semibold whitespace-nowrap opacity-85 ${roomy ? 'text-[11px]' : 'text-[10px] tracking-tight'}`}
        >
          {time ?? (roomy ? tr('{0} seats', [t.capacity]) : t.capacity)}
        </span>
      </span>
      {t.order && t.order.readyCount > 0 && (
        <span className="absolute -top-1.5 -end-1.5 z-10 flex h-6 animate-pop items-center gap-1 rounded-full bg-emerald-600 px-2 text-[11px] font-bold text-white shadow ring-2 ring-white">
          <Icon name="bell" size={11} /> {t.order.readyCount}
        </span>
      )}
    </button>
  );
}

function Tile({ table: t, onTap }: { table: FloorTable; onTap: () => void }) {
  const money = useMoney();
  const look = STATE_LOOK[t.state];
  return (
    <button
      onClick={onTap}
      data-state={t.state}
      aria-label={tr('Table {0}, {1}', [t.label, look.label])}
      className={`relative flex min-h-[124px] flex-col rounded-3xl border-2 p-3.5 text-start transition active:scale-[.97] ${look.tile}`}
    >
      <span className="flex items-start justify-between">
        <span className="text-2xl leading-none font-extrabold">{tr(t.label)}</span>
        <span className="flex items-center gap-1 text-xs font-semibold opacity-80">
          <Icon name="guests" size={13} />
          {t.capacity}
        </span>
      </span>
      {t.order ? (
        <span className="mt-auto block text-sm">
          <span className="block font-bold">
            #{t.order.orderNo} · {t.order.guests ?? '–'} {tr('guests')}
          </span>
          <span className="block truncate text-xs opacity-90">
            {t.order.guestName ?? t.order.waiter.split(' ')[0]} · {since(t.order.since)}
          </span>
          {t.order.billTotal !== null && (
            <span className="num block text-xs font-extrabold">
              {money(t.order.billTotal)} {tr('due')}
            </span>
          )}
        </span>
      ) : t.reservation ? (
        <span className="mt-auto block text-sm">
          <span className="block font-bold">{timeOf(t.reservation.startsAt)}</span>
          <span className="block truncate text-xs">
            {t.reservation.guestName} · {t.reservation.partySize}
          </span>
        </span>
      ) : (
        <span className="mt-auto text-xs font-semibold opacity-70">{tr('Free')}</span>
      )}
      {t.order && t.order.readyCount > 0 && (
        <span className="absolute -top-2 -end-2 flex h-6 animate-pop items-center gap-1 rounded-full bg-emerald-600 px-2 text-[11px] font-bold text-white shadow ring-2 ring-white">
          <Icon name="bell" size={11} /> {t.order.readyCount}
        </span>
      )}
    </button>
  );
}

/** "Ground floor, Family hall": where a table is. */
function placeOf(floors: FloorArea[], tableId: string) {
  for (const a of floors) {
    const t = a.tables.find((x) => x.id === tableId);
    if (t) return [a.name, zoneOf(t, a.zones)?.name].filter(Boolean).join(', ');
  }
  return '';
}

/** What can be done with the tapped table. */
function TableActions(props: {
  table: FloorTable;
  place: string;
  onClose: () => void;
  onOpened: () => void;
}) {
  const t = props.table;
  const qc = useQueryClient();
  const seat = useSeat();
  const [busy, setBusy] = useState(false);

  async function openOrder() {
    if (!t.order) return;
    setBusy(true);
    try {
      const o = await api<Order>(`/orders/${t.order.id}`);
      qc.setQueryData(['order', o.id], o);
      const cart = useCart.getState();
      if (
        cart.lines.length &&
        cart.orderId !== o.id &&
        !confirm(
          tr('Add the {0} new item(s) on the till to table {1}?', [cart.lines.length, t.label]),
        )
      )
        return;
      cart.attach(o);
      props.onOpened();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  function walkIn() {
    const cart = useCart.getState();
    if (cart.orderId) cart.clear();
    cart.setOrderType('DINE_IN');
    cart.setTable({ id: t.id, label: t.label }, Math.min(t.capacity, 2));
    toast({
      text: tr('Table {0}: add the dishes, then send to the kitchen', [t.label]),
      tone: 'success',
    });
    props.onOpened();
  }

  async function seatBooking() {
    if (!t.reservation) return;
    setBusy(true);
    try {
      const res = await seat(t.reservation, t.id);
      toast({
        text: tr('{0} seated at {1} · order #{2} open', [
          res.reservation.guestName,
          t.label,
          res.order.orderNo,
        ]),
        tone: 'success',
      });
      props.onOpened();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const look = STATE_LOOK[t.state];
  return (
    <Modal
      title={tr('Table {0}', [t.label])}
      subtitle={tr('{0} · {1} seats{2}', [
        look.label,
        t.capacity,
        props.place && ` · ${props.place}`,
      ])}
      onClose={props.onClose}
      width="max-w-md"
    >
      {t.order ? (
        <div className="space-y-3">
          <p className="rounded-2xl bg-cream p-4 text-sm">
            {tr('Order')} <b>#{t.order.orderNo}</b> · {t.order.guests ?? '–'} {tr('guests ·')}{' '}
            {t.order.waiter} · {since(t.order.since)} {tr('ago')}
            {t.order.status === 'BILLED' && (
              <span className="mt-1 block font-semibold text-amber-800">
                {tr('Bill printed: waiting for payment')}
              </span>
            )}
          </p>
          <Action
            busy={busy}
            onClick={openOrder}
            primary
            icon={t.order.status === 'BILLED' ? 'cash' : 'list'}
          >
            {t.order.status === 'BILLED' ? tr('Open the bill') : tr('Open the order')}
          </Action>
        </div>
      ) : (
        <div className="space-y-3">
          {t.reservation && (
            <div className="rounded-2xl bg-blue-50 p-4 text-sm text-blue-900">
              <p className="font-bold">
                {t.reservation.guestName} · {t.reservation.partySize} {tr('guests ·')}{' '}
                {timeOf(t.reservation.startsAt)}
              </p>
              <p className="text-xs">
                R-{String(t.reservation.code).padStart(4, '0')} ·{' '}
                {t.reservation.status === 'PENDING' ? tr('not confirmed yet') : tr('confirmed')}
                {t.reservation.notes ? ` · ${t.reservation.notes}` : ''}
              </p>
            </div>
          )}
          {t.reservation && (
            <Action busy={busy} onClick={seatBooking} primary icon="check">
              {tr('Seat')} {t.reservation.guestName.split(' ')[0]} {tr('· opens the order')}
            </Action>
          )}
          <Action busy={busy} onClick={walkIn} primary={!t.reservation} icon="plus">
            {t.reservation ? tr('Seat a walk-in instead') : tr('Seat guests · new order')}
          </Action>
        </div>
      )}
    </Modal>
  );
}

function Action(props: {
  busy: boolean;
  onClick: () => void;
  primary?: boolean;
  icon: 'check' | 'plus' | 'list' | 'cash';
  children: React.ReactNode;
}) {
  return (
    <button
      disabled={props.busy}
      onClick={props.onClick}
      className={`flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl text-base font-bold transition active:scale-[.99] disabled:opacity-50 ${
        props.primary
          ? 'bg-brand-600 text-white shadow-ember hover:bg-brand-700'
          : 'border-2 border-line hover:bg-sand'
      }`}
    >
      <Icon name={props.icon} size={18} />
      {props.children}
    </button>
  );
}
