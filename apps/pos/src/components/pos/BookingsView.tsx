import {
  type TillPaymentMethod,
  PAYMENT_METHOD_LABEL,
  RESERVATION_SOURCES,
  SOURCE_LABEL,
  type ReservationSource,
} from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, patch, post } from '../../lib/api';
import { useCanPay, withApproval } from '../../lib/billing';
import { useFloor, useMoney, useTillMethods } from '../../lib/menu';
import {
  STATUS_LOOK,
  localDay,
  shiftDay,
  timeOf,
  useAvailability,
  useReservations,
  useSeat,
  type Reservation,
} from '../../lib/reservations';
import { Icon } from '../icons';
import { Modal, inputCls } from '../ui';
import { CashDrawerSheet } from './CashDrawerSheet';
import { AllergyNote } from './GuestPanel';
import { MoneyPad, typedPaisa } from './MoneyPad';
import { toast } from './Toasts';
import { tr, dateLocale } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

const STATUS_FILTERS = [
  { id: '', label: tr('All') },
  { id: 'PENDING,CONFIRMED', label: tr('Upcoming') },
  { id: 'SEATED', label: tr('Seated') },
  { id: 'COMPLETED', label: tr('Completed') },
  { id: 'NO_SHOW,CANCELLED', label: tr('No-show / cancelled') },
] as const;
const PARTY_FILTERS = [
  { label: tr('Any size') },
  { label: '1–2', min: 1, max: 2 },
  { label: '3–4', min: 3, max: 4 },
  { label: '5–8', min: 5, max: 8 },
  { label: '9+', min: 9 },
] as const;

/**
 * The day's bookings (Day 17): search by name, phone or booking number, filter by date, party
 * size and status, and move each booking along: confirm, seat (opens its order in one tap),
 * no-show, cancel. Deposits are taken here too.
 */
export function BookingsView({ onOpened }: { onOpened: () => void }) {
  const [day, setDay] = useState(localDay());
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<string>('');
  const [party, setParty] = useState(0);
  const [form, setForm] = useState<{ booking?: Reservation; walkIn?: boolean } | null>(null);
  const p = PARTY_FILTERS[party];
  const list = useReservations({
    date: day,
    q,
    status,
    partyMin: 'min' in p ? p.min : undefined,
    partyMax: 'max' in p ? p.max : undefined,
  });
  const rows = list.data?.reservations ?? [];
  const today = localDay();

  return (
    <div className="-me-2 min-h-0 flex-1 overflow-y-auto pt-4 pe-2 pb-8">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-full border border-line bg-white p-1">
          <button
            aria-label={tr('Previous day')}
            onClick={() => setDay((d) => shiftDay(d, -1))}
            className="rounded-full p-2 hover:bg-sand"
          >
            <Icon name="arrowLeft" size={16} />
          </button>
          <input
            type="date"
            value={day}
            onChange={(e) => e.target.value && setDay(e.target.value)}
            aria-label={tr('Day')}
            className="bg-transparent px-1 text-sm font-semibold outline-none"
          />
          <button
            aria-label={tr('Next day')}
            onClick={() => setDay((d) => shiftDay(d, 1))}
            className="rounded-full p-2 hover:bg-sand"
          >
            <Icon name="chevronRight" size={16} />
          </button>
        </div>
        {day !== today && (
          <button
            onClick={() => setDay(today)}
            className="rounded-full px-3 py-2 text-sm font-semibold text-brand-600 hover:bg-brand-50"
          >
            {tr('Today')}
          </button>
        )}
        <label className="flex min-h-10 min-w-[200px] flex-1 items-center gap-2 rounded-full bg-sand px-4 text-muted focus-within:ring-4 focus-within:ring-brand-100">
          <Icon name="search" size={16} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tr('Name, phone or R-0042')}
            aria-label={tr('Search bookings')}
            className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted"
          />
        </label>
        <button
          onClick={() => setForm({ walkIn: true })}
          className="flex min-h-10 items-center gap-1.5 rounded-full border-2 border-ink/85 px-4 text-sm font-bold hover:bg-ink hover:text-white"
        >
          <Icon name="guests" size={16} /> {tr('Walk-in')}
        </button>
        <button
          onClick={() => setForm({})}
          className="flex min-h-10 items-center gap-1.5 rounded-full bg-brand-600 px-4 text-sm font-bold text-white shadow-ember hover:bg-brand-700"
        >
          <Icon name="plus" size={16} /> {tr('New booking')}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {STATUS_FILTERS.map((f) => (
          <Chip key={f.label} on={status === f.id} onClick={() => setStatus(f.id)}>
            {tr(f.label)}
          </Chip>
        ))}
        <span className="mx-1 w-px bg-line" />
        {PARTY_FILTERS.map((f, i) => (
          <Chip key={f.label} on={party === i} onClick={() => setParty(i)}>
            {tr(f.label)}
          </Chip>
        ))}
      </div>

      <ul className="mt-4 space-y-2.5">
        {list.isLoading && <li className="h-24 animate-pulse rounded-3xl bg-white" />}
        {!list.isLoading && rows.length === 0 && (
          <li className="py-14 text-center text-muted">
            <Icon name="reservations" size={30} className="mx-auto opacity-50" />
            <p className="mt-2 font-semibold text-ink">
              {tr('No bookings')}
              {q || status || party ? tr(' match') : tr(' on this day')}
            </p>
            <p className="text-sm">{tr('Take a phone booking with New booking.')}</p>
          </li>
        )}
        {rows.map((r) => (
          <BookingCard
            key={r.id}
            booking={r}
            onOpened={onOpened}
            onEdit={() => setForm({ booking: r })}
          />
        ))}
      </ul>

      {form && (
        <BookingForm
          booking={form.booking}
          walkIn={form.walkIn}
          day={day}
          onClose={() => setForm(null)}
          onOpened={() => {
            setForm(null);
            onOpened();
          }}
        />
      )}
    </div>
  );
}

function Chip(props: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      className={`min-h-9 rounded-full px-3.5 text-sm font-semibold ${props.on ? 'bg-ink text-white' : 'border border-line bg-white text-stone-700 hover:bg-sand'}`}
    >
      {props.children}
    </button>
  );
}

// ───────────────────────── One booking ─────────────────────────

function BookingCard(props: { booking: Reservation; onOpened: () => void; onEdit: () => void }) {
  const r = props.booking;
  const money = useMoney();
  const qc = useQueryClient();
  const seat = useSeat();
  const canPay = useCanPay();
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<'seat' | 'deposit' | 'cancel' | 'refund' | 'drawer' | null>(
    null,
  );
  const look = STATUS_LOOK[r.status];
  const open = r.status === 'PENDING' || r.status === 'CONFIRMED';
  const late = open && new Date(r.startsAt).getTime() < Date.now() - 15 * 60_000;

  async function move(status: string, reason?: string) {
    setBusy(true);
    try {
      const res = await post<{ tableLost: string | null }>(`/reservations/${r.id}/status`, {
        status,
        reason,
      });
      if (res.tableLost)
        toast({
          text: tr('{0} needs a new table. {1}', [r.guestName, res.tableLost]),
          tone: 'error',
        });
      void qc.invalidateQueries({ queryKey: ['reservations'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function seatNow(tableId?: string) {
    setBusy(true);
    try {
      const res = await seat(r, tableId);
      toast({
        text: tr('{0} seated at {1} · order #{2} open', [
          r.guestName,
          res.order.table?.label,
          res.order.orderNo,
        ]),
        tone: 'success',
      });
      setSheet(null);
      props.onOpened();
    } catch (e) {
      // No table yet, or it is taken: pick one.
      if (e instanceof ApiError && (e.code === 'PICK_TABLE' || e.code === 'TABLE_BUSY')) {
        if (e.code === 'TABLE_BUSY') toast({ text: e.message, tone: 'error' });
        setSheet('seat');
      } else toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      className={`rounded-3xl border bg-white p-4 shadow-card ${late ? 'border-red-200' : 'border-line'}`}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-16 shrink-0 text-center">
          <p className="num text-lg leading-tight font-extrabold">
            {timeOf(r.startsAt).replace(/\s?[ap]m/i, '')}
          </p>
          <p className="text-xs font-semibold text-muted uppercase">
            {timeOf(r.startsAt).match(/[ap]m/i)?.[0]}
          </p>
        </div>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-[17px] font-extrabold">{r.guestName}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ring-1 ${look.cls}`}>
              {tr(look.label)}
            </span>
            {late && (
              <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                {tr('Late')}
              </span>
            )}
          </p>
          <p className="mt-0.5 text-sm text-muted">
            <span className="font-semibold text-ink">
              {r.partySize} {tr('guests')}
            </span>{' '}
            · {r.table ? tr('Table {0}', [r.table.label]) : tr('No table yet')} · {r.ref} ·{' '}
            {tr(SOURCE_LABEL[r.source])}
            {r.guestPhone ? ` · ${r.guestPhone}` : ''}
          </p>
          {r.notes && (
            <p className="mt-1 flex items-center gap-1 text-sm font-medium text-brand-700">
              <Icon name="note" size={13} /> {r.notes}
            </p>
          )}
          {r.guest?.allergies && (
            <AllergyNote text={r.guest.allergies} className="mt-1.5 w-fit py-1" />
          )}
          {r.deposit.paid > 0 && (
            <p className="mt-1 text-sm font-semibold text-emerald-700">
              {tr('Deposit')} {money(r.deposit.held)}
              {r.deposit.refunded > 0 && tr(' (refunded)')}
              {r.deposit.onBill && tr(' · on the bill')}
            </p>
          )}
          {r.status === 'CANCELLED' && r.cancelReason && (
            <p className="mt-1 text-sm text-stone-500">
              {tr('Cancelled:')} {r.cancelReason}
            </p>
          )}
          {r.order && r.status === 'SEATED' && (
            <p className="mt-1 text-sm text-emerald-800">
              {tr('Seated · order #')}
              {r.order.orderNo}
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {open && (
          <button
            disabled={busy}
            onClick={() => seatNow()}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-brand-600 px-5 text-sm font-bold text-white shadow-ember hover:bg-brand-700 disabled:opacity-50"
          >
            <Icon name="check" size={16} /> {tr('Seat')}
            {r.table ? tr(' at {0}', [r.table.label]) : ''}
          </button>
        )}
        {r.status === 'PENDING' && (
          <Small disabled={busy} onClick={() => move('CONFIRMED')}>
            {tr('Confirm')}
          </Small>
        )}
        {open && canPay && (
          <Small disabled={busy} onClick={() => setSheet('deposit')}>
            {tr('Deposit')}
          </Small>
        )}
        {open && (
          <Small disabled={busy} onClick={props.onEdit}>
            {tr('Edit')}
          </Small>
        )}
        {open && (
          <Small disabled={busy} onClick={() => move('NO_SHOW')}>
            {tr('No-show')}
          </Small>
        )}
        {open && (
          <Small disabled={busy} danger onClick={() => setSheet('cancel')}>
            {tr('Cancel')}
          </Small>
        )}
        {r.status === 'SEATED' && (
          <Small disabled={busy} onClick={() => move('COMPLETED')}>
            {tr('Mark completed')}
          </Small>
        )}
        {(r.status === 'NO_SHOW' || r.status === 'CANCELLED') && (
          <Small disabled={busy} onClick={() => move('CONFIRMED')}>
            {tr('Bring back')}
          </Small>
        )}
        {(r.status === 'NO_SHOW' || r.status === 'CANCELLED') && canPay && r.deposit.held > 0 && (
          <Small disabled={busy} danger onClick={() => setSheet('refund')}>
            {tr('Refund deposit')}
          </Small>
        )}
      </div>

      {sheet === 'seat' && (
        <SeatSheet booking={r} busy={busy} onPick={seatNow} onClose={() => setSheet(null)} />
      )}
      {sheet === 'deposit' && (
        <DepositSheet
          booking={r}
          onClose={() => setSheet(null)}
          onNoShift={() => setSheet('drawer')}
        />
      )}
      {sheet === 'drawer' && <CashDrawerSheet onClose={() => setSheet('deposit')} />}
      {sheet === 'cancel' && (
        <ReasonSheet
          title={tr("Cancel {0}'s booking?", [r.guestName])}
          reasons={['Guest cancelled', 'Changed date', 'Restaurant closed']}
          action="Cancel booking"
          onClose={() => setSheet(null)}
          onDone={async (reason) => {
            await move('CANCELLED', reason);
            setSheet(null);
          }}
        />
      )}
      {sheet === 'refund' && <RefundDepositSheet booking={r} onClose={() => setSheet(null)} />}
    </li>
  );
}

function Small(props: {
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      className={`min-h-11 rounded-full border px-4 text-sm font-semibold disabled:opacity-50 ${
        props.danger
          ? 'border-red-200 text-red-600 hover:bg-red-50'
          : 'border-line text-stone-700 hover:bg-sand'
      }`}
    >
      {props.children}
    </button>
  );
}

// ───────────────────────── Seat at which table ─────────────────────────

function SeatSheet(props: {
  booking: Reservation;
  busy: boolean;
  onPick: (tableId: string) => void;
  onClose: () => void;
}) {
  const floor = useFloor();
  const r = props.booking;
  return (
    <Modal
      title={tr('Seat {0}', [r.guestName])}
      subtitle={tr('{0} guests. Pick a free table: seating opens their order.', [r.partySize])}
      onClose={props.onClose}
      width="max-w-2xl"
    >
      {floor.data?.map((a) => (
        <div key={a.id} className="mb-4">
          <p className="mb-2 text-xs font-bold tracking-wider text-muted uppercase">{a.name}</p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {a.tables.map((t) => {
              const taken = !!t.order || (t.reservation !== null && t.reservation.id !== r.id);
              const small = t.capacity < r.partySize;
              return (
                <button
                  key={t.id}
                  disabled={props.busy || !!t.order}
                  onClick={() => props.onPick(t.id)}
                  className={`min-h-20 rounded-2xl border-2 px-2 text-center transition disabled:opacity-35 ${
                    taken
                      ? 'border-blue-200 bg-blue-50'
                      : 'border-emerald-200 bg-emerald-50 hover:border-emerald-500'
                  }`}
                >
                  <span className="block text-lg font-extrabold">{tr(t.label)}</span>
                  <span
                    className={`block text-xs font-semibold ${small ? 'text-red-600' : 'text-muted'}`}
                  >
                    {t.capacity} {tr('seats')}
                    {small ? tr(' · small') : ''}
                  </span>
                  {t.reservation && t.reservation.id !== r.id && (
                    <span className="block text-[11px] text-blue-700">
                      {timeOf(t.reservation.startsAt)} {tr('booked')}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </Modal>
  );
}

// ───────────────────────── New / edit booking ─────────────────────────

function BookingForm(props: {
  booking?: Reservation;
  walkIn?: boolean;
  day: string;
  onClose: () => void;
  onOpened: () => void;
}) {
  const b = props.booking;
  const qc = useQueryClient();
  const floor = useFloor();
  const seat = useSeat();
  const pad = (n: number) => String(n).padStart(2, '0');
  // Editing: the booking's own time. New for today: the next quarter hour at least 30 min
  // away (which may be after midnight, so the date comes from it too). Another day: 8 pm.
  const initial = (() => {
    if (b) return new Date(b.startsAt);
    if (props.day !== localDay() && !props.walkIn) return new Date(`${props.day}T20:00:00`);
    const d = new Date(Date.now() + 30 * 60_000);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    return d;
  })();
  const [f, setF] = useState({
    guestName: b?.guestName ?? (props.walkIn ? 'Walk-in' : ''),
    guestPhone: b?.guestPhone ?? '',
    partySize: b?.partySize ?? 2,
    date: localDay(initial),
    time: `${pad(initial.getHours())}:${pad(initial.getMinutes())}`,
    tableId: b?.table?.id ?? '',
    source: (b?.source ?? (props.walkIn ? 'WALK_IN' : 'PHONE')) as ReservationSource,
    notes: b?.notes ?? '',
    confirmed: false,
  });
  const [busy, setBusy] = useState(false);
  const tables = floor.data?.flatMap((a) => a.tables.map((t) => ({ ...t, area: a.name }))) ?? [];

  // Checked while the form is filled in, so a double booking shows before it is saved.
  const [openedAt] = useState(() => new Date());
  const start = props.walkIn ? openedAt : new Date(`${f.date}T${f.time}:00`);
  const validTime = !Number.isNaN(start.getTime());
  const availability = useAvailability(
    validTime ? start.toISOString() : null,
    b?.durationMin,
    b?.id,
  );
  const takenBy = new Map(availability.data?.tables.map((t) => [t.id, t.taken]));
  const picked = tables.find((t) => t.id === f.tableId);
  const taken = picked ? takenBy.get(picked.id) : null;
  const tooSmall = !!picked && !taken && picked.capacity < f.partySize;

  async function save() {
    setBusy(true);
    try {
      const startsAt = props.walkIn ? new Date().toISOString() : start.toISOString();
      const body = {
        guestName: f.guestName.trim(),
        guestPhone: f.guestPhone.trim() || null,
        partySize: f.partySize,
        startsAt,
        tableId: f.tableId || null,
        ...(tooSmall && { allowSmallTable: true }),
        notes: f.notes.trim() || null,
      };
      if (b) {
        await patch(`/reservations/${b.id}`, { ...body, source: f.source });
        toast({ text: tr('Booking updated'), tone: 'success' });
        props.onClose();
      } else {
        const created = await post<Reservation>('/reservations', {
          ...body,
          source: f.source,
          confirmed: f.confirmed,
        });
        if (props.walkIn) {
          // Walk-ins sit down straight away: seat them, which opens the order.
          const res = await seat(created, f.tableId || undefined);
          toast({
            text: tr('Walk-in seated at {0} · order #{1}', [
              res.order.table?.label,
              res.order.orderNo,
            ]),
            tone: 'success',
          });
          props.onOpened();
        } else {
          toast({
            text: tr('Booked {0} for {1}', [created.ref, created.guestName]),
            tone: 'success',
          });
          props.onClose();
        }
      }
      void qc.invalidateQueries({ queryKey: ['reservations'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const valid =
    f.guestName.trim().length >= 2 && validTime && !taken && (!props.walkIn || f.tableId);
  return (
    <Modal
      title={b ? tr('Edit {0}', [b.ref]) : props.walkIn ? tr('Seat a walk-in') : tr('New booking')}
      subtitle={
        props.walkIn ? tr('Guests at the door: pick a table and they are seated now.') : undefined
      }
      onClose={props.onClose}
      width="max-w-xl"
      footer={
        <button
          disabled={busy || !valid}
          onClick={save}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
        >
          {busy
            ? tr('Saving…')
            : `${b ? 'Save changes' : props.walkIn ? 'Seat now' : 'Book table'}${tooSmall ? ' anyway' : ''}`}
        </button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold">
          {tr('Guest name')}
          <input
            value={f.guestName}
            onChange={(e) => setF({ ...f, guestName: e.target.value })}
            className={`${inputCls} mt-1`}
            autoFocus={!props.walkIn}
          />
        </label>
        <label className="block text-sm font-semibold">
          {tr('Mobile')}
          <input
            value={f.guestPhone}
            onChange={(e) => setF({ ...f, guestPhone: e.target.value })}
            inputMode="tel"
            placeholder="07700 900123"
            className={`${inputCls} mt-1`}
          />
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        <span className="text-sm font-semibold">{tr('Party')}</span>
        <div className="flex items-center rounded-full bg-white p-1 ring-1 ring-line">
          <button
            aria-label={tr('Fewer guests')}
            onClick={() => setF({ ...f, partySize: Math.max(1, f.partySize - 1) })}
            className="flex size-10 items-center justify-center rounded-full hover:bg-sand"
          >
            <Icon name="minus" />
          </button>
          <span className="num w-20 text-center font-bold">
            {f.partySize} {tr('guests')}
          </span>
          <button
            aria-label={tr('More guests')}
            onClick={() => setF({ ...f, partySize: Math.min(200, f.partySize + 1) })}
            className="flex size-10 items-center justify-center rounded-full hover:bg-sand"
          >
            <Icon name="plus" />
          </button>
        </div>
        {!props.walkIn && (
          <>
            <input
              type="date"
              value={f.date}
              onChange={(e) => setF({ ...f, date: e.target.value })}
              aria-label={tr('Date')}
              className={`${inputCls} w-auto`}
            />
            <input
              type="time"
              value={f.time}
              step={900}
              onChange={(e) => setF({ ...f, time: e.target.value })}
              aria-label={tr('Time')}
              className={`${inputCls} w-auto`}
            />
          </>
        )}
      </div>

      <p className="mt-4 mb-2 text-sm font-semibold">
        {tr('Table')} {props.walkIn ? '' : tr('(optional)')}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {!props.walkIn && (
          <button
            onClick={() => setF({ ...f, tableId: '' })}
            className={`min-h-10 rounded-full px-3 text-sm font-semibold ${f.tableId === '' ? 'bg-ink text-white' : 'border border-line'}`}
          >
            {tr('Decide later')}
          </button>
        )}
        {tables.map((t) => {
          const small = t.capacity < f.partySize;
          const busyNow = (props.walkIn && !!t.order) || !!takenBy.get(t.id);
          return (
            <button
              key={t.id}
              disabled={busyNow && f.tableId !== t.id}
              onClick={() => setF({ ...f, tableId: t.id })}
              title={takenBy.get(t.id) ?? tr('{0} · {1} seats', [t.area, t.capacity])}
              className={`min-h-10 rounded-full px-3 text-sm font-semibold disabled:opacity-30 ${
                f.tableId === t.id
                  ? taken
                    ? 'bg-red-600 text-white'
                    : 'bg-brand-600 text-white'
                  : small
                    ? 'border border-dashed border-stone-300 text-stone-400'
                    : 'border border-line'
              }`}
            >
              {tr(t.label)} <span className="text-xs opacity-75">· {t.capacity}</span>
            </button>
          );
        })}
      </div>

      {picked && (taken || tooSmall) && (
        <p
          role="alert"
          className={`mt-3 flex gap-2 rounded-2xl p-3 text-sm font-medium ${taken ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}
        >
          <Icon name="alert" size={18} className="shrink-0" />
          {taken
            ? tr('{0}. Pick another table or time.', [taken])
            : tr('Table {0} seats {1}, but the party is {2}.', [
                picked.label,
                picked.capacity,
                f.partySize,
              ])}
        </p>
      )}

      {!props.walkIn && (
        <>
          <p className="mt-4 mb-2 text-sm font-semibold">{tr('Booked by')}</p>
          <div className="flex gap-2">
            {RESERVATION_SOURCES.filter((s) => s !== 'WALK_IN').map((s) => (
              <Chip key={s} on={f.source === s} onClick={() => setF({ ...f, source: s })}>
                {tr(SOURCE_LABEL[s])}
              </Chip>
            ))}
          </div>
        </>
      )}
      <input
        value={f.notes}
        onChange={(e) => setF({ ...f, notes: e.target.value })}
        placeholder={tr('Notes: birthday, high chair, window seat…')}
        aria-label={tr('Notes')}
        className={`${inputCls} mt-4`}
      />
      {!b && !props.walkIn && (
        <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={f.confirmed}
            onChange={(e) => setF({ ...f, confirmed: e.target.checked })}
            className="size-4 accent-brand-600"
          />
          {tr('Confirmed with the guest')}
        </label>
      )}
    </Modal>
  );
}

// ───────────────────────── Deposit ─────────────────────────

function DepositSheet(props: { booking: Reservation; onClose: () => void; onNoShift: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const methods = useTillMethods();
  const [method, setMethod] = useState<TillPaymentMethod>('CASH');
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = typedPaisa(text) ?? 0;

  async function take() {
    setBusy(true);
    try {
      await post(`/reservations/${props.booking.id}/deposit`, {
        method,
        amount,
        ...(reference.trim() && { reference: reference.trim() }),
      });
      void qc.invalidateQueries({ queryKey: ['reservations'] });
      void qc.invalidateQueries({ queryKey: ['shift'] });
      toast({
        text: tr('Deposit of {0} taken for {1}', [money(amount), props.booking.guestName]),
        tone: 'success',
      });
      props.onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_SHIFT') {
        toast({ text: tr('Open the cash drawer first'), tone: 'error' });
        props.onNoShift();
      } else toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={tr('Deposit for {0}', [props.booking.guestName])}
      subtitle={tr('Taken into the cash drawer now, and taken off their bill when they eat.')}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || amount <= 0}
          onClick={take}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
        >
          {tr('Take')} {money(amount)} {tr('by')} {tr(PAYMENT_METHOD_LABEL[method])}
        </button>
      }
    >
      <div className="mb-3 flex flex-wrap gap-2">
        {methods.map((m) => (
          <Chip key={m} on={method === m} onClick={() => setMethod(m)}>
            {tr(PAYMENT_METHOD_LABEL[m])}
          </Chip>
        ))}
      </div>
      <div className="mb-3 rounded-2xl bg-cream px-4 py-3 text-end">
        <p className="text-xs font-semibold text-muted">{tr('Deposit')}</p>
        <p className="num text-3xl font-extrabold">{money(amount)}</p>
      </div>
      <MoneyPad
        value={text}
        onChange={setText}
        quick={['20', '50', '100'].map((v) => ({
          label: Number(v).toLocaleString(dateLocale),
          value: v,
        }))}
      />
      {method !== 'CASH' && (
        <input
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder={tr('Transaction ID (optional)')}
          aria-label={tr('Reference')}
          className={`${inputCls} mt-3`}
        />
      )}
    </Modal>
  );
}

function RefundDepositSheet(props: { booking: Reservation; onClose: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const methods = useTillMethods();
  const paidBy = props.booking.deposit.payments.find((p) => p.kind === 'PAYMENT')?.method;
  const first = methods.find((m) => m === paidBy) ?? 'CASH';
  const [method, setMethod] = useState<TillPaymentMethod>(first);
  return (
    <ReasonSheet
      title={tr('Refund {0} deposit?', [money(props.booking.deposit.held)])}
      reasons={['Cancelled in time', 'Restaurant cancelled', 'Goodwill']}
      action={`Refund by ${PAYMENT_METHOD_LABEL[method]}`}
      extra={
        <div className="mb-4 flex flex-wrap gap-2">
          {methods.map((m) => (
            <Chip key={m} on={method === m} onClick={() => setMethod(m)}>
              {tr(PAYMENT_METHOD_LABEL[m])}
            </Chip>
          ))}
        </div>
      }
      onClose={props.onClose}
      onDone={async (reason) => {
        const done = await withApproval((approvalPin) =>
          post(`/reservations/${props.booking.id}/deposit-refund`, { method, reason, approvalPin }),
        );
        if (done) {
          toast({ text: tr('Deposit refunded'), tone: 'success' });
          void qc.invalidateQueries({ queryKey: ['reservations'] });
          void qc.invalidateQueries({ queryKey: ['shift'] });
          props.onClose();
        }
      }}
    />
  );
}

function ReasonSheet(props: {
  title: string;
  reasons: string[];
  action: string;
  extra?: React.ReactNode;
  onClose: () => void;
  onDone: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={props.title}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || reason.trim().length < 3}
          onClick={async () => {
            setBusy(true);
            try {
              await props.onDone(reason.trim());
            } catch (e) {
              toast({ text: errorText(e), tone: 'error' });
            } finally {
              setBusy(false);
            }
          }}
          className="min-h-13 w-full rounded-2xl bg-red-600 text-lg font-bold text-white disabled:bg-stone-300"
        >
          {props.action}
        </button>
      }
    >
      {props.extra}
      <div className="flex flex-wrap gap-2">
        {props.reasons.map((r) => (
          <Chip key={r} on={reason === r} onClick={() => setReason(r)}>
            {r}
          </Chip>
        ))}
      </div>
      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={tr('Or type a reason')}
        aria-label={tr('Reason')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
  );
}
