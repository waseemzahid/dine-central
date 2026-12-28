import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ClockPanel } from '../components/ClockPanel';
import { Icon } from '../components/icons';
import { post } from '../lib/api';
import { landingFor } from '../lib/landing';
import { useInstall } from '../lib/pwa';
import { useSession, type Session } from '../lib/session';
import { Logo } from '../components/Logo';
import { tr } from '../lib/i18n';
import { LanguagePicker } from '../components/LanguagePicker';

type Mode = 'pin' | 'clock' | 'email';
const MODES: { id: Mode; label: string; title: string }[] = [
  { id: 'pin', label: tr('Staff PIN'), title: tr('Who’s on shift?') },
  { id: 'clock', label: tr('Clock in / out'), title: tr('Start or end your shift') },
  { id: 'email', label: tr('Manager'), title: tr('Owner / manager sign in') },
];

export function LoginPage() {
  const { tillSlug, setSession } = useSession();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('pin');
  const [slug, setSlug] = useState(tillSlug ?? 'demo');
  const [editSlug, setEditSlug] = useState(!tillSlug);
  const [pin, setPin] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(false);
  /** Someone typed their PIN to clock in or out: their card is on screen. */
  const [clocking, setClocking] = useState<string | null>(null);
  const clockDone = useCallback(() => {
    setClocking(null);
    setPin('');
  }, []);

  async function submit(body: unknown, path: string) {
    setBusy(true);
    setError(null);
    try {
      const session = await post<Session>(path, body);
      setSession(session);
      const to = landingFor(session.user.role);
      // The back office is a separate app on the same address: load it fully.
      if (to.startsWith('/manage')) window.location.assign(to);
      else navigate(to);
    } catch (e) {
      setError((e as Error).message);
      setPin('');
      setShake(true);
      setTimeout(() => setShake(false), 400);
    } finally {
      setBusy(false);
    }
  }

  function press(k: string) {
    if (busy) return;
    if (k === 'C') return setPin('');
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    const next = (pin + k).slice(0, 4);
    setPin(next);
    if (next.length < 4) return;
    if (mode === 'clock') setClocking(next);
    else void submit({ restaurantSlug: slug, pin: next }, '/auth/pin-login');
  }

  // Physical keyboards work on the PIN pad too.
  useEffect(() => {
    if (mode === 'email' || editSlug || clocking) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      if (e.key === 'Backspace') press('⌫');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.1fr_1fr]">
      <BrandPanel />

      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm animate-rise">
          <Logo className="h-11 lg:hidden" />
          <h1 className="mt-4 text-[28px] font-extrabold tracking-tight lg:mt-0">
            {MODES.find((m) => m.id === mode)!.title}
          </h1>

          <div className="mt-5 grid grid-cols-3 rounded-full bg-sand p-1 text-sm font-bold">
            {MODES.map(({ id: m, label }) => (
              <button
                key={m}
                onClick={() => {
                  setMode(m);
                  setError(null);
                  clockDone();
                }}
                className={`min-h-10 rounded-full transition ${mode === m ? 'bg-brand-600 text-white shadow-ember' : 'text-muted'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {clocking ? (
            <ClockPanel slug={slug} pin={clocking} onDone={clockDone} />
          ) : mode !== 'email' ? (
            <div className="mt-6">
              {editSlug ? (
                <label className="block text-xs font-semibold tracking-wider text-muted uppercase">
                  {tr('Restaurant code')}
                  <input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.trim())}
                    onBlur={() => slug && setEditSlug(false)}
                    className="mt-1.5 w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-base tracking-normal text-ink normal-case outline-none focus:ring-4 focus:ring-brand-100"
                  />
                </label>
              ) : (
                <button
                  onClick={() => setEditSlug(true)}
                  className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold shadow-card ring-1 ring-line"
                >
                  <span className="size-2 rounded-full bg-emerald-500" /> {tr('Till for')}{' '}
                  <span className="text-brand-600">{slug}</span>
                  <Icon name="pencil" size={13} className="text-muted" />
                </button>
              )}

              <div
                className={`my-7 flex justify-center gap-4 ${shake ? 'animate-[shake_.35s]' : ''}`}
                aria-label={tr('{0} of 4 digits entered', [pin.length])}
              >
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className={`size-4 rounded-full transition ${i < pin.length ? 'scale-110 bg-brand-600 shadow-ember' : 'bg-stone-200'}`}
                  />
                ))}
              </div>
              <div className="grid grid-cols-3 gap-3">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((k) => (
                  <button
                    key={k}
                    disabled={busy}
                    onClick={() => press(k)}
                    className={`h-[68px] rounded-2xl text-2xl font-semibold shadow-card ring-1 ring-line transition active:scale-95 active:bg-brand-100 disabled:opacity-50 ${
                      k === 'C' || k === '⌫' ? 'bg-sand text-muted' : 'bg-white'
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <form
              className="mt-6 space-y-3.5"
              onSubmit={(e) => {
                e.preventDefault();
                void submit({ email, password }, '/auth/login');
              }}
            >
              <input
                type="email"
                required
                placeholder={tr('Email')}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-line bg-white px-4 py-3.5 outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
              />
              <input
                type="password"
                required
                placeholder={tr('Password')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-line bg-white px-4 py-3.5 outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
              />
              <button
                disabled={busy}
                className="min-h-13 w-full rounded-2xl bg-brand-600 font-bold text-white shadow-ember transition hover:bg-brand-700 disabled:opacity-50"
              >
                {busy ? tr('Signing in…') : tr('Sign in')}
              </button>
            </form>
          )}

          {error && (
            <p className="mt-5 rounded-xl bg-red-50 px-4 py-2.5 text-center text-sm font-medium text-red-700">
              {error}
            </p>
          )}
          <p className="mt-7 text-center text-sm text-muted">
            {tr('New to DineLume?')}{' '}
            <Link to="/signup" className="font-bold text-brand-600">
              {tr('Open an account')}
            </Link>
          </p>
          <InstallLink />
          <div className="mt-4 flex justify-center">
            <LanguagePicker />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Left half: the deck's cover, in the app. */
export function BrandPanel() {
  return (
    <div className="relative hidden overflow-hidden bg-espresso p-12 text-white lg:flex lg:flex-col">
      <div className="pointer-events-none absolute -top-40 -end-40 size-[38rem] rounded-full bg-brand-600/25 blur-3xl" />
      <div className="pointer-events-none absolute end-16 bottom-24 size-72 rounded-full border border-white/10" />
      <div className="pointer-events-none absolute end-4 bottom-12 size-[26rem] rounded-full border border-dashed border-white/10" />
      <span className="w-fit rounded-full border border-brand-500/60 px-4 py-1.5 text-xs font-bold tracking-[0.2em] text-brand-400">
        {tr('✦ RESTAURANT POS')}
      </span>
      <Logo kind="full" tone="dark" className="relative mt-auto h-auto w-full max-w-[30rem]" />
      <p className="mt-8 max-w-md text-lg text-stone-400">
        {tr('Tap the menu, send to the kitchen, charge the bill — one screen, zero re-keying.')}
      </p>
      <div className="mt-10 flex gap-2 text-sm">
        {['Dine-in', 'Takeaway', 'Delivery'].map((t) => (
          <span key={t} className="rounded-full bg-white/10 px-4 py-2 font-semibold">
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Offered when this browser can install the till as an app (PWA, every plan). */
function InstallLink() {
  const { canInstall, install } = useInstall();
  if (!canInstall) return null;
  return (
    <button
      onClick={install}
      className="mx-auto mt-3 flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-ink"
    >
      <Icon name="download" size={16} />
      {tr('Install DineLume on this device')}
    </button>
  );
}
