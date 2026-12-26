import { useEffect, type ReactNode } from 'react';
import { Logo } from '../components/Logo';
import { setLanguagesAllowed, tr } from '../lib/i18n';
import { LanguagePicker } from '../components/LanguagePicker';

/** The frame every guest page sits in: narrow like a phone, the deck's cream and ember. */
export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div
      className={`mx-auto min-h-dvh ${wide ? 'max-w-3xl' : 'max-w-md'} pb-[env(safe-area-inset-bottom)]`}
    >
      {children}
      <p className="flex items-center justify-center gap-2 px-6 pt-10 pb-8 text-xs text-muted">
        {tr('Powered by')} <Logo className="h-6" />
      </p>
    </div>
  );
}

export function Brand(props: {
  name: string;
  logoUrl?: string | null;
  sub?: ReactNode;
  /** Whether this restaurant offers other languages; left out, the last answer stands. */
  languages?: boolean;
}) {
  useEffect(() => {
    document.title = props.name;
  }, [props.name]);
  useEffect(() => {
    if (props.languages !== undefined) setLanguagesAllowed(props.languages);
  }, [props.languages]);
  return (
    <header className="relative overflow-hidden rounded-b-[32px] bg-espresso px-6 pt-8 pb-7 text-white">
      <div className="pointer-events-none absolute -top-24 -end-20 size-64 rounded-full bg-brand-600/35 blur-3xl" />
      <div className="relative flex items-center gap-3">
        {props.logoUrl ? (
          <img
            src={props.logoUrl}
            alt=""
            className="size-12 rounded-2xl bg-white object-contain p-1"
          />
        ) : (
          <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-600 text-xl font-extrabold">
            {props.name.charAt(0)}
          </span>
        )}
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-extrabold tracking-tight">{props.name}</h1>
          {props.sub && <div className="text-sm text-stone-300">{tr(props.sub)}</div>}
        </div>
        <LanguagePicker allowed={props.languages} dark className="ms-auto shrink-0" />
      </div>
    </header>
  );
}

export const btnPrimary =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-brand-600 px-6 font-bold text-white shadow-ember transition active:scale-[.98] disabled:opacity-40 disabled:shadow-none';
export const field =
  'w-full rounded-2xl border border-line bg-white px-4 py-3 text-base outline-none placeholder:text-stone-400 focus:border-brand-400 focus:ring-4 focus:ring-brand-100';

export function Sheet(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = old;
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-40 flex animate-fade items-end justify-center bg-espresso/50"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div
        role="dialog"
        aria-label={props.title}
        className="flex max-h-[90dvh] w-full max-w-md animate-rise flex-col overflow-hidden rounded-t-[28px] bg-white shadow-lift"
      >
        <header className="flex items-center gap-3 border-b border-line px-5 py-4">
          <h2 className="min-w-0 flex-1 text-lg font-extrabold tracking-tight">
            {tr(props.title)}
          </h2>
          <button
            onClick={props.onClose}
            aria-label={tr('Close')}
            className="flex size-10 items-center justify-center rounded-full text-2xl text-muted hover:bg-sand"
          >
            ×
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer && (
          <footer className="border-t border-line px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {props.footer}
          </footer>
        )}
      </div>
    </div>
  );
}

export function Notice({
  children,
  tone = 'info',
}: {
  children: ReactNode;
  tone?: 'info' | 'error' | 'success';
}) {
  const look = {
    info: 'bg-sand text-ink',
    error: 'bg-red-50 text-red-700',
    success: 'bg-emerald-50 text-emerald-800',
  }[tone];
  return (
    <p
      role={tone === 'error' ? 'alert' : undefined}
      className={`rounded-2xl px-4 py-3 text-sm font-medium ${look}`}
    >
      {children}
    </p>
  );
}
