import {
  FEATURES,
  IN_EVERY_PLAN,
  PLAN_MONTHS,
  SUB_PAYMENT_LABEL,
  formatPaisa,
  type Access,
  type Feature,
  type SubPaymentMethod,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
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
  const [paying, setPaying] = useState<Plan | null>(null);
  const q = useQuery({
    queryKey: ['subscription'],
    queryFn: () => api<Subscription>('/subscription'),
    refetchInterval: 60_000,
  });
  const d = q.data;
  const waiting = d?.payments.find((p) => p.status === 'PENDING');

  return (
    <div>
      <PageHead kicker={tr('Plan')} title={tr('Your DineLume plan')} />
      <Failed error={!d && q.error} />
      {!d && !q.error && <div className="mt-6 h-96 animate-pulse rounded-[28px] bg-white" />}
      {d && (
        <div className="mt-6 space-y-5">
          <Now access={d.access} supportPhone={d.supportPhone} />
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
                  owner ? (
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

function Now({ access: a, supportPhone }: { access: Access; supportPhone: string }) {
  const text =
    a.state === 'TRIAL'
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
          {a.state === 'TRIAL'
            ? tr('Free trial')
            : a.state === 'EXPIRED'
              ? tr('No active plan')
              : (a.plan?.name ?? tr('No plan'))}
        </h2>
        <StateBadge state={a.state} />
      </div>
      <p className="mt-2 max-w-2xl text-stone-300">{text}</p>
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
