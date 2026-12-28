import {
  FEATURES,
  FIRST_MONTH_LABEL,
  IN_EVERY_PLAN,
  PLAN_MONTHS,
  SUB_PAYMENT_LABEL,
  formatPaisa,
  type Access,
  type Feature,
  type SubPaymentMethod,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Icon } from '../components/icons';
import { Card, Failed, PageHead } from '../components/page';
import { StateBadge, daysText } from '../components/plan';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { api, post } from '../lib/api';
import { useSession } from '../lib/session';
import { tr, dateLocale } from '../lib/i18n';

export interface Plan {
  id: string;
  code: string;
  name: string;
  pricePaisa: number;
  features: Feature[];
}
export interface SubPayment {
  id: string;
  months: number;
  amountPaisa: number;
  method: SubPaymentMethod;
  reference: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  note: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
  plan: { id: string; code: string; name: string };
}
interface Subscription {
  access: Access;
  plans: Plan[];
  payments: SubPayment[];
  paymentInfo: string;
  supportPhone: string;
  /** DineLume takes bank transfers (paymentInfo says how). */
  bankTransfer: boolean;
  /** Card payments through Stripe: switched on by DineLume, and added by this restaurant. */
  card: { enabled: boolean; added: boolean; customer: boolean };
}

/** Sends the owner to a Stripe page (add a card, or manage it) and comes back here after. */
async function goToStripe(path: '/billing/checkout' | '/billing/portal', body?: object) {
  const { url } = await post<{ url: string }>(path, body ?? {});
  window.location.assign(url);
}

/** DineLume bills in pounds, whatever the restaurant's own currency. */
export const rupees = (paisa: number) => formatPaisa(paisa, '£');
export const dateText = (d: string) =>
  new Date(d).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' });
export const PAY_STATUS = {
  PENDING: { label: tr('Being checked'), cls: 'bg-amber-100 text-amber-800' },
  APPROVED: { label: tr('Received'), cls: 'bg-emerald-100 text-emerald-800' },
  REJECTED: { label: tr('Not found'), cls: 'bg-red-100 text-red-700' },
} as const;

/** The restaurant's plan: what it opens, what it costs, how to pay (Day 36). */
export function PlanPage() {
  const owner = useSession((s) => s.session?.user.role === 'OWNER');
  const qc = useQueryClient();
  const [paying, setPaying] = useState<Plan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [params] = useSearchParams();
  const back = params.get('card');
  // Back from Stripe with a card: ask again every few seconds until its payment arrives.
  const [watching, setWatching] = useState(back === 'added');
  const q = useQuery({
    queryKey: ['subscription'],
    queryFn: () => api<Subscription>('/subscription'),
    refetchInterval: watching ? 3_000 : 60_000,
  });
  const d = q.data;
  const waiting = d?.payments.find((p) => p.status === 'PENDING');
  useEffect(() => {
    if (!watching) return;
    if (d?.card.added && d.access.canOrder) {
      setWatching(false);
      void qc.invalidateQueries({ queryKey: ['me'] });
    }
    const stop = setTimeout(() => setWatching(false), 60_000);
    return () => clearTimeout(stop);
  }, [watching, d, qc]);
  const card = d?.card.enabled ?? false;

  async function run(key: string, job: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }
  const switchPlan = (p: Plan) =>
    run(p.id, async () => {
      await post('/billing/plan', { planId: p.id });
      await qc.invalidateQueries({ queryKey: ['subscription'] });
      await qc.invalidateQueries({ queryKey: ['me'] });
    });
  const cardAction = (p: Plan) => {
    if (!d) return null;
    const mine = d.access.plan?.code === p.code;
    const label = d.card.added
      ? mine
        ? tr('Your plan')
        : tr('Switch to {0}', [p.name])
      : d.access.state === 'AWAITING_CARD'
        ? tr('Start {0} for {1}', [p.name, FIRST_MONTH_LABEL])
        : tr('Choose {0}', [p.name]);
    return (
      <button
        onClick={() =>
          d.card.added
            ? switchPlan(p)
            : run(p.id, () => goToStripe('/billing/checkout', { planId: p.id }))
        }
        disabled={!!busy || (d.card.added && mine)}
        className={`${(d.access.plan ? mine : p.code === 'PRO') ? btn.primary : btn.secondary} mt-6 w-full`}
      >
        {busy === p.id ? tr('Opening…') : label}
      </button>
    );
  };

  return (
    <div>
      <PageHead kicker={tr('Plan')} title={tr('Your DineLume plan')} />
      <Failed error={!d && q.error} />
      {!d && !q.error && <div className="mt-6 h-96 animate-pulse rounded-[28px] bg-white" />}
      {d && (
        <div className="mt-6 space-y-5">
          <Now access={d.access} supportPhone={d.supportPhone} card={card} />
          {owner && !card && !d.paymentInfo && !d.access.canOrder && (
            <p className="rounded-2xl bg-amber-50 px-5 py-4 text-sm font-medium text-amber-900">
              {tr('Payments are being set up. Please contact DineLume to start your plan.')}
              {d.supportPhone && ` ${d.supportPhone}`}
            </p>
          )}
          {back === 'added' && (
            <p className="rounded-2xl bg-emerald-50 px-5 py-4 text-sm font-medium text-emerald-900">
              {d.access.canOrder && d.card.added
                ? tr('Your card is added and your plan is on. Thank you!')
                : tr('Thank you. Stripe is confirming your payment; this page updates by itself.')}
            </p>
          )}
          {back === 'cancelled' && !d.card.added && (
            <p className="rounded-2xl bg-amber-50 px-5 py-4 text-sm font-medium text-amber-900">
              {tr('No card was added. Choose a plan below when you are ready.')}
            </p>
          )}
          {card && owner && (
            <section className="flex flex-wrap items-center gap-4 rounded-[28px] border border-line bg-white p-5 shadow-card">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand-100 text-brand-600">
                <Icon name="card" size={22} />
              </span>
              <div className="min-w-0 flex-1">
                <b className="block">
                  {d.card.added ? tr('Paid by card, every month') : tr('Pay by card with Stripe')}
                </b>
                <span className="text-sm text-muted">
                  {d.card.added
                    ? tr(
                        'Your card is charged automatically each month. Change the card, see invoices or cancel on Stripe.',
                      )
                    : d.access.state === 'AWAITING_CARD'
                      ? tr(
                          'Your first month is {0}. After that your card is charged the plan price every month.',
                          [FIRST_MONTH_LABEL],
                        )
                      : tr(
                          'Add a card and your plan renews by itself every month. You are only charged when your current time runs out.',
                        )}
                </span>
              </div>
              {d.card.customer && (
                <button
                  onClick={() => run('portal', () => goToStripe('/billing/portal'))}
                  disabled={!!busy}
                  className={btn.secondary}
                >
                  {busy === 'portal' ? tr('Opening…') : tr('Manage card and invoices')}
                </button>
              )}
            </section>
          )}
          <Failed error={error} />
          {waiting && (
            <p className="rounded-2xl bg-amber-50 px-5 py-4 text-sm font-medium text-amber-900">
              {tr('We are checking your payment of')} {rupees(waiting.amountPaisa)} (
              {tr(SUB_PAYMENT_LABEL[waiting.method])} {waiting.reference}
              {tr('). Your plan switches on by itself when it is done.')}
            </p>
          )}
          <div className="grid gap-5 lg:grid-cols-3">
            {d.plans.map((p) => (
              <PlanCard
                key={p.id}
                plan={p}
                now={
                  d.access.plan?.code === p.code &&
                  (d.access.state === 'ACTIVE' || d.access.state === 'PAST_DUE')
                }
                action={
                  owner && card ? (
                    cardAction(p)
                  ) : owner && d.paymentInfo ? (
                    <button
                      onClick={() => setPaying(p)}
                      disabled={!!waiting}
                      className={`${p.features.length ? btn.primary : btn.secondary} mt-6 w-full`}
                    >
                      {d.access.state === 'ACTIVE' && d.access.plan?.code === p.code
                        ? tr('Pay for more time')
                        : tr('Choose {0}', [p.name])}
                    </button>
                  ) : null
                }
              />
            ))}
          </div>
          {!owner && (
            <p className="text-sm text-muted">{tr('Only the owner can change the plan.')}</p>
          )}
          {owner && card && d.paymentInfo && !d.card.added && (
            <p className="text-sm text-muted">
              {tr('Rather pay by bank transfer?')}{' '}
              <button
                onClick={() =>
                  setPaying(d.plans.find((p) => p.code === d.access.plan?.code) ?? d.plans[0])
                }
                disabled={!!waiting}
                className="font-bold text-brand-700 underline underline-offset-4"
              >
                {tr('Tell us about a transfer')}
              </button>
            </p>
          )}
          {d.payments.length > 0 && (
            <Card title={tr('Payments')}>
              <ul className="divide-y divide-line">
                {d.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="min-w-0 flex-1">
                      <b className="block">
                        {p.plan.name}, {p.months} {tr('month')}
                        {p.months === 1 ? '' : 's'}
                      </b>
                      <span className="text-sm text-muted">
                        {dateText(p.createdAt)} · {tr(SUB_PAYMENT_LABEL[p.method])}
                        {p.reference && ` ${p.reference}`}
                        {p.periodStart &&
                          p.periodEnd &&
                          tr(' · {0} to {1}', [dateText(p.periodStart), dateText(p.periodEnd)])}
                      </span>
                      {p.note && <span className="block text-sm text-red-700">{p.note}</span>}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${PAY_STATUS[p.status].cls}`}
                    >
                      {tr(PAY_STATUS[p.status].label)}
                    </span>
                    <b className="num w-28 text-end">{rupees(p.amountPaisa)}</b>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {paying && d && (
        <PaySheet
          plan={paying}
          info={d.paymentInfo}
          supportPhone={d.supportPhone}
          onClose={() => setPaying(null)}
        />
      )}
    </div>
  );
}

function Now({
  access: a,
  supportPhone,
  card,
}: {
  access: Access;
  supportPhone: string;
  card: boolean;
}) {
  const text =
    a.state === 'AWAITING_CARD' && !card
      ? tr(
          'Pay for your {0} plan to start. Your menu, tables and team can be set up now; the till takes orders once your payment is received.',
          [a.plan?.name ?? ''],
        )
      : a.state === 'AWAITING_CARD'
        ? tr(
            'Add a card to start your {0} plan. Your menu, tables and team can be set up now; the till takes orders once the card is added.',
            [a.plan?.name ?? ''],
          )
        : a.state === 'TRIAL'
          ? `Everything is included for ${daysText(a.daysLeft ?? 0)} more, until ${dateText(a.endsAt!)}. Pick a plan whenever you like: the days you have left are added to it.`
          : a.state === 'ACTIVE'
            ? a.endsAt
              ? `Paid until ${dateText(a.endsAt)}.`
              : 'No end date.'
            : a.state === 'PAST_DUE'
              ? `This plan ran out on ${dateText(a.endsAt!)}. New orders stop three days after that.`
              : a.state === 'SUSPENDED'
                ? 'New orders are paused. Please contact us to switch the account back on.'
                : 'New orders are paused. Your menu, bills, guests and reports are safe, and open orders can still be billed.';
  return (
    <section className="rounded-[28px] bg-espresso p-6 text-white shadow-card">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-2xl font-extrabold tracking-tight">
          {a.state === 'AWAITING_CARD'
            ? card
              ? tr('{0}, waiting for your card', [a.plan?.name ?? ''])
              : tr('{0}, waiting for payment', [a.plan?.name ?? ''])
            : a.state === 'TRIAL'
              ? tr('Free trial')
              : a.state === 'EXPIRED'
                ? tr('No active plan')
                : (a.plan?.name ?? tr('No plan'))}
        </h2>
        <StateBadge state={a.state} />
      </div>
      <p className="mt-2 max-w-2xl text-stone-300">{tr(text)}</p>
      {supportPhone && (
        <p className="mt-3 text-sm text-stone-400">
          {tr('Questions? Call or WhatsApp')} <b className="text-white">{supportPhone}</b>
        </p>
      )}
    </section>
  );
}

function PlanCard(props: { plan: Plan; now: boolean; action: React.ReactNode }) {
  const { plan: p } = props;
  const line = (on: boolean, label: string, hint?: string) => (
    <li key={label} className={`flex gap-3 ${on ? '' : 'text-stone-400'}`}>
      <Icon
        name={on ? 'check' : 'minus'}
        size={18}
        className={`mt-0.5 shrink-0 ${on ? 'text-emerald-600' : ''}`}
      />
      <span>
        {tr(label)}
        {!on && <span className="sr-only"> {tr('(not included)')}</span>}
        {on && hint && <span className="block text-xs text-muted">{tr(hint)}</span>}
      </span>
    </li>
  );
  return (
    <section
      className={`flex flex-col rounded-[28px] border bg-white p-6 shadow-card ${props.now ? 'border-brand-600 ring-4 ring-brand-100' : 'border-line'}`}
    >
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-extrabold tracking-tight">{p.name}</h2>
        {props.now ? (
          <span className="rounded-full bg-brand-100 px-2.5 py-0.5 text-xs font-bold text-brand-700">
            {tr('Your plan')}
          </span>
        ) : (
          p.code === 'PRO' && (
            <span className="rounded-full bg-espresso px-2.5 py-0.5 text-xs font-bold text-white">
              {tr('Most popular')}
            </span>
          )
        )}
      </div>
      <p className="mt-2">
        <span className="num text-3xl font-extrabold tracking-tight">{rupees(p.pricePaisa)}</span>
        <span className="text-muted"> {tr('a month')}</span>
      </p>
      <ul className="mt-5 flex-1 space-y-2.5 text-sm">
        {FEATURES.map((f) => line(p.features.includes(f.key), f.label, f.hint))}
        {IN_EVERY_PLAN.map((t) => line(true, t))}
      </ul>
      {props.action}
    </section>
  );
}

function PaySheet(props: { plan: Plan; info: string; supportPhone: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [months, setMonths] = useState<number>(1);
  const [method, setMethod] = useState<'BANK' | 'CARD' | 'PAYPAL'>('BANK');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { plan } = props;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await post('/subscription/payments', { planId: plan.id, months, method, reference });
      await qc.invalidateQueries({ queryKey: ['subscription'] });
      props.onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={tr('Pay for {0}', [plan.name])}
      subtitle={tr('Send the money first, then tell us the transaction number.')}
      onClose={props.onClose}
      footer={
        <button
          onClick={send}
          disabled={busy || reference.trim().length < 4 || !props.info}
          className={`${btn.primary} w-full`}
        >
          {busy ? tr('Sending…') : tr('I have paid')}
        </button>
      }
    >
      <p className="text-sm font-semibold text-stone-700">{tr('How long')}</p>
      <div className="mt-1.5 grid grid-cols-4 gap-2">
        {PLAN_MONTHS.map((m) => (
          <button
            key={m}
            onClick={() => setMonths(m)}
            aria-pressed={months === m}
            className={`min-h-11 rounded-xl border text-sm font-bold ${months === m ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-line'}`}
          >
            {m} {tr('month')}
            {m === 1 ? '' : 's'}
          </button>
        ))}
      </div>
      <div className="mt-5 rounded-2xl bg-cream p-5">
        <p className="flex items-baseline justify-between">
          <span className="font-semibold">{tr('To pay')}</span>
          <span className="num text-2xl font-extrabold">{rupees(plan.pricePaisa * months)}</span>
        </p>
        {props.info ? (
          <p className="mt-3 border-t border-line pt-3 text-sm whitespace-pre-line">{props.info}</p>
        ) : (
          <p className="mt-3 border-t border-line pt-3 text-sm">
            {tr('Please contact DineLume')}
            {props.supportPhone && tr(' on {0}', [props.supportPhone])}{' '}
            {tr('for the account to pay into.')}
          </p>
        )}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field label={tr('Paid with')}>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as typeof method)}
            className={inputCls}
          >
            {(['BANK', 'CARD', 'PAYPAL'] as const).map((m) => (
              <option key={m} value={m}>
                {tr(SUB_PAYMENT_LABEL[m])}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr('Transaction number')}>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            maxLength={60}
            className={inputCls}
          />
        </Field>
      </div>
      <Failed error={error} />
    </Modal>
  );
}
