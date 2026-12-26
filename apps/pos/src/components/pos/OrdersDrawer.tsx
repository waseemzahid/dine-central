import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, post } from '../../lib/api';
import { PAYMENT_METHOD_LABEL } from '@dine/shared';
import { usePaidToday, type Invoice } from '../../lib/billing';
import { useCart } from '../../lib/cart';
import { useMoney } from '../../lib/menu';
import { orderPlace, since, useOrders, type Order, type OrderSummary } from '../../lib/orders';
import { Icon, type IconName } from '../icons';
import { BillSheet } from './BillSheet';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

type Tab = 'OPEN' | 'BILLED' | 'HELD' | 'PAID';
const TABS: { id: Tab; label: string }[] = [
  { id: 'OPEN', label: tr('Open') },
  { id: 'BILLED', label: tr('Bill out') },
  { id: 'HELD', label: tr('On hold') },
  { id: 'PAID', label: tr('Paid today') },
];

const TYPE_ICON: Record<OrderSummary['type'], IconName> = {
  DINE_IN: 'table',
  TAKEAWAY: 'bag',
  DELIVERY: 'delivery',
};

/**
 * Orders across every till: open, bill printed (waiting for payment), on hold, and today's
 * paid bills. Tapping an order opens it on the till (a held one is recalled first); a bill
 * opens for payment, a paid one for reprint, sharing or a refund.
 */
export function OrdersDrawer({ onClose }: { onClose: () => void }) {
  const orders = useOrders();
  const money = useMoney();
  const qc = useQueryClient();
  const current = useCart((s) => s.orderId);
  const [tab, setTab] = useState<Tab>('OPEN');
  const [billId, setBillId] = useState<string | null>(null);
  const paidToday = usePaidToday(tab === 'PAID');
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

  function settled(inv: Invoice) {
    if (useCart.getState().orderId === inv.orderId) useCart.getState().clear();
    void qc.invalidateQueries({ queryKey: ['orders'] });
    void qc.invalidateQueries({ queryKey: ['floor'] });
    void qc.invalidateQueries({ queryKey: ['invoices'] });
  }

  async function open(o: OrderSummary) {
    if (o.status === 'BILLED' && o.bill) return setBillId(o.bill.id);
    const cart = useCart.getState();
    if (
      cart.lines.length &&
      cart.orderId !== o.id &&
      !confirm(
        tr('You have {0} new item(s) not sent. Add them to order #{1}?', [
          cart.lines.length,
          o.orderNo,
        ]),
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
      if (o.status === 'HELD')
        toast({ text: tr('Order #{0} recalled', [o.orderNo]), tone: 'success' });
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
        aria-label={tr('Orders')}
        className="flex h-full w-full max-w-[440px] animate-rise flex-col bg-cream shadow-lift"
      >
        <header className="flex items-center gap-3 border-b border-line bg-white px-5 py-4">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-brand-100 text-brand-600">
            <Icon name="list" size={22} />
          </span>
          <div className="flex-1">
            <h2 className="text-xl font-extrabold tracking-tight">{tr('Orders')}</h2>
            <p className="text-xs text-muted">{tr('Live from every till')}</p>
          </div>
          <button
            onClick={onClose}
            aria-label={tr('Close')}
            className="rounded-full p-2 text-muted hover:bg-sand hover:text-ink"
          >
            <Icon name="x" />
          </button>
        </header>

        <div className="px-5 pt-4">
          <div className="grid grid-cols-4 gap-0.5 rounded-full bg-sand p-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex min-h-10 items-center justify-center gap-1 rounded-full text-[13px] font-bold whitespace-nowrap ${
                  tab === t.id ? 'bg-ink text-white' : 'text-muted'
                }`}
              >
                {tr(t.label)}
                {t.id !== 'PAID' && (
                  <span
                    className={`num rounded-full px-1.5 text-xs ${tab === t.id ? 'bg-white/20' : 'bg-white'}`}
                  >
                    {count(t.id)}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {tab === 'PAID' ? (
          <ul className="flex-1 space-y-2.5 overflow-y-auto p-5">
            {paidToday.isLoading && <li className="h-20 animate-pulse rounded-3xl bg-white" />}
            {paidToday.data?.invoices.length === 0 && (
              <li className="py-16 text-center text-muted">
                <Icon name="billing" size={30} className="mx-auto opacity-50" />
                <p className="mt-2 font-semibold text-ink">{tr('No paid bills yet today')}</p>
              </li>
            )}
            {paidToday.data?.invoices.map((b) => (
              <li key={b.id}>
                <button
                  onClick={() => setBillId(b.id)}
                  className="w-full rounded-3xl border border-line bg-white p-4 text-start shadow-card transition hover:-translate-y-0.5 hover:shadow-lift"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex size-11 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
                      <Icon name="check" size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-extrabold">
                        {b.number}{' '}
                        <span className="font-bold text-stone-700">
                          · #{b.orderNo} {b.table ? `· ${b.table}` : ''}
                        </span>
                      </p>
                      <p className="text-xs text-muted">
                        {b.methods.map((m) => PAYMENT_METHOD_LABEL[m]).join(' + ')} ·{' '}
                        {b.paidAt ? since(b.paidAt) : ''} {tr('ago')}
                        {b.refunded > 0 && (
                          <span className="font-semibold text-red-600">
                            {' '}
                            · {money(b.refunded)} {tr('refunded')}
                          </span>
                        )}
                      </p>
                    </div>
                    <span className="num text-lg font-extrabold">{money(b.total)}</span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="flex-1 space-y-2.5 overflow-y-auto p-5">
            {orders.isLoading && <li className="h-24 animate-pulse rounded-3xl bg-white" />}
            {!orders.isLoading && shown.length === 0 && (
              <li className="py-16 text-center text-muted">
                <Icon
                  name={tab === 'OPEN' ? 'list' : tab === 'BILLED' ? 'billing' : 'pause'}
                  size={30}
                  className="mx-auto opacity-50"
                />
                <p className="mt-2 font-semibold text-ink">
                  {tab === 'OPEN'
                    ? tr('No open orders')
                    : tab === 'BILLED'
                      ? tr('No bills waiting for payment')
                      : tr('Nothing on hold')}
                </p>
                <p className="text-sm">
                  {tab === 'OPEN'
                    ? tr('Orders appear here once they are sent to the kitchen.')
                    : tab === 'BILLED'
                      ? tr('Printed bills wait here until they are paid.')
                      : tr('Tap Hold on an order to park it here.')}
                </p>
              </li>
            )}
            {shown.map((o) => (
              <li key={o.id}>
                <button
                  disabled={busy === o.id}
                  onClick={() => open(o)}
                  className={`w-full rounded-3xl border bg-white p-4 text-start shadow-card transition hover:-translate-y-0.5 hover:shadow-lift active:scale-[.99] ${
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
                        {o.itemCount} {tr('item')}
                        {o.itemCount === 1 ? '' : 's'} · {o.createdBy.split(' ')[0]} ·{' '}
                        {since(o.createdAt)} {tr('ago')}
                      </p>
                    </div>
                    <span className="num text-lg font-extrabold">{money(o.total)}</span>
                  </div>
                  {o.bill && o.status === 'BILLED' && (
                    <p className="mt-3 flex items-center gap-1.5 text-xs font-bold text-amber-800">
                      <Icon name="billing" size={14} /> {tr('Bill')} {o.bill.number}{' '}
                      {tr('printed · tap to take payment')}
                    </p>
                  )}
                  {(o.readyCount > 0 || o.pendingCount > 0) && (
                    <div className="mt-3 flex gap-2">
                      {o.readyCount > 0 && (
                        <span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">
                          <span className="size-1.5 animate-ping rounded-full bg-emerald-500" />
                          {o.readyCount} {tr('ready to serve')}
                        </span>
                      )}
                      {o.pendingCount > 0 && (
                        <span className="rounded-full bg-sand px-2.5 py-1 text-xs font-bold text-muted">
                          {o.pendingCount} {tr('not sent')}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      {billId && (
        <BillSheet
          invoiceId={billId}
          onClose={() => setBillId(null)}
          onPaid={settled}
          onReopened={() => void qc.invalidateQueries({ queryKey: ['orders'] })}
        />
      )}
    </div>
  );
}
