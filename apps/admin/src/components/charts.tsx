import { allocate } from '@dine/shared';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { tr } from '../lib/i18n';

/**
 * Charts for the dashboard and the revenue page (Days 28-30), drawn as plain SVG and HTML.
 * Every value a tooltip shows is also on the page: as a label, or in the table below.
 */

/** Dine-in, takeaway, delivery. Checked for colour-blind readers; a channel keeps its colour. */
export const CHANNEL_LOOK = {
  DINE_IN: { label: tr('Dine-in'), color: '#e8590c' },
  TAKEAWAY: { label: tr('Takeaway'), color: '#2563a8' },
  DELIVERY: { label: tr('Delivery'), color: '#3f8f5b' },
} as const;

const EMBER = '#e8590c';
const GRID = '#efe4d8';
const AXIS = '#8a7e75';

/** 1234500 paisa -> "12K" on an axis, where every tick is round anyway. */
export const compactRupees = (paisa: number) =>
  new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(
    paisa / 100,
  );

/** Round steps from 0 to just above the highest value. */
function ticksFor(max: number) {
  if (max <= 0) return [0, 100];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  const ticks = [0];
  while (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** The width the chart has, so text stays its real size on a phone. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width] as const;
}

export interface Point {
  key: string;
  /** Under the axis. */
  label: string;
  /** At the top of the tooltip. */
  title: string;
  value: number;
  /** More lines for the tooltip. */
  more?: { label: string; value: string; color?: string }[];
}

/**
 * One measure over time: columns for a handful of points, a line with a light wash for more.
 * Point at it, touch it, or use the arrow keys.
 */
export function TrendChart(props: {
  points: Point[];
  format: (v: number) => string;
  label: string;
  height?: number;
}) {
  const { points, format } = props;
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const H = props.height ?? 240;
  const pad = { l: 44, r: 12, t: 14, b: 26 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = H - pad.t - pad.b;
  const ticks = ticksFor(Math.max(...points.map((p) => p.value), 0));
  const top = ticks[ticks.length - 1];
  const columns = points.length <= 24;
  const band = w / Math.max(points.length, 1);
  const x = (i: number) =>
    pad.l + (columns ? band * (i + 0.5) : (w * i) / Math.max(points.length - 1, 1));
  const y = (v: number) => pad.t + h - (v / top) * h;
  // As many dates as fit without touching, the last one always among them.
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(w / 58))));
  const last = points.length - 1;
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value)}`).join('');

  const pick = (clientX: number, el: Element) => {
    const px = clientX - el.getBoundingClientRect().left - pad.l;
    const i = columns ? Math.floor(px / band) : Math.round((px / w) * last);
    setAt(Math.max(0, Math.min(last, i)));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const step = e.key === 'ArrowLeft' ? -1 : 1;
    setAt((i) => Math.max(0, Math.min(last, (i ?? (step > 0 ? -1 : last + 1)) + step)));
  };
  const p = at === null ? null : points[at];

  return (
    <div ref={ref} className="relative">
      {width > 0 && (
        <svg
          width={width}
          height={H}
          role="img"
          aria-label={props.label}
          tabIndex={0}
          onKeyDown={onKey}
          onBlur={() => setAt(null)}
          onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
          onPointerDown={(e) => pick(e.clientX, e.currentTarget)}
          onPointerLeave={() => setAt(null)}
          className="block touch-pan-y rounded-xl outline-none focus-visible:ring-4 focus-visible:ring-brand-100"
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={GRID} />
              <text
                x={pad.l - 8}
                y={y(t) + 4}
                textAnchor="end"
                fontSize={11}
                fill={AXIS}
                className="num"
              >
                {compactRupees(t)}
              </text>
            </g>
          ))}
          {points.map(
            (q, i) =>
              (last - i) % every === 0 && (
                <text
                  key={q.key}
                  x={x(i)}
                  y={H - 8}
                  textAnchor={!columns && i === last ? 'end' : 'middle'}
                  fontSize={11}
                  fill={AXIS}
                >
                  {tr(q.label)}
                </text>
              ),
          )}
          {columns ? (
            points.map((q, i) => {
              const bar = Math.min(24, band - 4);
              const tall = h + pad.t - y(q.value);
              if (tall <= 0) return null;
              const r = Math.min(4, tall, bar / 2);
              const x0 = x(i) - bar / 2;
              return (
                <path
                  key={q.key}
                  d={`M${x0},${pad.t + h}V${y(q.value) + r}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}V${pad.t + h}z`}
                  fill={EMBER}
                  opacity={at === null || at === i ? 1 : 0.45}
                />
              );
            })
          ) : (
            <>
              <path
                d={`${line}L${x(last)},${pad.t + h}L${x(0)},${pad.t + h}z`}
                fill={EMBER}
                opacity={0.1}
              />
              <path
                d={line}
                fill="none"
                stroke={EMBER}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {at !== null && (
                <line x1={x(at)} x2={x(at)} y1={pad.t} y2={pad.t + h} stroke={AXIS} />
              )}
              <circle
                cx={x(at ?? last)}
                cy={y(points[at ?? last].value)}
                r={5}
                fill={EMBER}
                stroke="#fff"
                strokeWidth={2}
              />
            </>
          )}
        </svg>
      )}
      {p && at !== null && (
        <Tip x={x(at)} width={width} title={p.title}>
          <b className="num block text-base">{format(p.value)}</b>
          {p.more?.map((m) => (
            <span key={m.label} className="num flex items-center gap-1.5 text-xs">
              {m.color && (
                <span className="h-0.5 w-3 rounded-full" style={{ background: m.color }} />
              )}
              <span className="text-stone-300">{tr(m.label)}</span>
              <b className="ms-auto ps-3">{m.value}</b>
            </span>
          ))}
        </Tip>
      )}
    </div>
  );
}

/** Beside the line it belongs to, on whichever side has room, so it never hides its own point. */
function Tip(props: { x: number; width: number; title: string; children: ReactNode }) {
  const side =
    props.x > props.width / 2 ? { right: props.width - props.x + 12 } : { left: props.x + 12 };
  return (
    <div
      role="status"
      className="pointer-events-none absolute -top-2 z-10 w-max min-w-36 rounded-xl bg-espresso px-3 py-2 text-sm text-white shadow-lift"
      style={side}
    >
      <span className="text-xs text-stone-300">{tr(props.title)}</span>
      {props.children}
    </div>
  );
}

/** One whole in parts: a tall bar with the shares inside, and every part as a row below it. */
export function SplitBar(props: {
  parts: { key: string; label: string; color: string; value: number; note: string }[];
  format: (v: number) => string;
  label: string;
}) {
  const total = props.parts.reduce((a, p) => a + p.value, 0);
  // Whole percents that add up to 100.
  const weights = props.parts.map((p) => Math.max(0, p.value));
  const shares = total > 0 ? allocate(100, weights) : weights.map(() => 0);
  const share = (key: string) => shares[props.parts.findIndex((p) => p.key === key)];
  return (
    <div>
      <div className="flex h-7 gap-0.5" role="img" aria-label={props.label}>
        {total === 0 && <span className="flex-1 rounded bg-sand" />}
        {props.parts
          .filter((p) => p.value > 0)
          .map((p) => (
            <span
              key={p.key}
              title={`${p.label}: ${props.format(p.value)} (${share(p.key)}%)`}
              className="num flex items-center rounded px-2 text-xs font-bold text-white transition hover:brightness-110"
              style={{ background: p.color, flexGrow: p.value, flexBasis: 0, minWidth: 4 }}
            >
              {share(p.key) >= 12 && `${share(p.key)}%`}
            </span>
          ))}
      </div>
      <ul className="num mt-4 divide-y divide-line text-sm">
        {props.parts.map((p) => (
          <li key={p.key} className="flex items-center gap-3 py-2.5">
            <span className="size-3 shrink-0 rounded-[4px]" style={{ background: p.color }} />
            <span className="min-w-0 flex-1">
              <b>{tr(p.label)}</b>
              <span className="block text-xs text-muted">{p.note}</span>
            </span>
            <span className="text-end">
              <b>{props.format(p.value)}</b>
              <span className="block text-xs text-muted">{share(p.key)}%</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked bars of one measure: the longest one sets the scale. */
export function BarList(props: {
  rows: { key: string; label: string; note?: string; value: number }[];
  format: (v: number) => string;
  empty: string;
}) {
  const max = Math.max(...props.rows.map((r) => r.value), 1);
  if (!props.rows.length) return <p className="py-4 text-muted">{props.empty}</p>;
  return (
    <ul className="num space-y-3 text-sm">
      {props.rows.map((r) => (
        <li key={r.key}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate">
              <b>{tr(r.label)}</b>
              {r.note && <span className="text-muted"> · {r.note}</span>}
            </span>
            <b className="shrink-0">{props.format(r.value)}</b>
          </div>
          <div className="mt-1 h-2">
            <span
              className="block h-full rounded-e bg-brand-600"
              style={{ width: `${Math.max(r.value > 0 ? 1 : 0, (r.value * 100) / max)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

// Light to dark in one hue, for the heatmap.
const RAMP = ['#fff4ec', '#ffe0cb', '#fdc29b', '#f89a60', '#ea6a22', '#b83c0b'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const hourText = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;

/**
 * When the orders come in: days across, hours down, so it fits a phone. The number in a square is
 * the usual count on that weekday: the total divided by how many such days the range has.
 */
export function HourHeatmap(props: {
  /** day 0 is Sunday, as the server counts. */
  cells: { day: number; hour: number; bills: number; total: number }[];
  weekdays: number[];
  format: (v: number) => string;
}) {
  const { cells } = props;
  if (!cells.length) return <p className="py-4 text-muted">{tr('No orders in these days.')}</p>;
  const hours = cells.map((c) => c.hour);
  const [from, to] = [Math.min(...hours), Math.max(...hours)];
  const cell = (d: number, hour: number) => {
    const day = (d + 1) % 7;
    const c = cells.find((x) => x.day === day && x.hour === hour);
    const n = Math.max(1, props.weekdays[day]);
    return { usual: (c?.bills ?? 0) / n, money: (c?.total ?? 0) / n, bills: c?.bills ?? 0 };
  };
  const max = Math.max(...cells.map((c) => c.bills / Math.max(1, props.weekdays[c.day])));
  const step = (v: number) =>
    v <= 0 ? -1 : Math.min(RAMP.length - 1, Math.floor((v / max) * RAMP.length * 0.999));
  return (
    <div>
      <table className="num w-full table-fixed border-separate border-spacing-0.5 text-center text-xs">
        <thead>
          <tr className="text-muted">
            <th className="w-12" />
            {DAYS.map((d) => (
              <th key={d} className="pb-1 font-semibold">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((hour) => (
            <tr key={hour}>
              <th className="pe-2 text-end font-normal whitespace-nowrap text-muted">
                {hourText(hour)}
              </th>
              {DAYS.map((d, i) => {
                const c = cell(i, hour);
                const s = step(c.usual);
                return (
                  <td
                    key={d}
                    title={tr('{0} {1}: {2} orders in all, usually {3} worth {4}', [
                      LONG[i],
                      hourText(hour),
                      c.bills,
                      c.usual.toFixed(1),
                      props.format(Math.round(c.money)),
                    ])}
                    className="h-7 rounded font-semibold transition hover:ring-2 hover:ring-ink"
                    style={{
                      background: s < 0 ? '#faf6f1' : RAMP[s],
                      color: s >= 4 ? '#fff' : '#1c1714',
                    }}
                  >
                    {c.usual >= 10 ? Math.round(c.usual) : c.usual ? +c.usual.toFixed(1) : ''}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex items-center gap-2 text-xs text-muted">
        {tr('Quiet')}
        <span className="flex gap-0.5">
          {RAMP.map((c) => (
            <span key={c} className="h-2.5 w-6 rounded-sm" style={{ background: c }} />
          ))}
        </span>
        {tr('Busy · usual number of orders in that hour')}
      </div>
    </div>
  );
}
