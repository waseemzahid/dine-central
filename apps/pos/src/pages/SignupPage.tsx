import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABEL,
  FIRST_MONTH_LABEL,
  TRIAL_LABEL,
  formatPaisa,
  type BusinessType,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useState, type InputHTMLAttributes } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, post } from '../lib/api';
import { useSession, type Session } from '../lib/session';
import { BrandPanel } from './LoginPage';
import { Logo } from '../components/Logo';
import { tr } from '../lib/i18n';

interface PublicPlans {
  card: boolean;
  plans: { code: string; name: string; pricePaisa: number; features: string[] }[];
}
const PLAN_LINE: Record<string, string> = {
  BASIC: 'Till, kitchen, tables, bookings, delivery, staff and inventory',
  PRO: 'Everything in Basic, plus loyalty, WhatsApp, reports and social planner',
  PREMIUM: 'Everything in Popular, plus up to 3 locations and multi-language',
};

/**
 * A new restaurant opens its own account (Day 37), then goes straight to the setup wizard.
 * With card payments on, it picks a plan and adds a card on Stripe first: £1 for the first
 * month, then the plan's price every month.
 */
export function SignupPage() {
  const setSession = useSession((s) => s.setSession);
  const [params] = useSearchParams();
  const offer = useQuery({
    queryKey: ['public-plans'],
    queryFn: () => api<PublicPlans>('/public/plans'),
  });
  const card = offer.data?.card ?? false;
  const [planCode, setPlan] = useState((params.get('plan') ?? 'PRO').toUpperCase());
  const [businessType, setType] = useState<BusinessType>('RESTAURANT');
  const kind = BUSINESS_TYPE_LABEL[businessType].toLowerCase();
  const [f, setF] = useState({
    restaurantName: '',
    ownerName: '',
    phone: '',
    email: '',
    password: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const field = (
    key: keyof typeof f,
    label: string,
    more: InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <label className="block text-sm font-semibold text-stone-700">
      {label}
      <input
        required
        minLength={2}
        value={f[key]}
        onChange={(e) => setF({ ...f, [key]: e.target.value })}
        className="mt-1.5 w-full rounded-xl border border-line bg-white px-4 py-3 text-base font-normal text-ink outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
        {...more}
      />
    </label>
  );

  async function open() {
    setBusy(true);
    setError(null);
    try {
      const session = await post<Session & { checkout?: boolean }>('/auth/signup', {
        ...f,
        businessType,
        planCode,
      });
      setSession(session);
      if (session.checkout) {
        // The account is open: on to Stripe for the card. If that fails, Plan offers it again.
        try {
          const { url } = await post<{ url: string }>('/billing/checkout', { returnTo: 'setup' });
          window.location.assign(url);
        } catch {
          window.location.assign('/manage/plan');
        }
        return;
      }
      // The back office is a separate app on the same address: load it fully.
      window.location.assign('/manage/setup');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <BrandPanel />
      <div className="flex items-center justify-center p-6">
        <form
          className="w-full max-w-sm animate-rise"
          onSubmit={(e) => {
            e.preventDefault();
            void open();
          }}
        >
          <Logo className="h-11 lg:hidden" />
          <h1 className="mt-4 text-[28px] leading-tight font-extrabold tracking-tight lg:mt-0">
            {tr('Open your account')}
          </h1>
          <p className="mt-1 text-muted">
            {card ? (
              tr('{0} for your first month, then your plan each month.', [FIRST_MONTH_LABEL])
            ) : (
              <>
                {tr('Free for')} {TRIAL_LABEL}
                {tr(', everything included.')}
              </>
            )}
          </p>
          {card && offer.data && (
            <div role="radiogroup" aria-label={tr('Plan')} className="mt-6 space-y-2">
              {offer.data.plans.map((p) => (
                <button
                  type="button"
                  key={p.code}
                  role="radio"
                  aria-checked={planCode === p.code}
                  onClick={() => setPlan(p.code)}
                  className={`flex w-full items-start gap-3 rounded-2xl border-2 px-4 py-3 text-start transition ${
                    planCode === p.code
                      ? 'border-brand-500 bg-brand-50'
                      : 'border-line bg-white hover:border-stone-300'
                  }`}
                >
                  <span
                    className={`mt-1 size-4 shrink-0 rounded-full border-2 ${planCode === p.code ? 'border-[5px] border-brand-600' : 'border-stone-300'}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <b>{p.name}</b>
                      <span className="num text-sm font-bold">
                        {formatPaisa(p.pricePaisa, '£')}
                        <span className="font-normal text-muted">{tr('/month')}</span>
                      </span>
                    </span>
                    {PLAN_LINE[p.code] && (
                      <span className="block text-xs text-muted">{tr(PLAN_LINE[p.code])}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div role="radiogroup" aria-label={tr('Type')} className="mt-6 grid grid-cols-2 gap-2">
            {BUSINESS_TYPES.map((t) => (
              <button
                type="button"
                key={t}
                role="radio"
                aria-checked={businessType === t}
                onClick={() => setType(t)}
                className={`rounded-2xl border-2 px-4 py-3 font-bold transition ${
                  businessType === t
                    ? 'border-brand-500 bg-brand-50 text-brand-700'
                    : 'border-line bg-white text-muted hover:border-stone-300'
                }`}
              >
                {tr(BUSINESS_TYPE_LABEL[t])}
              </button>
            ))}
          </div>
          <div className="mt-4 space-y-3.5">
            {field('restaurantName', `Name of your ${kind}`, { maxLength: 80, autoFocus: true })}
            {field('ownerName', 'Your name', { maxLength: 120, autoComplete: 'name' })}
            {field('phone', 'Phone', { type: 'tel', autoComplete: 'tel', maxLength: 30 })}
            {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
            {field('password', 'Password, 8 characters or more', {
              type: 'password',
              autoComplete: 'new-password',
              minLength: 8,
              maxLength: 200,
            })}
          </div>
          {error && (
            <p
              role="alert"
              className="mt-4 rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700"
            >
              {error}
            </p>
          )}
          <button
            disabled={busy}
            className="mt-5 min-h-13 w-full rounded-2xl bg-brand-600 font-bold text-white shadow-ember transition hover:bg-brand-700 disabled:opacity-50"
          >
            {busy
              ? tr('Opening…')
              : card
                ? tr('Continue to payment · {0}', [FIRST_MONTH_LABEL])
                : tr('Start free')}
          </button>
          {card && (
            <p className="mt-3 text-center text-xs text-muted">
              {tr(
                'Card details are taken securely by Stripe. DineLume never sees your card number.',
              )}
            </p>
          )}
          <p className="mt-5 text-center text-sm text-muted">
            {tr('Already have an account?')}{' '}
            <Link to="/login" className="font-bold text-brand-600">
              {tr('Sign in')}
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
