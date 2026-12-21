import type { Feature, Permission } from '@dine/shared';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { post } from '../lib/api';
import { useCan, useHas } from '../lib/me';
import { useSession } from '../lib/session';
import { Icon, type IconName } from './icons';
import { PlanBanner } from './plan';
import { initials } from './ui';

/** Search box in the top bar of the menu page, which reads it to filter what it shows. */
export const useSearch = create<{ q: string; setQ: (q: string) => void }>()((set) => ({
  q: '',
  setQ: (q) => set({ q }),
}));

/** The till, on the same address. */
const POS_URL = '/';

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
  { label: 'Dashboard', icon: 'dashboard', to: '/dashboard' },
  { label: 'Reservations', icon: 'reservations', to: '/reservations' },
  { label: 'Floor plan', icon: 'table', to: '/floor' },
  { label: 'Calendar', icon: 'calendar', to: '/calendar' },
  { label: 'Guests & Orders', icon: 'guests', to: '/guests' },
  { label: 'Point of Sale', icon: 'pos', href: POS_URL },
  { label: 'Billing', icon: 'billing', to: '/billing' },
  { label: 'Delivery', icon: 'delivery', to: '/delivery' },
  { label: 'Loyalty', icon: 'loyalty', to: '/loyalty', feature: 'loyalty' },
  { label: 'Marketing', icon: 'marketing', to: '/marketing', feature: 'whatsapp' },
  { label: 'QR menu', icon: 'qr', to: '/qr-menu' },
  { label: 'Menu', icon: 'menu', to: '/menu', needs: ['menu.edit', 'menu.soldOut'] },
  {
    label: 'Inventory',
    icon: 'inventory',
    to: '/inventory',
    needs: ['inventory.manage'],
    feature: 'inventory',
  },
  { label: 'Staff', icon: 'staff', to: '/staff', needs: ['staff.manage', 'reports.view'] },
  {
    label: 'Revenue',
    icon: 'revenue',
    to: '/revenue',
    needs: ['reports.view'],
    feature: 'analytics',
  },
  { label: 'Plan', icon: 'card', to: '/plan' },
];

/** In reach of the thumb on a phone; the rest is behind More. */
const PHONE_BAR = ['Dashboard', 'Revenue', 'Staff', 'Billing', 'Reservations', 'Guests & Orders'];

export function Layout() {
  const { session, clear } = useSession();
  const can = useCan();
  const { pathname } = useLocation();
  const [more, setMore] = useState(false);
  const modules = MODULES.filter((m) => can(...(m.needs ?? [])));
  const bar = PHONE_BAR.flatMap((l) => modules.filter((m) => m.label === l)).slice(0, 4);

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
          <span className="text-xl font-extrabold tracking-tight lg:hidden">
            dine<span className="text-brand-600">central</span>
          </span>
          {pathname === '/menu' && <Search />}
          <div className="ml-auto flex min-w-0 items-center gap-3">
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
          <Outlet />
        </main>
      </div>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white/95 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
      >
        {bar.map((m) => (
          <NavLink
            key={m.label}
            to={m.to!}
            className={({ isActive }) => `${tab} ${isActive ? 'text-brand-600' : 'text-muted'}`}
          >
            <Icon name={m.icon} size={22} />
            {m.label}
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
          More
        </button>
      </nav>

      {more && (
        <div
          className="fixed inset-0 z-40 flex animate-fade justify-end bg-espresso/50 lg:hidden"
          onClick={(e) => e.target === e.currentTarget && setMore(false)}
        >
          <div
            role="dialog"
            aria-label="All modules"
            className="relative flex h-full w-[280px] max-w-[85vw] flex-col bg-espresso px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <button
              onClick={() => setMore(false)}
              aria-label="Close"
              className="absolute top-4 right-3 flex size-11 items-center justify-center rounded-full text-stone-400 hover:bg-espresso-700"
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
        placeholder="Search dishes, add-ons, combos…"
        aria-label="Search"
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
        <p className="text-[26px] leading-none font-extrabold tracking-tight text-white">
          dine<span className="text-brand-500">central</span>
        </p>
        <p className="mt-1.5 text-[10px] font-semibold tracking-[0.22em] text-stone-500">
          RESTAURANT ADMIN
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
        MAIN MENU
      </p>
      <nav className="-mr-2 flex-1 space-y-0.5 overflow-y-auto pr-2">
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
              {m.label}
              {!has(m.feature) && (
                <>
                  <Icon name="lock" size={14} className="ml-auto opacity-60" />
                  <span className="sr-only">(not in your plan)</span>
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
              {m.label}
            </a>
          ) : (
            <span
              key={m.label}
              className={`${item} cursor-default text-stone-500`}
              title="Arrives later in the build plan"
            >
              <Icon name={m.icon} size={18} />
              {m.label}
              <span className="ml-auto rounded-full bg-espresso-700 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-stone-400">
                SOON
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
        Sign out
      </button>
    </>
  );
}
