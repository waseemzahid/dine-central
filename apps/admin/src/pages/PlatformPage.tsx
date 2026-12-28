import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABEL,
  PLAN_MONTHS,
  SETUP_LINK_DAYS,
  TRIAL_DAYS,
  SUB_PAYMENT_LABEL,
  SUB_PAYMENT_METHODS,
  SUBSCRIPTION_STATES,
  SUBSCRIPTION_STATE_LABEL,
  type Access,
  type BusinessType,
  type SubPaymentMethod,
  type SubscriptionState,
  waNumber,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, Failed, Tabs, Tile } from '../components/page';
import { StateBadge, daysText } from '../components/plan';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { PAY_STATUS, dateText, rupees, type Plan, type SubPayment } from './PlanPage';
import { Logo } from '../components/Logo';

/**
 * DineLume's own panel at /admin (Day 36): every restaurant, payments to check, plan
 * prices. It has its own sign-in; a restaurant's owner cannot open it. The token lives in this
 * tab only and is gone when the tab closes.
 */
const KEY = 'dine-platform';

interface Row {
  id: string;
  name: string;
  slug: string;
  businessType: BusinessType;
  city: string | null;
  phone: string | null;
  createdAt: string;
  onboardedAt: string | null;
  owner: {
    name: string;
    email: string | null;
    phone: string | null;
    lastLoginAt: string | null;
    hasPassword: boolean;
    setupTokenExpiresAt: string | null;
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
    awaitingPayment: number;
    paying: number;
    ended: number;
    monthlyPaisa: number;
  };
  payments: (SubPayment & {
    decidedBy: string | null;
    restaurant: { id: string; name: string; slug: string };
  })[];
  plans: Plan[];
  settings: { paymentInfo: string; supportPhone: string; bankTransfer: boolean };
  paymentMethods: { stripe: StripeStatus };
}
interface StripeStatus {
  on: boolean;
  from: 'panel' | 'env' | null;
  mode: 'test' | 'live' | null;
  last4: string | null;
  webhook: boolean;
  webhookUrl: string;
}
type Send = (method: string, path: string, body?: object) => Promise<void>;
/** What the server answers when it makes a one-time link for an owner. */
interface Link {
  owner: { name: string; email: string | null };
  restaurant?: { id: string; name: string; slug: string };
  token: string;
  expiresAt: string;
}
type MakeLink = (path: string, body?: object) => Promise<Link>;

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
        <Logo kind="full" className="h-auto w-full max-w-64" />
        <h1 className="mt-4 text-lg font-extrabold">Super admin</h1>
        <p className="text-sm text-muted">Restaurants, cafés, plans and payments</p>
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
  ['methods', 'Payment methods'],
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
  const makeLink: MakeLink = async (path, body) => {
    const link = await call<Link>(token, 'POST', path, body);
    await qc.invalidateQueries({ queryKey: ['platform'] });
    return link;
  };
  const [adding, setAdding] = useState(false);
  const d = q.data;
  const pending = d?.payments.filter((p) => p.status === 'PENDING').length ?? 0;
  const row = d?.restaurants.find((r) => r.id === open);

  return (
    <div className="min-h-dvh">
      <header className="flex items-center justify-between bg-espresso px-4 py-4 text-white sm:px-8">
        <p className="flex items-center gap-3">
          <Logo tone="dark" className="h-9" />
          <span className="hidden text-sm font-semibold text-stone-400 sm:inline">Super admin</span>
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
              <Tile
                label="Waiting for payment"
                value={String(d.totals.awaitingPayment)}
                sub={`${d.totals.trial} on a free trial`}
              />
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
            {tab === 'restaurants' && (
              <Restaurants rows={d.restaurants} onOpen={setOpen} onAdd={() => setAdding(true)} />
            )}
            {tab === 'payments' && <Payments rows={d.payments} send={send} />}
            {tab === 'methods' && <PaymentMethods data={d} send={send} />}
            {tab === 'settings' && <Settings data={d} send={send} />}
          </>
        )}
      </main>
      {row && d && (
        <Detail
          row={row}
          plans={d.plans}
          send={send}
          makeLink={makeLink}
          onClose={() => setOpen(null)}
        />
      )}
      {adding && <AddRestaurant makeLink={makeLink} onClose={() => setAdding(false)} />}
    </div>
  );
}

const ago = (d: string | null) => {
  if (!d) return 'never';
  const days = Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

function Restaurants(props: { rows: Row[]; onOpen: (id: string) => void; onAdd: () => void }) {
  const { rows, onOpen } = props;
  const [q, setQ] = useState('');
  const [state, setState] = useState<SubscriptionState | ''>('');
  const [kind, setKind] = useState<BusinessType | ''>('');
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (!state || r.access.state === state) &&
      (!kind || r.businessType === kind) &&
      [r.name, r.slug, r.city, r.owner?.name, r.owner?.email, r.phone].some((t) =>
        t?.toLowerCase().includes(needle),
      ),
  );
  return (
    <Card
      title="Restaurants and cafés"
      count={shown.length}
      action={
        <button onClick={props.onAdd} className={btn.primary}>
          + Add restaurant or café
        </button>
      }
    >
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
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as BusinessType | '')}
          aria-label="Type"
          className={`${inputCls} max-w-44`}
        >
          <option value="">Restaurants and cafés</option>
          {BUSINESS_TYPES.map((t) => (
            <option key={t} value={t}>
              {BUSINESS_TYPE_LABEL[t]}s only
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
              className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-xl py-3 text-start hover:bg-cream sm:grid-cols-[1.6fr_1.4fr_1fr_auto] sm:px-2"
            >
              <span className="min-w-0">
                <b className="block truncate">{r.name}</b>
                <span className="block truncate text-sm text-muted">
                  {[BUSINESS_TYPE_LABEL[r.businessType], r.city, `joined ${dateText(r.createdAt)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="hidden min-w-0 text-sm sm:block">
                <span className="block truncate font-semibold">{r.owner?.name}</span>
                <span className="block truncate text-muted">
                  {r.owner && !r.owner.hasPassword ? 'Has not signed in yet' : r.owner?.email}
                </span>
              </span>
              <span className="hidden text-sm sm:block">
                <b className="num">{r.ordersThisWeek}</b> orders this week
                <span className="block text-muted">last {ago(r.lastOrderAt)}</span>
              </span>
              <span className="text-end">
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

function Detail(props: {
  row: Row;
  plans: Plan[];
  send: Send;
  makeLink: MakeLink;
  onClose: () => void;
}) {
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
  const [link, setLink] = useState<Link | null>(null);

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
          ['Type', BUSINESS_TYPE_LABEL[r.businessType]],
          ['Owner', r.owner?.name],
          ['Email', r.owner?.email],
          ['Phone', r.owner?.phone ?? r.phone],
          [
            'Password',
            !r.owner
              ? null
              : r.owner.hasPassword
                ? 'chosen'
                : r.owner.setupTokenExpiresAt && new Date(r.owner.setupTokenExpiresAt) > new Date()
                  ? `waiting, link until ${dateText(r.owner.setupTokenExpiresAt)}`
                  : 'waiting, link expired',
          ],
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

      {r.owner && (
        <div className="mt-5 rounded-2xl bg-cream p-4">
          {link ? (
            <LinkBox link={link} phone={r.owner.phone ?? r.phone} restaurant={r.name} />
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-52 flex-1 text-sm text-muted">
                {r.owner.hasPassword
                  ? 'Forgot the password? A new link lets the owner choose another. The current one works until the link is used.'
                  : 'The owner has not chosen a password yet. Make a new link if the first one was lost or has expired.'}
              </p>
              <button
                disabled={busy}
                onClick={() => run(async () => setLink(await props.makeLink(`${path}/owner-link`)))}
                className={btn.secondary}
              >
                New sign-in link
              </button>
            </div>
          )}
        </div>
      )}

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
        <Field label="Amount" hint="£">
          <input
            type="number"
            min={0}
            step="0.01"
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
            className="ms-auto rounded-full px-4 py-2.5 font-semibold text-red-600 hover:bg-red-50"
          >
            Suspend
          </button>
        )}
      </div>
      <Failed error={error} />
    </Modal>
  );
}

/** The one-time link to send to an owner, with the text ready for WhatsApp. */
function LinkBox(props: { link: Link; phone?: string | null; restaurant: string }) {
  const { link } = props;
  const url = `${window.location.origin}/welcome/${link.token}`;
  const [copied, setCopied] = useState(false);
  const message = [
    `Assalam o Alaikum ${link.owner.name},`,
    `your DineLume account for ${props.restaurant} is ready.`,
    `Open this link to choose your password: ${url}`,
    `The link works once, until ${dateText(link.expiresAt)}.`,
    link.owner.email ? `You will sign in with ${link.owner.email}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div>
      <p className="text-sm font-bold">Send this link to {link.owner.name}</p>
      <p className="mt-1 text-sm text-muted">
        It works once, for {SETUP_LINK_DAYS} days. Anyone with it can sign in as the owner, so send
        it only to them. It is not shown again.
      </p>
      <input
        readOnly
        value={url}
        onFocus={(e) => e.target.select()}
        aria-label="Sign-in link"
        className={`${inputCls} mt-3 font-mono text-sm`}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={async () => {
            await navigator.clipboard.writeText(message);
            setCopied(true);
          }}
          className={btn.primary}
        >
          {copied ? 'Copied' : 'Copy message'}
        </button>
        <a
          href={`https://wa.me/${waNumber(props.phone)}?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noreferrer"
          className={btn.secondary}
        >
          Send on WhatsApp
        </a>
      </div>
    </div>
  );
}

function AddRestaurant(props: { makeLink: MakeLink; onClose: () => void }) {
  const { busy, error, run } = useRun();
  const [f, setF] = useState({
    businessType: 'RESTAURANT' as BusinessType,
    restaurantName: '',
    city: '',
    phone: '',
    ownerName: '',
    ownerEmail: '',
    trialDays: TRIAL_DAYS,
  });
  const [done, setDone] = useState<Link | null>(null);
  const kind = BUSINESS_TYPE_LABEL[f.businessType].toLowerCase();
  const text = (key: 'restaurantName' | 'city' | 'phone' | 'ownerName' | 'ownerEmail') => ({
    value: f[key],
    onChange: (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value }),
    className: inputCls,
  });

  if (done)
    return (
      <Modal
        title={`${done.restaurant?.name} is ready`}
        subtitle={`Code ${done.restaurant?.slug}`}
        onClose={props.onClose}
      >
        <p className="text-sm text-muted">
          It is on a free trial of {f.trialDays} days with everything included. When the owner signs
          in, the setup wizard walks them through the menu, tables and staff.
        </p>
        <div className="mt-4 rounded-2xl bg-cream p-4">
          <LinkBox link={done} phone={f.phone} restaurant={done.restaurant?.name ?? ''} />
        </div>
        <button onClick={props.onClose} className={`${btn.secondary} mt-5`}>
          Done
        </button>
      </Modal>
    );

  return (
    <Modal
      title="Add a restaurant or café"
      subtitle="The owner chooses the password"
      onClose={props.onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await run(async () =>
            setDone(
              await props.makeLink('/restaurants', {
                ...f,
                city: f.city.trim() || undefined,
                phone: f.phone.trim() || undefined,
              }),
            ),
          );
        }}
      >
        <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
          {BUSINESS_TYPES.map((t) => (
            <button
              type="button"
              key={t}
              role="radio"
              aria-checked={f.businessType === t}
              onClick={() => setF({ ...f, businessType: t })}
              className={`rounded-2xl border-2 px-4 py-3 font-bold transition ${
                f.businessType === t
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-line text-muted hover:border-stone-300'
              }`}
            >
              {BUSINESS_TYPE_LABEL[t]}
            </button>
          ))}
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label={`Name of the ${kind}`}>
              <input required minLength={2} maxLength={80} autoFocus {...text('restaurantName')} />
            </Field>
          </div>
          <Field label="City" hint="optional">
            <input maxLength={60} {...text('city')} />
          </Field>
          <Field label="Phone" hint="optional, for WhatsApp">
            <input type="tel" maxLength={30} placeholder="07700 900123" {...text('phone')} />
          </Field>
          <Field label="Owner's name">
            <input required minLength={2} maxLength={120} {...text('ownerName')} />
          </Field>
          <Field label="Owner's email" hint="they sign in with it">
            <input required type="email" {...text('ownerEmail')} />
          </Field>
          <Field label="Free trial" hint="days">
            <input
              type="number"
              required
              min={1}
              max={90}
              value={f.trialDays}
              onChange={(e) => setF({ ...f, trialDays: Number(e.target.value) })}
              className={inputCls}
            />
          </Field>
        </div>
        <p className="mt-4 text-sm text-muted">
          Already paid? Open the account, then record the money on its page.
        </p>
        <Failed error={error} />
        <button disabled={busy} className={`${btn.primary} mt-5 w-full`}>
          {busy ? 'Opening…' : `Open the ${kind}'s account`}
        </button>
      </form>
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
  const [phone, setPhone] = useState(data.settings.supportPhone);
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(data.plans.map((p) => [p.id, String(p.pricePaisa / 100)])),
  );
  const [saved, setSaved] = useState(false);
  const changed = data.plans.filter((p) => Math.round(Number(prices[p.id]) * 100) !== p.pricePaisa);
  const bad = data.plans.some((p) => prices[p.id] === '' || !(Number(prices[p.id]) >= 0));
  return (
    <Card title="Prices and settings" note="Every restaurant sees these on its plan page.">
      <div className="grid gap-4 sm:grid-cols-2">
        {data.plans.map((p) => (
          <Field key={p.id} label={`${p.name}, per month`} hint="£">
            <input
              type="number"
              min={0}
              step="0.01"
              value={prices[p.id]}
              onChange={(e) => setPrices({ ...prices, [p.id]: e.target.value })}
              className={inputCls}
            />
          </Field>
        ))}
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
              await send('PUT', '/settings', {
                paymentInfo: data.settings.paymentInfo,
                supportPhone: phone,
              });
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

/**
 * How restaurants pay DineLume: by card through Stripe (£1 for the first month, then the plan
 * every month), and by bank transfer that DineLume checks. Without either, nobody can pay.
 */
function PaymentMethods({ data, send }: { data: Overview; send: Send }) {
  const st = data.paymentMethods.stripe;
  const keys = useRun();
  const bank = useRun();
  const [secretKey, setSecretKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [info, setInfo] = useState(data.settings.paymentInfo);
  const [transfer, setTransfer] = useState(data.settings.bankTransfer);
  const [saved, setSaved] = useState<'keys' | 'bank' | null>(null);
  const [copied, setCopied] = useState(false);
  const none = !st.on && !data.settings.bankTransfer;
  return (
    <div className="space-y-5">
      {none && (
        <p className="rounded-2xl bg-red-50 px-5 py-4 text-sm font-medium text-red-800">
          No payment method is on. New restaurants can sign up but cannot pay, so they cannot take
          orders.
        </p>
      )}
      <Card
        title="Card payments (Stripe)"
        note="New owners pay £1 for their first month, then their plan is charged to the card every month."
      >
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${st.on ? 'bg-emerald-100 text-emerald-800' : 'bg-stone-200 text-stone-700'}`}
          >
            {st.on ? 'Connected' : 'Not connected'}
          </span>
          {st.on && (
            <span className="text-sm text-muted">
              {st.mode === 'live'
                ? 'Live mode: real cards are charged'
                : 'Test mode: no real money moves'}
              {' · key ending '}
              <b className="num">{st.last4}</b>
              {st.from === 'env' && ' · set on the server (Vercel)'}
            </span>
          )}
          {st.on && !st.webhook && (
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">
              Webhook secret missing: payments will not switch plans on
            </span>
          )}
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field
            label={st.on ? 'New secret key' : 'Secret key'}
            hint="Stripe › Developers › API keys. Starts sk_test_ or sk_live_"
          >
            <input
              type="password"
              autoComplete="off"
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value.trim())}
              placeholder={st.on ? `Saved, ending ${st.last4}` : 'sk_live_…'}
              className={inputCls}
            />
          </Field>
          <Field
            label={st.webhook ? 'New webhook signing secret' : 'Webhook signing secret'}
            hint="From the webhook below, once you add it in Stripe. Starts whsec_"
          >
            <input
              type="password"
              autoComplete="off"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value.trim())}
              placeholder={st.webhook ? 'Saved' : 'whsec_…'}
              className={inputCls}
            />
          </Field>
        </div>
        <div className="mt-4 rounded-2xl bg-cream p-4 text-sm">
          <p className="font-bold">Webhook in Stripe</p>
          <p className="mt-1 text-muted">
            Stripe › Developers › Webhooks › Add endpoint, with this address:
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-xl bg-white px-3 py-2">
              {st.webhookUrl}
            </code>
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(st.webhookUrl);
                setCopied(true);
              }}
              className={btn.secondary}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="mt-2 text-muted">
            Events: checkout.session.completed, invoice.paid, customer.subscription.updated and
            customer.subscription.deleted. Also turn on Stripe › Settings › Billing › Customer
            portal, so owners can change their card.
          </p>
        </div>
        <Failed error={keys.error} />
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            disabled={keys.busy || (!secretKey && !webhookSecret)}
            onClick={async () => {
              setSaved(null);
              const ok = await keys.run(() =>
                send('PUT', '/payment-methods/stripe', {
                  ...(secretKey && { secretKey }),
                  ...(webhookSecret && { webhookSecret }),
                }),
              );
              if (ok) {
                setSecretKey('');
                setWebhookSecret('');
                setSaved('keys');
              }
            }}
            className={btn.primary}
          >
            {keys.busy ? 'Checking with Stripe…' : 'Save keys'}
          </button>
          {st.from === 'panel' && (
            <button
              disabled={keys.busy}
              onClick={async () => {
                if (!confirm('Turn card payments off? New owners will not be able to pay by card.'))
                  return;
                setSaved(null);
                await keys.run(() => send('DELETE', '/payment-methods/stripe'));
              }}
              className={btn.secondary}
            >
              Remove keys
            </button>
          )}
          {saved === 'keys' && (
            <span className="text-sm text-emerald-700">Saved and checked with Stripe</span>
          )}
        </div>
      </Card>

      <Card
        title="Bank transfer"
        note="Owners send the money and tell you the reference; the plan starts when you approve it under Payments."
      >
        <label className="flex items-center gap-3 font-semibold">
          <input
            type="checkbox"
            checked={transfer}
            onChange={(e) => setTransfer(e.target.checked)}
            className="size-5 accent-brand-600"
          />
          Let owners pay by bank transfer
        </label>
        <div className="mt-4">
          <Field label="How to pay" hint="Account name, sort code and account number">
            <textarea
              rows={4}
              maxLength={1000}
              value={info}
              onChange={(e) => setInfo(e.target.value)}
              disabled={!transfer}
              className={inputCls}
            />
          </Field>
        </div>
        <Failed error={bank.error} />
        <div className="mt-5 flex items-center gap-4">
          <button
            disabled={bank.busy || (transfer && !info.trim())}
            onClick={async () => {
              setSaved(null);
              const ok = await bank.run(() =>
                send('PUT', '/settings', {
                  paymentInfo: info,
                  supportPhone: data.settings.supportPhone,
                  bankTransfer: transfer,
                }),
              );
              if (ok) setSaved('bank');
            }}
            className={btn.primary}
          >
            Save
          </button>
          {saved === 'bank' && <span className="text-sm text-emerald-700">Saved</span>}
        </div>
      </Card>
    </div>
  );
}
