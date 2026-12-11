import { showAmount } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAlerts } from '../components/inventory/data';
import { Expiring, StatePill } from '../components/inventory/Stock';
import { api } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';

/** The numbers come from the day closing report, so the two always agree. */
interface Today {
  bills: { bills: number; total: number; openOrders: number };
}

/** Today at a glance, with the stock reminders (Day 24). Day 28 adds the rest. */
export function DashboardPage() {
  const money = useMoney();
  const name = useSession((s) => s.session?.user.name);
  const alerts = useAlerts();
  const today = useQuery({
    queryKey: ['day-closing', 'today'],
    queryFn: () => api<Today>('/shifts'),
    refetchInterval: 30_000,
  });
  const a = alerts.data;
  const bills = today.data?.bills;

  return (
    <div>
      <p className="text-sm font-semibold text-brand-600">Dashboard</p>
      <h1 className="text-3xl font-extrabold tracking-tight">Today{name && `, ${name}`}</h1>

      <dl className="num mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Tile to="/billing" label="Net sales" value={bills && money(bills.total)} dark />
        <Tile to="/billing" label="Bills paid" value={bills && String(bills.bills)} />
        <Tile to="/billing" label="Open orders" value={bills && String(bills.openOrders)} />
        <Tile to="/inventory" label="Stock value" value={a && money(a.valuePaisa)} />
      </dl>
      {(alerts.error ?? today.error) && (
        <p role="alert" className="mt-4 text-red-600">
          {((alerts.error ?? today.error) as Error).message}
        </p>
      )}

      <div className="mt-5 grid items-start gap-5 lg:grid-cols-2">
        <Card
          title="Low stock"
          count={a?.low.length}
          action={<Link to="/inventory?tab=purchases&new=order">Order more</Link>}
        >
          {a?.low.length === 0 && <p className="py-4 text-muted">Nothing is low.</p>}
          <ul className="num divide-y divide-line text-sm">
            {a?.low.slice(0, 10).map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2.5">
                <b className="min-w-0 flex-1 truncate">{i.name}</b>
                <span className={i.stock < 0 ? 'font-bold text-red-600' : ''}>
                  {showAmount(i.stock, i.unit)}
                  {i.lowStock !== null && (
                    <span className="font-normal text-muted">
                      {' '}
                      · warn at {showAmount(i.lowStock, i.unit)}
                    </span>
                  )}
                </span>
                <StatePill item={i} />
              </li>
            ))}
          </ul>
          {a && a.low.length > 10 && (
            <Link to="/inventory" className="text-sm font-semibold text-brand-600">
              and {a.low.length - 10} more
            </Link>
          )}
        </Card>
        <Card title="Expiring soon" count={a?.expiring.length}>
          {a?.expiring.length === 0 && (
            <p className="py-4 text-muted">
              Nothing expires in the next {a.warnDays} days. Dates come from the goods you receive.
            </p>
          )}
          {a && <Expiring lots={a.expiring} />}
        </Card>
      </div>
    </div>
  );
}

function Tile(props: { to: string; label: string; value?: string; dark?: boolean }) {
  return (
    <Link
      to={props.to}
      className={`rounded-[28px] border p-5 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift ${props.dark ? 'border-ink bg-ink text-white' : 'border-line bg-white'}`}
    >
      <dt
        className={`text-xs font-semibold tracking-wider uppercase ${props.dark ? 'text-stone-300' : 'text-muted'}`}
      >
        {props.label}
      </dt>
      <dd className="mt-1 text-2xl font-extrabold xl:text-3xl">{props.value ?? '…'}</dd>
    </Link>
  );
}

function Card(props: { title: string; count?: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-[28px] border border-line bg-white p-6 shadow-card">
      <header className="mb-2 flex items-center gap-2">
        <h2 className="text-lg font-bold">{props.title}</h2>
        {!!props.count && (
          <span className="num rounded-full bg-brand-100 px-2 py-0.5 text-xs font-bold text-brand-700">
            {props.count}
          </span>
        )}
        <span className="ml-auto text-sm font-semibold text-brand-600">{props.action}</span>
      </header>
      {props.children}
    </section>
  );
}
