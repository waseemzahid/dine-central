import { RESERVATION_SOURCES, SOURCE_LABEL, type ReservationSource } from '@dine/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, patch, post } from '../../lib/api';
import { Field, Modal, btn, inputCls } from '../ui';
import { length, localDay, refreshBookings, type BookingCore } from './data';

interface Availability {
  turnTimeMin: number;
  tables: { id: string; label: string; capacity: number; area: string; taken: string | null }[];
}

/**
 * New booking, or editing one. While the form is filled in it keeps asking which tables are
 * free at that time (Day 19): a taken table cannot be saved, and one that is too small asks
 * for a deliberate "anyway".
 */
export function BookingForm(props: {
  booking?: BookingCore;
  start: Date;
  tableId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const b = props.booking;
  const qc = useQueryClient();
  const pad = (n: number) => String(n).padStart(2, '0');
  const [f, setF] = useState({
    guestName: b?.guestName ?? '',
    guestPhone: b?.guestPhone ?? '',
    partySize: String(b?.partySize ?? 2),
    date: localDay(props.start),
    time: `${pad(props.start.getHours())}:${pad(props.start.getMinutes())}`,
    durationMin: b ? String(b.durationMin) : '', // empty: the restaurant's turn time
    tableId: b ? (b.table?.id ?? '') : (props.tableId ?? ''),
    source: b?.source ?? ('PHONE' as ReservationSource),
    notes: b?.notes ?? '',
    confirmed: true,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  const start = new Date(`${f.date}T${f.time}:00`);
  const validTime = !Number.isNaN(start.getTime());
  const party = Number(f.partySize);
  const qs = validTime
    ? new URLSearchParams({
        startsAt: start.toISOString(),
        ...(f.durationMin && { durationMin: f.durationMin }),
        ...(b && { except: b.id }),
      }).toString()
    : '';
  const free = useQuery({
    queryKey: ['availability', qs],
    queryFn: () => api<Availability>(`/reservations/availability?${qs}`),
    enabled: validTime,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
  });
  const tables = free.data?.tables ?? [];
  const areas = [...new Set(tables.map((t) => t.area))];
  const table = tables.find((t) => t.id === f.tableId);
  const taken = table?.taken ?? null;
  const tooSmall = !!table && !taken && party > table.capacity;
  const others = tables
    .filter((t) => !t.taken && t.capacity >= party)
    .sort((x, y) => x.capacity - y.capacity)
    .slice(0, 5);
  const turn = free.data?.turnTimeMin ?? 90;
  const lengths = [...new Set([45, 60, 90, 120, 150, 180, 240, Number(f.durationMin) || 90])].sort(
    (x, y) => x - y,
  );

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body = {
        guestName: f.guestName,
        guestPhone: f.guestPhone || null,
        partySize: party,
        startsAt: start.toISOString(),
        ...(f.durationMin && { durationMin: Number(f.durationMin) }),
        tableId: f.tableId || null,
        source: f.source,
        notes: f.notes || null,
        ...(tooSmall && { allowSmallTable: true }),
      };
      if (b) await patch(`/reservations/${b.id}`, body);
      else await post('/reservations', { ...body, confirmed: f.confirmed });
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      refreshBookings(qc);
      setBusy(false);
    }
  }

  const valid = f.guestName.trim().length >= 2 && validTime && party >= 1 && !taken;
  return (
    <Modal
      title={b ? `Edit ${b.ref}` : 'New booking'}
      onClose={props.onClose}
      footer={
        <div className="flex items-center justify-end gap-3">
          {error && (
            <p role="alert" className="mr-auto text-sm text-red-600">
              {error}
            </p>
          )}
          <button onClick={props.onClose} className={btn.ghost}>
            Cancel
          </button>
          <button onClick={save} disabled={busy || !valid} className={btn.primary}>
            {tooSmall ? (b ? 'Save anyway' : 'Book anyway') : b ? 'Save changes' : 'Book table'}
          </button>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Guest name">
          <input
            value={f.guestName}
            onChange={set('guestName')}
            className={inputCls}
            autoFocus={!b}
          />
        </Field>
        <Field label="Mobile">
          <input
            value={f.guestPhone}
            onChange={set('guestPhone')}
            placeholder="0300 1234567"
            className={inputCls}
          />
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
        <Field label="Table held for">
          <select value={f.durationMin} onChange={set('durationMin')} className={inputCls}>
            {!b && <option value="">{length(turn)} (usual)</option>}
            {lengths.map((m) => (
              <option key={m} value={m}>
                {length(m)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Table" hint="optional">
          <select value={f.tableId} onChange={set('tableId')} className={inputCls}>
            <option value="">Decide later</option>
            {areas.map((a) => (
              <optgroup key={a} label={a}>
                {tables
                  .filter((t) => t.area === a)
                  .map((t) => (
                    <option key={t.id} value={t.id} disabled={!!t.taken && t.id !== f.tableId}>
                      {t.label} · {t.capacity} seats
                      {t.taken ? ' · taken' : t.capacity < party ? ' · small' : ''}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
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
      </div>

      {(taken || tooSmall) && (
        <div
          role="alert"
          className={`mt-4 rounded-2xl p-4 text-sm ${taken ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}
        >
          <p className="font-semibold">
            {taken
              ? `${taken}.`
              : `Table ${table!.label} seats ${table!.capacity}, but the party is ${party}.`}
          </p>
          {others.length > 0 ? (
            <p className="mt-2 flex flex-wrap items-center gap-1.5">
              Free then, with enough seats:
              {others.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setF({ ...f, tableId: t.id })}
                  className="rounded-full bg-white px-3 py-1 font-semibold text-ink ring-1 ring-line hover:ring-brand-400"
                >
                  {t.label} · {t.capacity}
                </button>
              ))}
            </p>
          ) : (
            <p className="mt-1">No other table with enough seats is free at that time.</p>
          )}
        </div>
      )}

      <div className="mt-4">
        <Field label="Notes">
          <input
            value={f.notes}
            onChange={set('notes')}
            placeholder="Birthday, high chair…"
            className={inputCls}
          />
        </Field>
      </div>
      {!b && (
        <label className="mt-4 flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={f.confirmed}
            onChange={(e) => setF({ ...f, confirmed: e.target.checked })}
            className="size-4 accent-brand-600"
          />
          Confirmed with the guest
        </label>
      )}
    </Modal>
  );
}
