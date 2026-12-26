import { BUSINESS_TYPES, BUSINESS_TYPE_LABEL, TRIAL_LABEL, type BusinessType } from '@dine/shared';
import { useState, type InputHTMLAttributes } from 'react';
import { Link } from 'react-router-dom';
import { post } from '../lib/api';
import { useSession, type Session } from '../lib/session';
import { BrandPanel } from './LoginPage';
import { Logo } from '../components/Logo';
import { tr } from '../lib/i18n';

/** A new restaurant opens its own account (Day 37), then goes straight to the setup wizard. */
export function SignupPage() {
  const setSession = useSession((s) => s.setSession);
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
      setSession(await post<Session>('/auth/signup', { ...f, businessType }));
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
            {tr('Free for')} {TRIAL_LABEL}
            {tr(', everything included.')}
          </p>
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
            {busy ? tr('Opening…') : tr('Start free')}
          </button>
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
