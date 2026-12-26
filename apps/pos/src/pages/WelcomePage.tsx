import { PASSWORD_MIN } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, post } from '../lib/api';
import { useSession, type Session } from '../lib/session';
import { BrandPanel } from './LoginPage';
import { Logo } from '../components/Logo';
import { tr } from '../lib/i18n';

interface Invite {
  name: string;
  email: string | null;
  restaurant: string;
  onboarded: boolean;
  hasPassword: boolean;
}

/**
 * The one-time link DineLume sends an owner: they choose their password here and go
 * straight in, to the setup wizard the first time.
 */
export function WelcomePage() {
  const { token = '' } = useParams();
  const setSession = useSession((s) => s.setSession);
  const q = useQuery({
    queryKey: ['welcome', token],
    queryFn: () => api<Invite>(`/auth/welcome/${encodeURIComponent(token)}`),
    retry: false,
    staleTime: Infinity,
  });
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const i = q.data;

  async function save() {
    if (password !== again) return setError('The two passwords are not the same');
    setBusy(true);
    setError(null);
    try {
      setSession(await post<Session>('/auth/welcome', { token, password }));
      // The back office is a separate app on the same address: load it fully.
      window.location.assign(i?.onboarded ? '/manage/' : '/manage/setup');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const input =
    'mt-1.5 w-full rounded-xl border border-line bg-white px-4 py-3 text-base font-normal text-ink outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100';

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <BrandPanel />
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm animate-rise">
          <Logo className="h-11 lg:hidden" />
          {q.isPending && <div className="mt-6 h-72 animate-pulse rounded-3xl bg-white" />}
          {q.error && (
            <>
              <h1 className="mt-4 text-[28px] leading-tight font-extrabold tracking-tight lg:mt-0">
                {tr('This link does not work')}
              </h1>
              <p role="alert" className="mt-2 text-muted">
                {(q.error as Error).message}
              </p>
              <Link to="/login" className="mt-6 inline-block font-bold text-brand-600">
                {tr('Go to sign in')}
              </Link>
            </>
          )}
          {i && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <h1 className="mt-4 text-[28px] leading-tight font-extrabold tracking-tight lg:mt-0">
                {i.hasPassword ? tr('Choose a new password') : tr('Welcome, {0}', [i.name])}
              </h1>
              <p className="mt-1 text-muted">
                {i.hasPassword
                  ? tr('For {0}.', [i.restaurant])
                  : tr('{0} is ready on DineLume. Choose your password to go in.', [i.restaurant])}
              </p>
              {i.email && (
                <p className="mt-4 rounded-xl bg-white px-4 py-3 text-sm">
                  {tr('You sign in with')} <b>{i.email}</b>
                </p>
              )}
              <div className="mt-4 space-y-3.5">
                <label className="block text-sm font-semibold text-stone-700">
                  {tr('Password,')} {PASSWORD_MIN} {tr('characters or more')}
                  <input
                    type="password"
                    required
                    autoFocus
                    autoComplete="new-password"
                    minLength={PASSWORD_MIN}
                    maxLength={200}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={input}
                  />
                </label>
                <label className="block text-sm font-semibold text-stone-700">
                  {tr('The same again')}
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    minLength={PASSWORD_MIN}
                    maxLength={200}
                    value={again}
                    onChange={(e) => setAgain(e.target.value)}
                    className={input}
                  />
                </label>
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
                {busy ? tr('Saving…') : tr('Save and go in')}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
