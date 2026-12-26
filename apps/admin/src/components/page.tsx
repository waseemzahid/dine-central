import { useEffect, useRef, type ReactNode } from 'react';
import { tr, dateLocale } from '../lib/i18n';

/** The parts every newer back office page is built from: heading, tabs, cards and tiles. */

export function PageHead(props: { kicker: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div>
        <p className="text-sm font-semibold text-brand-600">{props.kicker}</p>
        <h1 className="text-3xl font-extrabold tracking-tight">{tr(props.title)}</h1>
      </div>
      {props.children}
    </div>
  );
}

/** Scrolls sideways on a phone instead of wrapping into a pile. */
export function Tabs<T extends string>(props: {
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (id: T) => void;
}) {
  const on = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // In braces: newer browsers return a promise here, which React would take for a clean-up.
    on.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [props.value]);
  return (
    <div className="-mx-4 max-w-[100vw] overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <div role="tablist" className="flex w-max rounded-full bg-sand p-1">
        {props.tabs.map(([id, label]) => (
          <button
            key={id}
            ref={props.value === id ? on : undefined}
            role="tab"
            aria-selected={props.value === id}
            onClick={() => props.onChange(id)}
            className={`min-h-10 rounded-full px-4 text-sm font-bold whitespace-nowrap ${
              props.value === id ? 'bg-ink text-white' : 'text-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Card(props: {
  title: string;
  note?: string;
  count?: number;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`min-w-0 rounded-[28px] border border-line bg-white p-5 shadow-card sm:p-6 ${props.className ?? ''}`}
    >
      <header className="mb-4 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
            {tr(props.title)}
            {!!props.count && (
              <span className="num rounded-full bg-brand-100 px-2 py-0.5 text-xs font-bold text-brand-700">
                {props.count}
              </span>
            )}
          </h2>
          {props.note && <p className="mt-0.5 text-sm text-muted">{props.note}</p>}
        </div>
        {props.action && (
          <span className="text-sm font-semibold whitespace-nowrap text-brand-600">
            {props.action}
          </span>
        )}
      </header>
      {props.children}
    </section>
  );
}

export function Tile(props: {
  label: string;
  value: string;
  sub?: ReactNode;
  dark?: boolean;
  /** The full width on a phone, for an amount that can run into the millions. */
  wide?: boolean;
  testId?: string;
}) {
  return (
    <div
      className={`min-w-0 rounded-[24px] p-4 shadow-card sm:p-5 ${props.wide ? 'col-span-2 xl:col-span-1' : ''} ${
        props.dark ? 'bg-espresso text-white' : 'border border-line bg-white'
      }`}
    >
      <dt className={`text-sm font-semibold ${props.dark ? 'text-stone-300' : 'text-muted'}`}>
        {tr(props.label)}
      </dt>
      <dd
        data-testid={props.testId}
        className="mt-1 text-[17px] leading-7 font-extrabold tracking-tight sm:text-[26px] sm:leading-9"
      >
        {props.value}
      </dd>
      {props.sub && (
        <dd className={`mt-0.5 text-sm ${props.dark ? 'text-stone-300' : 'text-muted'}`}>
          {props.sub}
        </dd>
      )}
    </div>
  );
}

/** "12% more than yesterday by this time"; says nothing when there is nothing to compare. */
export function Change(props: { now: number; before: number; than: string; dark?: boolean }) {
  if (!props.before) return null;
  const pct = Math.round(((props.now - props.before) * 100) / props.before);
  const up = pct >= 0;
  const tone = props.dark
    ? up
      ? 'text-emerald-300'
      : 'text-red-300'
    : up
      ? 'text-emerald-700'
      : 'text-red-600';
  return (
    <span>
      <b className={`num ${tone}`}>
        {up ? '▲' : '▼'} {Math.abs(pct).toLocaleString(dateLocale)}% {up ? tr('more') : tr('less')}
      </b>{' '}
      {props.than}
    </span>
  );
}

export function Failed({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="mt-4 rounded-2xl bg-red-50 px-4 py-3 font-medium text-red-700">
      {(error as Error).message}
    </p>
  );
}

export const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  CASHIER: 'Cashier',
  WAITER: 'Waiter',
  RIDER: 'Rider',
  CHEF: 'Chef',
};

export const localToday = () => new Date().toLocaleDateString('en-CA');
export const dayText = (date: string, o: Intl.DateTimeFormatOptions = {}) =>
  new Date(`${date}T12:00:00`).toLocaleDateString(dateLocale, {
    day: 'numeric',
    month: 'short',
    ...o,
  });
export const timeText = (d: string) =>
  new Date(d).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });
export const hoursText = (minutes: number) =>
  `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
