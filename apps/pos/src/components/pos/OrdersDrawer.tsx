import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, post } from '../../lib/api';
import { useCart } from '../../lib/cart';
import { useMoney } from '../../lib/menu';
import { orderPlace, since, useOrders, type Order, type OrderSummary } from '../../lib/orders';
import { Icon, type IconName } from '../icons';
import { toast } from './Toasts';

const TYPE_ICON: Record<OrderSummary['type'], IconName> = {
  DINE_IN: 'table',
  TAKEAWAY: 'bag',
  DELIVERY: 'delivery',
};

/** Open and held orders. Tapping one opens it on the till (a held one is recalled first). */
export function OrdersDrawer({ onClose }: { onClose: () => void }) {
  const orders = useOrders();
  const money = useMoney();
  const qc = useQueryClient();
  const current = useCart((s) => s.orderId);
  const [tab, setTab] = useState<'OPEN' | 'HELD'>('OPEN');
  const [busy, setBusy] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const list = orders.data ?? [];
  const shown = list.filter((o) => o.status === tab);
  const count = (s: string) => list.filter((o) => o.status === s).length;

  async function open(o: OrderSummary) {
    const cart = useCart.getState();
    if (
      cart.lines.length &&
      cart.orderId !== o.id &&
      !confirm(
        `You have ${cart.lines.length} new item(s) not sent. Add them to order #${o.orderNo}?`,
      )
    )
      return;
    setBusy(o.id);
    try {
      const full =
        o.status === 'HELD'
          ? await post<Order>(`/orders/${o.id}/recall`, {})
          : await api<Order>(`/orders/${o.id}`);
      qc.setQueryData(['order', full.id], full);
      void qc.invalidateQueries({ queryKey: ['orders'] });
      cart.attach(full);
      if (o.status === 'HELD') toast({ text: `Order #${o.orderNo} recalled`, tone: 'success' });
      onClose();
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex animate-fade justify-end bg-espresso/45 backdrop-blur-[2px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <aside
        role="dialog"
        aria-label="Orders"
        className="flex h-full w-full max-w-[440px] animate-rise flex-col bg-cream shadow-lift"
      >
        <header className="flex items-center gap-3 border-b border-line bg-white px-5 py-4">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-brand-100 text-brand-600">
            <Icon name="list" size={22} />
          </span>
          <div className="flex-1">
            <h2 className="text-xl font-extrabold tracking-tight">Orders</h2>
            <p className="text-xs text-muted">Live from every till</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-full p-2 text-muted hover:bg-sand hover:text-ink"
          >
            <Icon name="x" />
          </button>
        </header>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 rounded-full bg-sand p-1">
            {(['OPEN', 'HELD'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex min-h-10 items-center justify-center gap-2 rounded-full text-sm font-bold ${
                  tab === t ? 'bg-ink text-white' : 'text-muted'
                }`}
              >
                {t === 'OPEN' ? 'Open' : 'On hold'}
                <span
                  className={`num rounded-full px-1.5 text-xs ${tab === t ? 'bg-white/20' : 'bg-white'}`}
                >
                  {count(t)}
                </span>
              </button>
            ))}
          </div>
        </div>

        <ul className="flex-1 space-y-2.5 overflow-y-auto p-5">
          {orders.isLoading && <li className="h-24 animate-pulse rounded-3xl bg-white" />}
          {!orders.isLoading && shown.length === 0 && (
            <li className="py-16 text-center text-muted">
              <Icon
                name={tab === 'OPEN' ? 'list' : 'pause'}
                size={30}
                className="mx-auto opacity-50"
              />
              <p className="mt-2 font-semibold text-ink">
                {tab === 'OPEN' ? 'No open orders' : 'Nothing on hold'}
              </p>
              <p className="text-sm">
                {tab === 'OPEN'
                  ? 'Orders appear here once they are sent to the kitchen.'
                  : 'Tap Hold on an order to park it here.'}
              </p>
            </li>
          )}
          {shown.map((o) => (
            <li key={o.id}>
              <button
                disabled={busy === o.id}
                onClick={() => open(o)}
                className={`w-full rounded-3xl border bg-white p-4 text-left shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-[.99] ${
                  current === o.id ? 'border-brand-400 ring-4 ring-brand-100' : 'border-line'
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="flex size-11 items-center justify-center rounded-2xl bg-sand text-brand-600">
                    <Icon name={TYPE_ICON[o.type]} size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-extrabold">
                      #{o.orderNo}{' '}
                      <span className="font-bold text-stone-700">· {orderPlace(o)}</span>
                    </p>
                    <p className="text-xs text-muted">
                      {o.itemCount} item{o.itemCount === 1 ? '' : 's'} · {o.createdBy.split(' ')[0]}{' '}
                      · {since(o.createdAt)} ago
                    </p>
                  </div>
                  <span className="num text-lg font-extrabold">{money(o.total)}</span>
                </div>
                {(o.readyCount > 0 || o.pendingCount > 0) && (
                  <div className="mt-3 flex gap-2">
                    {o.readyCount > 0 && (
                      <span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">
                        <span className="size-1.5 animate-ping rounded-full bg-emerald-500" />
                        {o.readyCount} ready to serve
                      </span>
                    )}
                    {o.pendingCount > 0 && (
                      <span className="rounded-full bg-sand px-2.5 py-1 text-xs font-bold text-muted">
                        {o.pendingCount} not sent
                      </span>
                    )}
                  </div>
                )}
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
