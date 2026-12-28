import type { Feature, Permission } from '@dine/shared';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { post } from '../lib/api';
import { useCan, useHas, useMe } from '../lib/me';
import { Due } from '../pages/SocialPage';
import { LocationSwitcher } from '../pages/LocationsPage';
import { useSession } from '../lib/session';
import { Icon, type IconName } from './icons';
import { useInstall } from '../lib/pwa';
import { PlanBanner } from './plan';
import { LanguagePicker } from './LanguagePicker';
import { initials } from './ui';
import { Logo } from './Logo';
import { tr } from '../lib/i18n';

/** Search box in the top bar of the menu page, which reads it to filter what it shows. */
export const useSearch = create<{ q: string; setQ: (q: string) => void }>()((set) => ({
  q: '',
  setQ: (q) => set({ q }),
}));

/** The till, on the same address. */
const POS_URL = '/pos';

interface Module {
  label: string;
  icon: IconName;
  /** Set once a module exists. */
  to?: string;
  href?: string;
  /** Any of these opens it (Day 26); none: everyone in the back office. */
  needs?: Permission[];
  /** Part of a plan (Day 36): shown with a lock when this one does not have it. */
  feature?: Feature;
}

/** The thirteen modules from the overview deck, the floor plan and the QR menu. */
const MODULES: Module[] = [
  { label: tr('Dashboard'), icon: 'dashboard', to: '/dashboard' },
  { label: tr('Reservations'), icon: 'reservations', to: '/reservations' },
  { label: tr('Floor plan'), icon: 'table', to: '/floor' },
  { label: tr('Calendar'), icon: 'calendar', to: '/calendar' },
  { label: tr('Guests & Orders'), icon: 'guests', to: '/guests' },
  { label: tr('Point of Sale'), icon: 'pos', href: POS_URL },
  { label: tr('Billing'), icon: 'billing', to: '/billing' },
  { label: tr('Delivery'), icon: 'delivery', to: '/delivery' },
  { label: tr('Loyalty'), icon: 'loyalty', to: '/loyalty', feature: 'loyalty' },
  { label: tr('Marketing'), icon: 'marketing', to: '/marketing', feature: 'whatsapp' },
  { label: tr('Social planner'), icon: 'megaphone', to: '/social', feature: 'socialPlanner' },
  { label: tr('QR menu'), icon: 'qr', to: '/qr-menu' },
  { label: tr('Menu'), icon: 'menu', to: '/menu', needs: ['menu.edit', 'menu.soldOut'] },
  {
    label: tr('Inventory'),
    icon: 'inventory',
    to: '/inventory',
    needs: ['inventory.manage'],
    feature: 'inventory',
  },
  { label: tr('Staff'), icon: 'staff', to: '/staff', needs: ['staff.manage', 'reports.view'] },
  {
    label: tr('Revenue'),
    icon: 'revenue',
    to: '/revenue',
    needs: ['reports.view'],
    feature: 'analytics',
  },
  { label: tr('Locations'), icon: 'layers', to: '/locations', feature: 'multiLocation' },
  { label: tr('Plan'), icon: 'card', to: '/plan' },
];

/** In reach of the thumb on a phone; the rest is behind More. */
const PHONE_BAR = ['Dashboard', 'Revenue', 'Staff', 'Billing', 'Reservations', 'Guests & Orders'];

export function Layout() {
  const { session, clear } = useSession();
  const { data: me } = useMe();
  const can = useCan();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  const modules = MODULES.filter((m) => can(...(m.needs ?? [])));
  const bar = PHONE_BAR.map((l) => tr(l))
    .flatMap((l) => modules.filter((m) => m.label === l))
    .slice(0, 4);

  useEffect(() => setMore(false), [pathname]);

  async function signOut() {
    if (session) await post('/auth/logout', { refreshToken: session.refreshToken }).catch(() => {});
    clear();
    window.location.assign('/login');
  }

  const tab =
    'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold';

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col bg-espresso px-4 pt-6 pb-4 lg:flex">
        <Menu modules={modules} onSignOut={signOut} />
      </aside>

      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex items-center gap-4 border-b border-line bg-white/80 px-4 py-3 backdrop-blur-md sm:px-6 lg:px-8">
          <Logo className="h-9 lg:hidden" />
          {pathname === '/menu' && <Search />}
          <div className="ms-auto flex min-w-0 items-center gap-3">
            <InstallButton />
            <LanguagePicker allowed={me?.access.features.includes('multiLanguage') ?? false} />
            <LocationSwitcher />
            <span className="hidden truncate text-sm font-semibold text-muted sm:block">
              {session?.restaurant.name}
            </span>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
              {initials(session?.user.name ?? '')}
            </span>
          </div>
        </header>
        <PlanBanner />
        <main className="px-4 pt-6 pb-28 sm:px-6 lg:px-8 lg:pt-7 lg:pb-10">
          <SocialReminder />
          <Outlet />
        </main>
      </div>

      <nav
        aria-label={tr('Main')}
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        {bar.map((m) => (
          <NavLink
            key={m.label}
            to={m.to!}
            className={({ isActive }) => `${tab} ${isActive ? 'text-brand-600' : 'text-muted'}`}
          >
            <Icon name={m.icon} size={22} />
            {tr(m.label)}
          </NavLink>
        ))}
        <button
          onClick={() => setMore(true)}
          aria-expanded={more}
          className={`${tab} ${
            bar.some((m) => pathname.startsWith(m.to!)) ? 'text-muted' : 'text-brand-600'
          }`}
        >
          <Icon name="layers" size={22} />
          {tr('More')}
        </button>
      </nav>

      {more && (
        <div
          className="fixed inset-0 z-40 flex animate-fade justify-end bg-espresso/50 lg:hidden"
          onClick={(e) => e.target === e.currentTarget && setMore(false)}
        >
          <div
            role="dialog"
            aria-label={tr('All modules')}
            className="relative flex h-full w-[280px] max-w-[85vw] flex-col bg-espresso px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <button
              onClick={() => setMore(false)}
              aria-label={tr('Close')}
              className="absolute top-4 end-3 flex size-11 items-center justify-center rounded-full text-stone-400 hover:bg-espresso-700"
            >
              <Icon name="x" />
            </button>
            <Menu modules={modules} onSignOut={signOut} />
          </div>
        </div>
      )}
    </div>
  );
}

function Search() {
  const { q, setQ } = useSearch();
  return (
    <label className="flex w-full max-w-md items-center gap-2 rounded-full bg-sand px-4 py-2 text-muted focus-within:ring-4 focus-within:ring-brand-100">
      <Icon name="search" size={18} />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={tr('Search dishes, add-ons, combos…')}
        aria-label={tr('Search')}
        className="w-full min-w-0 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
      />
    </label>
  );
}

/** The espresso menu: the sidebar on a computer, behind More on a phone. */
function Menu({ modules, onSignOut }: { modules: Module[]; onSignOut: () => void }) {
  const session = useSession((s) => s.session);
  const has = useHas();
  const item =
    'group flex items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2.5 text-[14px] font-medium transition';
  return (
    <>
      <div className="px-2">
        <Logo tone="dark" className="h-12" />
        <p className="mt-1.5 text-[10px] font-semibold tracking-[0.22em] text-stone-500">
          {tr('RESTAURANT ADMIN')}
        </p>
      </div>

      <div className="mt-6 flex items-center gap-3 rounded-2xl bg-espresso-800 p-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
          {initials(session?.user.name ?? '')}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{session?.user.name}</p>
          <p className="truncate text-xs text-stone-400">{session?.restaurant.name}</p>
        </div>
      </div>

      <p className="mt-6 mb-2 px-3 text-[10px] font-semibold tracking-[0.22em] text-stone-500">
        {tr('MAIN MENU')}
      </p>
      <nav className="-me-2 flex-1 space-y-0.5 overflow-y-auto pe-2">
        {modules.map((m) =>
          m.to ? (
            <NavLink
              key={m.label}
              to={m.to}
              className={({ isActive }) =>
                `${item} ${
                  isActive
                    ? 'bg-brand-600 text-white shadow-ember'
                    : 'text-stone-200 hover:bg-espresso-700'
                }`
              }
            >
              <Icon name={m.icon} size={18} />
              {tr(m.label)}
              {!has(m.feature) && (
                <>
                  <Icon name="lock" size={14} className="ms-auto opacity-60" />
                  <span className="sr-only">{tr('(not in your plan)')}</span>
                </>
              )}
            </NavLink>
          ) : m.href ? (
            <a
              key={m.label}
              href={m.href}
              className={`${item} text-stone-200 hover:bg-espresso-700`}
            >
              <Icon name={m.icon} size={18} />
              {tr(m.label)}
            </a>
          ) : (
            <span
              key={m.label}
              className={`${item} cursor-default text-stone-500`}
              title={tr('Arrives later in the build plan')}
            >
              <Icon name={m.icon} size={18} />
              {tr(m.label)}
              <span className="ms-auto rounded-full bg-espresso-700 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-stone-400">
                {tr('SOON')}
              </span>
            </span>
          ),
        )}
      </nav>

      <button
        onClick={onSignOut}
        className={`${item} mt-3 text-stone-400 hover:bg-espresso-700 hover:text-white`}
      >
        <Icon name="logout" size={18} />
        {tr('Sign out')}
      </button>
    </>
  );
}

/** Offered by the browser when the back office can be installed as an app (PWA). */
function InstallButton() {
  const { canInstall, install } = useInstall();
  if (!canInstall) return null;
  return (
    <button
      onClick={install}
      className="hidden items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-sm font-semibold text-ink hover:bg-cream sm:flex"
    >
      <Icon name="download" size={16} />
      {tr('Install app')}
    </button>
  );
}

/** The social planner's reminder on every page, so a due post is not missed (not on its own page). */
function SocialReminder() {
  const { data: me } = useMe();
  const { pathname } = useLocation();
  if (!me?.access.features.includes('socialPlanner') || pathname.startsWith('/social')) return null;
  return (
    <div className="mb-6">
      <Due compact />
    </div>
  );
}
