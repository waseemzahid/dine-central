import {
  MAX_IMAGE_BYTES,
  PAYMENT_METHODS,
  PAYMENT_METHOD_HINT,
  PAYMENT_METHOD_LABEL,
  rupeesToPaisa,
  tillMethods,
  type PaymentMethod,
  type TillPaymentMethod,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, patch } from '../lib/api';
import { keys, toRupeesText, useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';
import { Icon } from '../components/icons';
import { Tabs } from '../components/page';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { tr, dateLocale } from '../lib/i18n';

// ───────────────────────── Types (from the API) ─────────────────────────

interface ModeRow {
  method: PaymentMethod;
  count: number;
  received: number;
  refunded: number;
  net: number;
  tips: number;
}
interface BillTotals {
  bills: number;
  guests: number;
  averageTicket: number;
  subtotal: number;
  discount: number;
  serviceCharge: number;
  tax: number;
  deliveryCharge: number;
  total: number;
  unpaidBills: number;
  unpaidTotal: number;
  openOrders: number;
}
interface Shift {
  id: string;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
  openingFloat: number;
  modes: ModeRow[];
  cash: {
    float: number;
    sales: number;
    refunds: number;
    payIns: number;
    payOuts: number;
    tips: number;
    expected: number;
    counted: number | null;
    variance: number | null;
  };
  movements: {
    id: string;
    kind: 'PAY_IN' | 'PAY_OUT';
    amount: number;
    reason: string;
    by: string;
  }[];
  /** Cash riders had not handed in when the shift closed (or now). */
  riders: { riderId: string; name: string; held: number; orders: number }[];
  closeNote: string | null;
}
interface DayReport {
  date: string;
  modes: ModeRow[];
  bills: BillTotals;
  shifts: Shift[];
  variance: number;
}
interface BillRow {
  id: string;
  number: string;
  status: 'ISSUED' | 'PAID' | 'CANCELLED';
  orderNo: number;
  orderType: 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
  table: string | null;
  customerName: string | null;
  total: number;
  paid: number;
  refunded: number;
  methods: PaymentMethod[];
  billedBy: string;
  createdAt: string;
}
interface FullSettings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  receiptHeader: string | null;
  receiptFooter: string | null;
  invoicePrefix: string;
  taxNumber: string | null;
  paymentMethods: string[];
}
interface RestaurantInfo {
  name: string;
  phone: string | null;
  address: string | null;
  city: string | null;
  logoUrl: string | null;
}

const localToday = () => new Date().toLocaleDateString('en-CA');
const time = (d: string) =>
  new Date(d).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });

/**
 * Billing in the back office (Days 11–15): the day closing report with every shift's cash
 * count, the day's bills with their receipts, and how bills and receipts are set up.
 */
export function BillingPage() {
  const [tab, setTab] = useState<'closing' | 'bills' | 'settings'>('closing');
  const [date, setDate] = useState(localToday());

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">{tr('Billing & Payments')}</p>
          <h1 className="text-3xl font-extrabold tracking-tight">
            {tab === 'closing'
              ? tr('Day closing')
              : tab === 'bills'
                ? tr('Bills')
                : tr('Bill settings')}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {tab !== 'settings' && (
            <input
              type="date"
              value={date}
              max={localToday()}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              aria-label={tr('Day')}
              className="rounded-full border border-line bg-white px-4 py-2 text-sm font-semibold"
            />
          )}
          <Tabs
            tabs={[
              ['closing', 'Day closing'],
              ['bills', 'Bills'],
              ['settings', 'Settings'],
            ]}
            value={tab}
            onChange={setTab}
          />
        </div>
      </div>

      <div className="mt-6">
        {tab === 'closing' && <DayClosing date={date} />}
        {tab === 'bills' && <BillsList date={date} />}
        {tab === 'settings' && <BillSettings />}
      </div>
    </div>
  );
}

// ───────────────────────── Day closing (Day 15) ─────────────────────────

function DayClosing({ date }: { date: string }) {
  const money = useMoney();
  const q = useQuery({
    queryKey: ['day-closing', date],
    queryFn: () => api<DayReport>(`/shifts?date=${date}`),
    refetchInterval: 60_000,
  });
  if (q.isLoading) return <div className="h-64 animate-pulse rounded-3xl bg-white" />;
  if (q.error) return <p className="text-red-600">{(q.error as Error).message}</p>;
  const d = q.data!;
  const received = d.modes.reduce((a, m) => a + m.net, 0);
  const tips = d.modes.reduce((a, m) => a + m.tips, 0);
  const closed = d.shifts.filter((s) => s.status === 'CLOSED');

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label={tr('Net sales')}
          value={money(d.bills.total)}
          sub={`${d.bills.bills} bills paid, ${d.bills.guests} guests, ${money(d.bills.averageTicket)} on average`}
          accent
        />
        <Stat
          label={tr('Money received')}
          value={money(received)}
          sub={tips ? `after refunds, plus ${money(tips)} in tips` : 'all modes, after refunds'}
        />
        <Stat
          label={tr('Cash variance')}
          value={`${d.variance > 0 ? '+' : ''}${money(d.variance)}`}
          sub={
            closed.length
              ? `${closed.length} shift${closed.length === 1 ? '' : 's'} closed`
              : 'no shift closed yet'
          }
          tone={d.variance < 0 ? 'bad' : d.variance > 0 ? 'warn' : 'good'}
        />
        <Stat
          label={tr('Still open')}
          value={money(d.bills.unpaidTotal)}
          sub={`${d.bills.unpaidBills} unpaid bills · ${d.bills.openOrders} open orders`}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={tr('Sales by mode')}>
          <table className="num w-full text-sm">
            <thead className="text-start text-xs text-muted">
              <tr>
                <th className="pb-2 font-semibold">{tr('Mode')}</th>
                <th className="hidden pb-2 text-end font-semibold sm:table-cell">
                  {tr('Payments')}
                </th>
                <th className="hidden pb-2 text-end font-semibold sm:table-cell">
                  {tr('Received')}
                </th>
                <th className="pb-2 text-end font-semibold">{tr('Refunds')}</th>
                <th className="pb-2 text-end font-semibold">{tr('Net')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.modes.map((m) => (
                <tr key={m.method}>
                  <td className="py-2 font-semibold">{tr(PAYMENT_METHOD_LABEL[m.method])}</td>
                  <td className="hidden py-2 text-end sm:table-cell">{m.count}</td>
                  <td className="hidden py-2 text-end sm:table-cell">{money(m.received)}</td>
                  <td className="py-2 text-end text-red-600">
                    {m.refunded ? `− ${money(m.refunded)}` : ''}
                  </td>
                  <td className="py-2 text-end font-bold">{money(m.net)}</td>
                </tr>
              ))}
              <tr className="font-extrabold">
                <td className="pt-3">{tr('Total')}</td>
                <td className="hidden sm:table-cell" />
                <td className="hidden sm:table-cell" />
                <td />
                <td className="pt-3 text-end">{money(received)}</td>
              </tr>
            </tbody>
          </table>
        </Card>

        <Card title={tr('What was sold')}>
          <dl className="num space-y-2 text-sm">
            <Line label={tr('Gross (menu prices)')} value={money(d.bills.subtotal)} />
            <Line label={tr('Discounts')} value={`− ${money(d.bills.discount)}`} />
            <Line label={tr('Service charge')} value={money(d.bills.serviceCharge)} />
            <Line label={tr('Tax collected')} value={money(d.bills.tax)} />
            <Line label={tr('Delivery charges')} value={money(d.bills.deliveryCharge)} />
            <div className="flex justify-between border-t border-dashed border-line pt-2 text-base font-extrabold">
              <dt>{tr('Net sales')}</dt>
              <dd>{money(d.bills.total)}</dd>
            </div>
          </dl>
        </Card>
      </div>

      <Card title={tr('Cash drawer shifts')}>
        {d.shifts.length === 0 ? (
          <p className="py-6 text-center text-muted">{tr('No shift was opened on this day.')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="num w-full min-w-[760px] text-sm">
              <thead className="text-start text-xs text-muted">
                <tr>
                  <th className="pb-2 font-semibold">{tr('Shift')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Float')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Cash sales')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('In / out')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Expected')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Counted')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Variance')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.shifts.map((s) => (
                  <tr key={s.id}>
                    <td className="py-3">
                      <span className="block font-semibold">
                        {time(s.openedAt)} – {s.closedAt ? time(s.closedAt) : tr('open')}
                      </span>
                      <span className="text-xs text-muted">
                        {s.openedBy}
                        {s.closedBy && s.closedBy !== s.openedBy ? ` → ${s.closedBy}` : ''}
                        {s.closeNote ? ` · “${s.closeNote}”` : ''}
                      </span>
                      {s.riders.map((r) => (
                        <span
                          key={r.riderId}
                          className="block text-xs font-semibold text-amber-800"
                        >
                          {r.name} {s.status === 'OPEN' ? tr('holds') : tr('still held')}{' '}
                          {money(r.held)}
                        </span>
                      ))}
                    </td>
                    <td className="py-3 text-end">{money(s.cash.float)}</td>
                    <td className="py-3 text-end">{money(s.cash.sales - s.cash.refunds)}</td>
                    <td className="py-3 text-end text-xs">
                      +{money(s.cash.payIns)}
                      <br />−{money(s.cash.payOuts)}
                      {s.cash.tips > 0 && (
                        <span className="block text-muted">
                          {money(s.cash.tips)} {tr('tips')}
                        </span>
                      )}
                    </td>
                    <td className="py-3 text-end font-semibold">{money(s.cash.expected)}</td>
                    <td className="py-3 text-end font-semibold">
                      {s.cash.counted === null ? '—' : money(s.cash.counted)}
                    </td>
                    <td className="py-3 text-end">
                      {s.cash.variance === null ? (
                        <span className="rounded-full bg-sand px-2 py-1 text-xs font-bold text-muted">
                          {tr('Open')}
                        </span>
                      ) : (
                        <Variance value={s.cash.variance} money={money} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Variance({ value, money }: { value: number; money: (p: number) => string }) {
  const cls =
    value === 0
      ? 'bg-emerald-50 text-emerald-700'
      : value < 0
        ? 'bg-red-50 text-red-700'
        : 'bg-amber-50 text-amber-800';
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-extrabold ${cls}`}>
      {value === 0
        ? tr('Matches')
        : `${value > 0 ? '+' : '−'}${money(Math.abs(value))} ${value < 0 ? 'short' : 'over'}`}
    </span>
  );
}

// ───────────────────────── Bills (Days 11–14) ─────────────────────────

function BillsList({ date }: { date: string }) {
  const money = useMoney();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['bills', date],
    queryFn: () => api<{ invoices: BillRow[] }>(`/invoices?date=${date}`),
  });
  const rows = q.data?.invoices ?? [];

  return (
    <Card title={tr('{0} bill{1}', [rows.length, rows.length === 1 ? '' : 's'])}>
      {q.isLoading ? (
        <div className="h-40 animate-pulse rounded-2xl bg-sand" />
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-muted">{tr('No bills on this day.')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[720px] text-sm">
            <thead className="text-start text-xs text-muted">
              <tr>
                <th className="pb-2 font-semibold">{tr('Bill')}</th>
                <th className="pb-2 font-semibold">{tr('Time')}</th>
                <th className="pb-2 font-semibold">{tr('Order')}</th>
                <th className="pb-2 font-semibold">{tr('Paid by')}</th>
                <th className="pb-2 font-semibold">{tr('Status')}</th>
                <th className="pb-2 text-end font-semibold">{tr('Total')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((b) => (
                <tr
                  key={b.id}
                  onClick={() => setOpen(b.id)}
                  className="cursor-pointer hover:bg-cream"
                >
                  <td className="py-2.5 font-bold">{b.number}</td>
                  <td className="py-2.5 text-muted">{time(b.createdAt)}</td>
                  <td className="py-2.5">
                    #{b.orderNo} ·{' '}
                    {b.orderType === 'DINE_IN'
                      ? tr('Table {0}', [b.table])
                      : b.orderType === 'TAKEAWAY'
                        ? tr('Takeaway')
                        : tr('Delivery')}
                  </td>
                  <td className="py-2.5">
                    {b.methods.map((m) => PAYMENT_METHOD_LABEL[m]).join(' + ') || '—'}
                  </td>
                  <td className="py-2.5">
                    <BillStatus row={b} />
                  </td>
                  <td
                    className={`py-2.5 text-end font-bold ${b.status === 'CANCELLED' ? 'text-stone-400 line-through' : ''}`}
                  >
                    {money(b.total)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <BillDetail id={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function BillStatus({ row }: { row: Pick<BillRow, 'status' | 'refunded' | 'total' | 'paid'> }) {
  const [label, cls] =
    row.status === 'CANCELLED'
      ? ['Cancelled', 'bg-stone-100 text-stone-500']
      : row.status === 'ISSUED'
        ? [row.paid ? 'Part paid' : 'Unpaid', 'bg-amber-50 text-amber-800']
        : row.refunded >= row.total
          ? ['Refunded', 'bg-red-50 text-red-700']
          : row.refunded
            ? ['Part refunded', 'bg-amber-50 text-amber-800']
            : ['Paid', 'bg-emerald-50 text-emerald-700'];
  return <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${cls}`}>{label}</span>;
}

function BillDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const money = useMoney();
  const q = useQuery({
    queryKey: ['bill', id],
    queryFn: () =>
      api<{
        number: string;
        status: BillRow['status'];
        total: number;
        paid: number;
        refunded: number;
        subtotal: number;
        discount: number;
        discountLabel: string | null;
        serviceCharge: number;
        tax: number;
        deliveryCharge: number;
        taxLabel: string;
        lines: {
          id: string;
          name: string;
          variantName: string | null;
          quantity: number;
          amountPaisa: number;
        }[];
        payments: {
          id: string;
          kind: 'PAYMENT' | 'REFUND';
          method: PaymentMethod;
          amount: number;
          reason: string | null;
          takenBy: string;
          approvedBy: string | null;
        }[];
        shareToken: string;
        billedBy: string;
        cancelReason: string | null;
        cancelledBy: string | null;
      }>(`/invoices/${id}`),
  });
  const b = q.data;
  return (
    <Modal
      title={b ? tr('Bill {0}', [b.number]) : tr('Bill')}
      subtitle={b ? tr('Billed by {0}', [b.billedBy]) : undefined}
      onClose={onClose}
    >
      {!b ? (
        <div className="h-40 animate-pulse rounded-2xl bg-sand" />
      ) : (
        <div className="num text-sm">
          <ul className="space-y-1">
            {b.lines.map((l) => (
              <li key={l.id} className="flex justify-between">
                <span>
                  {l.quantity}× {l.name}
                  {l.variantName ? ` (${l.variantName})` : ''}
                </span>
                <span className="font-semibold">{money(l.amountPaisa)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3 space-y-1 border-t border-dashed border-line pt-3">
            <Line label={tr('Subtotal')} value={money(b.subtotal)} />
            {b.discount > 0 && (
              <Line label={b.discountLabel ?? tr('Discount')} value={`− ${money(b.discount)}`} />
            )}
            {b.serviceCharge > 0 && (
              <Line label={tr('Service charge')} value={money(b.serviceCharge)} />
            )}
            <Line label={b.taxLabel} value={money(b.tax)} />
            {b.deliveryCharge > 0 && (
              <Line label={tr('Delivery')} value={money(b.deliveryCharge)} />
            )}
            <div className="flex justify-between text-base font-extrabold">
              <dt>{tr('Total')}</dt>
              <dd>{money(b.total)}</dd>
            </div>
          </dl>
          {b.payments.length > 0 && (
            <ul className="mt-4 space-y-1.5">
              {b.payments.map((p) => (
                <li key={p.id} className="flex justify-between rounded-xl bg-cream px-3 py-2">
                  <span>
                    {p.kind === 'REFUND' ? tr('Refund · ') : ''}
                    {tr(PAYMENT_METHOD_LABEL[p.method])} · {p.takenBy}
                    {p.approvedBy ? tr(' (approved by {0})', [p.approvedBy]) : ''}
                    {p.reason ? ` · ${p.reason}` : ''}
                  </span>
                  <span className={`font-bold ${p.kind === 'REFUND' ? 'text-red-600' : ''}`}>
                    {p.kind === 'REFUND' ? '− ' : ''}
                    {money(p.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {b.status === 'CANCELLED' && (
            <p className="mt-4 rounded-xl bg-red-50 p-3 text-red-800">
              {tr('Reopened by')} {b.cancelledBy}: {b.cancelReason}
            </p>
          )}
          <a
            href={`/r/${b.shareToken}`}
            target="_blank"
            rel="noreferrer"
            className={`${btn.secondary} mt-5`}
          >
            <Icon name="external" size={16} /> {tr('Open the PDF receipt')}
          </a>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────── Settings (Days 11 and 14) ─────────────────────────

function BillSettings() {
  const qc = useQueryClient();
  const role = useSession((s) => s.session?.user.role);
  const isOwner = role === 'OWNER';
  const settings = useQuery({
    queryKey: ['bill-settings'],
    queryFn: () => api<FullSettings>('/settings'),
  });
  const info = useQuery({
    queryKey: ['restaurant'],
    queryFn: () => api<RestaurantInfo>('/settings/restaurant'),
  });
  if (!settings.data || !info.data)
    return <div className="h-64 animate-pulse rounded-3xl bg-white" />;
  return (
    <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
      <ReceiptForm
        settings={settings.data}
        info={info.data}
        isOwner={isOwner}
        onSaved={() => {
          void qc.invalidateQueries({ queryKey: ['bill-settings'] });
          void qc.invalidateQueries({ queryKey: ['restaurant'] });
          void qc.invalidateQueries({ queryKey: keys.settings });
        }}
      />
      <div className="space-y-6">
        <PaymentMethodsCard
          stored={settings.data.paymentMethods}
          isOwner={isOwner}
          onSaved={() => {
            void qc.invalidateQueries({ queryKey: ['bill-settings'] });
            void qc.invalidateQueries({ queryKey: keys.settings });
          }}
        />
        <LogoCard
          info={info.data}
          onSaved={() => void qc.invalidateQueries({ queryKey: ['restaurant'] })}
        />
        <ApprovalPinCard />
      </div>
    </div>
  );
}

function ReceiptForm(props: {
  settings: FullSettings;
  info: RestaurantInfo;
  isOwner: boolean;
  onSaved: () => void;
}) {
  const s = props.settings;
  const [f, setF] = useState({
    name: props.info.name,
    phone: props.info.phone ?? '',
    address: props.info.address ?? '',
    city: props.info.city ?? '',
    taxNumber: s.taxNumber ?? '',
    receiptHeader: s.receiptHeader ?? '',
    receiptFooter: s.receiptFooter ?? '',
    invoicePrefix: s.invoicePrefix,
    taxLabel: s.taxLabel,
    taxRate: toRupeesText(s.taxRateBp),
    serviceCharge: toRupeesText(s.serviceChargeBp),
    pricesIncludeTax: s.pricesIncludeTax,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await patch('/settings/restaurant', {
        name: f.name,
        phone: f.phone || null,
        address: f.address || null,
        city: f.city || null,
      });
      if (props.isOwner)
        await patch('/settings', {
          taxNumber: f.taxNumber || null,
          receiptHeader: f.receiptHeader || null,
          receiptFooter: f.receiptFooter || null,
          invoicePrefix: f.invoicePrefix,
          taxLabel: f.taxLabel,
          taxRateBp: rupeesToPaisa(f.taxRate), // "16" -> 1600, same two-decimal maths
          serviceChargeBp: rupeesToPaisa(f.serviceCharge || '0'),
          pricesIncludeTax: f.pricesIncludeTax,
        });
      setMsg({
        ok: true,
        text: tr('Saved. New bills use these settings; printed ones keep theirs.'),
      });
      props.onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const ownerOnly = !props.isOwner;
  return (
    <Card title={tr('Receipt and tax')}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Restaurant name')}>
          <input value={f.name} onChange={set('name')} className={inputCls} />
        </Field>
        <Field label={tr('Phone')}>
          <input value={f.phone} onChange={set('phone')} className={inputCls} />
        </Field>
        <Field label={tr('Address')}>
          <input value={f.address} onChange={set('address')} className={inputCls} />
        </Field>
        <Field label={tr('City')}>
          <input value={f.city} onChange={set('city')} className={inputCls} />
        </Field>
        <Field label={tr('VAT number')} hint={tr('printed on every receipt')}>
          <input
            value={f.taxNumber}
            onChange={set('taxNumber')}
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Bill number prefix')} hint={tr('next bill: {0}000…', [f.invoicePrefix])}>
          <input
            value={f.invoicePrefix}
            onChange={set('invoicePrefix')}
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Tax name')}>
          <input
            value={f.taxLabel}
            onChange={set('taxLabel')}
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Tax rate %')}>
          <input
            value={f.taxRate}
            onChange={set('taxRate')}
            inputMode="decimal"
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Service charge %')} hint={tr('dine-in only')}>
          <input
            value={f.serviceCharge}
            onChange={set('serviceCharge')}
            inputMode="decimal"
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <label className="mt-7 flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={f.pricesIncludeTax}
            disabled={ownerOnly}
            onChange={(e) => setF({ ...f, pricesIncludeTax: e.target.checked })}
            className="size-4 accent-brand-600"
          />
          {tr('Menu prices already include tax')}
        </label>
        <Field label={tr('Top of the receipt')} hint={tr('optional')}>
          <textarea
            value={f.receiptHeader}
            onChange={set('receiptHeader')}
            rows={2}
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Bottom of the receipt')} hint={tr('e.g. a thank-you note')}>
          <textarea
            value={f.receiptFooter}
            onChange={set('receiptFooter')}
            rows={2}
            disabled={ownerOnly}
            className={inputCls}
          />
        </Field>
      </div>
      {ownerOnly && (
        <p className="mt-3 text-sm text-muted">
          {tr('Only the owner can change tax and receipt text.')}
        </p>
      )}
      <div className="mt-5 flex items-center gap-4">
        <button onClick={save} disabled={busy} className={btn.primary}>
          {busy ? tr('Saving…') : tr('Save')}
        </button>
        {msg && (
          <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>
        )}
      </div>
    </Card>
  );
}

function LogoCard(props: { info: RestaurantInfo; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function pick(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) return setError('The logo must be 2 MB or smaller');
    setBusy(true);
    setError(null);
    try {
      await api('/settings/logo', {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': file.type },
      });
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title={tr('Receipt logo')}>
      <div className="flex items-center gap-5">
        <div className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-line bg-cream">
          {props.info.logoUrl ? (
            <img
              src={props.info.logoUrl}
              alt={tr('Logo')}
              className="max-h-full max-w-full object-contain"
            />
          ) : (
            <Icon name="image" size={28} className="text-stone-400" />
          )}
        </div>
        <div className="space-y-2">
          <label className={`${btn.secondary} cursor-pointer`}>
            <Icon name="image" size={16} />{' '}
            {busy ? tr('Uploading…') : props.info.logoUrl ? tr('Change logo') : tr('Upload logo')}
            <input
              type="file"
              accept="image/png,image/jpeg"
              className="sr-only"
              onChange={(e) => void pick(e.target.files?.[0])}
            />
          </label>
          {props.info.logoUrl && (
            <button
              onClick={async () => {
                await api('/settings/logo', { method: 'DELETE' });
                props.onSaved();
              }}
              className="block text-sm font-semibold text-red-600"
            >
              {tr('Remove')}
            </button>
          )}
          <p className="text-xs text-muted">
            {tr('PNG or JPG, black on white prints best on 80 mm paper.')}
          </p>
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
      </div>
    </Card>
  );
}

/** Which payment methods the till offers. Cash is always on: the drawer is counted against it. */
function PaymentMethodsCard(props: { stored: string[]; isOwner: boolean; onSaved: () => void }) {
  const [on, setOn] = useState<Set<TillPaymentMethod>>(() => new Set(tillMethods(props.stored)));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (m: TillPaymentMethod) => {
    const next = new Set(on);
    if (next.has(m)) next.delete(m);
    else next.add(m);
    setOn(next);
    setMsg(null);
  };
  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      await patch('/settings', { paymentMethods: PAYMENT_METHODS.filter((m) => on.has(m)) });
      setMsg({ ok: true, text: tr('Saved. Tills show the new list within a minute.') });
      props.onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card title={tr('Payment methods')}>
      <p className="text-sm text-muted">
        {tr(
          'What the till offers when a guest pays. Wallets are counted on their own in the day closing and reports, even when they go through your card machine.',
        )}
      </p>
      <ul className="mt-4 divide-y divide-line">
        {PAYMENT_METHODS.map((m) => (
          <li key={m}>
            <label className="flex cursor-pointer items-start gap-3 py-2.5">
              <input
                type="checkbox"
                className="mt-1 size-4 accent-brand-600"
                checked={m === 'CASH' || on.has(m)}
                disabled={m === 'CASH' || !props.isOwner}
                onChange={() => toggle(m)}
              />
              <span>
                <span className="block text-sm font-semibold">{tr(PAYMENT_METHOD_LABEL[m])}</span>
                <span className="block text-xs text-muted">
                  {m === 'CASH'
                    ? tr('Always on: the cash drawer is counted against it')
                    : PAYMENT_METHOD_HINT[m]}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {props.isOwner ? (
        <div className="mt-4 flex items-center gap-4">
          <button onClick={save} disabled={busy} className={btn.primary}>
            {busy ? tr('Saving…') : tr('Save payment methods')}
          </button>
          {msg && (
            <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>
          )}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">{tr('Only the owner can change these.')}</p>
      )}
    </Card>
  );
}

function ApprovalPinCard() {
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save() {
    setMsg(null);
    try {
      await api('/staff/me/pin', { method: 'PUT', body: JSON.stringify({ pin, password }) });
      setPin('');
      setPassword('');
      setMsg({ ok: true, text: tr('Your approval PIN is set.') });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }
  return (
    <Card title={tr('Your approval PIN')}>
      <p className="text-sm text-muted">
        {tr(
          'When a cashier or waiter gives a discount, reopens a bill or refunds, you approve it by typing this PIN on their till. It does not sign anyone in.',
        )}
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label={tr('New 4-digit PIN')}>
          <input
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
            inputMode="numeric"
            type="password"
            autoComplete="new-password"
            className={inputCls}
          />
        </Field>
        <Field label={tr('Your password')}>
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
            autoComplete="current-password"
            className={inputCls}
          />
        </Field>
      </div>
      <div className="mt-4 flex items-center gap-4">
        <button onClick={save} disabled={pin.length !== 4 || !password} className={btn.primary}>
          {tr('Set PIN')}
        </button>
        {msg && (
          <p className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</p>
        )}
      </div>
    </Card>
  );
}

// ───────────────────────── Bits ─────────────────────────

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[28px] border border-line bg-white p-6 shadow-card">
      <h2 className="mb-4 text-lg font-extrabold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

function Stat(props: {
  label: string;
  value: string;
  sub: string;
  accent?: boolean;
  tone?: 'good' | 'bad' | 'warn';
}) {
  const tone =
    props.tone === 'bad'
      ? 'text-red-600'
      : props.tone === 'warn'
        ? 'text-amber-700'
        : props.tone === 'good'
          ? 'text-emerald-700'
          : '';
  return (
    <div
      className={`rounded-[28px] p-5 shadow-card ${props.accent ? 'bg-espresso text-white' : 'border border-line bg-white'}`}
    >
      <p
        className={`text-xs font-semibold tracking-wider uppercase ${props.accent ? 'text-stone-400' : 'text-muted'}`}
      >
        {tr(props.label)}
      </p>
      <p className={`num mt-1 text-3xl font-extrabold tracking-tight ${tone}`}>{props.value}</p>
      <p className={`mt-1 text-sm ${props.accent ? 'text-stone-300' : 'text-muted'}`}>
        {props.sub}
      </p>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-muted">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}
