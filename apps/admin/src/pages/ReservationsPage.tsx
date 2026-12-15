import { SOURCE_LABEL, type ReservationStatus } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BookingForm } from '../components/bookings/BookingForm';
import {
  ACTION,
  STATUS,
  isUpcoming,
  length,
  localDay,
  refreshBookings,
  time,
  type BookingCore,
} from '../components/bookings/data';
import { PageHead } from '../components/page';
import { api, patch, post } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';
import { Icon } from '../components/icons';
import { btn } from '../components/ui';

interface Booking extends BookingCore {
  deposit: { paid: number; held: number; refunded: number; onBill: boolean };
}

/**
 * Reservations in the back office (Day 17): the bookings of any day. Seating happens on the
 * till, where the order opens. The tables are drawn on the Floor plan page.
 */
export function ReservationsPage() {
  return (
    <div>
      <PageHead kicker="Reservations" title="Bookings">
        <Link to="/floor" className={btn.secondary}>
          <Icon name="table" size={16} /> Floor plan
        </Link>
      </PageHead>
      <div className="mt-6 space-y-5">
        <Bookings />
        <TurnTime />
      </div>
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
  const [form, setForm] = useState<{ booking?: Booking; start: Date } | null>(null);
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
      const r = await post<{ tableLost: string | null }>(`/reservations/${b.id}/status`, {
        status: to,
        reason,
      });
      if (r.tableLost) setError(`${b.guestName} needs a new table. ${r.tableLost}`);
      refreshBookings(qc);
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
              {STATUS[s].label}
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
        <button
          onClick={() => setForm({ start: new Date(`${day}T20:00:00`) })}
          className={btn.primary}
        >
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
                    {b.guest?.allergies && (
                      <span className="block text-xs font-bold text-red-700">
                        Allergy: {b.guest.allergies}
                      </span>
                    )}
                  </td>
                  <td className="py-3">{b.partySize}</td>
                  <td className="py-3">{b.table?.label ?? '—'}</td>
                  <td className="py-3">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-bold ${STATUS[b.status].pill}`}
                    >
                      {STATUS[b.status].label}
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
                      {isUpcoming(b) && (
                        <button
                          onClick={() => setForm({ booking: b, start: new Date(b.startsAt) })}
                          className="rounded-full border border-line px-3 py-1 text-xs font-semibold hover:bg-sand"
                        >
                          Edit
                        </button>
                      )}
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
        <BookingForm {...form} onClose={() => setForm(null)} onSaved={() => setForm(null)} />
      )}
    </Card>
  );
}

/** How long a party keeps a table: the default length of a booking (Day 19). */
function TurnTime() {
  const qc = useQueryClient();
  const isOwner = useSession((s) => s.session?.user.role === 'OWNER');
  const settings = useQuery({
    queryKey: ['turn-time'],
    queryFn: () => api<{ turnTimeMin: number }>('/settings'),
  });
  const [error, setError] = useState<string | null>(null);
  const now = settings.data?.turnTimeMin;
  if (!now) return null;
  const options = [...new Set([45, 60, 75, 90, 105, 120, 150, 180, now])].sort((a, b) => a - b);
  return (
    <label className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-white px-5 py-3 text-sm">
      <span className="font-semibold">A party usually keeps a table for</span>
      <select
        value={now}
        disabled={!isOwner}
        aria-label="Turn time"
        onChange={async (e) => {
          setError(null);
          try {
            await patch('/settings', { turnTimeMin: Number(e.target.value) });
            await qc.invalidateQueries({ queryKey: ['turn-time'] });
            refreshBookings(qc);
          } catch (err) {
            setError((err as Error).message);
          }
        }}
        className="rounded-full border border-line bg-white px-3 py-1.5 font-bold"
      >
        {options.map((m) => (
          <option key={m} value={m}>
            {length(m)}
          </option>
        ))}
      </select>
      <span className="text-muted">
        New bookings hold their table this long, and nobody else can book it meanwhile.
        {!isOwner && ' Only the owner can change it.'}
      </span>
      {error && <span className="text-red-600">{error}</span>}
    </label>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <section className="rounded-[28px] border border-line bg-white p-6 shadow-card">
      {children}
    </section>
  );
}
