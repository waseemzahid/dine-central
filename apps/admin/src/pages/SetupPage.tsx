import {
  MAX_IMAGE_BYTES,
  SETUP_STEPS,
  formatPaisa,
  percentOf,
  rupeesToPaisa,
  type Role,
  type SetupStep,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Icon } from '../components/icons';
import { MenuImport } from '../components/MenuImport';
import { Failed, ROLE_LABEL } from '../components/page';
import { Field, Toggle, btn, inputBase, inputCls } from '../components/ui';
import { api, patch, post } from '../lib/api';
import { toRupeesText } from '../lib/menuData';
import { useSession } from '../lib/session';
import { Logo } from '../components/Logo';
import { tr } from '../lib/i18n';

/**
 * The setup wizard (Day 37): from a new account to the first bill. Every step saves through the
 * same routes as the normal pages, so it can be stopped, resumed or skipped at any point.
 */

interface Progress {
  step: number;
  done: boolean;
  counts: { dishes: number; tables: number; staff: number };
  firstBill: boolean;
}

const STEP: Record<SetupStep, { short: string; title: string; text: string }> = {
  details: {
    short: 'Restaurant',
    title: tr('Your restaurant'),
    text: tr('This goes on top of every bill.'),
  },
  tax: {
    short: 'Tax',
    title: tr('Tax and service charge'),
    text: tr('The till adds these to every bill. You can change them any time under Billing.'),
  },
  menu: {
    short: 'Menu',
    title: tr('Your menu'),
    text: tr('Bring it in from Excel, or copy the rows and paste them here.'),
  },
  tables: {
    short: 'Tables',
    title: tr('Your tables'),
    text: tr('Say how many are on each floor. You can drag them into place later.'),
  },
  staff: {
    short: 'Staff',
    title: tr('Your staff'),
    text: tr('Everyone signs in at the till with their own 4-digit PIN.'),
  },
  receipt: {
    short: 'Receipt',
    title: tr('Print a test receipt'),
    text: tr('Check the paper and the details before the first guest.'),
  },
};

export function SetupPage() {
  const qc = useQueryClient();
  const role = useSession((s) => s.session?.user.role);
  const owner = role === 'OWNER';
  const q = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api<Progress>('/onboarding'),
    refetchOnWindowFocus: false,
    enabled: owner,
  });
  const [error, setError] = useState<unknown>(null);
  const [view, setView] = useState<number | null>(null);
  if (!owner) return <Navigate to="/dashboard" replace />;

  const d = q.data;
  const reached = d?.step ?? 0;
  const at = view ?? reached;
  const step = SETUP_STEPS[at];

  /** Opens a step; the furthest one reached is remembered on the server. */
  async function go(to: number) {
    setError(null);
    try {
      const now =
        to > reached
          ? await patch<Progress>('/onboarding', { step: to })
          : await api<Progress>('/onboarding');
      qc.setQueryData(['onboarding'], now);
      setView(to);
      window.scrollTo(0, 0);
    } catch (e) {
      setError(e);
    }
  }
  const next = () => go(at + 1);

  return (
    <div className="flex min-h-dvh flex-col lg:grid lg:grid-cols-[300px_1fr]">
      <aside className="flex flex-col bg-espresso px-5 py-5 text-white lg:px-7 lg:py-9">
        <div className="flex items-center justify-between">
          <Logo tone="dark" className="h-11" />
          <Link to="/dashboard" className="py-2 text-sm font-semibold text-stone-400 lg:hidden">
            {tr('Finish later')}
          </Link>
        </div>
        <ol className="mt-4 flex gap-1.5 lg:mt-10 lg:flex-col lg:gap-1">
          {SETUP_STEPS.map((s, i) => {
            const passed = i < reached;
            const now = i === at;
            return (
              <li key={s} className="flex-1">
                <button
                  onClick={() => go(i)}
                  disabled={i > reached}
                  aria-current={now ? 'step' : undefined}
                  aria-label={STEP[s].short}
                  className={`flex w-full items-center gap-3 rounded-xl py-3 text-start text-[15px] font-semibold lg:px-3 lg:py-2.5 ${
                    now
                      ? 'text-white lg:bg-espresso-700'
                      : passed
                        ? 'text-stone-300'
                        : 'text-stone-500'
                  }`}
                >
                  <span
                    className={`hidden size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold lg:flex ${
                      now
                        ? 'bg-brand-600 text-white'
                        : passed
                          ? 'bg-emerald-700 text-white'
                          : 'border border-stone-600'
                    }`}
                  >
                    {passed && !now ? <Icon name="check" size={14} /> : i + 1}
                  </span>
                  <span className="hidden lg:inline">{STEP[s].short}</span>
                  <span
                    className={`h-1.5 w-full rounded-full lg:hidden ${
                      now ? 'bg-brand-500' : passed ? 'bg-emerald-600' : 'bg-espresso-700'
                    }`}
                  />
                </button>
              </li>
            );
          })}
        </ol>
        <Link
          to="/dashboard"
          className="mt-auto hidden px-3 text-sm font-semibold text-stone-400 hover:text-white lg:block"
        >
          {tr('Finish later')}
        </Link>
      </aside>

      <main className="min-w-0 px-4 py-7 sm:px-8 lg:py-14">
        <div className="mx-auto max-w-2xl">
          <Failed error={q.error ?? error} />
          {!d && !q.error && <div className="h-96 animate-pulse rounded-[28px] bg-white" />}
          {d && step && (
            <div key={step} className="animate-rise">
              <h1 className="text-3xl font-extrabold tracking-tight">{tr(STEP[step].title)}</h1>
              <p className="mt-1 mb-6 text-muted">{STEP[step].text}</p>
              {step === 'details' && <Details next={next} />}
              {step === 'tax' && <Tax next={next} />}
              {step === 'menu' && <MenuStep have={d.counts.dishes} next={next} />}
              {step === 'tables' && <Tables have={d.counts.tables} next={next} />}
              {step === 'staff' && <Staff have={d.counts.staff} next={next} />}
              {step === 'receipt' && <Receipt next={next} />}
            </div>
          )}
          {d && !step && <Ready progress={d} />}
        </div>
      </main>
    </div>
  );
}

// ───────────────────────── Bits ─────────────────────────

type Next = { next: () => Promise<void> };

const Box = ({ children }: { children: ReactNode }) => (
  <section className="rounded-[28px] border border-line bg-white p-5 shadow-card sm:p-7">
    {children}
  </section>
);

/** The bottom of a step: save and go on, or leave it for later. */
function Foot(props: {
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  onNext: () => void;
  onSkip?: () => void;
  skip?: string;
}) {
  return (
    <div className="mt-6 flex flex-wrap items-center gap-3">
      <button
        onClick={props.onNext}
        disabled={props.busy || props.disabled}
        className={`${btn.primary} min-h-12 px-8`}
      >
        {props.busy ? tr('Saving…') : (props.label ?? tr('Save and continue'))}
      </button>
      {props.onSkip && (
        <button onClick={props.onSkip} disabled={props.busy} className={btn.ghost}>
          {props.skip ?? tr('Do this later')}
        </button>
      )}
    </div>
  );
}

/** Saves, shows what went wrong, and only moves on when it worked. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save, setError };
}

const Have = ({ children }: { children: ReactNode }) => (
  <div className="mb-5 flex gap-2 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
    <Icon name="check" size={18} className="shrink-0" />
    <div>{children}</div>
  </div>
);

const RemoveRow = ({ what, onClick }: { what: string; onClick: () => void }) => (
  <button
    onClick={onClick}
    aria-label={tr('Remove {0}', [what])}
    className="flex size-11 items-center justify-center rounded-full text-muted hover:bg-sand"
  >
    <Icon name="x" size={18} />
  </button>
);

// ───────────────────────── 1 Restaurant ─────────────────────────

interface Info {
  name: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  logoUrl: string | null;
}

function Details({ next }: Next) {
  const q = useQuery({
    queryKey: ['restaurant'],
    queryFn: () => api<Info>('/settings/restaurant'),
  });
  return q.data ? <DetailsForm info={q.data} next={next} /> : <Failed error={q.error} />;
}

function DetailsForm({ info, next }: Next & { info: Info }) {
  const qc = useQueryClient();
  const { busy, error, save, setError } = useSave();
  const [f, setF] = useState({
    name: info.name,
    phone: info.phone ?? '',
    address: info.address ?? '',
    city: info.city ?? '',
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  function pickLogo(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) return setError(new Error('The logo must be 2 MB or smaller'));
    void save(async () => {
      const { logoUrl } = await api<Info>('/settings/logo', {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': file.type },
      });
      qc.setQueryData(['restaurant'], { ...info, logoUrl });
    });
  }

  return (
    <>
      <Box>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Restaurant name')}>
            <input value={f.name} onChange={set('name')} maxLength={80} className={inputCls} />
          </Field>
          <Field label={tr('Phone')}>
            <input value={f.phone} onChange={set('phone')} inputMode="tel" className={inputCls} />
          </Field>
          <Field label={tr('Address')}>
            <input value={f.address} onChange={set('address')} className={inputCls} />
          </Field>
          <Field label={tr('City')}>
            <input value={f.city} onChange={set('city')} className={inputCls} />
          </Field>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-line pt-5">
          <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-line bg-cream">
            {info.logoUrl ? (
              <img
                src={info.logoUrl}
                alt={tr('Logo')}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <Icon name="image" size={24} className="text-stone-400" />
            )}
          </span>
          <label
            className={`${btn.secondary} cursor-pointer focus-within:ring-4 focus-within:ring-brand-100`}
          >
            {info.logoUrl ? tr('Change logo') : tr('Add a logo')}
            <input
              type="file"
              accept="image/png,image/jpeg"
              className="sr-only"
              onChange={(e) => pickLogo(e.target.files?.[0])}
            />
          </label>
          <span className="text-sm text-muted">{tr('Optional. PNG or JPG.')}</span>
        </div>
      </Box>
      <Failed error={error} />
      <Foot
        busy={busy}
        disabled={f.name.trim().length < 2}
        onNext={() =>
          save(async () => {
            const done = await patch<Info>('/settings/restaurant', {
              name: f.name,
              phone: f.phone || null,
              address: f.address || null,
              city: f.city || null,
            });
            qc.setQueryData(['restaurant'], done);
            await next();
          })
        }
      />
    </>
  );
}

// ───────────────────────── 2 Tax ─────────────────────────

interface TaxSettings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  taxNumber: string | null;
}

function Tax({ next }: Next) {
  const q = useQuery({ queryKey: ['bill-settings'], queryFn: () => api<TaxSettings>('/settings') });
  return q.data ? <TaxForm s={q.data} next={next} /> : <Failed error={q.error} />;
}

function TaxForm({ s, next }: Next & { s: TaxSettings }) {
  const qc = useQueryClient();
  const { busy, error, save } = useSave();
  const [f, setF] = useState({
    taxLabel: s.taxLabel,
    taxRate: toRupeesText(s.taxRateBp),
    service: toRupeesText(s.serviceChargeBp),
    includes: s.pricesIncludeTax,
    taxNumber: s.taxNumber ?? '',
  });
  /** "16" -> 1600 basis points; null when it is not a percentage. */
  const bp = (t: string) =>
    /^\d{1,2}(\.\d{1,2})?$/.test(t.trim() || '0') ? rupeesToPaisa(t.trim() || '0') : null;
  const tax = bp(f.taxRate);
  const service = bp(f.service);
  const money = (p: number) => formatPaisa(p, s.currencySymbol);
  const example =
    tax === null || service === null
      ? 'Enter percentages between 0 and 99.99.'
      : f.includes
        ? `A dish at ${money(1_000)} stays ${money(1_000)}; the tax inside it is shown.`
        : `A dish at ${money(1_000)} becomes ${money(1_000 + percentOf(1_000, tax))} with tax.`;
  return (
    <>
      <Box>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Tax name')}>
            <input
              value={f.taxLabel}
              maxLength={20}
              onChange={(e) => setF({ ...f, taxLabel: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label={tr('Tax rate %')} hint={tr('0 if you charge none')}>
            <input
              value={f.taxRate}
              inputMode="decimal"
              onChange={(e) => setF({ ...f, taxRate: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label={tr('Service charge %')} hint={tr('dine-in only')}>
            <input
              value={f.service}
              inputMode="decimal"
              onChange={(e) => setF({ ...f, service: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label={tr('VAT number')} hint={tr('optional')}>
            <input
              value={f.taxNumber}
              maxLength={40}
              onChange={(e) => setF({ ...f, taxNumber: e.target.value })}
              className={inputCls}
            />
          </Field>
        </div>
        <div className="mt-5 flex items-center justify-between gap-4 border-t border-line pt-5">
          <span>
            <b className="block">{tr('My menu prices already include tax')}</b>
            <span className="text-sm text-muted">{example}</span>
          </span>
          <Toggle
            checked={f.includes}
            onChange={(includes) => setF({ ...f, includes })}
            label={tr('My menu prices already include tax')}
          />
        </div>
      </Box>
      <Failed error={error} />
      <Foot
        busy={busy}
        disabled={tax === null || service === null || !f.taxLabel.trim()}
        onNext={() =>
          save(async () => {
            const done = await patch<TaxSettings>('/settings', {
              taxLabel: f.taxLabel,
              taxRateBp: tax,
              serviceChargeBp: service,
              pricesIncludeTax: f.includes,
              taxNumber: f.taxNumber || null,
            });
            qc.setQueryData(['bill-settings'], done);
            void qc.invalidateQueries({ queryKey: ['settings'] });
            await next();
          })
        }
      />
    </>
  );
}

// ───────────────────────── 3 Menu ─────────────────────────

function MenuStep({ have, next }: Next & { have: number }) {
  return (
    <>
      {have > 0 && (
        <Have>
          {have} {tr('dish')}
          {have === 1 ? tr(' is') : tr('es are')} {tr('on your menu.')}
        </Have>
      )}
      <Box>
        <MenuImport onDone={next} />
      </Box>
      <div className="mt-6">
        <button onClick={next} className={have ? btn.primary : btn.ghost}>
          {have ? tr('Continue') : tr('I will add dishes by hand later')}
        </button>
      </div>
    </>
  );
}

// ───────────────────────── 4 Tables ─────────────────────────

const FLOOR_NAMES = ['Ground floor', 'First floor', 'Rooftop', 'Garden'];

function Tables({ have, next }: Next & { have: number }) {
  const { busy, error, save } = useSave();
  const qc = useQueryClient();
  const [floors, setFloors] = useState(
    have ? [] : [{ name: FLOOR_NAMES[0], count: '10', capacity: '4' }],
  );
  const edit = (i: number, k: 'name' | 'count' | 'capacity', v: string) =>
    setFloors(floors.map((f, j) => (j === i ? { ...f, [k]: v } : f)));
  const free = FLOOR_NAMES.slice(have ? 1 : 0).find((n) => !floors.some((f) => f.name === n));
  const whole = (t: string, max: number) => /^\d+$/.test(t) && Number(t) >= 1 && Number(t) <= max;
  const ok = floors.every((f) => f.name.trim() && whole(f.count, 40) && whole(f.capacity, 50));
  const total = floors.reduce((n, f) => n + (Number(f.count) || 0), 0);
  return (
    <>
      {have > 0 && (
        <Have>
          {have} {tr('table')}
          {have === 1 ? tr(' is') : tr('s are')} {tr('on your floor plan.')}
        </Have>
      )}
      <Box>
        <div className="space-y-4">
          {floors.map((f, i) => (
            <div
              key={i}
              className="grid grid-cols-[1fr_1fr_auto] items-end gap-3 sm:grid-cols-[1.8fr_1fr_1fr_auto]"
            >
              <div className="col-span-3 sm:col-span-1">
                <Field label={tr('Floor or area')}>
                  <input
                    value={f.name}
                    maxLength={40}
                    onChange={(e) => edit(i, 'name', e.target.value)}
                    className={inputCls}
                  />
                </Field>
              </div>
              <Field label={tr('Tables')}>
                <input
                  type="number"
                  min={1}
                  max={40}
                  value={f.count}
                  onChange={(e) => edit(i, 'count', e.target.value)}
                  className={inputCls}
                />
              </Field>
              <Field label={tr('Seats each')}>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={f.capacity}
                  onChange={(e) => edit(i, 'capacity', e.target.value)}
                  className={inputCls}
                />
              </Field>
              <RemoveRow
                what={f.name || 'this floor'}
                onClick={() => setFloors(floors.filter((_, j) => j !== i))}
              />
            </div>
          ))}
        </div>
        {floors.length < 6 && (
          <button
            onClick={() => setFloors([...floors, { name: free ?? '', count: '6', capacity: '4' }])}
            className={`${btn.secondary} ${floors.length ? 'mt-5' : ''}`}
          >
            <Icon name="plus" size={16} /> {tr('Add')} {floors.length || have ? tr('another') : 'a'}{' '}
            {tr('floor')}
          </button>
        )}
      </Box>
      <Failed error={error} />
      <Foot
        busy={busy}
        disabled={!ok}
        label={
          floors.length ? tr('Add {0} table{1}', [total, total === 1 ? '' : 's']) : tr('Continue')
        }
        onNext={() =>
          save(async () => {
            if (floors.length) {
              await post('/floor/tables/bulk', {
                floors: floors.map((f) => ({
                  name: f.name.trim(),
                  count: Number(f.count),
                  capacity: Number(f.capacity),
                })),
              });
              setFloors([]);
              void qc.invalidateQueries({ queryKey: ['floor'] });
            }
            await next();
          })
        }
        onSkip={floors.length ? next : undefined}
        skip={have ? undefined : 'We only do takeaway and delivery'}
      />
    </>
  );
}

// ───────────────────────── 5 Staff ─────────────────────────

const TILL_ROLES = ['CASHIER', 'WAITER', 'CHEF', 'RIDER'] as const satisfies readonly Role[];
type TillRole = (typeof TILL_ROLES)[number];
const JOB: Record<TillRole, string> = {
  CASHIER: 'Takes orders and payments',
  WAITER: 'Takes orders',
  CHEF: 'Sees the kitchen screen',
  RIDER: 'Sees their deliveries',
};
interface NewStaff {
  key: number;
  name: string;
  role: TillRole;
  pin: string;
}
let nextKey = 1;
/** Suggests a PIN nobody else in the list has; it can be typed over. */
function person(role: TillRole, others: NewStaff[]): NewStaff {
  let pin: string;
  do pin = String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));
  while (others.some((o) => o.pin === pin) || /^(\d)\1{3}$/.test(pin));
  return { key: nextKey++, name: '', role, pin };
}

function Staff({ have, next }: Next & { have: number }) {
  const { busy, error, save } = useSave();
  const slug = useSession((s) => s.session?.restaurant.slug);
  const [rows, setRows] = useState<NewStaff[]>(() => {
    if (have) return [];
    const first = person('CASHIER', []);
    return [first, person('WAITER', [first])];
  });
  const [added, setAdded] = useState<NewStaff[]>([]);
  const edit = (key: number, part: Partial<NewStaff>) =>
    setRows(rows.map((r) => (r.key === key ? { ...r, ...part } : r)));
  const filled = rows.filter((r) => r.name.trim());
  const ok = filled.every((r) => r.name.trim().length >= 2 && r.pin.length === 4);

  return (
    <>
      {have > 0 && !added.length && (
        <Have>
          {have} {tr('staff member')}
          {have === 1 ? '' : 's'} {tr('can sign in.')}
        </Have>
      )}
      {added.length > 0 && (
        <Have>
          {tr('Write these PINs down now, they are not shown again:')}
          <ul className="mt-1">
            {added.map((a) => (
              <li key={a.key}>
                {a.name}, {ROLE_LABEL[a.role].toLowerCase()}: <span className="num">{a.pin}</span>
              </li>
            ))}
          </ul>
        </Have>
      )}
      <Box>
        <div className="space-y-4">
          {rows.map((r) => (
            <div
              key={r.key}
              className="grid grid-cols-[1fr_6.5rem_auto] items-end gap-3 sm:grid-cols-[1.5fr_1.2fr_6.5rem_auto]"
            >
              <div className="col-span-3 sm:col-span-1">
                <Field label={tr('Name')}>
                  <input
                    value={r.name}
                    onChange={(e) => edit(r.key, { name: e.target.value })}
                    className={inputCls}
                  />
                </Field>
              </div>
              <Field label={tr('Job')}>
                <select
                  value={r.role}
                  onChange={(e) => edit(r.key, { role: e.target.value as TillRole })}
                  className={inputCls}
                >
                  {TILL_ROLES.map((x) => (
                    <option key={x} value={x}>
                      {tr(ROLE_LABEL[x])}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={tr('PIN')}>
                <input
                  value={r.pin}
                  inputMode="numeric"
                  autoComplete="off"
                  onChange={(e) =>
                    edit(r.key, { pin: e.target.value.replace(/\D/g, '').slice(0, 4) })
                  }
                  className={`num w-full font-bold ${inputBase}`}
                />
              </Field>
              <RemoveRow
                what={r.name || 'this person'}
                onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
              />
              <p className="col-span-full -mt-2 text-xs text-muted">{JOB[r.role]}</p>
            </div>
          ))}
        </div>
        <button
          onClick={() => setRows([...rows, person('WAITER', [...rows, ...added])])}
          className={`${btn.secondary} ${rows.length ? 'mt-5' : ''}`}
        >
          <Icon name="plus" size={16} /> {tr('Add a person')}
        </button>
        <p className="mt-5 border-t border-line pt-4 text-sm text-muted">
          {tr('On another tablet, staff first type your restaurant code')}{' '}
          <b className="text-ink">{slug}</b>
          {tr(', then their PIN. Managers get an email and password under Staff.')}
        </p>
      </Box>
      <Failed error={error} />
      <Foot
        busy={busy}
        disabled={!ok}
        label={
          filled.length
            ? tr('Add {0} {1}', [filled.length, filled.length === 1 ? 'person' : 'people'])
            : tr('Continue')
        }
        onNext={() =>
          save(async () => {
            // One by one: when a PIN is taken, those before it are in and only the rest stay.
            for (const r of filled) {
              const name = r.name.trim();
              await post('/staff', { name, role: r.role, pin: r.pin }).catch((e: Error) => {
                throw new Error(`${name}: ${e.message}`);
              });
              setRows((now) => now.filter((x) => x.key !== r.key));
              setAdded((now) => [...now, { ...r, name }]);
            }
            // Stay to show the PINs; Continue then goes on.
            if (filled.length) setRows([]);
            else await next();
          })
        }
        onSkip={filled.length ? next : undefined}
      />
    </>
  );
}

// ───────────────────────── 6 Test receipt ─────────────────────────

const PRINT_FRAME = 'test-receipt-frame';
/** Prints from a hidden frame, like every slip: pop-up windows are blocked too often. */
function printTest() {
  document.getElementById(PRINT_FRAME)?.remove();
  const f = document.createElement('iframe');
  f.id = PRINT_FRAME;
  f.title = 'Test receipt to print';
  f.setAttribute('aria-hidden', 'true');
  f.style.cssText =
    'position:fixed;left:-10000px;top:0;width:420px;height:640px;border:0;opacity:0;pointer-events:none';
  f.src = '/print/test?embed=1';
  document.body.appendChild(f);
}

function Receipt({ next }: Next) {
  const [printed, setPrinted] = useState(false);
  return (
    <>
      <Box>
        <div className="grid items-start gap-6 sm:grid-cols-[330px_1fr]">
          <iframe
            src="/print/test?preview=1"
            title={tr('How the receipt looks')}
            className="h-[480px] w-full rounded-2xl border border-line bg-stone-200"
          />
          <div>
            <button
              onClick={() => {
                printTest();
                setPrinted(true);
              }}
              className={`${btn.primary} w-full`}
            >
              <Icon name="printer" size={18} /> {tr('Print it')}
            </button>
            <ul className="mt-5 space-y-3 text-sm text-stone-700">
              <li>{tr('In the print window, choose your receipt printer and 80 mm paper.')}</li>
              <li>{tr('Set margins to None if the text is cut off at the sides.')}</li>
              <li>
                {tr('No printer yet? A bill can also be sent by WhatsApp or saved as a PDF.')}
              </li>
            </ul>
          </div>
        </div>
      </Box>
      <Foot
        onNext={next}
        label={printed ? tr('It looks right') : tr('Continue without printing')}
      />
    </>
  );
}

// ───────────────────────── Ready ─────────────────────────

const FIRST_BILL = [
  ['Tap the dishes', 'They land in the order on the right. Pick a table, or Takeaway.'],
  ['Send to kitchen', 'The kitchen screen gets the ticket and can print it.'],
  ['Print the bill, then Payment', 'The first time, the till asks how much cash is in the drawer.'],
];

function Ready({ progress }: { progress: Progress }) {
  const { busy, error, save } = useSave();
  const { counts } = progress;
  const leave = (to: string) =>
    save(async () => {
      if (!progress.done) await post('/onboarding/finish', {});
      window.location.assign(to);
    });
  return (
    <div className="animate-rise">
      <h1 className="text-3xl font-extrabold tracking-tight">
        {progress.firstBill ? tr('Your first bill is done') : tr('Ready for your first bill')}
      </h1>
      <p className="mt-1 mb-6 text-muted">
        {tr('Dishes:')} {counts.dishes}
        {tr('. Tables:')} {counts.tables}
        {tr('. Staff:')} {counts.staff}.
      </p>
      {counts.dishes === 0 && (
        <p className="mb-5 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          {tr('Your menu is empty, so there is nothing to sell yet.')}{' '}
          <Link to="/menu" className="font-bold underline underline-offset-4">
            {tr('Add a dish')}
          </Link>
        </p>
      )}
      <Box>
        <ol className="space-y-5">
          {FIRST_BILL.map(([title, text], i) => (
            <li key={title} className="flex gap-4">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-100 font-extrabold text-brand-700">
                {i + 1}
              </span>
              <span>
                <b className="block">{title}</b>
                <span className="text-sm text-muted">{text}</span>
              </span>
            </li>
          ))}
        </ol>
      </Box>
      <Failed error={error} />
      <Foot
        busy={busy}
        label={tr('Open the till')}
        onNext={() => leave('/pos')}
        onSkip={() => leave('/manage/dashboard')}
        skip="Go to the dashboard"
      />
    </div>
  );
}
