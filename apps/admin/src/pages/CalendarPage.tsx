import { SOURCE_LABEL, type ReservationStatus } from '@dine/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BookingForm } from '../components/bookings/BookingForm';
import {
  ACTION,
  STATUS,
  isUpcoming,
  length,
  localDay,
  refreshBookings,
  time,
  useFloorSetup,
  type BookingCore,
  type TableRef,
} from '../components/bookings/data';
import { DragOverlay, justDragged, startDrag, type Target } from '../components/bookings/drag';
import { Icon } from '../components/icons';
import { Modal, btn, inputCls } from '../components/ui';
import { ApiError, api, patch, post } from '../lib/api';
import { tr, dateLocale } from '../lib/i18n';

type View = 'day' | 'week' | 'month';
interface Row extends TableRef {
  area: string;
}
interface Actions {
  open: (b: BookingCore) => void;
  drop: (b: BookingCore, t: Target) => void;
  add: (start: Date, tableId?: string) => void;
}

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Weeks start on Monday. */
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const days = (from: Date, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
const label = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(dateLocale, o);

/**
 * The booking calendar (Day 18): a day as a timeline with a row per table, a week by time slot
 * or by table, and a month. Colour shows the status. Drag a booking to move it, click an empty
 * space to book there. The server refuses a move that would double-book a table (Day 19).
 */
export function CalendarPage() {
  const qc = useQueryClient();
  const [view, setView] = useState<View>('week');
  const [rowsBy, setRowsBy] = useState<'time' | 'table'>('time');
  const [cursor, setCursor] = useState(() => addDays(new Date(), 0));
  const [tableId, setTableId] = useState('');
  const [closed, setClosed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ booking?: BookingCore; start: Date; tableId?: string }>();
  const [tight, setTight] = useState<{ b: BookingCore; t: Target; message: string } | null>(null);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean; undo?: () => void } | null>(
    null,
  );
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(t);
  }, [notice]);

  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const from = view === 'day' ? cursor : view === 'week' ? monday(cursor) : monday(first);
  const count = view === 'day' ? 1 : view === 'week' ? 7 : 42;
  const to = addDays(from, count);
  const qs = `from=${from.toISOString()}&to=${to.toISOString()}`;
  const q = useQuery({
    queryKey: ['calendar', qs],
    queryFn: () => api<{ reservations: BookingCore[] }>(`/reservations/calendar?${qs}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
    staleTime: 5_000,
  });
  const setup = useFloorSetup();

  const all = useMemo(() => q.data?.reservations ?? [], [q.data]);
  const shown = useMemo(
    () =>
      all.filter(
        (b) =>
          (closed || (b.status !== 'CANCELLED' && b.status !== 'NO_SHOW')) &&
          (!tableId || b.table?.id === tableId),
      ),
    [all, closed, tableId],
  );
  // Active tables, plus any hidden one that still has a booking in this period.
  const tables = useMemo<Row[]>(() => {
    const rows = (setup.data ?? []).flatMap((a) =>
      a.tables
        .filter((t) => t.isActive || shown.some((b) => b.table?.id === t.id))
        .map((t) => ({ ...t, area: a.name })),
    );
    return tableId ? rows.filter((t) => t.id === tableId) : rows;
  }, [setup.data, shown, tableId]);

  /** Moves a booking: shown at once, put back if the server refuses. */
  const move = useCallback(
    async (b: BookingCore, t: Target, opts: { anyway?: boolean; undoing?: boolean } = {}) => {
      setNotice(null);
      await qc.cancelQueries({ queryKey: ['calendar'] });
      const place = (startsAt: string, table: TableRef | null) =>
        qc.setQueriesData<{ reservations: BookingCore[] }>({ queryKey: ['calendar'] }, (d) =>
          d
            ? {
                reservations: d.reservations.map((x) =>
                  x.id === b.id ? { ...x, startsAt, table } : x,
                ),
              }
            : d,
        );
      place(t.start.toISOString(), t.table);
      try {
        await patch(`/reservations/${b.id}`, {
          startsAt: t.start.toISOString(),
          ...(t.table?.id !== b.table?.id && { tableId: t.table?.id ?? null }),
          ...(opts.anyway && { allowSmallTable: true }),
        });
        const where = `${label(t.start, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(t.start)}${t.table ? ` at ${t.table.label}` : ''}`;
        const back = { start: new Date(b.startsAt), table: b.table, box: t.box };
        const now = { ...b, startsAt: t.start.toISOString(), table: t.table };
        setNotice({
          text: opts.undoing
            ? `${b.guestName} is back on ${where}`
            : `${b.guestName} moved to ${where}`,
          undo: opts.undoing
            ? undefined
            : () => void move(now, back, { anyway: true, undoing: true }),
        });
      } catch (e) {
        place(b.startsAt, b.table);
        if (e instanceof ApiError && e.code === 'TABLE_TOO_SMALL')
          setTight({ b, t, message: e.message });
        else
          setNotice({
            text: tr('{0} was not moved. {1}', [b.guestName, (e as Error).message]),
            bad: true,
          });
      } finally {
        refreshBookings(qc);
      }
    },
    [qc],
  );

  // Stable, so a redraw of the page does not redraw every booking.
  const actions = useMemo<Actions>(
    () => ({
      open: (b) => !justDragged() && setOpenId(b.id),
      drop: (b, t) => void move(b, t),
      add: (start, table) => !justDragged() && setForm({ start, tableId: table }),
    }),
    [move],
  );

  const step = (n: number) =>
    setCursor((c) =>
      view === 'month'
        ? new Date(c.getFullYear(), c.getMonth() + n, 1)
        : addDays(c, n * (view === 'week' ? 7 : 1)),
    );
  const title =
    view === 'day'
      ? label(cursor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      : view === 'week'
        ? `${label(from, { day: 'numeric', month: 'short' })} – ${label(addDays(from, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`
        : label(first, { month: 'long', year: 'numeric' });
  const expected = shown.filter(
    (b) =>
      b.status !== 'CANCELLED' &&
      b.status !== 'NO_SHOW' &&
      (view !== 'month' || new Date(b.startsAt).getMonth() === first.getMonth()),
  );
  const opened = all.find((b) => b.id === openId);

  return (
    <div className="select-none">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">{tr('Booking calendar')}</p>
          <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>
          <p className="num mt-1 text-sm text-muted" data-testid="calendar-count">
            {expected.length} {tr('booking')}
            {expected.length === 1 ? '' : 's'} · {expected.reduce((a, b) => a + b.partySize, 0)}{' '}
            {tr('guests')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-full border border-line bg-white p-1">
            <button
              aria-label={tr('Previous')}
              onClick={() => step(-1)}
              className="rounded-full p-2 hover:bg-sand"
            >
              <Icon name="chevronRight" size={16} className="rotate-180" />
            </button>
            <button
              onClick={() => setCursor(addDays(new Date(), 0))}
              className="rounded-full px-3 py-1.5 text-sm font-bold hover:bg-sand"
            >
              {tr('Today')}
            </button>
            <button
              aria-label={tr('Next')}
              onClick={() => step(1)}
              className="rounded-full p-2 hover:bg-sand"
            >
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
          <Tabs
            value={view}
            onChange={setView}
            options={[
              ['day', 'Day'],
              ['week', 'Week'],
              ['month', 'Month'],
            ]}
          />
          <button
            onClick={() => {
              const at = new Date(cursor);
              at.setHours(20);
              setForm({ start: at, tableId: tableId || undefined });
            }}
            className={`${btn.primary} whitespace-nowrap`}
          >
            <Icon name="plus" size={16} /> {tr('New booking')}
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        {view === 'week' && (
          <Tabs
            value={rowsBy}
            onChange={setRowsBy}
            options={[
              ['time', 'By time'],
              ['table', 'By table'],
            ]}
          />
        )}
        <select
          value={tableId}
          onChange={(e) => setTableId(e.target.value)}
          aria-label={tr('Table')}
          className="rounded-full border border-line bg-white px-3 py-2 font-semibold"
        >
          <option value="">{tr('All tables')}</option>
          {setup.data?.map((a) => (
            <optgroup key={a.id} label={a.name}>
              {a.tables
                .filter((t) => t.isActive)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {tr(t.label)}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <label className="flex items-center gap-2 font-semibold">
          <input
            type="checkbox"
            checked={closed}
            onChange={(e) => setClosed(e.target.checked)}
            className="size-4 accent-brand-600"
          />
          {tr('Show cancelled and no-shows')}
        </label>
        <span className="ms-auto flex flex-wrap gap-3 text-xs font-semibold text-muted">
          {(Object.keys(STATUS) as ReservationStatus[])
            .filter((s) => closed || (s !== 'CANCELLED' && s !== 'NO_SHOW'))
            .map((s) => (
              <span key={s} className="flex items-center gap-1.5">
                <span className={`size-3 rounded border-s-4 ${STATUS[s].block}`} />
                {tr(STATUS[s].label)}
              </span>
            ))}
        </span>
      </div>

      {q.error && (
        <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {(q.error as Error).message}
        </p>
      )}
      <div className="mt-4 overflow-hidden rounded-[28px] border border-line bg-white shadow-card">
        {view === 'day' && (
          <DayView
            key={localDay(cursor)}
            day={cursor}
            rows={tables}
            bookings={shown}
            ready={q.isSuccess && !q.isPlaceholderData}
            actions={actions}
          />
        )}
        {view === 'week' && (
          <WeekView from={from} rowsBy={rowsBy} rows={tables} bookings={shown} actions={actions} />
        )}
        {view === 'month' && (
          <MonthView
            from={from}
            month={first.getMonth()}
            bookings={shown}
            actions={actions}
            onDay={(d) => {
              setCursor(d);
              setView('day');
            }}
          />
        )}
      </div>
      <p className="mt-3 text-sm text-muted">
        {tr(
          'Drag a pending or confirmed booking to move it, or click an empty space to book there. On a touch screen, tap a booking and press Edit.',
        )}
      </p>

      <DragOverlay bookings={all} />
      {opened && !form && (
        <BookingDetail
          booking={opened}
          onClose={() => setOpenId(null)}
          onEdit={() => setForm({ booking: opened, start: new Date(opened.startsAt) })}
          onNotice={(text) => setNotice({ text, bad: true })}
        />
      )}
      {form && (
        <BookingForm
          {...form}
          onClose={() => setForm(undefined)}
          onSaved={() => {
            setForm(undefined);
            setOpenId(null);
          }}
        />
      )}
      {tight && (
        <Modal
          title={tr('That table is too small')}
          onClose={() => setTight(null)}
          width="max-w-md"
          footer={
            <div className="flex justify-end gap-3">
              <button onClick={() => setTight(null)} className={btn.ghost}>
                {tr('Leave it where it was')}
              </button>
              <button
                onClick={() => {
                  setTight(null);
                  void move(tight.b, tight.t, { anyway: true });
                }}
                className={btn.primary}
              >
                {tr('Move anyway')}
              </button>
            </div>
          }
        >
          <p>
            {tight.message}
            {tr('. Move them anyway if you will add chairs.')}
          </p>
        </Modal>
      )}
      {notice && (
        <div
          role="status"
          className={`fixed bottom-6 left-1/2 z-50 flex max-w-xl -translate-x-1/2 animate-rise items-center gap-4 rounded-2xl px-5 py-3 text-sm font-semibold text-white shadow-lift ${notice.bad ? 'bg-red-600' : 'bg-ink'}`}
        >
          {notice.text}
          {notice.undo && (
            <button
              onClick={notice.undo}
              className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/25"
            >
              {tr('Undo')}
            </button>
          )}
          <button aria-label={tr('Dismiss')} onClick={() => setNotice(null)} className="opacity-70">
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Day: a timeline per table ─────────────────────────

const PX = 76; // one hour
const LANE = 46;

function DayView(props: {
  day: Date;
  rows: Row[];
  bookings: BookingCore[];
  ready: boolean;
  actions: Actions;
}) {
  const { day, bookings, actions } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const start = day.getTime();
  const key = localDay(day);
  const isToday = key === localDay();

  // Open the day where it gets interesting: the first booking, now, or early evening.
  useEffect(() => {
    if (!props.ready || !scroller.current) return;
    const hours = bookings.map((b) => (new Date(b.startsAt).getTime() - start) / 3_600_000);
    if (isToday) hours.push(new Date().getHours());
    scroller.current.scrollLeft = (Math.max(0, Math.min(17, ...hours)) - 1) * PX;
    // Only when the day has loaded, not on every refresh: that would fight the user's scroll.
  }, [props.ready]);

  const rows: (Row | null)[] = [null, ...props.rows];
  return (
    <div ref={scroller} className="max-h-[68vh] overflow-auto" data-testid="day-view">
      <div style={{ width: 120 + 24 * PX }}>
        <div className="sticky top-0 z-20 flex border-b border-line bg-white">
          <span className="sticky start-0 z-10 w-[120px] shrink-0 bg-white px-4 py-2 text-xs font-bold text-muted">
            {tr('Table')}
          </span>
          {Array.from({ length: 24 }, (_, h) => (
            <span
              key={h}
              style={{ width: PX }}
              className="num shrink-0 border-s border-line px-1.5 py-2 text-xs font-semibold text-muted"
            >
              {hourLabel(h)}
            </span>
          ))}
        </div>
        {rows.map((t, i) => {
          const here = lanes(bookings.filter((b) => (b.table?.id ?? null) === (t?.id ?? null)));
          if (!t && here.count === 0) return null;
          const newArea = t && rows[i - 1]?.area !== t.area;
          return (
            <div
              key={t?.id ?? 'none'}
              className={`flex ${newArea ? 'border-t-2 border-t-line' : 'border-t border-line'}`}
            >
              <div className="sticky start-0 z-10 w-[120px] shrink-0 bg-white px-4 py-2">
                <p className="font-extrabold">{t?.label ?? tr('No table')}</p>
                <p className="text-xs text-muted">{t ? `${t.area} · ${t.capacity}` : tr('yet')}</p>
              </div>
              <div
                data-drop={key}
                data-px-hour={PX}
                data-table={t?.id ?? ''}
                data-label={t?.label}
                data-seats={t?.capacity}
                onClick={(e) => {
                  if (e.target !== e.currentTarget) return;
                  const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
                  const min = Math.floor((x / PX) * 2) * 30;
                  actions.add(
                    new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min),
                    t?.id,
                  );
                }}
                className="relative cursor-copy"
                style={{
                  width: 24 * PX,
                  height: Math.max(1, here.count) * LANE + 8,
                  backgroundImage: `repeating-linear-gradient(to right, var(--color-line) 0 1px, transparent 1px ${PX}px)`,
                }}
              >
                {isToday && (
                  <span
                    className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-500"
                    style={{ left: ((Date.now() - start) / 3_600_000) * PX }}
                  />
                )}
                {here.items.map(({ b, lane }) => {
                  const from = (new Date(b.startsAt).getTime() - start) / 3_600_000;
                  const left = Math.max(0, from);
                  const right = Math.min(24, from + b.durationMin / 60);
                  return (
                    <BookingBlock
                      key={b.id}
                      booking={b}
                      actions={actions}
                      fixed={from < 0}
                      style={{
                        position: 'absolute',
                        left: left * PX + 1,
                        width: (right - left) * PX - 2,
                        top: 4 + lane * LANE,
                        height: LANE - 4,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Puts bookings that overlap on separate lines, so none hides another. */
function lanes(list: BookingCore[]) {
  const ends: number[] = [];
  const items = list.map((b) => {
    const start = new Date(b.startsAt).getTime();
    let lane = ends.findIndex((end) => end <= start);
    if (lane < 0) lane = ends.length;
    ends[lane] = start + b.durationMin * 60_000;
    return { b, lane };
  });
  return { items, count: ends.length };
}

function BookingBlock(props: {
  booking: BookingCore;
  actions: Actions;
  /** Started the day before: moved from that day, not from here. */
  fixed: boolean;
  style: React.CSSProperties;
}) {
  const b = props.booking;
  const movable = isUpcoming(b) && !props.fixed;
  return (
    <button
      data-booking={b.id}
      onPointerDown={(e) => movable && startDrag(e, b, props.actions.drop)}
      onClick={() => props.actions.open(b)}
      title={describe(b)}
      style={props.style}
      className={`overflow-hidden rounded-lg border-s-4 px-2 text-start text-xs leading-tight hover:brightness-95 ${STATUS[b.status].block} ${movable ? 'cursor-grab' : ''}`}
    >
      <span className="block truncate font-bold">
        {b.guestName} · {b.partySize}
      </span>
      <span className="num block truncate">
        {bare(b.startsAt)} – {bare(new Date(b.startsAt).getTime() + b.durationMin * 60_000)}
      </span>
    </button>
  );
}

// ───────────────────────── Week: days across, time slots or tables down ─────────────────────────

const OPEN_HOURS = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

function WeekView(props: {
  from: Date;
  rowsBy: 'time' | 'table';
  rows: Row[];
  bookings: BookingCore[];
  actions: Actions;
}) {
  const { rowsBy, bookings, actions } = props;
  const week = days(props.from, 7);
  const today = localDay();

  // Group once: each cell then only looks up its own bookings.
  const { cells, perDay, hours, loose } = useMemo(() => {
    const cells = new Map<string, BookingCore[]>();
    const perDay = new Map<string, number>();
    const used = new Set(OPEN_HOURS);
    let loose = false;
    const first = localDay(props.from);
    for (const b of bookings) {
      const at = new Date(b.startsAt);
      const day = localDay(at);
      if (day < first) continue; // still running from the week before
      used.add(at.getHours());
      loose ||= !b.table;
      const row = rowsBy === 'time' ? String(at.getHours()) : (b.table?.id ?? '');
      const k = `${day}|${row}`;
      cells.set(k, [...(cells.get(k) ?? []), b]);
      if (b.status !== 'CANCELLED' && b.status !== 'NO_SHOW')
        perDay.set(day, (perDay.get(day) ?? 0) + b.partySize);
    }
    return { cells, perDay, hours: [...used].sort((a, b) => a - b), loose };
  }, [bookings, rowsBy, props.from]);

  const rows =
    rowsBy === 'time'
      ? hours.map((h) => ({ key: String(h), head: hourLabel(h), sub: '', hour: h, table: null }))
      : [
          ...(loose ? [{ key: '', head: 'No table', sub: 'yet', hour: null, table: null }] : []),
          ...props.rows.map((t) => ({
            key: t.id,
            head: t.label,
            sub: `${t.area} · ${t.capacity}`,
            hour: null,
            table: t,
          })),
        ];

  return (
    <div className="max-h-[68vh] overflow-auto" data-testid="week-view">
      <div className="grid min-w-[1060px] grid-cols-[92px_repeat(7,minmax(0,1fr))]">
        <span className="sticky top-0 start-0 z-20 border-b border-line bg-white" />
        {week.map((d) => {
          const key = localDay(d);
          return (
            <div
              key={key}
              className={`sticky top-0 z-10 border-b border-s border-line px-2 py-2 ${key === today ? 'bg-brand-50' : 'bg-white'}`}
            >
              <p className={`font-extrabold ${key === today ? 'text-brand-700' : ''}`}>
                {label(d, { weekday: 'short' })} {d.getDate()}
              </p>
              <p className="num text-xs text-muted">
                {perDay.get(key) ?? 0} {tr('guests')}
              </p>
            </div>
          );
        })}
        {rows.map((r) => (
          <WeekRow key={r.key}>
            <div className="sticky start-0 z-[5] border-b border-line bg-white px-3 py-2">
              <p className="num text-sm font-bold">{r.head}</p>
              {r.sub && <p className="truncate text-xs text-muted">{r.sub}</p>}
            </div>
            {week.map((d) => {
              const key = localDay(d);
              return (
                <div
                  key={key}
                  data-drop={key}
                  {...(rowsBy === 'time'
                    ? { 'data-hour': r.hour }
                    : {
                        'data-table': r.key,
                        'data-label': r.table?.label,
                        'data-seats': r.table?.capacity,
                      })}
                  onClick={(e) =>
                    e.target === e.currentTarget &&
                    actions.add(
                      new Date(d.getFullYear(), d.getMonth(), d.getDate(), r.hour ?? 20),
                      r.table?.id,
                    )
                  }
                  className={`min-h-12 cursor-copy space-y-1 border-b border-s border-line p-1 ${key === today ? 'bg-brand-50/40' : ''}`}
                >
                  {cells.get(`${key}|${r.key}`)?.map((b) => (
                    <Chip key={b.id} booking={b} actions={actions} showTable={rowsBy === 'time'} />
                  ))}
                </div>
              );
            })}
          </WeekRow>
        ))}
      </div>
    </div>
  );
}
const WeekRow = ({ children }: { children: ReactNode }) => <>{children}</>;

// ───────────────────────── Month ─────────────────────────

const PER_DAY = 3;

function MonthView(props: {
  from: Date;
  month: number;
  bookings: BookingCore[];
  actions: Actions;
  onDay: (d: Date) => void;
}) {
  const byDay = useMemo(() => {
    const m = new Map<string, BookingCore[]>();
    for (const b of props.bookings) {
      const k = localDay(new Date(b.startsAt));
      m.set(k, [...(m.get(k) ?? []), b]);
    }
    return m;
  }, [props.bookings]);
  const today = localDay();
  return (
    <div className="overflow-x-auto" data-testid="month-view">
      <div className="grid min-w-[980px] grid-cols-7">
        {days(props.from, 7).map((d) => (
          <span
            key={d.getDay()}
            className="border-b border-s border-line px-3 py-2 text-xs font-bold text-muted first:border-s-0"
          >
            {label(d, { weekday: 'long' })}
          </span>
        ))}
        {days(props.from, 42).map((d, i) => {
          const key = localDay(d);
          const list = byDay.get(key) ?? [];
          const guests = list
            .filter((b) => b.status !== 'CANCELLED' && b.status !== 'NO_SHOW')
            .reduce((a, b) => a + b.partySize, 0);
          return (
            <div
              key={key}
              data-drop={key}
              onClick={(e) =>
                e.target === e.currentTarget &&
                props.actions.add(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 20))
              }
              className={`min-h-[124px] cursor-copy space-y-1 border-b border-line p-1.5 ${i % 7 ? 'border-s' : ''} ${d.getMonth() === props.month ? '' : 'bg-cream/70 opacity-60'}`}
            >
              <button
                onClick={() => props.onDay(d)}
                aria-label={tr('Open {0}', [label(d, { day: 'numeric', month: 'long' })])}
                className="flex w-full items-center justify-between rounded-lg px-1 hover:bg-sand"
              >
                <span
                  className={`num flex size-7 items-center justify-center rounded-full text-sm font-bold ${key === today ? 'bg-brand-600 text-white' : ''}`}
                >
                  {d.getDate()}
                </span>
                {guests > 0 && (
                  <span className="num text-xs text-muted">
                    {guests} {tr('guests')}
                  </span>
                )}
              </button>
              {list.slice(0, PER_DAY).map((b) => (
                <Chip key={b.id} booking={b} actions={props.actions} oneLine />
              ))}
              {list.length > PER_DAY && (
                <button
                  onClick={() => props.onDay(d)}
                  className="px-1.5 text-xs font-bold text-brand-600 hover:underline"
                >
                  +{list.length - PER_DAY} {tr('more')}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ───────────────────────── Shared bits ─────────────────────────

const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
const describe = (b: BookingCore) =>
  `${b.guestName}, ${b.partySize} guests, ${time(b.startsAt)} for ${length(b.durationMin)}, ${b.table ? `table ${b.table.label}` : 'no table yet'}, ${STATUS[b.status].label.toLowerCase()}`;

/** "8:30 pm" -> "8:30", for where the hour is already clear from the place. */
const bare = (d: string | number) => time(d).replace(/\s?[ap]m/i, '');

/** One booking in a week (two lines, so names can be read) or month (one line). */
const Chip = memo(function Chip(props: {
  booking: BookingCore;
  actions: Actions;
  showTable?: boolean;
  oneLine?: boolean;
}) {
  const b = props.booking;
  const at = time(b.startsAt).replace(/\s?([ap])m/i, '$1');
  const name = <span className="block min-w-0 flex-1 truncate font-semibold">{b.guestName}</span>;
  return (
    <button
      data-booking={b.id}
      onPointerDown={(e) => startDrag(e, b, props.actions.drop)}
      onClick={() => props.actions.open(b)}
      title={describe(b)}
      className={`w-full rounded-md border-s-4 px-1.5 py-1 text-start text-xs leading-tight hover:brightness-95 ${props.oneLine ? 'flex items-baseline gap-1.5' : 'block'} ${STATUS[b.status].block} ${isUpcoming(b) ? 'cursor-grab' : ''}`}
    >
      {props.oneLine ? (
        <>
          <span className="num shrink-0 font-bold">{at}</span>
          {name}
          <span className="num shrink-0 opacity-75">{b.partySize}</span>
        </>
      ) : (
        <>
          {name}
          <span className="num block truncate opacity-80">
            {at} · {b.partySize} {tr('guests')}
            {props.showTable && b.table ? ` · ${b.table.label}` : ''}
          </span>
        </>
      )}
    </button>
  );
});

function Tabs<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: [T, string][];
}) {
  return (
    <div role="tablist" className="flex rounded-full bg-sand p-1">
      {props.options.map(([id, text]) => (
        <button
          key={id}
          role="tab"
          aria-selected={props.value === id}
          onClick={() => props.onChange(id)}
          className={`rounded-full px-4 py-1.5 text-sm font-bold ${props.value === id ? 'bg-ink text-white' : 'text-muted'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function BookingDetail(props: {
  booking: BookingCore;
  onClose: () => void;
  onEdit: () => void;
  onNotice: (text: string) => void;
}) {
  const b = props.booking;
  const qc = useQueryClient();
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function to(status: ReservationStatus) {
    if (status === 'CANCELLED' && reason === null) return setReason('');
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ tableLost: string | null }>(`/reservations/${b.id}/status`, {
        status,
        reason: status === 'CANCELLED' ? reason?.trim() || undefined : undefined,
      });
      if (r.tableLost) props.onNotice(`${b.guestName} needs a new table. ${r.tableLost}`);
      setReason(null);
      refreshBookings(qc);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={b.guestName}
      subtitle={`${b.ref} · ${SOURCE_LABEL[b.source]}${b.guestPhone ? ` · ${b.guestPhone}` : ''}`}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <div className="flex flex-wrap gap-2">
          {b.next.map(
            (s) =>
              ACTION[s] && (
                <button
                  key={s}
                  disabled={busy}
                  onClick={() => to(s)}
                  className={`rounded-full border px-4 py-2 text-sm font-semibold disabled:opacity-50 ${s === 'CANCELLED' ? 'border-red-200 text-red-600 hover:bg-red-50' : 'border-line hover:bg-sand'}`}
                >
                  {s === 'CANCELLED'
                    ? tr('Cancel booking')
                    : s === 'CONFIRMED' && !isUpcoming(b)
                      ? tr('Bring back')
                      : ACTION[s]}
                </button>
              ),
          )}
          {isUpcoming(b) && (
            <button onClick={props.onEdit} className={`${btn.primary} ms-auto`}>
              {tr('Edit')}
            </button>
          )}
        </div>
      }
    >
      <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${STATUS[b.status].pill}`}>
        {tr(STATUS[b.status].label)}
      </span>
      <p className="mt-3 text-lg font-bold">
        {label(new Date(b.startsAt), { weekday: 'long', day: 'numeric', month: 'long' })},{' '}
        {time(b.startsAt)}
      </p>
      <p className="text-sm text-muted">
        {b.partySize} {tr('guests ·')}{' '}
        {b.table ? tr('Table {0}', [b.table.label]) : tr('No table yet')} {tr('· held for')}{' '}
        {length(b.durationMin)}
        {b.order ? tr(' · order #{0}', [b.order.orderNo]) : ''}
      </p>
      {b.guest?.allergies && (
        <p className="mt-3 rounded-xl bg-red-600 px-3 py-2 text-sm font-bold text-white">
          {tr('Allergy:')} {b.guest.allergies}
        </p>
      )}
      {b.notes && <p className="mt-2 text-sm font-medium text-brand-700">{b.notes}</p>}
      {b.cancelReason && (
        <p className="mt-2 text-sm text-muted">
          {tr('Cancelled:')} {b.cancelReason}
        </p>
      )}
      {reason !== null && (
        <input
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={tr('Why? Then press Cancel booking again')}
          aria-label={tr('Reason')}
          className={`${inputCls} mt-4`}
        />
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
