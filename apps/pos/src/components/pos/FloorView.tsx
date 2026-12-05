import type { TableState } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useCart } from '../../lib/cart';
import { useFloor, useMoney, type FloorTable } from '../../lib/menu';
import { since, type Order } from '../../lib/orders';
import { timeOf, useSeat } from '../../lib/reservations';
import { Icon } from '../icons';
import { Modal } from '../ui';
import { BookingsView } from './BookingsView';
import { toast } from './Toasts';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Colours of the live map: free green, occupied red, reserved blue, bill printed amber. */
export const STATE_LOOK: Record<TableState, { label: string; tile: string; dot: string }> = {
  FREE: {
    label: 'Free',
    tile: 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:border-emerald-400',
    dot: 'bg-emerald-500',
  },
  OCCUPIED: {
    label: 'Occupied',
    tile: 'border-red-300 bg-red-500 text-white shadow-[0_10px_24px_-12px_rgb(220_38_38/.8)]',
    dot: 'bg-red-500',
  },
  RESERVED: {
    label: 'Reserved',
    tile: 'border-blue-300 bg-blue-50 text-blue-900 hover:border-blue-400',
    dot: 'bg-blue-500',
  },
  BILL_PRINTED: {
    label: 'Bill printed',
    tile: 'border-amber-300 bg-amber-400 text-amber-950',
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
          <h1 className="text-[26px] font-extrabold tracking-tight">Tables</h1>
          <p className="text-sm text-muted">Live from every till · tap a table to open it</p>
        </div>
        <div role="tablist" className="ml-auto flex rounded-full bg-sand p-1">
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

function TableMap({ onOpened }: { onOpened: () => void }) {
  const floor = useFloor();
  const [picked, setPicked] = useState<FloorTable | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000); // "12 min" stays current
    return () => clearInterval(t);
  }, []);

  const all = floor.data?.flatMap((a) => a.tables) ?? [];
  const count = (s: TableState) => all.filter((t) => t.state === s).length;

  return (
    <div className="-mr-2 min-h-0 flex-1 overflow-y-auto pt-4 pr-2 pb-8">
      <div className="flex flex-wrap gap-2" aria-label="Table counts">
        {(Object.keys(STATE_LOOK) as TableState[]).map((s) => (
          <span
            key={s}
            className="flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold"
          >
            <span className={`size-2.5 rounded-full ${STATE_LOOK[s].dot}`} />
            {STATE_LOOK[s].label}
            <span className="num rounded-full bg-sand px-1.5 text-xs">{count(s)}</span>
          </span>
        ))}
      </div>

      {floor.isLoading && <div className="mt-6 h-64 animate-pulse rounded-3xl bg-white" />}
      {floor.data?.length === 0 && (
        <p className="mt-10 text-center text-muted">
          No tables yet. An owner or manager adds them in Back office → Reservations → Floor plan.
        </p>
      )}

      {floor.data?.map((area) => (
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

function Tile({ table: t, onTap }: { table: FloorTable; onTap: () => void }) {
  const money = useMoney();
  const look = STATE_LOOK[t.state];
  return (
    <button
      onClick={onTap}
      data-state={t.state}
      aria-label={`Table ${t.label}, ${look.label}`}
      className={`relative flex min-h-[124px] flex-col rounded-3xl border-2 p-3.5 text-left transition active:scale-[.97] ${look.tile}`}
    >
      <span className="flex items-start justify-between">
        <span className="text-2xl leading-none font-extrabold">{t.label}</span>
        <span className="flex items-center gap-1 text-xs font-semibold opacity-80">
          <Icon name="guests" size={13} />
          {t.capacity}
        </span>
      </span>
      {t.order ? (
        <span className="mt-auto block text-sm">
          <span className="block font-bold">
            #{t.order.orderNo} · {t.order.guests ?? '–'} guests
          </span>
          <span className="block truncate text-xs opacity-90">
            {t.order.guestName ?? t.order.waiter.split(' ')[0]} · {since(t.order.since)}
          </span>
          {t.order.billTotal !== null && (
            <span className="num block text-xs font-extrabold">{money(t.order.billTotal)} due</span>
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
        <span className="mt-auto text-xs font-semibold opacity-70">Free</span>
      )}
      {t.order && t.order.readyCount > 0 && (
        <span className="absolute -top-2 -right-2 flex h-6 animate-pop items-center gap-1 rounded-full bg-emerald-600 px-2 text-[11px] font-bold text-white shadow ring-2 ring-white">
          <Icon name="bell" size={11} /> {t.order.readyCount}
        </span>
      )}
    </button>
  );
}

/** What can be done with the tapped table. */
function TableActions(props: { table: FloorTable; onClose: () => void; onOpened: () => void }) {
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
        !confirm(`Add the ${cart.lines.length} new item(s) on the till to table ${t.label}?`)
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
    toast({ text: `Table ${t.label}: add the dishes, then send to the kitchen`, tone: 'success' });
    props.onOpened();
  }

  async function seatBooking() {
    if (!t.reservation) return;
    setBusy(true);
    try {
      const res = await seat(t.reservation, t.id);
      toast({
        text: `${res.reservation.guestName} seated at ${t.label} · order #${res.order.orderNo} open`,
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
      title={`Table ${t.label}`}
      subtitle={`${look.label} · ${t.capacity} seats`}
      onClose={props.onClose}
      width="max-w-md"
    >
      {t.order ? (
        <div className="space-y-3">
          <p className="rounded-2xl bg-cream p-4 text-sm">
            Order <b>#{t.order.orderNo}</b> · {t.order.guests ?? '–'} guests · {t.order.waiter} ·{' '}
            {since(t.order.since)} ago
            {t.order.status === 'BILLED' && (
              <span className="mt-1 block font-semibold text-amber-800">
                Bill printed: waiting for payment
              </span>
            )}
          </p>
          <Action
            busy={busy}
            onClick={openOrder}
            primary
            icon={t.order.status === 'BILLED' ? 'cash' : 'list'}
          >
            {t.order.status === 'BILLED' ? 'Open the bill' : 'Open the order'}
          </Action>
        </div>
      ) : (
        <div className="space-y-3">
          {t.reservation && (
            <div className="rounded-2xl bg-blue-50 p-4 text-sm text-blue-900">
              <p className="font-bold">
                {t.reservation.guestName} · {t.reservation.partySize} guests ·{' '}
                {timeOf(t.reservation.startsAt)}
              </p>
              <p className="text-xs">
                R-{String(t.reservation.code).padStart(4, '0')} ·{' '}
                {t.reservation.status === 'PENDING' ? 'not confirmed yet' : 'confirmed'}
                {t.reservation.notes ? ` · ${t.reservation.notes}` : ''}
              </p>
            </div>
          )}
          {t.reservation && (
            <Action busy={busy} onClick={seatBooking} primary icon="check">
              Seat {t.reservation.guestName.split(' ')[0]} · opens the order
            </Action>
          )}
          <Action busy={busy} onClick={walkIn} primary={!t.reservation} icon="plus">
            {t.reservation ? 'Seat a walk-in instead' : 'Seat guests · new order'}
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
