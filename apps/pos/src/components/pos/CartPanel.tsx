import { VOID_REASONS, rupeesToPaisa, type Discount, type OrderType } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api, patch, post } from '../../lib/api';
import { useCan, withApproval, type Invoice } from '../../lib/billing';
import { cartTotals, useCart, type CartLine } from '../../lib/cart';
import { pct, useFloor, useMenu, useMoney } from '../../lib/menu';
import {
  LINE_STATUS,
  since,
  toLineInput,
  useOrder,
  type Order,
  type OrderLine,
} from '../../lib/orders';
import { printBill, printKot } from '../../lib/print';
import { Icon } from '../icons';
import { Modal, inputCls } from '../ui';
import { BillSheet } from './BillSheet';
import { GuestAllergy, GuestButton, GuestFields } from './GuestPanel';
import { PointsRow, useLoyalty } from './Loyalty';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

/** Orders this till settled itself, so it does not announce them as done elsewhere. */
const settledHere = new Set<string>();

const TYPES: { id: OrderType; label: string }[] = [
  { id: 'DINE_IN', label: tr('Dine-in') },
  { id: 'TAKEAWAY', label: tr('Takeaway') },
  { id: 'DELIVERY', label: tr('Delivery') },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * The "Current order" panel from the deck. New items live on this till until they are sent;
 * once an order is saved, its lines come from the server and show the kitchen's progress live.
 */
export function CartPanel(props: { onEditLine: (line: CartLine) => void }) {
  const cart = useCart();
  const qc = useQueryClient();
  const settings = useMenu().data?.settings;
  const money = useMoney();
  const [sheet, setSheet] = useState<'discount' | 'table' | 'void' | null>(null);
  const [lineSheet, setLineSheet] = useState<OrderLine | null>(null);
  const [busy, setBusy] = useState<'kot' | 'hold' | 'bill' | null>(null);
  const [billId, setBillId] = useState<string | null>(null);

  const orderQ = useOrder(cart.orderId);
  const order = orderQ.data?.id === cart.orderId ? orderQ.data : undefined;
  const saved = order?.items ?? [];
  const loyalty = useLoyalty().data;
  const totals = cartTotals(
    cart.lines,
    cart.discount,
    cart.orderType,
    settings,
    saved,
    cart.deliveryCharge,
    order?.guest?.loyaltyJoinedAt && loyalty?.loyaltyEnabled
      ? { asked: order.points.asked, valuePaisa: loyalty.pointValuePaisa }
      : undefined,
  );
  const drafts = cart.lines.length;
  const toSend = drafts + (order?.pendingCount ?? 0);
  const empty = drafts === 0 && saved.length === 0;
  const canVoid = useCan('order.void');
  const billed = order?.status === 'BILLED';

  // Keep the till in step with the saved order, whoever changed it.
  useEffect(() => {
    if (!order) return;
    if (order.status === 'OPEN' || order.status === 'HELD' || order.status === 'BILLED')
      useCart.getState().attach(order);
    else {
      useCart.getState().clear();
      if (!settledHere.has(order.id))
        toast(`Order #${order.orderNo} was ${order.status.toLowerCase()} on another screen`);
    }
  }, [order]);
  useEffect(() => {
    if (orderQ.error instanceof ApiError && orderQ.error.status === 404) useCart.getState().clear();
  }, [orderQ.error]);

  // Flash the line that just changed.
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!cart.lastKey) return;
    setFlash(cart.lastKey);
    const t = setTimeout(() => setFlash(null), 500);
    return () => clearTimeout(t);
  }, [cart.lastKey, cart.lines]);

  /** Saves the order and the result back into the till. */
  function took(o: Order) {
    qc.setQueryData(['order', o.id], o);
    void qc.invalidateQueries({ queryKey: ['orders'] });
    void qc.invalidateQueries({ queryKey: ['floor'] });
    void qc.invalidateQueries({ queryKey: ['board'] });
  }

  async function save(action: 'kot' | 'hold', quiet = false): Promise<Order | undefined> {
    const c = useCart.getState();
    if (!c.orderId && c.orderType === 'DINE_IN' && !c.table) {
      toast('Pick a table first');
      setSheet('table');
      return;
    }
    setBusy(action);
    try {
      const items = c.lines.map(toLineInput);
      let o: Order;
      if (!c.orderId) {
        const dineIn = c.orderType === 'DINE_IN';
        // A discount on a new order needs a manager too (their PIN, if they are not signed in).
        const created = await withApproval((approvalPin) =>
          post<Order>('/orders', {
            type: c.orderType,
            tableId: dineIn ? c.table?.id : undefined,
            guests: dineIn ? c.guests : undefined,
            customerName: c.customer.name,
            customerPhone: c.customer.phone,
            customerAddress: c.orderType === 'DELIVERY' ? c.customer.address : undefined,
            dueAt: dineIn ? undefined : c.dueAt,
            deliveryChargePaisa:
              c.orderType === 'DELIVERY' ? (c.deliveryCharge ?? undefined) : undefined,
            discount: c.discount,
            approvalPin,
            items,
            action,
          }),
        );
        if (!created) return;
        o = created;
      } else if (action === 'kot') {
        o = items.length
          ? await post<Order>(`/orders/${c.orderId}/items`, { items, action: 'kot' })
          : await post<Order>(`/orders/${c.orderId}/kot`, {});
      } else {
        if (items.length) await post(`/orders/${c.orderId}/items`, { items, action: 'save' });
        o = await post<Order>(`/orders/${c.orderId}/hold`, {});
      }
      took(o);

      if (action === 'hold') {
        c.clear();
        toast({
          text: tr('Order #{0} is on hold. Find it under Orders.', [o.orderNo]),
          tone: 'success',
        });
        return o;
      }
      c.clearDrafts();
      c.attach(o);
      if (quiet) return o;
      const kotNo = Math.max(...o.items.map((i) => i.kotNo ?? 0));
      toast({
        text: o.joined
          ? `Added to ${o.table ? `table ${o.table.label}'s` : 'the'} open order #${o.orderNo} · KOT #${kotNo} sent`
          : `KOT #${kotNo} sent to the kitchen`,
        tone: 'success',
        action: o.kotId ? { label: tr('Print KOT'), onClick: () => printKot(o.kotId!) } : undefined,
      });
      return o;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SOLD_OUT')
        void qc.invalidateQueries({ queryKey: ['pos-menu'] });
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function applyDiscount(d: Discount | null) {
    if (!cart.orderId) return cart.setDiscount(d);
    try {
      // A manager approves a discount: their session, or their PIN typed on this till.
      const o = await withApproval((approvalPin) =>
        patch<Order>(`/orders/${cart.orderId}`, { discount: d, approvalPin }),
      );
      if (o) took(o);
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    }
  }

  /**
   * Prints the bill (Day 11). New items go to the kitchen first, so the bill always matches
   * what was cooked; then the next invoice number is issued and the bill opens for payment.
   */
  async function printTheBill() {
    let id = cart.orderId;
    if (toSend > 0 || !id) {
      const o = await save('kot', true);
      if (!o) return;
      id = o.id;
    }
    setBusy('bill');
    try {
      const inv = await post<Invoice>(`/orders/${id}/bill`, {});
      qc.setQueryData(['invoice', inv.id], inv);
      void qc.invalidateQueries({ queryKey: ['order', id] });
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void printBill(inv.id);
      setBillId(inv.id);
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  function settled(inv: Invoice) {
    settledHere.add(inv.orderId);
    void qc.invalidateQueries({ queryKey: ['order', inv.orderId] });
    void qc.invalidateQueries({ queryKey: ['orders'] });
    void qc.invalidateQueries({ queryKey: ['floor'] });
    if (useCart.getState().orderId === inv.orderId) useCart.getState().clear();
  }

  function newOrder() {
    if (
      drafts &&
      !confirm(tr('Discard {0} new item{1} not yet sent?', [drafts, drafts === 1 ? '' : 's']))
    )
      return;
    cart.clear();
  }

  // Saved lines grouped by the ticket they went out on; unsent ones first.
  const groups = new Map<string, OrderLine[]>();
  for (const l of saved) {
    const key = l.kotNo ? `KOT #${l.kotNo}` : 'Saved, not sent yet';
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }

  return (
    <section
      aria-label={tr('Current order')}
      className="flex h-full flex-col rounded-[28px] border border-line bg-white shadow-card"
    >
      <header className="px-5 pt-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xl font-extrabold tracking-tight">
            {cart.orderNo ? tr('Order #{0}', [cart.orderNo]) : tr('Current order')}
          </h2>
          {order?.status === 'HELD' && (
            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">
              {tr('On hold')}
            </span>
          )}
          <span className="ms-auto rounded-full bg-sand px-2.5 py-1 text-xs font-semibold text-muted">
            {empty
              ? tr('New')
              : tr('{0} item{1}', [totals.itemCount, totals.itemCount === 1 ? '' : 's'])}
          </span>
          {cart.orderId && (
            <button
              onClick={newOrder}
              className="flex min-h-9 items-center gap-1 rounded-full bg-ink px-3 text-xs font-bold text-white hover:bg-espresso-700"
            >
              <Icon name="plus" size={14} /> {tr('New')}
            </button>
          )}
        </div>

        <div role="tablist" className="mt-4 grid grid-cols-3 rounded-full bg-sand p-1">
          {TYPES.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={cart.orderType === t.id}
              disabled={!!cart.orderId && cart.orderType !== t.id}
              onClick={() => cart.setOrderType(t.id)}
              className={`min-h-10 rounded-full text-sm font-bold transition disabled:opacity-40 ${
                cart.orderType === t.id
                  ? 'bg-brand-600 text-white shadow-ember'
                  : 'text-muted hover:text-ink'
              }`}
            >
              {tr(t.label)}
            </button>
          ))}
        </div>

        <div className="mt-3.5 flex items-center justify-between text-sm">
          {cart.orderType === 'DINE_IN' ? (
            <button
              onClick={() => setSheet('table')}
              className="-ms-2 flex min-h-10 items-center gap-2 rounded-xl px-2 font-bold hover:bg-sand"
            >
              <Icon name="table" size={18} className="text-brand-600" />
              {cart.table
                ? tr('Table {0} · {1} guests', [cart.table.label, cart.guests])
                : tr('Choose a table')}
              <Icon name="chevronDown" size={16} className="text-muted" />
            </button>
          ) : (
            <GuestFields order={order} onSaved={took} />
          )}
          {cart.orderType === 'DINE_IN' && <GuestButton order={order} onSaved={took} />}
        </div>
        {cart.orderType === 'DINE_IN' && <GuestAllergy />}
      </header>

      <div className="mt-3 flex-1 space-y-3 overflow-y-auto px-5 pb-2">
        {empty && (
          <div className="flex h-full flex-col items-center justify-center py-10 text-center text-muted">
            <span className="flex size-16 items-center justify-center rounded-full bg-sand text-brand-400">
              <Icon name="bag" size={28} />
            </span>
            <p className="mt-3 font-semibold text-ink">{tr('No items yet')}</p>
            <p className="text-sm">{tr('Tap a dish to start the order.')}</p>
          </div>
        )}

        {[...groups].map(([title, lines]) => (
          <div key={title}>
            <p className="mb-1.5 flex items-center gap-2 text-[11px] font-bold tracking-wider text-muted uppercase">
              {title}
              {lines[0].kotNo && (
                <span className="font-semibold tracking-normal normal-case">
                  · {since(lines[0].createdAt)} {tr('ago')}
                </span>
              )}
              <span className="h-px flex-1 bg-line" />
              {lines[0].kotId && (
                <button
                  onClick={() => printKot(lines[0].kotId!)}
                  aria-label={tr('Print {0}', [title])}
                  className="-my-1 flex min-h-8 items-center gap-1 rounded-full px-2 tracking-normal normal-case hover:bg-sand hover:text-ink"
                >
                  <Icon name="printer" size={14} /> {tr('Print')}
                </button>
              )}
            </p>
            <ul className="space-y-1.5">
              {lines.map((l) => (
                <SavedLine key={l.id} line={l} onTap={() => setLineSheet(l)} />
              ))}
            </ul>
          </div>
        ))}

        {drafts > 0 && (
          <div>
            {saved.length > 0 && (
              <p className="mb-1.5 flex items-center gap-2 text-[11px] font-bold tracking-wider text-brand-600 uppercase">
                <span className="size-1.5 animate-pulse rounded-full bg-brand-600" />{' '}
                {tr('New items')}
                <span className="h-px flex-1 bg-brand-100" />
              </p>
            )}
            <ul className="space-y-2">
              {cart.lines.map((l) => (
                <DraftLine
                  key={l.key}
                  line={l}
                  flash={flash === l.key}
                  onEdit={() => props.onEditLine(l)}
                />
              ))}
            </ul>
          </div>
        )}
      </div>

      <footer className="border-t border-line px-5 pt-3 pb-5">
        <dl className="num space-y-1.5 text-sm">
          <Row label={tr('Subtotal')} value={money(totals.subtotal)} />
          {cart.discount ? (
            <Row
              label={
                <button
                  onClick={() => setSheet('discount')}
                  className="font-semibold text-emerald-700 underline-offset-2 hover:underline"
                >
                  {tr('Discount')}
                  {cart.discount.kind === 'percent' && ` (${pct(cart.discount.bp)})`}
                </button>
              }
              value={
                <span className="text-emerald-700">
                  − {money(totals.discount - totals.pointsValue)}
                </span>
              }
            />
          ) : (
            <div className="flex justify-between">
              <button
                onClick={() => setSheet('discount')}
                disabled={empty || billed}
                className="inline-flex items-center gap-1 font-semibold text-brand-600 disabled:opacity-40"
              >
                <Icon name="percent" size={14} /> {tr('Add discount')}
              </button>
            </div>
          )}
          <PointsRow
            order={order}
            points={totals.points}
            value={totals.pointsValue}
            locked={billed}
            onChanged={took}
          />
          {totals.serviceCharge > 0 && (
            <Row
              label={tr('Service charge ({0})', [pct(settings?.serviceChargeBp ?? 0)])}
              value={money(totals.serviceCharge)}
            />
          )}
          <Row
            label={`${settings?.taxLabel ?? tr('Tax')} (${pct(settings?.taxRateBp ?? 0)})${
              settings?.pricesIncludeTax ? ` ${tr('incl.')}` : ''
            }`}
            value={money(totals.tax)}
          />
          {cart.orderType === 'DELIVERY' && (
            <Row label={tr('Delivery')} value={money(totals.deliveryCharge)} />
          )}
        </dl>
        <div className="mt-3 flex items-baseline justify-between border-t border-dashed border-line pt-3">
          <span className="text-lg font-extrabold">{tr('Total')}</span>
          <span className="num text-[26px] font-extrabold tracking-tight" data-testid="cart-total">
            {money(totals.total)}
          </span>
        </div>

        {billed && order?.bill ? (
          <>
            <div className="mt-4 flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Icon name="billing" size={18} className="shrink-0" />
              <span className="flex-1">
                {tr('Bill')} <b>{order.bill.number}</b>{' '}
                {tr('printed. The order is locked; reopen the bill to add items.')}
              </span>
              <button
                onClick={() => printBill(order.bill!.id)}
                aria-label={tr('Reprint bill')}
                className="rounded-full p-2 hover:bg-amber-100"
              >
                <Icon name="printer" size={16} />
              </button>
            </div>
            <button
              onClick={() => setBillId(order.bill!.id)}
              className="mt-2.5 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 text-lg font-extrabold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.99]"
            >
              <Icon name="cash" size={20} /> {tr('Payment')}
              <span className="num">{money(order.bill.total)}</span>
            </button>
          </>
        ) : (
          <>
            <div className="mt-4 grid grid-cols-[auto_1fr] gap-2">
              <button
                disabled={empty || !!busy}
                onClick={() => save('hold')}
                title={tr('Park this order and start another')}
                className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border-2 border-line px-4 font-bold text-stone-700 transition hover:bg-sand active:scale-[.98] disabled:text-stone-300"
              >
                <Icon name="pause" size={16} /> {busy === 'hold' ? tr('Holding…') : tr('Hold')}
              </button>
              <button
                disabled={toSend === 0 || !!busy}
                onClick={() => save('kot')}
                className="flex min-h-12 items-center justify-center gap-2 rounded-2xl border-2 border-ink/85 font-bold transition hover:bg-ink hover:text-white active:scale-[.99] disabled:border-line disabled:text-stone-400 disabled:hover:bg-transparent"
              >
                <Icon name="chef" size={18} />
                {busy === 'kot'
                  ? tr('Sending…')
                  : toSend === 0 && saved.length
                    ? tr('All sent to kitchen')
                    : tr('Send to kitchen{0}', [toSend ? ` · ${toSend} new` : ''])}
              </button>
            </div>
            <button
              disabled={empty || !!busy}
              onClick={printTheBill}
              title={
                toSend ? tr('New items go to the kitchen first, then the bill prints') : undefined
              }
              className="mt-2.5 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 text-lg font-extrabold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.99] disabled:bg-stone-300 disabled:shadow-none"
            >
              <Icon name="printer" size={20} />
              {busy === 'bill' ? tr('Printing bill…') : tr('Print bill')}{' '}
              <span className="num">{money(totals.total)}</span>
            </button>
          </>
        )}
        <p className="mt-3 text-center text-xs text-muted">
          {tr('Cash · Card · Apple Pay · Google Pay')}
          {!empty && !cart.orderId && (
            <>
              {' · '}
              <button
                onClick={() => confirm(tr('Clear this order?')) && cart.clear()}
                className="font-semibold text-brand-600"
              >
                {tr('Clear order')}
              </button>
            </>
          )}
          {cart.orderId && !billed && (
            <>
              {' · '}
              <button onClick={() => setSheet('void')} className="font-semibold text-red-600">
                {tr('Void order')}
              </button>
            </>
          )}
        </p>
      </footer>

      {sheet === 'discount' && (
        <DiscountSheet
          current={cart.discount}
          subtotal={totals.subtotal}
          onApply={(d) => {
            void applyDiscount(d);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === 'table' && <TableSheet onClose={() => setSheet(null)} onSaved={took} />}
      {billId && (
        <BillSheet
          invoiceId={billId}
          onClose={() => setBillId(null)}
          onPaid={settled}
          onReopened={() => {
            void qc.invalidateQueries({ queryKey: ['order', cart.orderId] });
            void qc.invalidateQueries({ queryKey: ['orders'] });
            void qc.invalidateQueries({ queryKey: ['floor'] });
          }}
        />
      )}
      {sheet === 'void' && order && (
        <VoidOrderSheet
          order={order}
          onClose={() => setSheet(null)}
          onDone={(o) => {
            took(o);
            cart.clear();
            setSheet(null);
            toast({ text: tr('Order #{0} voided', [o.orderNo]), tone: 'success' });
          }}
        />
      )}
      {lineSheet && order && (
        <LineSheet
          order={order}
          line={order.items.find((i) => i.id === lineSheet.id) ?? lineSheet}
          canVoidSent={canVoid}
          onClose={() => setLineSheet(null)}
          onSaved={(o) => {
            took(o);
            setLineSheet(null);
          }}
        />
      )}
    </section>
  );
}

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex justify-between">
      <dt className="text-muted">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}

// ───────────────────────── Lines ─────────────────────────

function SavedLine({ line: l, onTap }: { line: OrderLine; onTap: () => void }) {
  const money = useMoney();
  const s = LINE_STATUS[l.status];
  const voided = l.status === 'VOIDED';
  const extras = l.contents.length ? l.contents : l.modifiers.map((m) => m.name);
  return (
    <li>
      <button
        onClick={onTap}
        className={`block w-full rounded-2xl border px-3 py-2 text-start transition hover:border-stone-300 ${
          l.status === 'READY'
            ? 'border-emerald-200 bg-emerald-50/60'
            : voided
              ? 'border-dashed border-red-200 bg-white opacity-70'
              : 'border-line bg-white'
        }`}
      >
        <div className="flex items-start gap-2.5">
          <span className="num mt-px font-extrabold text-brand-600">{l.quantity}×</span>
          <div className="min-w-0 flex-1">
            <p className={`leading-snug font-bold ${voided ? 'line-through' : ''}`}>
              {l.name}
              {l.variantName && (
                <span className="font-semibold text-muted"> ({l.variantName})</span>
              )}
            </p>
            {extras.length > 0 && <p className="text-xs text-muted">{extras.join(' · ')}</p>}
            {l.note && (
              <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-brand-700">
                <Icon name="note" size={12} /> {l.note}
              </p>
            )}
            {voided && l.voidReason && (
              <p className="text-xs font-medium text-red-600">
                {tr('Void:')} {l.voidReason}
              </p>
            )}
          </div>
          <div className="flex flex-col items-end gap-1">
            <span
              className={`num text-sm font-bold ${voided ? 'text-stone-400 line-through' : ''}`}
            >
              {money(l.unitPaisa * l.quantity)}
            </span>
            <span
              className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${s.cls}`}
            >
              {l.status === 'READY' && (
                <span className="size-1.5 animate-ping rounded-full bg-emerald-500" />
              )}
              {l.status === 'PREPARING' && <Icon name="flame" size={11} />}
              {tr(s.label)}
            </span>
          </div>
        </div>
      </button>
    </li>
  );
}

function DraftLine({
  line: l,
  flash,
  onEdit,
}: {
  line: CartLine;
  flash: boolean;
  onEdit: () => void;
}) {
  const money = useMoney();
  const setQuantity = useCart((s) => s.setQuantity);
  return (
    <li
      className={`rounded-2xl px-3 py-2.5 transition-colors duration-500 ${
        flash ? 'bg-brand-100' : 'bg-cream'
      }`}
    >
      <button onClick={onEdit} className="block w-full text-start">
        <div className="flex items-start justify-between gap-3">
          <p className="leading-snug font-bold">
            {l.name}
            {l.variantName && <span className="font-semibold text-muted"> ({l.variantName})</span>}
          </p>
          <p className="num shrink-0 font-bold">{money(l.unitPaisa * l.quantity)}</p>
        </div>
        {(l.modifiers.length > 0 || l.contents) && (
          <p className="mt-0.5 text-xs text-muted">
            {(l.contents ?? l.modifiers.map((m) => m.name)).join(' · ')}
          </p>
        )}
        {l.note && (
          <p className="mt-1 flex items-center gap-1 text-xs font-medium text-brand-700">
            <Icon name="note" size={12} /> {l.note}
          </p>
        )}
      </button>
      <div className="mt-1.5 flex items-center justify-between">
        <div className="flex items-center rounded-full bg-white ring-1 ring-line">
          <button
            aria-label={tr('One less {0}', [l.name])}
            onClick={() => setQuantity(l.key, l.quantity - 1)}
            className="flex size-8 items-center justify-center rounded-full text-ink hover:bg-sand active:scale-95"
          >
            <Icon name={l.quantity === 1 ? 'trash' : 'minus'} size={16} />
          </button>
          <span className="num w-7 text-center text-sm font-bold">{l.quantity}</span>
          <button
            aria-label={tr('One more {0}', [l.name])}
            onClick={() => setQuantity(l.key, l.quantity + 1)}
            className="flex size-8 items-center justify-center rounded-full text-ink hover:bg-sand active:scale-95"
          >
            <Icon name="plus" size={16} />
          </button>
        </div>
        <span className="num text-xs text-muted">
          {l.quantity > 1 && tr('{0} each', [money(l.unitPaisa)])}
        </span>
      </div>
    </li>
  );
}

/** A saved line: see where it is, mark it served, or void it with a reason. */
function LineSheet(props: {
  order: Order;
  line: OrderLine;
  canVoidSent: boolean;
  onClose: () => void;
  onSaved: (o: Order) => void;
}) {
  const { line: l } = props;
  const money = useMoney();
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState(l.quantity);
  const [busy, setBusy] = useState(false);
  const voided = l.status === 'VOIDED';
  const sent = l.status !== 'PENDING';
  // Once the kitchen has it, voiding takes the permission, or the PIN of someone who has it.
  const needsPin = sent && !props.canVoidSent;

  async function run(fn: () => Promise<Order | unknown>) {
    setBusy(true);
    try {
      if ((await fn()) === null) return; // PIN pad cancelled
      props.onSaved(await api<Order>(`/orders/${props.order.id}`));
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const s = LINE_STATUS[l.status];
  return (
    <Modal
      title={`${l.quantity}× ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`}
      subtitle={tr('Added by {0} · {1} ago{2}', [
        l.addedBy,
        since(l.createdAt),
        l.kotNo ? ` · KOT #${l.kotNo}` : '',
      ])}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        voided ? undefined : (
          <div className="flex gap-2">
            {l.status === 'READY' && l.kotId && (
              <button
                disabled={busy}
                onClick={() =>
                  run(() => patch(`/kots/${l.kotId}/items/${l.id}`, { status: 'SERVED' }))
                }
                className="min-h-13 flex-1 rounded-2xl bg-emerald-600 font-bold text-white disabled:opacity-50"
              >
                {tr('Mark served')}
              </button>
            )}
            <button
              disabled={busy || reason.trim().length < 3}
              onClick={() =>
                run(() =>
                  withApproval((approvalPin) =>
                    post(`/orders/${props.order.id}/items/${l.id}/void`, {
                      reason: reason.trim(),
                      quantity: qty,
                      approvalPin,
                    }),
                  ),
                )
              }
              className="min-h-13 flex-1 rounded-2xl bg-red-600 font-bold text-white disabled:bg-stone-300"
            >
              {tr('Void')} {qty} × {l.name.length > 16 ? tr('item') : l.name}
            </button>
          </div>
        )
      }
    >
      <div className="flex items-center justify-between rounded-2xl bg-cream px-4 py-3">
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${s.cls}`}>{tr(s.label)}</span>
        <span className="num font-bold">{money(l.unitPaisa * l.quantity)}</span>
      </div>
      {voided ? (
        <p className="mt-4 text-sm text-red-700">
          {tr('Voided by')} {l.voidedBy}: {l.voidReason}
        </p>
      ) : (
        <>
          {needsPin && (
            <p className="mt-4 flex gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
              <Icon name="lock" size={18} className="shrink-0" />
              {tr(
                'The kitchen already has this, so someone who may void food approves it with their PIN.',
              )}
            </p>
          )}
          <p className="mt-5 text-sm font-bold">{tr('Why is it being voided?')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {VOID_REASONS.map((r) => (
              <button
                key={r}
                onClick={() => setReason(r)}
                className={`min-h-10 rounded-full px-3.5 text-sm font-semibold ${
                  reason === r ? 'bg-ink text-white' : 'border border-line text-stone-700'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={tr('Or type a reason')}
            aria-label={tr('Void reason')}
            className={`${inputCls} mt-3`}
          />
          {l.quantity > 1 && (
            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm font-bold">{tr('How many?')}</span>
              <div className="flex items-center rounded-full bg-white p-1 ring-1 ring-line">
                <button
                  aria-label={tr('Void fewer')}
                  onClick={() => setQty((q) => Math.max(1, q - 1))}
                  className="flex size-10 items-center justify-center rounded-full hover:bg-sand"
                >
                  <Icon name="minus" />
                </button>
                <span className="num w-16 text-center font-bold">
                  {qty} {tr('of')} {l.quantity}
                </span>
                <button
                  aria-label={tr('Void more')}
                  onClick={() => setQty((q) => Math.min(l.quantity, q + 1))}
                  className="flex size-10 items-center justify-center rounded-full hover:bg-sand"
                >
                  <Icon name="plus" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function VoidOrderSheet(props: { order: Order; onClose: () => void; onDone: (o: Order) => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={tr('Void order #{0}?', [props.order.orderNo])}
      subtitle={tr('Every line is cancelled, the kitchen is told and the table is freed.')}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || reason.trim().length < 3}
          onClick={async () => {
            setBusy(true);
            try {
              const voided = await withApproval((approvalPin) =>
                post<Order>(`/orders/${props.order.id}/void`, {
                  reason: reason.trim(),
                  approvalPin,
                }),
              );
              if (voided) props.onDone(voided);
              else setBusy(false); // PIN pad cancelled
            } catch (e) {
              toast({ text: errorText(e), tone: 'error' });
              setBusy(false);
            }
          }}
          className="min-h-13 w-full rounded-2xl bg-red-600 text-lg font-bold text-white disabled:bg-stone-300"
        >
          {tr('Void the whole order')}
        </button>
      }
    >
      <div className="flex flex-wrap gap-2">
        {['Guests left', 'Duplicate order', 'Test order', 'Kitchen closed'].map((r) => (
          <button
            key={r}
            onClick={() => setReason(r)}
            className={`min-h-10 rounded-full px-3.5 text-sm font-semibold ${
              reason === r ? 'bg-ink text-white' : 'border border-line text-stone-700'
            }`}
          >
            {r}
          </button>
        ))}
      </div>
      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={tr('Or type a reason')}
        aria-label={tr('Void reason')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
  );
}

// ───────────────────────── Discount ─────────────────────────

function DiscountSheet(props: {
  current: Discount | null;
  subtotal: number;
  onApply: (d: Discount | null) => void;
  onClose: () => void;
}) {
  const money = useMoney();
  const mayDiscount = useCan('discount.apply');
  const [kind, setKind] = useState<Discount['kind']>(props.current?.kind ?? 'percent');
  const [text, setText] = useState(
    props.current?.kind === 'flat'
      ? String(props.current.paisa / 100)
      : props.current?.kind === 'percent'
        ? String(props.current.bp / 100)
        : '',
  );

  let discount: Discount | null = null;
  let problem: string | null = null;
  try {
    if (text.trim()) {
      if (kind === 'percent') {
        const bp = rupeesToPaisa(text); // "12.5" -> 1250, same two-decimal maths
        if (bp > 10000) problem = 'A discount cannot be more than 100%';
        else discount = { kind, bp };
      } else {
        const paisa = rupeesToPaisa(text);
        if (paisa > props.subtotal) problem = `More than the subtotal of ${money(props.subtotal)}`;
        else discount = { kind, paisa };
      }
    }
  } catch {
    problem = 'Type a number, like 10 or 250';
  }

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'];
  return (
    <Modal
      title={tr('Discount')}
      subtitle={
        mayDiscount
          ? tr('Given under your name.')
          : tr('Someone who may give discounts approves it with their PIN on this till.')
      }
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <div className="flex gap-2">
          {props.current && (
            <button
              onClick={() => props.onApply(null)}
              className="rounded-2xl px-4 font-semibold text-red-600 hover:bg-red-50"
            >
              {tr('Remove')}
            </button>
          )}
          <button
            disabled={!discount}
            onClick={() => props.onApply(discount)}
            className="min-h-13 flex-1 rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
          >
            {tr('Apply discount')}
          </button>
        </div>
      }
    >
      <div className="grid grid-cols-2 rounded-full bg-sand p-1">
        {(['percent', 'flat'] as const).map((k) => (
          <button
            key={k}
            onClick={() => {
              setKind(k);
              setText('');
            }}
            className={`min-h-10 rounded-full text-sm font-bold ${kind === k ? 'bg-ink text-white' : 'text-muted'}`}
          >
            {k === 'percent' ? tr('Percent %') : tr('Amount')}
          </button>
        ))}
      </div>
      {kind === 'percent' && (
        <div className="mt-4 grid grid-cols-4 gap-2">
          {['5', '10', '15', '20'].map((p) => (
            <button
              key={p}
              onClick={() => setText(p)}
              className={`min-h-12 rounded-2xl font-bold ${text === p ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-700'}`}
            >
              {p}%
            </button>
          ))}
        </div>
      )}
      <div className="mt-4 rounded-2xl bg-cream px-4 py-3 text-end">
        <p className="num text-3xl font-extrabold" aria-label={tr('Discount entered')}>
          {kind === 'flat' && (
            <span className="me-1 text-lg text-muted">{money(0).split(' ')[0]}</span>
          )}
          {text || '0'}
          {kind === 'percent' && '%'}
        </p>
        <p className={`text-sm ${problem ? 'text-red-600' : 'text-emerald-700'}`}>
          {problem ??
            (discount
              ? tr('Saves {0}', [
                  money(
                    discount.kind === 'flat'
                      ? discount.paisa
                      : Math.round((props.subtotal * discount.bp) / 10000),
                  ),
                ])
              : ' ')}
        </p>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {keys.map((k) => (
          <button
            key={k}
            onClick={() => setText((t) => (k === '⌫' ? t.slice(0, -1) : (t + k).slice(0, 8)))}
            className="min-h-13 rounded-2xl bg-sand text-xl font-semibold active:bg-brand-100"
          >
            {k}
          </button>
        ))}
      </div>
    </Modal>
  );
}

// ───────────────────────── Table ─────────────────────────

// Same colours as the live table map (components/pos/FloorView.tsx).
const STATUS = {
  FREE: { label: tr('Free'), cls: 'border-emerald-300 bg-emerald-50 text-emerald-800' },
  OCCUPIED: { label: tr('Occupied'), cls: 'border-red-300 bg-red-50 text-red-700' },
  RESERVED: { label: tr('Reserved'), cls: 'border-blue-300 bg-blue-50 text-blue-800' },
  BILL_PRINTED: { label: tr('Bill out'), cls: 'border-amber-300 bg-amber-50 text-amber-800' },
} as const;

/**
 * Pick a table. A free table seats a new order; a busy one opens its order so more can be
 * added to it (any new items on the till go with them). On a saved order this moves it.
 */
function TableSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (o: Order) => void }) {
  const floor = useFloor();
  const { table, guests, setTable, orderId, attach } = useCart();
  const [areaId, setAreaId] = useState<string | null>(null);
  const [pick, setPick] = useState(table);
  const [count, setCount] = useState(guests);
  const [busy, setBusy] = useState(false);
  const area = floor.data?.find((a) => a.id === areaId) ?? floor.data?.[0];
  const allTables = floor.data?.flatMap((a) => a.tables) ?? [];
  const picked = allTables.find((t) => t.id === pick?.id);
  const joining = !orderId && picked?.order;
  const moving = orderId && pick && pick.id !== table?.id;

  async function confirmPick() {
    if (!pick) return;
    setBusy(true);
    try {
      if (orderId) {
        const o = await patch<Order>(`/orders/${orderId}`, {
          ...(moving && { tableId: pick.id }),
          guests: count,
        });
        onSaved(o);
        if (moving) toast({ text: tr('Moved to table {0}', [pick.label]), tone: 'success' });
      } else if (picked?.order) {
        const o = await api<Order>(`/orders/${picked.order.id}`);
        onSaved(o);
        attach(o);
      } else setTable(pick, count);
      onClose();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={orderId ? tr('Table and guests') : tr('Choose a table')}
      subtitle={orderId ? tr('Pick a free table to move this order.') : undefined}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <div className="flex items-center gap-4">
          {!joining && (
            <div className="flex items-center rounded-full bg-white p-1 ring-1 ring-line">
              <button
                aria-label={tr('Fewer guests')}
                onClick={() => setCount((c) => Math.max(1, c - 1))}
                className="flex size-11 items-center justify-center rounded-full hover:bg-sand"
              >
                <Icon name="minus" />
              </button>
              <span className="num w-20 text-center font-bold">
                {count} {tr('guests')}
              </span>
              <button
                aria-label={tr('More guests')}
                onClick={() => setCount((c) => Math.min(50, c + 1))}
                className="flex size-11 items-center justify-center rounded-full hover:bg-sand"
              >
                <Icon name="plus" />
              </button>
            </div>
          )}
          <button
            disabled={!pick || busy}
            onClick={confirmPick}
            className="min-h-13 flex-1 rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
          >
            {!pick
              ? tr('Pick a table')
              : joining
                ? tr("Open {0}'s order #{1}", [pick.label, picked!.order!.orderNo])
                : moving
                  ? tr('Move to {0}', [pick.label])
                  : orderId
                    ? tr('Save')
                    : tr('Seat at {0}', [pick.label])}
          </button>
        </div>
      }
    >
      <div className="flex gap-2">
        {floor.data?.map((a) => (
          <button
            key={a.id}
            onClick={() => setAreaId(a.id)}
            className={`min-h-10 rounded-full px-4 text-sm font-bold ${a.id === area?.id ? 'bg-ink text-white' : 'border border-line text-muted'}`}
          >
            {a.name}
          </button>
        ))}
        <span className="ms-auto hidden items-center gap-3 text-xs font-semibold text-muted sm:flex">
          <Dot cls="bg-emerald-400" /> {tr('Free')} <Dot cls="bg-red-400" /> {tr('Occupied')}
          <Dot cls="bg-blue-400" /> {tr('Reserved')} <Dot cls="bg-amber-400" /> {tr('Bill out')}
        </span>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-4">
        {area?.tables.map((t) => {
          const s = STATUS[t.state];
          const on = pick?.id === t.id;
          const mine = t.id === table?.id;
          // A saved order can only move to a free table.
          const blocked = !!orderId && !mine && !!t.order;
          return (
            <button
              key={t.id}
              disabled={blocked}
              onClick={() => setPick({ id: t.id, label: t.label })}
              className={`relative flex min-h-24 flex-col items-center justify-center rounded-2xl border-2 px-1 transition active:scale-[.97] disabled:opacity-40 ${s.cls} ${
                on ? 'ring-4 ring-ink/80 ring-offset-2' : ''
              }`}
            >
              <span className="text-lg font-extrabold">{tr(t.label)}</span>
              {t.order ? (
                <>
                  <span className="text-xs font-bold">
                    #{t.order.orderNo} · {t.order.guests ?? '–'} {tr('guests')}
                  </span>
                  <span className="text-[11px] font-medium opacity-80">
                    {t.order.waiter.split(' ')[0]} · {since(t.order.since)}
                  </span>
                </>
              ) : (
                <span className="text-xs font-semibold">
                  {tr(s.label)} · {t.capacity} {tr('seats')}
                </span>
              )}
              {t.order && t.order.readyCount > 0 && (
                <span className="absolute -top-2 -end-2 flex h-6 animate-pop items-center gap-1 rounded-full bg-emerald-600 px-2 text-[11px] font-bold text-white shadow">
                  <Icon name="bell" size={11} /> {t.order.readyCount} {tr('ready')}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {joining && (
        <p className="mt-4 rounded-2xl bg-brand-50 p-3 text-sm text-brand-800">
          {pick!.label} {tr('already has order #')}
          {picked!.order!.orderNo} {tr('from')} {picked!.order!.waiter}
          {tr('. Opening it keeps the items on your till: send them and they join that order.')}
        </p>
      )}
      {floor.data?.length === 0 && <p className="text-muted">{tr('No tables set up yet.')}</p>}
    </Modal>
  );
}

const Dot = ({ cls }: { cls: string }) => <span className={`size-2 rounded-full ${cls}`} />;
