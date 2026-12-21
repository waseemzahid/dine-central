import {
  PLAN_MONTHS,
  SUB_PAYMENT_LABEL,
  SUB_PAYMENT_METHODS,
  SUBSCRIPTION_STATES,
  SUBSCRIPTION_STATE_LABEL,
  type Access,
  type SubPaymentMethod,
  type SubscriptionState,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, Failed, Tabs, Tile } from '../components/page';
import { StateBadge, daysText } from '../components/plan';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { PAY_STATUS, dateText, rupees, type Plan, type SubPayment } from './PlanPage';

/**
 * Dine Central's own panel at /admin/platform (Day 36): every restaurant, payments to check, plan
 * prices. It has its own sign-in; a restaurant's owner cannot open it. The token lives in this
 * tab only and is gone when the tab closes.
 */
const KEY = 'dine-platform';

interface Row {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  phone: string | null;
  createdAt: string;
  onboardedAt: string | null;
  owner: {
    name: string;
    email: string | null;
    phone: string | null;
    lastLoginAt: string | null;
  } | null;
  access: Access;
  planId: string | null;
  ordersThisWeek: number;
  lastOrderAt: string | null;
}
interface Overview {
  restaurants: Row[];
  totals: {
    restaurants: number;
    trial: number;
    paying: number;
    ended: number;
    monthlyPaisa: number;
  };
  payments: (SubPayment & {
    decidedBy: string | null;
    restaurant: { id: string; name: string; slug: string };
  })[];
  plans: Plan[];
  settings: { paymentInfo: string; supportPhone: string };
}
type Send = (method: string, path: string, body?: object) => Promise<void>;

async function call<T>(token: string | null, method: string, path: string, body?: object) {
  const res = await fetch(`/api/platform${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(json?.error?.message ?? res.statusText), {
      status: res.status,
    });
  return json as T;
}

export function PlatformPage() {
  const [token, setToken] = useState(() => sessionStorage.getItem(KEY));
  const keep = (t: string | null) => {
    if (t) sessionStorage.setItem(KEY, t);
    else sessionStorage.removeItem(KEY);
    setToken(t);
  };
  return token ? <Panel token={token} onOut={() => keep(null)} /> : <SignIn onIn={keep} />;
}

function SignIn({ onIn }: { onIn: (token: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-dvh items-center justify-center bg-espresso p-6">
      <form
        className="w-full max-w-sm rounded-[28px] bg-white p-7 shadow-lift"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            onIn(
              (await call<{ token: string }>(null, 'POST', '/login', { email, password })).token,
            );
          } catch (err) {
            setError(
              (err as { status?: number }).status === 404
                ? new Error('This panel is not switched on for this server')
                : err,
            );
            setBusy(false);
          }
        }}
      >
        <p className="text-2xl font-extrabold tracking-tight">
          dine<span className="text-brand-600">central</span>
        </p>
        <h1 className="mt-1 text-sm font-semibold text-muted">Platform admin</h1>
        <div className="mt-6 space-y-4">
          <Field label="Email">
            <input
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label="Password">
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputCls}
            />
          </Field>
        </div>
        <Failed error={error} />
        <button disabled={busy} className={`${btn.primary} mt-6 w-full`}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}

const TABS = [
  ['restaurants', 'Restaurants'],
  ['payments', 'Payments'],
  ['settings', 'Prices and settings'],
] as const;

function Panel({ token, onOut }: { token: string; onOut: () => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('restaurants');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['platform', token],
    queryFn: () =>
      call<Overview>(token, 'GET', '/overview').catch((e) => {
        if (e.status === 401) onOut();
        throw e;
      }),
    refetchInterval: 60_000,
  });
  const send: Send = async (method, path, body) => {
    await call(token, method, path, body);
    await qc.invalidateQueries({ queryKey: ['platform'] });
  };
  const d = q.data;
  const pending = d?.payments.filter((p) => p.status === 'PENDING').length ?? 0;
  const row = d?.restaurants.find((r) => r.id === open);

  return (
    <div className="min-h-dvh">
      <header className="flex items-center justify-between bg-espresso px-4 py-4 text-white sm:px-8">
        <p className="text-xl font-extrabold tracking-tight">
          dine<span className="text-brand-500">central</span>
          <span className="ml-3 text-sm font-semibold text-stone-400">Platform admin</span>
        </p>
        <button onClick={onOut} className="text-sm font-semibold text-stone-300 hover:text-white">
          Sign out
        </button>
      </header>
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-8">
        <Failed error={!d && q.error} />
        {!d && !q.error && <div className="h-96 animate-pulse rounded-[28px] bg-white" />}
        {d && (
          <>
            <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Tile label="Restaurants" value={String(d.totals.restaurants)} dark />
              <Tile label="On free trial" value={String(d.totals.trial)} />
              <Tile
                label="Paying"
                value={String(d.totals.paying)}
                sub={`${rupees(d.totals.monthlyPaisa)} a month`}
              />
              <Tile label="Ended or suspended" value={String(d.totals.ended)} />
            </dl>
            <Tabs
              tabs={TABS.map(
                ([id, label]) =>
                  [id, id === 'payments' && pending ? `${label} (${pending})` : label] as const,
              )}
              value={tab}
              onChange={setTab}
            />
            {tab === 'restaurants' && <Restaurants rows={d.restaurants} onOpen={setOpen} />}
            {tab === 'payments' && <Payments rows={d.payments} send={send} />}
            {tab === 'settings' && <Settings data={d} send={send} />}
          </>
        )}
      </main>
      {row && d && <Detail row={row} plans={d.plans} send={send} onClose={() => setOpen(null)} />}
    </div>
  );
}

const ago = (d: string | null) => {
  if (!d) return 'never';
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

function Restaurants({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [state, setState] = useState<SubscriptionState | ''>('');
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (!state || r.access.state === state) &&
      [r.name, r.slug, r.city, r.owner?.name, r.owner?.email, r.phone].some((t) =>
        t?.toLowerCase().includes(needle),
      ),
  );
  return (
    <Card title="Restaurants" count={shown.length}>
      <div className="flex flex-wrap gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Name, city, owner, phone"
          aria-label="Search restaurants"
          className={`${inputCls} max-w-sm`}
        />
        <select
          value={state}
          onChange={(e) => setState(e.target.value as SubscriptionState | '')}
          aria-label="Status"
          className={`${inputCls} max-w-44`}
        >
          <option value="">Every status</option>
          {SUBSCRIPTION_STATES.map((s) => (
            <option key={s} value={s}>
              {SUBSCRIPTION_STATE_LABEL[s]}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 && <p className="mt-5 text-muted">No restaurant matches.</p>}
      <ul className="mt-3 divide-y divide-line">
        {shown.map((r) => (
          <li key={r.id}>
            <button
              onClick={() => onOpen(r.id)}
              className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-xl py-3 text-left hover:bg-cream sm:grid-cols-[1.6fr_1.4fr_1fr_auto] sm:px-2"
            >
              <span className="min-w-0">
                <b className="block truncate">{r.name}</b>
                <span className="block truncate text-sm text-muted">
                  {[r.city, `joined ${dateText(r.createdAt)}`].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="hidden min-w-0 text-sm sm:block">
                <span className="block truncate font-semibold">{r.owner?.name}</span>
                <span className="block truncate text-muted">{r.owner?.email}</span>
              </span>
              <span className="hidden text-sm sm:block">
                <b className="num">{r.ordersThisWeek}</b> orders this week
                <span className="block text-muted">last {ago(r.lastOrderAt)}</span>
              </span>
              <span className="text-right">
                <StateBadge state={r.access.state} />
                <span className="mt-1 block text-xs text-muted">
                  {r.access.state === 'TRIAL'
                    ? `${daysText(r.access.daysLeft ?? 0)} left`
                    : r.access.endsAt
                      ? `${r.access.plan?.name} · ${dateText(r.access.endsAt)}`
                      : `${r.access.plan?.name} · no end date`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Runs a change and shows its error; the button waits meanwhile. */
function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function Detail(props: { row: Row; plans: Plan[]; send: Send; onClose: () => void }) {
  const { row: r, plans } = props;
  const { busy, error, run } = useRun();
  const [planId, setPlanId] = useState(r.planId ?? plans[0].id);
  const [months, setMonths] = useState(1);
  const [method, setMethod] = useState<SubPaymentMethod>('BANK');
  const [reference, setReference] = useState('');
  const price = (plans.find((p) => p.id === planId)?.pricePaisa ?? 0) * months;
  const [typed, setTyped] = useState<string | null>(null);
  const amount = typed === null ? price / 100 : Number(typed);
  const [days, setDays] = useState(7);
  const paid = r.access.state === 'ACTIVE' || r.access.state === 'PAST_DUE';
  const path = `/restaurants/${r.id}`;

  return (
    <Modal title={r.name} subtitle={`Code ${r.slug}`} onClose={props.onClose}>
      <div className="flex flex-wrap items-center gap-3">
        <StateBadge state={r.access.state} />
        <span className="text-sm text-muted">
          {r.access.plan?.name}
          {r.access.endsAt ? ` · until ${dateText(r.access.endsAt)}` : ' · no end date'}
        </span>
      </div>
      <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {[
          ['Owner', r.owner?.name],
          ['Email', r.owner?.email],
          ['Phone', r.owner?.phone ?? r.phone],
          ['Last sign-in', ago(r.owner?.lastLoginAt ?? null)],
          ['Setup', r.onboardedAt ? 'finished' : 'not finished'],
          ['Last order', ago(r.lastOrderAt)],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-muted">{k}</dt>
            <dd className="truncate font-semibold">{v || '-'}</dd>
          </div>
        ))}
      </dl>

      <h3 className="mt-6 font-extrabold">Money received</h3>
      <p className="text-sm text-muted">Switches the plan on at once. Time left is added to it.</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <Field label="Plan">
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} className={inputCls}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Months">
          <select
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
            className={inputCls}
          >
            {PLAN_MONTHS.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </Field>
        <Field label="Amount" hint="Rs">
          <input
            type="number"
            min={0}
            value={typed ?? String(price / 100)}
            onChange={(e) => setTyped(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Paid with">
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as SubPaymentMethod)}
            className={inputCls}
          >
            {SUB_PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {SUB_PAYMENT_LABEL[m]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Transaction number" hint="optional">
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            maxLength={60}
            className={inputCls}
          />
        </Field>
        <button
          disabled={busy || !Number.isFinite(amount) || amount < 0}
          onClick={async () => {
            const ok = await run(() =>
              props.send('POST', `${path}/payments`, {
                planId,
                months,
                method,
                amountPaisa: Math.round(amount * 100),
                reference: reference || null,
              }),
            );
            if (ok) props.onClose();
          }}
          className={`${btn.primary} self-end`}
        >
          Activate {months} month{months === 1 ? '' : 's'}
        </button>
      </div>

      <div className="mt-6 flex flex-wrap items-end gap-3 border-t border-line pt-5">
        {!paid && r.access.state !== 'SUSPENDED' && (
          <>
            <Field label="More trial days">
              <input
                type="number"
                min={1}
                max={90}
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className={`${inputCls} max-w-28`}
              />
            </Field>
            <button
              disabled={busy || !(days >= 1 && days <= 90)}
              onClick={() => run(() => props.send('POST', `${path}/trial`, { days }))}
              className={btn.secondary}
            >
              Extend trial
            </button>
          </>
        )}
        {r.access.state === 'SUSPENDED' ? (
          <button
            disabled={busy}
            onClick={() => run(() => props.send('POST', `${path}/resume`))}
            className={btn.secondary}
          >
            Switch back on
          </button>
        ) : (
          <button
            disabled={busy}
            onClick={() =>
              window.confirm(`Suspend ${r.name}? Its tills cannot start new orders.`) &&
              run(() => props.send('POST', `${path}/suspend`))
            }
            className="ml-auto rounded-full px-4 py-2.5 font-semibold text-red-600 hover:bg-red-50"
          >
            Suspend
          </button>
        )}
      </div>
      <Failed error={error} />
    </Modal>
  );
}

function Payments({ rows, send }: { rows: Overview['payments']; send: Send }) {
  const { busy, error, run } = useRun();
  const [refusing, setRefusing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  return (
    <Card
      title="Payments"
      note="Find the transaction in the bank or wallet first, then approve it. The plan switches on at once."
    >
      <Failed error={error} />
      {rows.length === 0 && <p className="text-muted">No payments yet.</p>}
      <ul className="divide-y divide-line">
        {rows.map((p) => (
          <li key={p.id} className="py-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="min-w-52 flex-1">
                <b className="block">{p.restaurant.name}</b>
                <span className="text-sm text-muted">
                  {p.plan.name}, {p.months} month{p.months === 1 ? '' : 's'} ·{' '}
                  {SUB_PAYMENT_LABEL[p.method]} {p.reference} · {dateText(p.createdAt)}
                </span>
                {p.note && <span className="block text-sm text-red-700">{p.note}</span>}
              </span>
              <b className="num text-lg">{rupees(p.amountPaisa)}</b>
              {p.status === 'PENDING' ? (
                <span className="flex gap-2">
                  <button
                    disabled={busy}
                    onClick={() => run(() => send('POST', `/payments/${p.id}/approve`))}
                    className={btn.primary}
                  >
                    Approve
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => setRefusing(refusing === p.id ? null : p.id)}
                    className={btn.secondary}
                  >
                    Not found
                  </button>
                </span>
              ) : (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${PAY_STATUS[p.status].cls}`}
                >
                  {PAY_STATUS[p.status].label}
                </span>
              )}
            </div>
            {refusing === p.id && (
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  autoFocus
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Why, the owner reads this"
                  aria-label="Why the payment was turned down"
                  className={`${inputCls} max-w-md`}
                />
                <button
                  disabled={busy || note.trim().length < 3}
                  onClick={async () => {
                    if (await run(() => send('POST', `/payments/${p.id}/reject`, { note }))) {
                      setRefusing(null);
                      setNote('');
                    }
                  }}
                  className={btn.secondary}
                >
                  Send
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Settings({ data, send }: { data: Overview; send: Send }) {
  const { busy, error, run } = useRun();
  const [info, setInfo] = useState(data.settings.paymentInfo);
  const [phone, setPhone] = useState(data.settings.supportPhone);
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(data.plans.map((p) => [p.id, String(p.pricePaisa / 100)])),
  );
  const [saved, setSaved] = useState(false);
  const changed = data.plans.filter((p) => Number(prices[p.id]) * 100 !== p.pricePaisa);
  const bad = data.plans.some((p) => prices[p.id] === '' || !(Number(prices[p.id]) >= 0));
  return (
    <Card title="Prices and settings" note="Every restaurant sees these on its plan page.">
      <div className="grid gap-4 sm:grid-cols-2">
        {data.plans.map((p) => (
          <Field key={p.id} label={`${p.name}, per month`} hint="Rs">
            <input
              type="number"
              min={0}
              value={prices[p.id]}
              onChange={(e) => setPrices({ ...prices, [p.id]: e.target.value })}
              className={inputCls}
            />
          </Field>
        ))}
        <div className="sm:col-span-2">
          <Field label="How to pay" hint="Bank account, JazzCash number">
            <textarea
              rows={4}
              maxLength={1000}
              value={info}
              onChange={(e) => setInfo(e.target.value)}
              className={inputCls}
            />
          </Field>
        </div>
        <Field label="Support number">
          <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
        </Field>
      </div>
      <Failed error={error} />
      <div className="mt-5 flex items-center gap-4">
        <button
          disabled={busy || bad}
          onClick={async () => {
            setSaved(false);
            const ok = await run(async () => {
              for (const p of changed)
                await send('PATCH', `/plans/${p.id}`, {
                  pricePaisa: Math.round(Number(prices[p.id]) * 100),
                });
              await send('PUT', '/settings', { paymentInfo: info, supportPhone: phone });
            });
            setSaved(ok);
          }}
          className={btn.primary}
        >
          Save
        </button>
        {saved && <span className="text-sm text-emerald-700">Saved</span>}
      </div>
    </Card>
  );
}
