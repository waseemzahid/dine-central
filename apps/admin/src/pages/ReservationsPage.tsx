import {
  RESERVATION_SOURCES,
  SOURCE_LABEL,
  type ReservationSource,
  type ReservationStatus,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, del, patch, post } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { Icon } from '../components/icons';
import { Field, Modal, btn, inputCls } from '../components/ui';

// ───────────────────────── Types (from the API) ─────────────────────────

interface SetupTable {
  id: string;
  label: string;
  capacity: number;
  isActive: boolean;
  areaId: string;
}
interface SetupArea {
  id: string;
  name: string;
  sortOrder: number;
  tables: SetupTable[];
}
interface Booking {
  id: string;
  ref: string;
  guestName: string;
  guestPhone: string | null;
  partySize: number;
  startsAt: string;
  durationMin: number;
  table: { id: string; label: string } | null;
  status: ReservationStatus;
  source: ReservationSource;
  notes: string | null;
  order: { orderNo: number } | null;
  deposit: { paid: number; held: number; refunded: number; onBill: boolean };
  next: ReservationStatus[];
  createdBy: string;
  cancelReason: string | null;
}

const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');
const time = (d: string) =>
  new Date(d).toLocaleTimeString('en-PK', { hour: 'numeric', minute: '2-digit' });
const STATUS: Record<ReservationStatus, [string, string]> = {
  PENDING: ['Pending', 'bg-amber-50 text-amber-800'],
  CONFIRMED: ['Confirmed', 'bg-blue-50 text-blue-800'],
  SEATED: ['Seated', 'bg-emerald-50 text-emerald-800'],
  COMPLETED: ['Completed', 'bg-stone-100 text-stone-600'],
  NO_SHOW: ['No-show', 'bg-red-50 text-red-700'],
  CANCELLED: ['Cancelled', 'bg-stone-100 text-stone-500'],
};
const ACTION: Partial<Record<ReservationStatus, string>> = {
  CONFIRMED: 'Confirm',
  PENDING: 'Back to pending',
  CANCELLED: 'Cancel',
  NO_SHOW: 'No-show',
  COMPLETED: 'Complete',
};

/**
 * Reservations in the back office (Days 16–17): the floor plan (areas, tables, seats) and
 * the bookings of any day. Seating happens on the till, where the order opens.
 */
export function ReservationsPage() {
  const [tab, setTab] = useState<'bookings' | 'floor'>('bookings');
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">Reservations</p>
          <h1 className="text-3xl font-extrabold tracking-tight">
            {tab === 'bookings' ? 'Bookings' : 'Floor plan'}
          </h1>
        </div>
        <div role="tablist" className="flex rounded-full bg-sand p-1">
          {(
            [
              ['bookings', 'Bookings'],
              ['floor', 'Floor plan'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`rounded-full px-4 py-2 text-sm font-bold ${tab === id ? 'bg-ink text-white' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-6">{tab === 'bookings' ? <Bookings /> : <FloorPlan />}</div>
    </div>
  );
}

// ───────────────────────── Bookings (Day 17) ─────────────────────────

function Bookings() {
  const money = useMoney();
  const qc = useQueryClient();
  const [day, setDay] = useState(localDay());
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [party, setParty] = useState('');
  const [form, setForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qs = new URLSearchParams({ date: day });
  if (q.trim()) qs.set('q', q.trim());
  if (status) qs.set('status', status);
  if (party) {
    const [min, max] = party.split('-');
    if (min) qs.set('partyMin', min);
    if (max) qs.set('partyMax', max);
  }
  const list = useQuery({
    queryKey: ['bookings', qs.toString()],
    queryFn: () => api<{ reservations: Booking[] }>(`/reservations?${qs}`),
  });
  const rows = list.data?.reservations ?? [];
  const guests = rows
    .filter((r) => r.status !== 'CANCELLED' && r.status !== 'NO_SHOW')
    .reduce((a, r) => a + r.partySize, 0);

  async function move(b: Booking, to: ReservationStatus) {
    setError(null);
    try {
      const reason = to === 'CANCELLED' ? (prompt('Why is it cancelled?') ?? '') : undefined;
      if (to === 'CANCELLED' && reason === '') return;
      await post(`/reservations/${b.id}/status`, { status: to, reason });
      void qc.invalidateQueries({ queryKey: ['bookings'] });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="date"
          value={day}
          onChange={(e) => e.target.value && setDay(e.target.value)}
          aria-label="Day"
          className="rounded-full border border-line px-4 py-2 text-sm font-semibold"
        />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search name, phone, R-0042"
          aria-label="Search"
          className="min-w-[220px] flex-1 rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Status"
          className="rounded-full border border-line bg-white px-3 py-2 text-sm font-semibold"
        >
          <option value="">All statuses</option>
          <option value="PENDING,CONFIRMED">Upcoming</option>
          {(Object.keys(STATUS) as ReservationStatus[]).map((s) => (
            <option key={s} value={s}>
              {STATUS[s][0]}
            </option>
          ))}
        </select>
        <select
          value={party}
          onChange={(e) => setParty(e.target.value)}
          aria-label="Party size"
          className="rounded-full border border-line bg-white px-3 py-2 text-sm font-semibold"
        >
          <option value="">Any party size</option>
          <option value="1-2">1–2 guests</option>
          <option value="3-4">3–4 guests</option>
          <option value="5-8">5–8 guests</option>
          <option value="9-">9 or more</option>
        </select>
        <button onClick={() => setForm(true)} className={btn.primary}>
          <Icon name="plus" size={16} /> New booking
        </button>
      </div>
      <p className="mt-3 text-sm text-muted">
        {rows.length} booking{rows.length === 1 ? '' : 's'} · {guests} guests expected. Parties are
        seated on the till (Tables → Bookings), which opens their order.
      </p>
      {error && <p className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}

      {list.isLoading ? (
        <div className="mt-4 h-40 animate-pulse rounded-2xl bg-sand" />
      ) : rows.length === 0 ? (
        <p className="py-10 text-center text-muted">No bookings.</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="num w-full min-w-[860px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-semibold">Time</th>
                <th className="pb-2 font-semibold">Guest</th>
                <th className="pb-2 font-semibold">Party</th>
                <th className="pb-2 font-semibold">Table</th>
                <th className="pb-2 font-semibold">Status</th>
                <th className="pb-2 font-semibold">Deposit</th>
                <th className="pb-2 font-semibold" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((b) => (
                <tr key={b.id} className="align-top">
                  <td className="py-3 font-bold">{time(b.startsAt)}</td>
                  <td className="py-3">
                    <span className="block font-semibold">{b.guestName}</span>
                    <span className="text-xs text-muted">
                      {b.ref} · {SOURCE_LABEL[b.source]}
                      {b.guestPhone ? ` · ${b.guestPhone}` : ''}
                    </span>
                    {b.notes && <span className="block text-xs text-brand-700">{b.notes}</span>}
                  </td>
                  <td className="py-3">{b.partySize}</td>
                  <td className="py-3">{b.table?.label ?? '—'}</td>
                  <td className="py-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-bold ${STATUS[b.status][1]}`}
                    >
                      {STATUS[b.status][0]}
                    </span>
                    {b.order && (
                      <span className="mt-1 block text-xs text-muted">
                        Order #{b.order.orderNo}
                      </span>
                    )}
                    {b.cancelReason && (
                      <span className="mt-1 block text-xs text-muted">{b.cancelReason}</span>
                    )}
                  </td>
                  <td className="py-3">
                    {b.deposit.paid ? (
                      <span
                        className={
                          b.deposit.refunded
                            ? 'text-muted line-through'
                            : 'font-semibold text-emerald-700'
                        }
                      >
                        {money(b.deposit.paid)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="py-3 text-right">
                    <span className="inline-flex flex-wrap justify-end gap-1.5">
                      {b.next.map((to) =>
                        ACTION[to] ? (
                          <button
                            key={to}
                            onClick={() => move(b, to)}
                            className={`rounded-full border px-3 py-1 text-xs font-semibold ${to === 'CANCELLED' ? 'border-red-200 text-red-600 hover:bg-red-50' : 'border-line hover:bg-sand'}`}
                          >
                            {ACTION[to]}
                          </button>
                        ) : null,
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && (
        <NewBooking
          day={day}
          onClose={() => setForm(false)}
          onSaved={() => {
            setForm(false);
            void qc.invalidateQueries({ queryKey: ['bookings'] });
          }}
        />
      )}
    </Card>
  );
}

function NewBooking(props: { day: string; onClose: () => void; onSaved: () => void }) {
  const setup = useQuery({
    queryKey: ['floor-setup'],
    queryFn: () => api<SetupArea[]>('/floor/setup'),
  });
  const [f, setF] = useState({
    guestName: '',
    guestPhone: '',
    partySize: '2',
    date: props.day,
    time: '20:00',
    tableId: '',
    source: 'PHONE' as ReservationSource,
    notes: '',
    confirmed: true,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post('/reservations', {
        guestName: f.guestName,
        guestPhone: f.guestPhone || null,
        partySize: Number(f.partySize),
        startsAt: new Date(`${f.date}T${f.time}:00`).toISOString(),
        tableId: f.tableId || null,
        source: f.source,
        notes: f.notes || null,
        confirmed: f.confirmed,
      });
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="New booking"
      onClose={props.onClose}
      footer={
        <div className="flex items-center justify-end gap-3">
          {error && <p className="mr-auto text-sm text-red-600">{error}</p>}
          <button onClick={props.onClose} className={btn.ghost}>
            Cancel
          </button>
          <button
            onClick={save}
            disabled={busy || f.guestName.trim().length < 2}
            className={btn.primary}
          >
            Book table
          </button>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Guest name">
          <input value={f.guestName} onChange={set('guestName')} className={inputCls} autoFocus />
        </Field>
        <Field label="Mobile">
          <input
            value={f.guestPhone}
            onChange={set('guestPhone')}
            placeholder="0300 1234567"
            className={inputCls}
          />
        </Field>
        <Field label="Guests">
          <input
            value={f.partySize}
            onChange={set('partySize')}
            type="number"
            min={1}
            max={200}
            className={inputCls}
          />
        </Field>
        <Field label="Table" hint="optional">
          <select value={f.tableId} onChange={set('tableId')} className={inputCls}>
            <option value="">Decide later</option>
            {setup.data?.map((a) => (
              <optgroup key={a.id} label={a.name}>
                {a.tables
                  .filter((t) => t.isActive)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label} · {t.capacity} seats
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label="Date">
          <input type="date" value={f.date} onChange={set('date')} className={inputCls} />
        </Field>
        <Field label="Time">
          <input
            type="time"
            value={f.time}
            step={900}
            onChange={set('time')}
            className={inputCls}
          />
        </Field>
        <Field label="Booked by">
          <select value={f.source} onChange={set('source')} className={inputCls}>
            {RESERVATION_SOURCES.map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Notes">
          <input
            value={f.notes}
            onChange={set('notes')}
            placeholder="Birthday, high chair…"
            className={inputCls}
          />
        </Field>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          checked={f.confirmed}
          onChange={(e) => setF({ ...f, confirmed: e.target.checked })}
          className="size-4 accent-brand-600"
        />
        Confirmed with the guest
      </label>
    </Modal>
  );
}

// ───────────────────────── Floor plan (Day 16) ─────────────────────────

function FloorPlan() {
  const qc = useQueryClient();
  const setup = useQuery({
    queryKey: ['floor-setup'],
    queryFn: () => api<SetupArea[]>('/floor/setup'),
  });
  const [error, setError] = useState<string | null>(null);
  const [newArea, setNewArea] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['floor-setup'] });
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const areas = setup.data ?? [];
  const seats = areas
    .flatMap((a) => a.tables)
    .filter((t) => t.isActive)
    .reduce((s, t) => s + t.capacity, 0);
  const tableCount = areas.flatMap((a) => a.tables).filter((t) => t.isActive).length;

  function moveArea(i: number, by: number) {
    const ids = areas.map((a) => a.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    void run(() => api('/floor/areas/order', { method: 'PUT', body: JSON.stringify({ ids }) }));
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted">
          {areas.length} areas · {tableCount} tables · {seats} seats. Changes show on every till at
          once.
        </p>
        <form
          className="ml-auto flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newArea.trim()) return;
            void run(() => post('/floor/areas', { name: newArea.trim() })).then(() =>
              setNewArea(''),
            );
          }}
        >
          <input
            value={newArea}
            onChange={(e) => setNewArea(e.target.value)}
            placeholder="New area, e.g. Rooftop"
            aria-label="New area"
            className={`${inputCls} w-56`}
          />
          <button
            className={`${btn.primary} shrink-0 whitespace-nowrap`}
            disabled={!newArea.trim()}
          >
            <Icon name="plus" size={16} /> Add area
          </button>
        </form>
      </div>
      {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {setup.isLoading && <div className="h-40 animate-pulse rounded-3xl bg-white" />}
      {areas.map((a, i) => (
        <AreaCard
          key={a.id}
          area={a}
          areas={areas}
          first={i === 0}
          last={i === areas.length - 1}
          onMove={(by) => moveArea(i, by)}
          run={run}
        />
      ))}
    </div>
  );
}

function AreaCard(props: {
  area: SetupArea;
  areas: SetupArea[];
  first: boolean;
  last: boolean;
  onMove: (by: number) => void;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const a = props.area;
  const [label, setLabel] = useState('');
  const [capacity, setCapacity] = useState('4');
  const active = a.tables.filter((t) => t.isActive);
  const hidden = a.tables.filter((t) => !t.isActive);
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <input
          defaultValue={a.name}
          onBlur={(e) =>
            e.target.value.trim() &&
            e.target.value !== a.name &&
            void props.run(() => patch(`/floor/areas/${a.id}`, { name: e.target.value.trim() }))
          }
          aria-label="Area name"
          className="rounded-xl border border-transparent px-2 py-1 text-xl font-extrabold tracking-tight hover:border-line focus:border-brand-400 focus:outline-none"
        />
        <span className="text-sm text-muted">
          {active.length} tables · {active.reduce((s, t) => s + t.capacity, 0)} seats
        </span>
        <span className="ml-auto flex gap-1">
          <IconBtn
            label="Move up"
            disabled={props.first}
            onClick={() => props.onMove(-1)}
            icon="chevronDown"
            flip
          />
          <IconBtn
            label="Move down"
            disabled={props.last}
            onClick={() => props.onMove(1)}
            icon="chevronDown"
          />
          <IconBtn
            label="Delete area"
            disabled={a.tables.length > 0}
            onClick={() =>
              confirm(`Delete ${a.name}?`) && void props.run(() => del(`/floor/areas/${a.id}`))
            }
            icon="trash"
          />
        </span>
      </div>

      <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3">
        {active.map((t) => (
          <TableTile key={t.id} table={t} areas={props.areas} run={props.run} />
        ))}
        <form
          className="flex flex-col gap-2 rounded-2xl border-2 border-dashed border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!label.trim()) return;
            void props
              .run(() =>
                post('/floor/tables', {
                  areaId: a.id,
                  label: label.trim(),
                  capacity: Number(capacity) || 2,
                }),
              )
              .then(() => setLabel(''));
          }}
        >
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Table name, e.g. T13"
            aria-label={`New table in ${a.name}`}
            className={`${inputCls} py-1.5`}
          />
          <div className="flex gap-2">
            <input
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              type="number"
              min={1}
              max={50}
              aria-label="Seats"
              className={`${inputCls} py-1.5`}
            />
            <button className={`${btn.secondary} px-3 py-1.5`} disabled={!label.trim()}>
              <Icon name="plus" size={14} /> Add
            </button>
          </div>
        </form>
      </div>
      {hidden.length > 0 && (
        <p className="mt-3 text-sm text-muted">
          Hidden (kept for old bills):{' '}
          {hidden.map((t) => (
            <button
              key={t.id}
              onClick={() =>
                void props.run(() => patch(`/floor/tables/${t.id}`, { isActive: true }))
              }
              className="mr-2 font-semibold text-brand-600 underline-offset-2 hover:underline"
            >
              {t.label} (show)
            </button>
          ))}
        </p>
      )}
    </Card>
  );
}

function TableTile(props: {
  table: SetupTable;
  areas: SetupArea[];
  run: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const t = props.table;
  const save = (data: object) => void props.run(() => patch(`/floor/tables/${t.id}`, data));
  return (
    <div className="rounded-2xl border border-line bg-cream p-3">
      <div className="flex items-center gap-2">
        <input
          defaultValue={t.label}
          onBlur={(e) =>
            e.target.value.trim() &&
            e.target.value !== t.label &&
            save({ label: e.target.value.trim() })
          }
          aria-label="Table name"
          className="w-20 rounded-lg border border-transparent bg-transparent px-1 text-lg font-extrabold hover:border-line focus:border-brand-400 focus:bg-white focus:outline-none"
        />
        <button
          onClick={() =>
            confirm(`Remove table ${t.label}?`) &&
            void props.run(() => del(`/floor/tables/${t.id}`))
          }
          aria-label={`Remove ${t.label}`}
          className="ml-auto rounded-full p-1.5 text-muted hover:bg-white hover:text-red-600"
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2 text-sm">
        <label className="flex items-center gap-1.5 text-muted">
          <Icon name="guests" size={14} />
          <input
            defaultValue={t.capacity}
            type="number"
            min={1}
            max={50}
            onBlur={(e) =>
              Number(e.target.value) !== t.capacity &&
              Number(e.target.value) > 0 &&
              save({ capacity: Number(e.target.value) })
            }
            aria-label={`Seats at ${t.label}`}
            className="w-14 rounded-lg border border-line bg-white px-2 py-1 text-ink"
          />
        </label>
        {props.areas.length > 1 && (
          <select
            value={t.areaId}
            onChange={(e) => save({ areaId: e.target.value })}
            aria-label={`Area of ${t.label}`}
            className="min-w-0 flex-1 rounded-lg border border-line bg-white px-1.5 py-1 text-xs"
          >
            {props.areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

function IconBtn(props: {
  label: string;
  icon: 'chevronDown' | 'trash';
  onClick: () => void;
  disabled?: boolean;
  flip?: boolean;
}) {
  return (
    <button
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className="rounded-full p-2 text-muted hover:bg-sand hover:text-ink disabled:opacity-30"
    >
      <Icon name={props.icon} size={16} className={props.flip ? 'rotate-180' : ''} />
    </button>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-[28px] border border-line bg-white p-6 shadow-card">
      {children}
    </section>
  );
}
