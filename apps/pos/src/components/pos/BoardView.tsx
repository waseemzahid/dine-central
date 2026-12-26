import type { BoardStage } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api, post } from '../../lib/api';
import { useCanPay, waNumber, withApproval, type Invoice } from '../../lib/billing';
import { clock, useBoard, type BoardOrder, type Rider } from '../../lib/board';
import { useCart } from '../../lib/cart';
import { useMoney } from '../../lib/menu';
import { since, type Order } from '../../lib/orders';
import { printBill } from '../../lib/print';
import { useSession } from '../../lib/session';
import { Icon } from '../icons';
import { Modal } from '../ui';
import { BillSheet } from './BillSheet';
import { CashDrawerSheet } from './CashDrawerSheet';
import { AllergyNote, dueLabel } from './GuestPanel';
import { MoneyPad, paisaText, typedPaisa } from './MoneyPad';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

const COLUMNS: { stage: BoardStage; label: string; dot: string }[] = [
  { stage: 'NEW', label: tr('New'), dot: 'bg-blue-500' },
  { stage: 'PREPARING', label: tr('Preparing'), dot: 'bg-amber-500' },
  { stage: 'READY', label: tr('Ready'), dot: 'bg-emerald-500' },
  { stage: 'ON_THE_WAY', label: tr('On the way'), dot: 'bg-violet-500' },
  { stage: 'DELIVERED', label: tr('Delivered'), dot: 'bg-stone-400' },
];

/**
 * Takeaway and delivery on one live board (Days 21–22). The first three columns follow the
 * kitchen's ticket by themselves; from Ready on, staff send orders out and hand them over.
 */
export function BoardView(props: {
  onOpened: () => void;
  onNew: (type: 'DELIVERY' | 'TAKEAWAY') => void;
}) {
  const board = useBoard();
  const qc = useQueryClient();
  const [kind, setKind] = useState<'ALL' | 'TAKEAWAY' | 'DELIVERY'>('ALL');
  const [billId, setBillId] = useState<string | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000); // "12 min" and late marks
    return () => clearInterval(t);
  }, []);
  const orders = (board.data?.orders ?? []).filter((o) => kind === 'ALL' || o.type === kind);
  const riders = board.data?.riders ?? [];
  const rider = riders.find((r) => r.id === settling);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-[26px] font-extrabold tracking-tight">{tr('Takeaway & delivery')}</h1>
          <p className="text-sm text-muted">{tr('Moves by itself as the kitchen works')}</p>
        </div>
        <div role="tablist" className="ms-auto flex rounded-full bg-sand p-1">
          {(
            [
              ['ALL', 'All'],
              ['DELIVERY', 'Delivery'],
              ['TAKEAWAY', 'Takeaway'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={kind === id}
              onClick={() => setKind(id)}
              className={`min-h-10 rounded-full px-4 text-sm font-bold ${kind === id ? 'bg-ink text-white' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          onClick={() => props.onNew('TAKEAWAY')}
          className="flex min-h-11 items-center gap-1.5 rounded-full border-2 border-ink/85 px-4 text-sm font-bold hover:bg-ink hover:text-white"
        >
          <Icon name="bag" size={16} /> {tr('Takeaway')}
        </button>
        <button
          onClick={() => props.onNew('DELIVERY')}
          className="flex min-h-11 items-center gap-1.5 rounded-full bg-brand-600 px-4 text-sm font-bold text-white shadow-ember hover:bg-brand-700"
        >
          <Icon name="phone" size={16} /> {tr('Phone order')}
        </button>
      </div>

      <RiderBar riders={riders} onSettle={setSettling} />

      <div className="-mx-1 mt-3 grid min-h-0 flex-1 auto-cols-[minmax(218px,1fr)] grid-flow-col gap-3 overflow-x-auto px-1 pb-4">
        {COLUMNS.map((c) => {
          const list = orders.filter((o) => o.stage === c.stage);
          // Finished ones newest first; the others oldest first, as they should leave.
          const shown = c.stage === 'DELIVERED' ? [...list].reverse().slice(0, 30) : list;
          return (
            <section
              key={c.stage}
              aria-label={c.label}
              className="flex min-h-0 flex-col rounded-3xl bg-sand/70 p-2.5"
            >
              <h2 className="flex items-center gap-2 px-1.5 pt-1 pb-2.5 text-sm font-extrabold">
                <span className={`size-2.5 rounded-full ${c.dot}`} />
                {tr(c.label)}
                <span className="num ms-auto rounded-full bg-white px-2 text-xs">
                  {list.length}
                </span>
              </h2>
              <ul className="min-h-0 flex-1 space-y-2.5 overflow-y-auto">
                {board.isLoading && <li className="h-32 animate-pulse rounded-2xl bg-white" />}
                {shown.map((o) => (
                  <Card
                    key={o.id}
                    order={o}
                    riders={riders}
                    onOpened={props.onOpened}
                    onBill={setBillId}
                  />
                ))}
              </ul>
            </section>
          );
        })}
      </div>

      {billId && (
        <BillSheet
          invoiceId={billId}
          onClose={() => setBillId(null)}
          onPaid={(inv: Invoice) => {
            if (useCart.getState().orderId === inv.orderId) useCart.getState().clear();
            void qc.invalidateQueries({ queryKey: ['board'] });
            void qc.invalidateQueries({ queryKey: ['orders'] });
          }}
          onReopened={() => void qc.invalidateQueries({ queryKey: ['board'] })}
        />
      )}
      {rider && <SettleSheet rider={rider} onClose={() => setSettling(null)} />}
    </div>
  );
}

// ───────────────────────── One order ─────────────────────────

function Card(props: {
  order: BoardOrder;
  riders: Rider[];
  onOpened: () => void;
  onBill: (invoiceId: string) => void;
}) {
  const o = props.order;
  const money = useMoney();
  const qc = useQueryClient();
  const canPay = useCanPay();
  const restaurant = useSession((s) => s.session?.restaurant.name);
  const [busy, setBusy] = useState(false);
  const delivery = o.type === 'DELIVERY';
  const inHouse = o.stage === 'NEW' || o.stage === 'PREPARING' || o.stage === 'READY';
  const late = inHouse && o.dueAt !== null && new Date(o.dueAt).getTime() < Date.now();

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      void qc.invalidateQueries({ queryKey: ['board'] });
      setBusy(false);
    }
  }
  const act = (path: string, body: object = {}) => post(`/delivery/orders/${o.id}/${path}`, body);

  /** An order without a bill opens on the till; one with a bill shows the bill. */
  const open = () =>
    run(async () => {
      if (o.bill) return props.onBill(o.bill.id);
      const cart = useCart.getState();
      if (cart.lines.length && cart.orderId !== o.id) {
        toast('Send or clear the items on the till first');
        return;
      }
      const full = await api<Order>(`/orders/${o.id}`);
      qc.setQueryData(['order', full.id], full);
      cart.attach(full);
      props.onOpened();
    });

  const takePayment = () =>
    run(async () => {
      const inv = await post<Invoice>(`/orders/${o.id}/bill`, {});
      qc.setQueryData(['invoice', inv.id], inv);
      props.onBill(inv.id);
    });

  const sendOut = () =>
    run(async () => {
      const r = await post<{ invoiceId: string; rider: { name: string } }>(
        `/delivery/orders/${o.id}/dispatch`,
        {},
      );
      toast({
        text: tr('#{0} left with {1}{2}', [
          o.orderNo,
          r.rider.name,
          o.balance ? ` · collects ${money(o.balance)}` : '',
        ]),
        tone: 'success',
        action: { label: tr('Print bill'), onClick: () => void printBill(r.invoiceId) },
      });
    });

  const message = `Hello${o.customerName ? ` ${o.customerName}` : ''}, your order #${o.orderNo} from ${restaurant} is ready for pickup.`;
  const main =
    'flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl text-sm font-bold disabled:opacity-40';
  const strong = `${main} bg-brand-600 text-white shadow-ember hover:bg-brand-700`;
  const quiet = `${main} border border-line hover:bg-sand`;

  return (
    <li
      aria-label={tr('Order {0}', [o.orderNo])}
      className={`rounded-2xl border bg-white p-3 shadow-card ${late ? 'border-red-400 ring-2 ring-red-100' : 'border-line'}`}
    >
      <button onClick={open} disabled={busy} className="block w-full text-start">
        <span className="flex items-center gap-1.5">
          <Icon name={delivery ? 'delivery' : 'bag'} size={16} className="text-brand-600" />
          <span className="font-extrabold">#{o.orderNo}</span>
          <span className={`num ms-auto text-xs font-bold ${late ? 'text-red-600' : 'text-muted'}`}>
            {o.stage === 'DELIVERED'
              ? clock(o.deliveredAt ?? o.createdAt)
              : late
                ? tr('Late · {0}', [dueLabel(o.dueAt)])
                : o.dueAt
                  ? tr('By {0}', [dueLabel(o.dueAt)])
                  : since(o.createdAt)}
          </span>
        </span>
        <span className="mt-1 block truncate text-sm font-bold">
          {o.customerName ?? (delivery ? tr('Delivery') : tr('Takeaway'))}
        </span>
        {o.customerPhone && <span className="num block text-xs text-muted">{o.customerPhone}</span>}
        {delivery && <span className="line-clamp-2 text-xs text-muted">{o.customerAddress}</span>}
        <span className="mt-1.5 line-clamp-2 text-xs">{o.items.join(', ')}</span>
        <span className="mt-1.5 flex items-center justify-between text-sm">
          <span className="num font-extrabold">{money(o.total)}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${o.balance ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}`}
          >
            {o.balance
              ? o.balance < o.total
                ? tr('{0} due', [money(o.balance)])
                : tr('Not paid')
              : tr('Paid')}
          </span>
        </span>
      </button>
      {o.allergies && inHouse && <AllergyNote text={o.allergies} className="mt-2 py-1.5 text-xs" />}

      <div className="mt-2.5 space-y-1.5">
        {delivery && inHouse && (
          <>
            <select
              value={o.rider?.id ?? ''}
              disabled={busy}
              aria-label={tr('Rider for order {0}', [o.orderNo])}
              onChange={(e) => run(() => act('rider', { riderId: e.target.value || null }))}
              className="min-h-10 w-full rounded-xl border border-line bg-white px-2 text-sm font-semibold"
            >
              <option value="">{tr('Choose a rider')}</option>
              {props.riders.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.out ? tr(' · {0} out', [r.out]) : ''}
                </option>
              ))}
            </select>
            <button
              disabled={busy || !o.rider}
              onClick={sendOut}
              className={o.stage === 'READY' ? strong : quiet}
            >
              <Icon name="send" size={15} /> {tr('Send out')}
            </button>
          </>
        )}
        {o.stage === 'ON_THE_WAY' && (
          <>
            <p className="text-xs text-muted">
              <b className="text-ink">{o.rider?.name}</b> {tr('left')} {since(o.dispatchedAt!)}{' '}
              {tr('ago')}
            </p>
            <button
              disabled={busy}
              onClick={() => run(() => act('deliver', { collectedCash: o.balance > 0 }))}
              className={strong}
            >
              <Icon name="check" size={15} />
              {o.balance ? tr('Delivered · {0} cash', [money(o.balance)]) : tr('Delivered')}
            </button>
          </>
        )}
        {!delivery && o.stage === 'READY' && (
          <>
            {o.balance ? (
              canPay && (
                <button disabled={busy} onClick={takePayment} className={strong}>
                  <Icon name="cash" size={15} /> {tr('Take payment')}
                </button>
              )
            ) : (
              <button disabled={busy} onClick={() => run(() => act('deliver'))} className={strong}>
                <Icon name="check" size={15} /> {tr('Handed over')}
              </button>
            )}
            {o.customerPhone && (
              <a
                href={`https://wa.me/${waNumber(o.customerPhone)}?text=${encodeURIComponent(message)}`}
                target="_blank"
                rel="noreferrer"
                className={quiet}
              >
                <Icon name="message" size={15} /> {tr('Tell the guest')}
              </a>
            )}
          </>
        )}
        {o.stage === 'DELIVERED' && o.rider && o.dispatchedAt && o.deliveredAt && (
          <p className="text-xs text-muted">
            {o.rider.name} {tr('· out')} {clock(o.dispatchedAt)}
            {tr(', there')} {clock(o.deliveredAt)}
          </p>
        )}
        {(o.stage === 'ON_THE_WAY' || o.stage === 'DELIVERED') && (
          <button
            disabled={busy}
            onClick={() => run(() => act('back'))}
            className="flex min-h-8 w-full items-center justify-center gap-1 text-xs font-semibold text-muted hover:text-ink"
          >
            <Icon name="undo" size={13} />
            {o.stage === 'ON_THE_WAY' ? tr('It has not left yet') : tr('Not delivered after all')}
          </button>
        )}
      </div>
    </li>
  );
}

// ───────────────────────── Riders and their cash (Day 22) ─────────────────────────

function RiderBar({ riders, onSettle }: { riders: Rider[]; onSettle: (id: string) => void }) {
  const money = useMoney();
  const canPay = useCanPay();
  if (!riders.length)
    return (
      <p className="mt-3 rounded-2xl bg-white px-4 py-2.5 text-sm text-muted">
        {tr('No riders yet. An owner or manager adds them in Back office → Delivery.')}
      </p>
    );
  return (
    <ul className="mt-3 flex flex-wrap gap-2" aria-label={tr('Riders')}>
      {riders.map((r) => (
        <li
          key={r.id}
          className="flex items-center gap-3 rounded-2xl border border-line bg-white py-1.5 pe-1.5 ps-4 text-sm"
        >
          <span>
            <b>{r.name}</b>
            <span className="text-muted"> · {r.out ? tr('{0} out', [r.out]) : tr('here')}</span>
          </span>
          {r.held > 0 ? (
            <button
              disabled={!canPay}
              onClick={() => onSettle(r.id)}
              className="num min-h-9 rounded-xl bg-amber-100 px-3 font-bold text-amber-900 enabled:hover:bg-amber-200"
            >
              {tr('Holds')} {money(r.held)}
              {canPay && tr(' · settle')}
            </button>
          ) : (
            <span className="pe-3 text-xs text-muted">{tr('no cash')}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function SettleSheet({ rider, onClose }: { rider: Rider; onClose: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const counted = typedPaisa(text);
  const diff = counted === null ? 0 : counted - rider.held;

  async function settle() {
    if (counted === null) return;
    setBusy(true);
    try {
      const done = await withApproval((approvalPin) =>
        post(`/delivery/riders/${rider.id}/settle`, { expected: rider.held, counted, approvalPin }),
      );
      if (done) {
        toast({ text: tr('{0} handed in {1}', [rider.name, money(counted)]), tone: 'success' });
        onClose();
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_SHIFT') setDrawer(true);
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      void qc.invalidateQueries({ queryKey: ['board'] });
      void qc.invalidateQueries({ queryKey: ['shift'] });
      setBusy(false);
    }
  }

  if (drawer) return <CashDrawerSheet onClose={() => setDrawer(false)} />;
  return (
    <Modal
      title={tr('{0} hands in cash', [rider.name])}
      subtitle={tr('{0} deliver{1} paid in cash. Count it with them.', [
        rider.heldOrders,
        rider.heldOrders === 1 ? 'y' : 'ies',
      ])}
      onClose={onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || counted === null}
          onClick={settle}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
        >
          {tr('Put')} {money(counted ?? 0)} {tr('in the drawer')}
        </button>
      }
    >
      <div className="mb-3 flex justify-between rounded-2xl bg-cream px-4 py-3">
        <span>
          <span className="block text-xs font-semibold text-muted">{tr('Should be')}</span>
          <span className="num text-xl font-extrabold">{money(rider.held)}</span>
        </span>
        <span className="text-end">
          <span className="block text-xs font-semibold text-muted">{tr('Counted')}</span>
          <span className="num text-xl font-extrabold">
            {counted === null ? '—' : money(counted)}
          </span>
        </span>
      </div>
      <MoneyPad
        value={text}
        onChange={setText}
        quick={[{ label: tr('Exact'), value: paisaText(rider.held) }]}
      />
      {counted !== null && diff !== 0 && (
        <p
          role="alert"
          className={`mt-3 rounded-2xl p-3 text-sm font-semibold ${diff < 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}
        >
          {money(Math.abs(diff))}{' '}
          {diff < 0 ? tr('short. A manager must approve it') : tr('too much')}
          {tr('. It is written down with')} {rider.name}
          {tr("'s name.")}
        </p>
      )}
    </Modal>
  );
}
