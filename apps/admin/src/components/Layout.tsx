import { NavLink, Outlet } from 'react-router-dom';
import { create } from 'zustand';
import { post } from '../lib/api';
import { useSession } from '../lib/session';
import { Icon, type IconName } from './icons';
import { initials } from './ui';

/** Search box in the top bar; pages read it to filter what they show. */
export const useSearch = create<{ q: string; setQ: (q: string) => void }>()((set) => ({
  q: '',
  setQ: (q) => set({ q }),
}));

/** The till, on the same address. */
const POS_URL = '/';

/** The thirteen modules from the overview deck. `to` is set once a module exists. */
const MODULES: { label: string; icon: IconName; to?: string; href?: string }[] = [
  { label: 'Dashboard', icon: 'dashboard', to: '/dashboard' },
  { label: 'Reservations', icon: 'reservations', to: '/reservations' },
  { label: 'Calendar', icon: 'calendar', to: '/calendar' },
  { label: 'Guests & Orders', icon: 'guests', to: '/guests' },
  { label: 'Point of Sale', icon: 'pos', href: POS_URL },
  { label: 'Billing', icon: 'billing', to: '/billing' },
  { label: 'Delivery', icon: 'delivery', to: '/delivery' },
  { label: 'Loyalty', icon: 'loyalty' },
  { label: 'Marketing', icon: 'marketing' },
  { label: 'Menu', icon: 'menu', to: '/menu' },
  { label: 'Inventory', icon: 'inventory', to: '/inventory' },
  { label: 'Staff', icon: 'staff' },
  { label: 'Revenue', icon: 'revenue' },
];

export function Layout() {
  const { session, clear } = useSession();
  const { q, setQ } = useSearch();

  async function signOut() {
    if (session) await post('/auth/logout', { refreshToken: session.refreshToken }).catch(() => {});
    clear();
    window.location.assign('/login');
  }

  const item =
    'group flex items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2.5 text-[14px] font-medium transition';

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col bg-espresso px-4 pt-6 pb-4 text-stone-300 lg:flex">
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
          {MODULES.map((m) =>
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
          onClick={signOut}
          className={`${item} mt-3 text-stone-400 hover:bg-espresso-700 hover:text-white`}
        >
          <Icon name="logout" size={18} />
          Sign out
        </button>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="sticky top-0 z-20 flex items-center gap-4 border-b border-line bg-white/80 px-6 py-3 backdrop-blur-md lg:px-8">
          <span className="text-xl font-extrabold tracking-tight lg:hidden">
            dine<span className="text-brand-600">central</span>
          </span>
          <label className="flex w-full max-w-md items-center gap-2 rounded-full bg-sand px-4 py-2 text-muted focus-within:ring-4 focus-within:ring-brand-100">
            <Icon name="search" size={18} />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search dishes, add-ons, combos…"
              aria-label="Search"
              className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted"
            />
          </label>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 sm:flex">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              Live
            </span>
            <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
              {initials(session?.user.name ?? '')}
            </span>
            <button onClick={signOut} className="text-sm text-muted hover:text-ink lg:hidden">
              Sign out
            </button>
          </div>
        </header>
        <main className="px-6 py-7 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
