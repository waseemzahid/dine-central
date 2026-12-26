import { overlaps } from '@dine/shared';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { create } from 'zustand';
import { isUpcoming, time, type BookingCore, type TableRef } from './data';
import { tr, dateLocale } from '../../lib/i18n';

/**
 * Drag a booking to another time, day or table (Day 18). Works with a mouse or pen; on a touch
 * screen a swipe scrolls, so there a booking is moved by opening it and pressing Edit.
 *
 * Places to drop are plain elements with data-drop="YYYY-MM-DD" and, when they mean something:
 *   data-hour     the hour of day (the minutes of the booking are kept)
 *   data-px-hour  a timeline: the time comes from where the block is dropped (15 min steps)
 *   data-table    a table id, or "" for "no table"; with data-label and data-seats
 *
 * Only the small overlay listens to the pointer position, so a full calendar does not redraw
 * while something is dragged across it.
 */
export interface Target {
  start: Date;
  table: TableRef | null;
  /** Where to draw the outline. */
  box: { left: number; top: number; width: number; height: number };
}
interface Drag {
  booking: BookingCore;
  x: number;
  y: number;
  target: Target | null;
}
const useDrag = create<{ drag: Drag | null }>(() => ({ drag: null }));

let dragged = false;
/** True in the click that follows a drag, which must not also open the booking. */
export const justDragged = () => dragged;

function targetAt(x: number, y: number, grab: number, b: BookingCore): Target | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]');
  if (!el) return null;
  const d = el.dataset;
  const [year, month, day] = d.drop!.split('-').map(Number) as [number, number, number];
  const was = new Date(b.startsAt);
  const r = el.getBoundingClientRect();
  let box = { left: r.left, top: r.top, width: r.width, height: r.height };
  let minutes = Number(d.hour ?? was.getHours()) * 60 + was.getMinutes();
  if (d.pxHour) {
    const px = Number(d.pxHour);
    minutes = Math.round(((x - grab - r.left) / px) * 4) * 15;
    minutes = Math.max(0, Math.min(24 * 60 - 15, minutes));
    box = {
      ...box,
      left: r.left + (minutes / 60) * px,
      width: (Math.min(b.durationMin, 24 * 60 - minutes) / 60) * px,
    };
  }
  return {
    start: new Date(year, month - 1, day, 0, minutes),
    table:
      d.table === undefined
        ? b.table
        : d.table === ''
          ? null
          : { id: d.table, label: d.label ?? '', capacity: Number(d.seats) },
    box,
  };
}

export function startDrag(
  e: ReactPointerEvent<HTMLElement>,
  b: BookingCore,
  onDrop: (b: BookingCore, t: Target) => void,
) {
  if (e.button !== 0 || e.pointerType === 'touch' || !isUpcoming(b)) return;
  const from = { x: e.clientX, y: e.clientY };
  const grab = e.clientX - e.currentTarget.getBoundingClientRect().left;
  let active = false;

  const move = (ev: PointerEvent) => {
    if (!active && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 5) return;
    active = true;
    const { clientX: x, clientY: y } = ev;
    useDrag.setState({ drag: { booking: b, x, y, target: targetAt(x, y, grab, b) } });
  };
  const stop = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', stop);
    window.removeEventListener('keydown', key);
    useDrag.setState({ drag: null });
  };
  const up = (ev: PointerEvent) => {
    stop();
    if (!active) return;
    dragged = true;
    setTimeout(() => (dragged = false), 0);
    const t = targetAt(ev.clientX, ev.clientY, grab, b);
    const moved =
      t && (t.start.getTime() !== new Date(b.startsAt).getTime() || t.table?.id !== b.table?.id);
    if (moved) onDrop(b, t);
  };
  const key = (ev: KeyboardEvent) => ev.key === 'Escape' && stop();
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', stop);
  window.addEventListener('keydown', key);
}

/** The outline and label that follow the pointer: where it would land, red if it would clash. */
export function DragOverlay({ bookings }: { bookings: BookingCore[] }) {
  const drag = useDrag((s) => s.drag);
  if (!drag) return null;
  const { booking: b, target: t } = drag;
  const span = (start: number, min: number) => ({ start, end: start + min * 60_000 });
  const clash =
    t?.table &&
    bookings.find(
      (o) =>
        o.id !== b.id &&
        o.table?.id === t.table!.id &&
        isUpcoming(o) &&
        overlaps(
          span(new Date(o.startsAt).getTime(), o.durationMin),
          span(t.start.getTime(), b.durationMin),
        ),
    );
  return (
    <div className="pointer-events-none fixed inset-0 z-50">
      {t && (
        <div
          className={`absolute rounded-xl border-2 ${clash ? 'border-red-500 bg-red-500/10' : 'border-brand-600 bg-brand-500/10'}`}
          style={t.box}
        />
      )}
      <div
        className={`absolute max-w-72 rounded-xl px-3 py-2 text-sm font-semibold text-white shadow-lift ${clash ? 'bg-red-600' : 'bg-ink'}`}
        style={{ left: Math.min(drag.x + 14, window.innerWidth - 260), top: drag.y + 16 }}
      >
        {b.guestName} · {b.partySize}
        <span className="block text-xs font-medium opacity-85">
          {!t
            ? tr('Drop on a day or table')
            : clash
              ? tr('{0} is taken by {1}', [t.table!.label, clash.guestName])
              : `${t.start.toLocaleDateString(dateLocale, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(t.start)} · ${t.table?.label ?? 'no table'}`}
        </span>
      </div>
    </div>
  );
}
