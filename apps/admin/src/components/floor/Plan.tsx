import {
  ZONE_MIN,
  chairSpots,
  inside,
  rectsOverlap,
  tableSize,
  type Rect,
  type TableShape,
} from '@dine/shared';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { SetupArea } from '../bookings/data';
import { Icon } from '../icons';
import { tr } from '../../lib/i18n';

export type Picked = { kind: 'table' | 'zone'; id: string } | null;

/** One soft colour per portion, in the order they were added. */
const ZONE_TINT = [
  'border-amber-300 bg-amber-100/60 text-amber-900',
  'border-emerald-300 bg-emerald-100/60 text-emerald-900',
  'border-sky-300 bg-sky-100/60 text-sky-900',
  'border-rose-300 bg-rose-100/60 text-rose-900',
  'border-violet-300 bg-violet-100/60 text-violet-900',
];

/** What is being dragged: where it started and how far the pointer has gone (px). */
interface Drag {
  kind: 'table' | 'zone' | 'resize';
  id: string;
  from: Rect;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * One floor, drawn to be changed: tables and portions follow the finger and snap to the grid when
 * let go. A table that would land on another goes back to where it was.
 */
export function Plan(props: {
  floor: SetupArea;
  picked: Picked;
  onPick: (p: Picked) => void;
  onPlace: (kind: 'table' | 'zone', id: string, to: Rect) => void;
}) {
  const { floor, picked } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    const el = box.current!;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const plan = { w: floor.planW, h: floor.planH };
  // Fills the width; on a phone the plan keeps a size fingers can use and scrolls instead.
  const cell = clamp(width / plan.w, 28, 64);
  const tables = floor.tables.filter((t) => t.isActive);

  /** The whole cells it would land on if it were let go now. */
  function landing({ kind, from, dx, dy }: Drag): Rect {
    const x = Math.round(dx / cell);
    const y = Math.round(dy / cell);
    if (kind === 'resize')
      return {
        ...from,
        w: clamp(from.w + x, ZONE_MIN.w, plan.w - from.x),
        h: clamp(from.h + y, ZONE_MIN.h, plan.h - from.y),
      };
    return {
      ...from,
      x: clamp(from.x + x, 0, plan.w - from.w),
      y: clamp(from.y + y, 0, plan.h - from.h),
    };
  }
  const fits = (id: string, r: Rect) =>
    inside(r, plan) && !tables.some((t) => t.id !== id && rectsOverlap(t, r));

  const to = drag && landing(drag);
  const ok = !drag || drag.kind !== 'table' || fits(drag.id, to!);

  const grab = (kind: Drag['kind'], id: string, r: Rect) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const from = { x: r.x, y: r.y, w: r.w, h: r.h };
      setDrag({ kind, id, from, startX: e.clientX, startY: e.clientY, dx: 0, dy: 0 });
      props.onPick({ kind: kind === 'table' ? 'table' : 'zone', id });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) =>
      setDrag((d) => d && { ...d, dx: e.clientX - d.startX, dy: e.clientY - d.startY }),
    onPointerUp: () => {
      if (drag && to && ok && !same(to, drag.from))
        props.onPlace(drag.kind === 'table' ? 'table' : 'zone', drag.id, to);
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  });

  /** Arrow keys move a table or portion one square at a time. */
  const ARROWS: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  function nudge(e: KeyboardEvent, kind: 'table' | 'zone', id: string, r: Rect) {
    const by = ARROWS[e.key];
    if (!by) return;
    e.preventDefault();
    const next = { x: r.x + by[0], y: r.y + by[1], w: r.w, h: r.h };
    if (kind === 'table' ? fits(id, next) : inside(next, plan)) props.onPlace(kind, id, next);
  }

  const at = (r: Rect) => ({
    left: r.x * cell,
    top: r.y * cell,
    width: r.w * cell,
    height: r.h * cell,
  });

  return (
    <div className="min-w-0 rounded-[28px] border border-line bg-white p-3 shadow-card sm:p-4">
      <div ref={box} className="overflow-auto rounded-2xl">
        <div
          data-testid="plan"
          data-cell={cell}
          onPointerDown={() => props.onPick(null)}
          className="relative rounded-2xl bg-cream select-none"
          style={{
            width: plan.w * cell,
            height: plan.h * cell,
            backgroundImage: 'radial-gradient(circle, #dccfc0 1px, transparent 1.2px)',
            backgroundSize: `${cell}px ${cell}px`,
            backgroundPosition: `${-cell / 2}px ${-cell / 2}px`,
          }}
        >
          {floor.zones.map((z, i) => (
            <div
              key={z.id}
              data-zone={z.name}
              style={at(drag?.id === z.id ? to! : z)}
              className={`absolute rounded-2xl border-2 ${
                picked?.id === z.id ? 'border-solid' : 'border-dashed'
              } ${ZONE_TINT[i % ZONE_TINT.length]}`}
            >
              <button
                {...grab('zone', z.id, z)}
                onKeyDown={(e) => nudge(e, 'zone', z.id, z)}
                aria-label={tr('Portion {0}', [z.name])}
                // Above the tables, so one standing on the name does not hide the handle.
                className="absolute top-1 start-1 z-[15] flex max-w-[calc(100%-8px)] cursor-grab touch-none items-center gap-1 rounded-full bg-white/85 py-1 pe-3 ps-1.5 text-xs font-bold active:cursor-grabbing"
              >
                <Icon name="grip" size={14} strokeWidth={3.5} className="shrink-0" />
                <span className="truncate">{z.name}</span>
              </button>
              <span
                {...grab('resize', z.id, z)}
                title={tr('Pull to size')}
                data-resize={z.name}
                className="absolute -end-1 -bottom-1 z-[15] flex size-9 cursor-nwse-resize touch-none items-end justify-end p-2"
              >
                <span className="size-3.5 rounded-ee-lg border-e-[3px] border-b-[3px] border-current opacity-60" />
              </span>
            </div>
          ))}

          {drag?.kind === 'table' && (
            <div
              style={at(to!)}
              className={`absolute rounded-2xl border-2 ${
                ok ? 'border-emerald-500 bg-emerald-200/50' : 'border-red-500 bg-red-200/60'
              }`}
            />
          )}

          {tables.map((t) => {
            const mine = drag?.kind === 'table' && drag.id === t.id;
            return (
              <button
                key={t.id}
                {...grab('table', t.id, t)}
                onKeyDown={(e) => nudge(e, 'table', t.id, t)}
                aria-label={tr('Table {0}, {1} seats', [t.label, t.capacity])}
                aria-pressed={picked?.id === t.id}
                style={{
                  ...at(t),
                  transform: mine ? `translate(${drag.dx}px, ${drag.dy}px) scale(1.04)` : undefined,
                }}
                className={`absolute touch-none outline-none ${
                  mine ? 'z-20 cursor-grabbing drop-shadow-xl' : 'z-10 cursor-grab'
                }`}
              >
                <TableDrawing table={t} cell={cell} on={picked?.id === t.id} />
              </button>
            );
          })}
          {!tables.length && (
            <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-muted">
              {tr('No tables on this floor yet. Use Add table.')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/** A table from above with its chairs, `cell` pixels to a grid cell. */
export function TableDrawing({
  table: t,
  cell,
  on = false,
}: {
  table: { label: string; capacity: number; shape: TableShape; rotated: boolean };
  cell: number;
  on?: boolean;
}) {
  const { w, h } = tableSize(t);
  return (
    <span className="relative block" style={{ width: w * cell, height: h * cell }}>
      {chairSpots(t).map((c, i) => (
        <span
          key={i}
          className={`absolute rounded-[4px] ${on ? 'bg-brand-400' : 'bg-[#cdb9a5]'}`}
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
        className={`absolute flex flex-col items-center justify-center overflow-hidden border-2 bg-white leading-tight shadow-card ${
          t.shape === 'ROUND' ? 'rounded-full' : 'rounded-xl'
        } ${on ? 'border-brand-600 ring-4 ring-brand-100' : 'border-[#d9c7b4]'}`}
        style={{ inset: cell * 0.3 }}
      >
        <span
          className="font-extrabold whitespace-nowrap"
          // As large as the name fits.
          style={{ fontSize: clamp(((w - 0.9) * cell) / (t.label.length * 0.68), 8, 20) }}
        >
          {tr(t.label)}
        </span>
        {cell >= 24 && <span className="num text-[11px] text-muted">{t.capacity}</span>}
      </span>
    </span>
  );
}
