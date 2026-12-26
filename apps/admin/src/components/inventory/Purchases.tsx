import {
  UNIT_INFO,
  fromBase,
  waNumber,
  rupeesToPaisa,
  showAmount,
  toBase,
  valueOf,
  type PurchaseStatus,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, del, patch, post } from '../../lib/api';
import { toRupeesText, useMoney } from '../../lib/menuData';
import { Icon } from '../icons';
import { Field, Modal, btn, inputBase, inputCls } from '../ui';
import {
  isLate,
  showDate,
  useRun,
  useStock,
  useSuppliers,
  type PurchaseOrder,
  type Receipt,
  type StockItem,
  type Supplier,
} from './data';
import { tr } from '../../lib/i18n';

const STATUS: Record<PurchaseStatus, { label: string; cls: string }> = {
  ORDERED: { label: tr('Ordered'), cls: 'bg-blue-100 text-blue-700' },
  PARTIAL: { label: tr('Partly here'), cls: 'bg-amber-100 text-amber-800' },
  RECEIVED: { label: tr('Received'), cls: 'bg-emerald-100 text-emerald-700' },
  CANCELLED: { label: tr('Cancelled'), cls: 'bg-sand text-muted' },
};
const isOpen = (o: PurchaseOrder) => o.status === 'ORDERED' || o.status === 'PARTIAL';

export type Dialog =
  | { kind: 'order'; order?: PurchaseOrder }
  | { kind: 'receive'; order?: PurchaseOrder }
  | { kind: 'supplier'; supplier?: Supplier }
  | null;

/** Suppliers, purchase orders and goods received (Day 25). */
export function Purchases({
  dialog,
  setDialog,
}: {
  dialog: Dialog;
  setDialog: (d: Dialog) => void;
}) {
  const money = useMoney();
  const { run, error, busy } = useRun();
  const stock = useStock();
  const suppliers = useSuppliers();
  const orders = useQuery({
    queryKey: ['inventory', 'orders'],
    queryFn: () => api<PurchaseOrder[]>('/purchasing/orders'),
  });
  const receipts = useQuery({
    queryKey: ['inventory', 'receipts'],
    queryFn: () => api<Receipt[]>('/purchasing/receipts'),
  });
  const failed = stock.error ?? suppliers.error ?? orders.error ?? receipts.error;
  if (failed) return <p className="text-red-600">{(failed as Error).message}</p>;
  if (!stock.data || !suppliers.data || !orders.data || !receipts.data)
    return <div className="h-64 animate-pulse rounded-2xl bg-sand" />;
  // What is still coming first, then the rest, newest first.
  const list = [...orders.data].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
  const close = () => setDialog(null);
  const coming = new Set(
    list
      .filter(isOpen)
      .flatMap((o) => o.lines.filter((l) => l.received < l.quantity).map((l) => l.ingredientId)),
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="me-auto text-lg font-bold">{tr('Purchase orders')}</h2>
        <button onClick={() => setDialog({ kind: 'receive' })} className={btn.secondary}>
          {tr('Receive without an order')}
        </button>
        <button
          disabled={!suppliers.data.length}
          title={suppliers.data.length ? undefined : tr('Add a supplier first')}
          onClick={() => setDialog({ kind: 'order' })}
          className={btn.primary}
        >
          <Icon name="plus" size={16} /> {tr('New order')}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {list.length === 0 && (
        <p className="py-8 text-center text-muted">
          {suppliers.data.length
            ? tr('No orders yet.')
            : tr('Add a supplier below, then make your first order.')}
        </p>
      )}
      <ul className="num mt-3 space-y-3">
        {list.map((o) => (
          <li key={o.id} className="rounded-2xl border border-line p-4 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <b className="text-base">
                {tr('PO-')}
                {o.poNo}
              </b>
              <span className="font-semibold">{o.supplier.name}</span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS[o.status].cls}`}
              >
                {tr(STATUS[o.status].label)}
              </span>
              {o.expectedOn && isOpen(o) && (
                <span className={isLate(o) ? 'font-bold text-red-600' : 'text-muted'}>
                  {isLate(o) ? tr('late, was due') : tr('due')} {showDate(o.expectedOn)}
                </span>
              )}
              <b className="ms-auto text-base">{money(o.totalPaisa)}</b>
            </div>
            <p className="mt-1.5 text-muted">
              {o.lines
                .map((l) => {
                  const amount = showAmount(toBase(l.quantity, l.unit), l.unit);
                  return o.status === 'PARTIAL' && l.received < l.quantity
                    ? `${l.name} ${showAmount(toBase(l.received, l.unit), l.unit)} of ${amount}`
                    : `${l.name} ${amount}`;
                })
                .join(' · ')}
            </p>
            <p className="mt-1 text-xs text-muted">
              {showDate(o.createdAt)} {tr('by')} {o.by}
              {o.receipts.length > 0 &&
                ` · ${o.receipts.map((r) => `GRN-${r.grnNo}`).join(', ')}: ${money(o.receivedPaisa)}`}
              {o.note && ` · ${o.note}`}
            </p>
            {isOpen(o) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setDialog({ kind: 'receive', order: o })}
                  className="rounded-full bg-ink px-4 py-2 font-semibold text-white"
                >
                  {tr('Receive')}
                </button>
                {o.supplier.phone && (
                  <a
                    href={whatsapp(o, money)}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-full border border-line px-4 py-2 font-semibold hover:bg-sand"
                  >
                    {tr('Send on WhatsApp')}
                  </a>
                )}
                {o.status === 'ORDERED' ? (
                  <>
                    <button
                      onClick={() => setDialog({ kind: 'order', order: o })}
                      className="rounded-full px-4 py-2 font-semibold text-muted hover:bg-sand"
                    >
                      {tr('Edit')}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        confirm(tr('Cancel PO-{0}?', [o.poNo])) &&
                        void run(() => post(`/purchasing/orders/${o.id}/cancel`, {}))
                      }
                      className="rounded-full px-4 py-2 font-semibold text-muted hover:text-red-600"
                    >
                      {tr('Cancel order')}
                    </button>
                  </>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() =>
                      confirm(tr('Close PO-{0}? The rest is no longer expected.', [o.poNo])) &&
                      void run(() => post(`/purchasing/orders/${o.id}/close`, {}))
                    }
                    className="rounded-full px-4 py-2 font-semibold text-muted hover:bg-sand"
                  >
                    {tr('The rest is not coming')}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      <h2 className="mt-8 text-lg font-bold">{tr('Goods received')}</h2>
      {receipts.data.length === 0 && <p className="py-4 text-muted">{tr('Nothing yet.')}</p>}
      <ul className="num divide-y divide-line text-sm">
        {receipts.data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-baseline gap-x-3 py-2.5">
            <b className="w-16">
              {tr('GRN-')}
              {r.grnNo}
            </b>
            <span className="w-24 text-muted">{showDate(r.createdAt)}</span>
            <span className="min-w-52 flex-1">
              <b>{r.supplier ?? tr('Market')}</b>
              {r.poNo && (
                <span className="text-muted">
                  {' '}
                  {tr('· PO-')}
                  {r.poNo}
                </span>
              )}
              {r.billNo && (
                <span className="text-muted">
                  {' '}
                  {tr('· bill')} {r.billNo}
                </span>
              )}
              <span className="block text-muted">
                {r.lines
                  .map(
                    (l) =>
                      `${l.name} ${showAmount(toBase(l.quantity, l.unit), l.unit)}${l.expiresOn ? ` (until ${showDate(l.expiresOn)})` : ''}`,
                  )
                  .join(' · ')}
              </span>
            </span>
            <b>{money(r.totalPaisa)}</b>
          </li>
        ))}
      </ul>

      <div className="mt-8 flex items-center gap-3">
        <h2 className="me-auto text-lg font-bold">{tr('Suppliers')}</h2>
        <button onClick={() => setDialog({ kind: 'supplier' })} className={btn.secondary}>
          <Icon name="plus" size={16} /> {tr('Add supplier')}
        </button>
      </div>
      {suppliers.data.length === 0 && <p className="py-4 text-muted">{tr('No suppliers yet.')}</p>}
      <ul className="num divide-y divide-line text-sm">
        {suppliers.data.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <b>{s.name}</b>
              <span className="block truncate text-muted">
                {[s.phone, s.address, s.notes].filter(Boolean).join(' · ') || tr('No details')}
              </span>
            </span>
            <span className="text-end">
              <b>{money(s.boughtPaisa)}</b>
              <span className="block text-xs text-muted">
                {s.lastAt ? tr('last {0}', [showDate(s.lastAt)]) : tr('nothing bought yet')}
              </span>
            </span>
            <button
              aria-label={tr('Edit {0}', [s.name])}
              onClick={() => setDialog({ kind: 'supplier', supplier: s })}
              className="rounded-full p-2 text-muted hover:bg-sand hover:text-ink"
            >
              <Icon name="pencil" size={16} />
            </button>
          </li>
        ))}
      </ul>

      {dialog?.kind === 'order' && (
        <OrderForm
          order={dialog.order}
          items={stock.data.items}
          suppliers={suppliers.data}
          coming={coming}
          onClose={close}
        />
      )}
      {dialog?.kind === 'receive' && (
        <ReceiveForm
          order={dialog.order}
          items={stock.data.items}
          suppliers={suppliers.data}
          onClose={close}
        />
      )}
      {dialog?.kind === 'supplier' && <SupplierForm supplier={dialog.supplier} onClose={close} />}
    </>
  );
}

/** Opens WhatsApp with the order written out; the person still presses send. */
function whatsapp(o: PurchaseOrder, money: (p: number) => string) {
  const phone = waNumber(o.supplier.phone);
  const text = [
    `Order PO-${o.poNo}`,
    ...o.lines.map(
      (l) =>
        `- ${l.name}: ${showAmount(toBase(l.quantity, l.unit), l.unit)} at ${money(l.costPaisa)} ${l.unit === 'PCS' ? 'each' : `per ${UNIT_INFO[l.unit].label}`}`,
    ),
    `Total ${money(o.totalPaisa)}`,
    ...(o.expectedOn ? [`Needed by ${showDate(o.expectedOn)}`] : []),
  ].join('\n');
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

// ───────────────────────── Lines to buy or receive ─────────────────────────

interface Draft {
  ingredientId: string;
  quantity: string;
  cost: string;
  expiresOn: string;
}
const draftFor = (i: StockItem, quantity = ''): Draft => ({
  ingredientId: i.id,
  quantity,
  cost: toRupeesText(i.costPaisa),
  expiresOn: '',
});
const paisa = (text: string) => {
  try {
    return rupeesToPaisa(text);
  } catch {
    return null;
  }
};
const lineOk = (l: Draft) => Number(l.quantity) > 0 && paisa(l.cost) !== null;
const lineValue = (l: Draft, items: StockItem[]) => {
  const item = items.find((i) => i.id === l.ingredientId);
  return item && lineOk(l)
    ? valueOf(toBase(Number(l.quantity), item.unit), item.unit, paisa(l.cost)!)
    : 0;
};

function Lines(props: {
  lines: Draft[];
  setLines: (ls: Draft[]) => void;
  items: StockItem[];
  receiving?: boolean;
}) {
  const { lines, setLines, items, receiving } = props;
  const money = useMoney();
  const edit = (i: number, part: Partial<Draft>) =>
    setLines(lines.map((l, j) => (j === i ? { ...l, ...part } : l)));
  // An order lists each ingredient once; a delivery may hold two dates of the same thing.
  const free = receiving ? items : items.filter((i) => !lines.some((l) => l.ingredientId === i.id));
  return (
    <>
      <div className="overflow-x-auto">
        <table className="num w-full min-w-[620px] text-sm">
          <thead className="text-start text-xs text-muted">
            <tr>
              <th className="pb-1 font-semibold">{tr('Ingredient')}</th>
              <th className="w-32 pb-1 ps-2 font-semibold">
                {receiving ? tr('Came in') : tr('Amount')}
              </th>
              <th className="w-28 pb-1 ps-2 font-semibold">{tr('Price for 1')}</th>
              {receiving && <th className="w-40 pb-1 ps-2 font-semibold">{tr('Use before')}</th>}
              <th className="w-28 pb-1 text-end font-semibold">{tr('Total')}</th>
              <th className="w-9" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const item = items.find((x) => x.id === l.ingredientId);
              const name = item?.name ?? 'ingredient';
              return (
                <tr key={i}>
                  <td className="py-1">
                    <select
                      value={l.ingredientId}
                      aria-label={tr('Ingredient {0}', [i + 1])}
                      onChange={(e) =>
                        edit(i, {
                          ...draftFor(items.find((x) => x.id === e.target.value)!),
                          quantity: l.quantity,
                        })
                      }
                      className={`${inputCls} px-3 py-2`}
                    >
                      {item && !free.includes(item) && <option value={item.id}>{item.name}</option>}
                      {free.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-1 ps-2">
                    <span className="flex items-center gap-1.5">
                      <input
                        value={l.quantity}
                        onChange={(e) => edit(i, { quantity: e.target.value })}
                        inputMode="decimal"
                        aria-label={tr('Amount of {0}', [name])}
                        className={`${inputBase} w-20 px-2 py-2 text-end`}
                      />
                      {item && UNIT_INFO[item.unit].label}
                    </span>
                  </td>
                  <td className="py-1 ps-2">
                    <input
                      value={l.cost}
                      onChange={(e) => edit(i, { cost: e.target.value })}
                      inputMode="decimal"
                      aria-label={tr('Price of {0}', [name])}
                      className={`${inputCls} px-2 py-2 text-end`}
                    />
                  </td>
                  {receiving && (
                    <td className="py-1 ps-2">
                      <input
                        type="date"
                        value={l.expiresOn}
                        onChange={(e) => edit(i, { expiresOn: e.target.value })}
                        aria-label={tr('Expiry of {0}', [name])}
                        className={`${inputCls} px-2 py-2 text-sm`}
                      />
                    </td>
                  )}
                  <td className="py-1 text-end font-semibold">{money(lineValue(l, items))}</td>
                  <td className="py-1 text-end">
                    <button
                      type="button"
                      aria-label={tr('Remove {0}', [name])}
                      onClick={() => setLines(lines.filter((_, j) => j !== i))}
                      className="rounded-full p-2 text-muted hover:text-red-600"
                    >
                      <Icon name="x" size={15} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button
        type="button"
        disabled={!free.length}
        onClick={() => setLines([...lines, draftFor(free[0]!)])}
        className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-brand-600 disabled:opacity-40"
      >
        <Icon name="plus" size={16} /> {tr('Add ingredient')}
      </button>
    </>
  );
}

function Footer(props: {
  error: string | null;
  total: number;
  onClose: () => void;
  onSave: () => void;
  disabled: boolean;
  label: string;
}) {
  const money = useMoney();
  return (
    <div className="num flex flex-wrap items-center gap-3">
      <p className="me-auto">
        {props.error ? (
          <span role="alert" className="text-sm text-red-600">
            {props.error}
          </span>
        ) : (
          <>
            {tr('Total')} <b className="text-lg">{money(props.total)}</b>
          </>
        )}
      </p>
      <button onClick={props.onClose} className={btn.ghost}>
        {tr('Cancel')}
      </button>
      <button onClick={props.onSave} disabled={props.disabled} className={btn.primary}>
        {tr(props.label)}
      </button>
    </div>
  );
}

// ───────────────────────── Purchase order ─────────────────────────

function OrderForm(props: {
  order?: PurchaseOrder;
  items: StockItem[];
  suppliers: Supplier[];
  /** Ingredients already on their way: not suggested a second time. */
  coming: Set<string>;
  onClose: () => void;
}) {
  const { order, items, suppliers, coming } = props;
  const { run, error, busy } = useRun();
  const [supplierId, setSupplier] = useState(order?.supplier.id ?? suppliers[0]?.id ?? '');
  const [expectedOn, setExpected] = useState(order?.expectedOn ?? '');
  const [note, setNote] = useState(order?.note ?? '');
  const [lines, setLines] = useState<Draft[]>(
    () =>
      order?.lines.map((l) => ({
        ingredientId: l.ingredientId,
        quantity: String(l.quantity),
        cost: toRupeesText(l.costPaisa),
        expiresOn: '',
      })) ?? [],
  );
  // Back up to twice the warning level.
  const low = items.filter(
    (i) =>
      i.state !== 'OK' &&
      i.lowStock &&
      !coming.has(i.id) &&
      !lines.some((l) => l.ingredientId === i.id),
  );
  const addLow = () =>
    setLines([
      ...lines,
      ...low.map((i) => {
        const need = fromBase(i.lowStock! * 2 - Math.max(0, i.stock), i.unit);
        return draftFor(i, String(i.unit === 'PCS' ? Math.ceil(need) : Math.ceil(need * 10) / 10));
      }),
    ]);

  return (
    <Modal
      title={order ? tr('Change PO-{0}', [order.poNo]) : tr('New purchase order')}
      subtitle={tr('Stock goes up when the goods come in, not now.')}
      onClose={props.onClose}
      width="max-w-3xl"
      footer={
        <Footer
          error={error}
          total={lines.reduce((a, l) => a + lineValue(l, items), 0)}
          onClose={props.onClose}
          label={order ? tr('Save changes') : tr('Save order')}
          disabled={busy || !supplierId || !lines.length || !lines.every(lineOk)}
          onSave={() =>
            void run(() => {
              const body = {
                supplierId,
                expectedOn: expectedOn || null,
                note: note || null,
                lines: lines.map((l) => ({
                  ingredientId: l.ingredientId,
                  quantity: Number(l.quantity),
                  costPaisa: paisa(l.cost),
                })),
              };
              return order
                ? api(`/purchasing/orders/${order.id}`, {
                    method: 'PUT',
                    body: JSON.stringify(body),
                  })
                : post('/purchasing/orders', body);
            }).then((ok) => ok && props.onClose())
          }
        />
      }
    >
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <Field label={tr('Supplier')}>
          <select
            value={supplierId}
            onChange={(e) => setSupplier(e.target.value)}
            className={inputCls}
          >
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={tr('Needed by')} hint={tr('optional')}>
          <input
            type="date"
            value={expectedOn}
            onChange={(e) => setExpected(e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Note')} hint={tr('optional')}>
          <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </Field>
      </div>
      {low.length > 0 && (
        <button
          onClick={addLow}
          className="mb-4 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900"
        >
          {tr('Add what is low:')} {low.map((i) => i.name).join(', ')}
        </button>
      )}
      <Lines lines={lines} setLines={setLines} items={items} />
    </Modal>
  );
}

// ───────────────────────── Goods received ─────────────────────────

function ReceiveForm(props: {
  order?: PurchaseOrder;
  items: StockItem[];
  suppliers: Supplier[];
  onClose: () => void;
}) {
  const { order, items } = props;
  const { run, error, busy } = useRun();
  const [supplierId, setSupplier] = useState('');
  const [billNo, setBillNo] = useState('');
  // What is still missing, at the ordered price. If less came, the amount is changed here.
  const [lines, setLines] = useState<Draft[]>(
    () =>
      order?.lines.flatMap((l) => {
        const item = items.find((i) => i.id === l.ingredientId);
        const rest = toBase(l.quantity, l.unit) - toBase(l.received, l.unit);
        if (!item || rest <= 0) return [];
        return [
          {
            ingredientId: l.ingredientId,
            quantity: String(fromBase(rest, item.unit)),
            cost: toRupeesText(
              Math.round((l.costPaisa * UNIT_INFO[item.unit].factor) / UNIT_INFO[l.unit].factor),
            ),
            expiresOn: '',
          },
        ];
      }) ?? [],
  );
  return (
    <Modal
      title={order ? tr('Receive PO-{0}', [order.poNo]) : tr('Receive goods')}
      subtitle={tr(
        "Check the amounts and prices against the supplier's bill. Remove what did not come.",
      )}
      onClose={props.onClose}
      width="max-w-4xl"
      footer={
        <Footer
          error={error}
          total={lines.reduce((a, l) => a + lineValue(l, items), 0)}
          onClose={props.onClose}
          label={tr('Add to stock')}
          disabled={busy || !lines.length || !lines.every(lineOk)}
          onSave={() =>
            void run(() =>
              post('/purchasing/receipts', {
                orderId: order?.id ?? null,
                supplierId: order ? null : supplierId || null,
                billNo: billNo || null,
                lines: lines.map((l) => ({
                  ingredientId: l.ingredientId,
                  quantity: Number(l.quantity),
                  costPaisa: paisa(l.cost),
                  expiresOn: l.expiresOn || null,
                })),
              }),
            ).then((ok) => ok && props.onClose())
          }
        />
      }
    >
      <div className="mb-5 grid gap-4 sm:grid-cols-2">
        <Field label={tr('Supplier')}>
          {order ? (
            <p className={`${inputCls} bg-cream`}>{order.supplier.name}</p>
          ) : (
            <select
              value={supplierId}
              onChange={(e) => setSupplier(e.target.value)}
              className={inputCls}
            >
              <option value="">{tr('Market, no supplier')}</option>
              {props.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={tr("Supplier's bill number")} hint={tr('optional')}>
          <input value={billNo} onChange={(e) => setBillNo(e.target.value)} className={inputCls} />
        </Field>
      </div>
      <Lines lines={lines} setLines={setLines} items={items} receiving />
    </Modal>
  );
}

// ───────────────────────── Supplier ─────────────────────────

function SupplierForm({ supplier, onClose }: { supplier?: Supplier; onClose: () => void }) {
  const { run, error, busy } = useRun();
  const [f, setF] = useState({
    name: supplier?.name ?? '',
    phone: supplier?.phone ?? '',
    address: supplier?.address ?? '',
    notes: supplier?.notes ?? '',
  });
  const set = (key: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [key]: e.target.value });
  const done = (ok: boolean) => ok && onClose();
  return (
    <Modal title={supplier ? supplier.name : tr('New supplier')} onClose={onClose} width="max-w-lg">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() =>
            supplier
              ? patch(`/purchasing/suppliers/${supplier.id}`, f)
              : post('/purchasing/suppliers', f),
          ).then(done);
        }}
      >
        <Field label={tr('Name')}>
          <input autoFocus value={f.name} onChange={set('name')} className={inputCls} />
        </Field>
        <Field label={tr('Mobile')} hint={tr('for orders on WhatsApp')}>
          <input value={f.phone} onChange={set('phone')} inputMode="tel" className={inputCls} />
        </Field>
        <Field label={tr('Address')} hint={tr('optional')}>
          <input value={f.address} onChange={set('address')} className={inputCls} />
        </Field>
        <Field label={tr('Notes')} hint={tr('optional')}>
          <input
            value={f.notes}
            onChange={set('notes')}
            placeholder={tr('Delivers Mondays, pays monthly')}
            className={inputCls}
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-3">
          {supplier && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                confirm(tr('Remove {0}? Old purchases stay.', [supplier.name])) &&
                void run(() => del(`/purchasing/suppliers/${supplier.id}`)).then(done)
              }
              className={`${btn.ghost} me-auto hover:text-red-600`}
            >
              {tr('Remove')}
            </button>
          )}
          <button type="button" onClick={onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button disabled={busy || !f.name.trim()} className={btn.primary}>
            {tr('Save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
