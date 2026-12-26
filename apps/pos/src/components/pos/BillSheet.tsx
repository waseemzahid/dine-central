import { PAYMENT_METHOD_LABEL, type PaymentMethod, type TillPaymentMethod } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ApiError, api, post } from '../../lib/api';
import {
  receiptLink,
  useCanPay,
  useInvoice,
  waNumber,
  withApproval,
  type Invoice,
} from '../../lib/billing';
import { pct, useMoney, useTillMethods } from '../../lib/menu';
import { printBill } from '../../lib/print';
import { Icon, type IconName } from '../icons';
import { Modal, inputCls } from '../ui';
import { CashDrawerSheet } from './CashDrawerSheet';
import { MoneyPad, paisaText, typedPaisa } from './MoneyPad';
import { RefundSheet } from './RefundSheet';
import { SplitSheet } from './SplitSheet';
import { toast } from './Toasts';
import { tr, dateLocale } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

const METHOD_ICON: Record<PaymentMethod, IconName> = {
  CASH: 'cash',
  CARD: 'card',
  AMEX: 'card',
  APPLE_PAY: 'phone',
  GOOGLE_PAY: 'phone',
  SAMSUNG_PAY: 'phone',
  PAYPAL: 'qr',
  KLARNA: 'clock3',
  CLEARPAY: 'clock3',
  PAY_BY_BANK: 'bank',
  BANK_TRANSFER: 'bank',
  GIFT_CARD: 'gift',
  JAZZCASH: 'phone',
  EASYPAISA: 'phone',
};
/** Taken on the card machine: the reference is the slip number. */
const ON_TERMINAL = new Set<PaymentMethod>([
  'CARD',
  'AMEX',
  'APPLE_PAY',
  'GOOGLE_PAY',
  'SAMSUNG_PAY',
]);

/**
 * A printed bill (Days 11–14): its breakdown, split it, take payment in one or more modes,
 * then print the receipt or send its link by WhatsApp / SMS. Refunds start here too.
 */
export function BillSheet(props: {
  invoiceId: string;
  onClose: () => void;
  /** Called once when this sheet sees the bill become fully paid. */
  onPaid?: (inv: Invoice) => void;
  onReopened?: () => void;
}) {
  const qc = useQueryClient();
  const money = useMoney();
  const canPay = useCanPay();
  const q = useInvoice(props.invoiceId);
  const [sheet, setSheet] = useState<'split' | 'refund' | 'drawer' | 'reopen' | null>(null);
  const [shareId, setShareId] = useState<string | null>(null);
  const [lastChange, setLastChange] = useState<number | null>(null);
  const inv = q.data;

  const put = (next: Invoice) => qc.setQueryData(['invoice', next.id], next);

  // Choose the first unpaid share of a split bill.
  useEffect(() => {
    if (!inv?.splits.length) return setShareId(null);
    if (!inv.splits.some((s) => s.id === shareId && s.balance > 0))
      setShareId(inv.splits.find((s) => s.balance > 0)?.id ?? null);
  }, [inv, shareId]);

  const { onPaid } = props;
  const [paidSeen, setPaidSeen] = useState(false);
  useEffect(() => {
    if (inv?.status === 'PAID' && !paidSeen) {
      setPaidSeen(true);
      onPaid?.(inv);
    }
  }, [inv, paidSeen, onPaid]);

  if (!inv)
    return (
      <Modal title={tr('Bill')} onClose={props.onClose} width="max-w-3xl">
        <div className="h-64 animate-pulse rounded-3xl bg-sand" />
      </Modal>
    );

  const place =
    inv.orderType === 'DINE_IN'
      ? `Table ${inv.table}`
      : inv.orderType === 'TAKEAWAY'
        ? 'Takeaway'
        : 'Delivery';
  const share = inv.splits.find((s) => s.id === shareId) ?? null;

  if (sheet === 'split')
    return (
      <SplitSheet
        invoice={inv}
        onClose={() => setSheet(null)}
        onSaved={(i) => (put(i), setSheet(null))}
      />
    );
  if (sheet === 'refund')
    return (
      <RefundSheet
        invoice={inv}
        onClose={() => setSheet(null)}
        onSaved={(i) => (put(i), setSheet(null))}
      />
    );
  if (sheet === 'drawer') return <CashDrawerSheet onClose={() => setSheet(null)} />;
  if (sheet === 'reopen')
    return (
      <ReopenSheet
        invoice={inv}
        onClose={() => setSheet(null)}
        onDone={() => {
          void qc.invalidateQueries({ queryKey: ['invoice', inv.id] });
          props.onReopened?.();
          props.onClose();
        }}
      />
    );

  return (
    <Modal
      title={`${inv.status === 'PAID' ? 'Receipt' : 'Bill'} ${inv.number}`}
      subtitle={tr('Order #{0} · {1} · billed by {2}', [inv.orderNo, place, inv.billedBy])}
      onClose={props.onClose}
      width="max-w-3xl"
    >
      <div className="grid gap-6 md:grid-cols-[1fr_1.15fr]">
        {/* ── Left: the bill ── */}
        <section aria-label={tr('Bill breakdown')}>
          <div className="rounded-3xl bg-espresso p-5 text-white">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-stone-400 uppercase">
                {inv.status === 'PAID'
                  ? tr('Paid in full')
                  : inv.status === 'CANCELLED'
                    ? tr('Cancelled')
                    : tr('To pay')}
              </span>
              <StatusPill inv={inv} />
            </div>
            <p
              className="num mt-1 text-4xl font-extrabold tracking-tight"
              data-testid="bill-balance"
            >
              {money(inv.status === 'ISSUED' ? inv.balance : inv.total)}
            </p>
            {inv.paid > 0 && inv.status === 'ISSUED' && (
              <p className="num mt-1 text-sm text-stone-300">
                {money(inv.paid)} {tr('paid of')} {money(inv.total)}
              </p>
            )}
          </div>

          <dl className="num mt-4 space-y-1.5 text-sm">
            <Row
              label={tr('Subtotal · {0} item{1}', [inv.itemCount, inv.itemCount === 1 ? '' : 's'])}
              value={money(inv.subtotal)}
            />
            {inv.discount > 0 && (
              <Row
                label={inv.discountLabel ?? tr('Discount')}
                value={<span className="text-emerald-700">− {money(inv.discount)}</span>}
              />
            )}
            {inv.serviceCharge > 0 && (
              <Row
                label={tr('Service charge ({0})', [pct(inv.serviceChargeBp)])}
                value={money(inv.serviceCharge)}
              />
            )}
            <Row
              label={`${inv.taxLabel} (${pct(inv.taxRateBp)})${inv.pricesIncludeTax ? ` ${tr('incl.')}` : ''}`}
              value={money(inv.tax)}
            />
            {inv.deliveryCharge > 0 && (
              <Row label={tr('Delivery')} value={money(inv.deliveryCharge)} />
            )}
            <div className="flex justify-between border-t border-dashed border-line pt-2 text-base">
              <dt className="font-extrabold">{tr('Total')}</dt>
              <dd className="font-extrabold" data-testid="bill-total">
                {money(inv.total)}
              </dd>
            </div>
          </dl>

          {inv.payments.length > 0 && (
            <>
              <p className="mt-5 mb-2 text-sm font-bold">{tr('Payments')}</p>
              <ul className="space-y-1.5 text-sm">
                {inv.payments.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between rounded-xl bg-cream px-3 py-2"
                  >
                    <span className="flex items-center gap-2 font-semibold">
                      <Icon name={METHOD_ICON[p.method]} size={16} className="text-brand-600" />
                      {p.kind === 'REFUND' ? tr('Refund · ') : ''}
                      {tr(PAYMENT_METHOD_LABEL[p.method])}
                      {p.splitId && (
                        <span className="text-xs font-normal text-muted">
                          · {inv.splits.find((s) => s.id === p.splitId)?.label}
                        </span>
                      )}
                    </span>
                    <span className={`num font-bold ${p.kind === 'REFUND' ? 'text-red-600' : ''}`}>
                      {p.kind === 'REFUND' && '− '}
                      {money(p.amount)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {inv.splits.length > 0 && (
            <>
              <p className="mt-5 mb-2 flex items-center justify-between text-sm font-bold">
                {tr('Split')} {inv.splits.length} {tr('ways')}
                {inv.paid === 0 && inv.status === 'ISSUED' && (
                  <button
                    onClick={async () => {
                      try {
                        const r = await api<Invoice>(`/invoices/${inv.id}/split`, {
                          method: 'DELETE',
                        });
                        put(r);
                      } catch (e) {
                        toast({ text: errorText(e), tone: 'error' });
                      }
                    }}
                    className="text-xs font-semibold text-brand-600"
                  >
                    {tr('Undo split')}
                  </button>
                )}
              </p>
              <ul className="space-y-1.5">
                {inv.splits.map((s) => (
                  <li key={s.id}>
                    <div
                      className={`flex items-center gap-2 rounded-2xl border px-3 py-2.5 ${
                        s.id === shareId ? 'border-brand-400 ring-4 ring-brand-100' : 'border-line'
                      }`}
                    >
                      <button
                        disabled={s.balance <= 0 || inv.status !== 'ISSUED'}
                        onClick={() => setShareId(s.id)}
                        className="min-w-0 flex-1 text-start"
                      >
                        <span className="block truncate font-bold">{tr(s.label)}</span>
                        {s.lines.length > 0 && (
                          <span className="block truncate text-xs text-muted">
                            {s.lines.map((l) => `${l.quantity}× ${l.name}`).join(', ')}
                          </span>
                        )}
                      </button>
                      <span className="num text-end">
                        <span className="block font-extrabold">{money(s.amount)}</span>
                        <span
                          className={`block text-xs font-bold ${s.balance <= 0 ? 'text-emerald-700' : 'text-muted'}`}
                        >
                          {s.balance <= 0
                            ? tr('Paid')
                            : s.paid > 0
                              ? tr('{0} left', [money(s.balance)])
                              : tr('Unpaid')}
                        </span>
                      </span>
                      <button
                        onClick={() => printBill(inv.id, { splitId: s.id })}
                        aria-label={tr('Print {0}', [s.label])}
                        className="rounded-full p-2 text-muted hover:bg-sand hover:text-ink"
                      >
                        <Icon name="printer" size={16} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {inv.status === 'ISSUED' && (
            <div className="mt-5 flex flex-wrap gap-2">
              <Chip icon="printer" label={tr('Print bill')} onClick={() => printBill(inv.id)} />
              {inv.paid === 0 && (
                <Chip
                  icon="split"
                  label={inv.splits.length ? tr('Split again') : tr('Split bill')}
                  onClick={() => setSheet('split')}
                />
              )}
              {inv.paid === 0 && (
                <Chip icon="undo" label={tr('Reopen bill')} onClick={() => setSheet('reopen')} />
              )}
            </div>
          )}
          {inv.status === 'CANCELLED' && (
            <p className="mt-4 rounded-2xl bg-red-50 p-3 text-sm text-red-800">
              {tr('Reopened by')} {inv.cancelledBy}: {inv.cancelReason}
              {tr('. This number stays in the series.')}
            </p>
          )}
        </section>

        {/* ── Right: pay, or what to do after ── */}
        <section aria-label={inv.status === 'PAID' ? tr('Receipt') : tr('Take payment')}>
          {inv.status === 'ISSUED' &&
            (canPay ? (
              <PaymentPanel
                key={`${shareId ?? 'all'}-${inv.balance}`}
                invoice={inv}
                share={share}
                onPaid={(next) => {
                  put(next);
                  setLastChange(next.change ?? null);
                  void qc.invalidateQueries({ queryKey: ['shift'] });
                }}
                onNoShift={() => setSheet('drawer')}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center rounded-3xl bg-cream p-8 text-center">
                <Icon name="cash" size={34} className="text-brand-500" />
                <p className="mt-3 font-bold">{tr('A cashier takes the payment')}</p>
                <p className="text-sm text-muted">
                  {tr(
                    'The bill is printed. Hand it to the guest; the cashier settles it from Orders.',
                  )}
                </p>
              </div>
            ))}
          {inv.status === 'PAID' && (
            <PaidPanel
              invoice={inv}
              change={lastChange}
              canPay={canPay}
              onRefund={() => setSheet('refund')}
              onDone={props.onClose}
            />
          )}
        </section>
      </div>
    </Modal>
  );
}

function StatusPill({ inv }: { inv: Invoice }) {
  const s =
    inv.status === 'PAID'
      ? inv.refunded >= inv.total
        ? ['Refunded', 'bg-red-500/20 text-red-200']
        : inv.refunded > 0
          ? ['Part refunded', 'bg-amber-400/20 text-amber-200']
          : ['Paid', 'bg-emerald-400/20 text-emerald-200']
      : inv.status === 'CANCELLED'
        ? ['Cancelled', 'bg-red-500/20 text-red-200']
        : inv.paid > 0
          ? ['Part paid', 'bg-amber-400/20 text-amber-200']
          : ['Unpaid', 'bg-white/10 text-stone-200'];
  return <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${s[1]}`}>{tr(s[0])}</span>;
}

// ───────────────────────── Take payment (Day 12) ─────────────────────────

function PaymentPanel(props: {
  invoice: Invoice;
  share: Invoice['splits'][number] | null;
  onPaid: (inv: Invoice) => void;
  onNoShift: () => void;
}) {
  const money = useMoney();
  const owed = props.share
    ? Math.min(props.share.balance, props.invoice.balance)
    : props.invoice.balance;
  const methods = useTillMethods();
  const [method, setMethod] = useState<TillPaymentMethod>('CASH');
  const [text, setText] = useState(paisaText(owed));
  const [reference, setReference] = useState('');
  const [tip, setTip] = useState(0);
  const [busy, setBusy] = useState(false);
  const typed = typedPaisa(text) ?? 0;
  const cash = method === 'CASH';
  const applied = Math.min(typed, owed);
  // A tip is given by whoever settles the bill. In cash it comes out of what they handed over.
  const tipNow = typed < owed ? 0 : tip;
  const change = cash ? Math.max(0, typed - owed - tipNow) : 0;
  const tipShort = cash && tipNow > 0 && typed < owed + tipNow;
  const over = cash ? typed - owed : 0;
  const tooMuch = !cash && typed > owed;

  // Notes a guest is likely to hand over for this amount: £5, £10, £20 and £50.
  const notes = [
    ...new Set([owed, ...[5, 10, 20, 50].map((n) => Math.ceil(owed / (n * 100)) * n * 100)]),
  ]
    .filter((v) => v >= owed)
    .slice(0, 4);

  async function take() {
    setBusy(true);
    try {
      const next = await post<Invoice>(`/invoices/${props.invoice.id}/payments`, {
        method,
        amount: typed,
        ...(cash && { tendered: typed }),
        ...(tipNow > 0 && { tip: tipNow }),
        ...(reference.trim() && !cash && { reference: reference.trim() }),
        ...(props.share && { splitId: props.share.id }),
      });
      props.onPaid(next);
      toast({
        text:
          next.status === 'PAID'
            ? `Paid in full${next.change ? ` · give ${money(next.change)} change` : ''}`
            : `${money(applied)} taken by ${PAYMENT_METHOD_LABEL[method]} · ${money(next.balance)} left`,
        tone: 'success',
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NO_SHIFT') {
        toast({ text: tr('Open the cash drawer first'), tone: 'error' });
        props.onNoShift();
      } else toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="mb-2 text-sm font-bold">
        {props.share ? tr('{0} pays', [props.share.label]) : tr('How is the guest paying?')}
      </p>
      <div
        role="radiogroup"
        aria-label={tr('Payment method')}
        className={`grid gap-1.5 ${methods.length > 5 ? 'grid-cols-4' : 'grid-cols-5'}`}
      >
        {methods.map((m) => (
          <button
            key={m}
            role="radio"
            aria-checked={method === m}
            onClick={() => {
              setMethod(m);
              setText(paisaText(owed + (m === 'CASH' ? tip : 0)));
            }}
            className={`flex min-h-15 flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1 text-center text-[11px] leading-tight font-bold transition ${
              method === m
                ? 'border-brand-600 bg-brand-50 text-brand-700'
                : 'border-line text-stone-600 hover:bg-sand'
            }`}
          >
            <Icon name={METHOD_ICON[m]} size={20} />
            {m === 'BANK_TRANSFER' ? tr('Bank') : PAYMENT_METHOD_LABEL[m]}
          </button>
        ))}
      </div>

      <div className="mt-3 rounded-2xl bg-cream px-4 py-3">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-semibold text-muted">
            {cash ? tr('Cash received') : tr('Amount')}
          </span>
          <span className="num text-3xl font-extrabold" aria-label={tr('Amount entered')}>
            {money(typed)}
          </span>
        </div>
        <div className="num mt-1 flex justify-between text-sm">
          <span className="text-muted">
            {tr('Due')} {money(owed)}
          </span>
          {cash && change > 0 && (
            <span className="font-extrabold text-emerald-700" data-testid="change-due">
              {tr('Change')} {money(change)}
            </span>
          )}
          {cash && typed > 0 && typed < owed && (
            <span className="font-semibold text-amber-700">
              {tr('Part payment ·')} {money(owed - typed)} {tr('left')}
            </span>
          )}
          {tooMuch && (
            <span className="font-semibold text-red-600">{tr('More than what is due')}</span>
          )}
          {tipShort && (
            <span className="font-semibold text-red-600">
              {tr('Needs')} {money(owed + tipNow)} {tr('with the tip')}
            </span>
          )}
        </div>
      </div>

      <TipPicker
        tip={tipNow}
        disabled={typed < owed}
        change={over > 0 ? over : 0}
        onTip={(next) => {
          setTip(next);
          if (cash && typed < owed + next) setText(paisaText(owed + next));
        }}
      />

      <div className="mt-3">
        <MoneyPad
          value={text}
          onChange={setText}
          quick={(cash ? notes : [owed]).map((v, i) => ({
            label: i === 0 ? 'Exact' : Number(v / 100).toLocaleString(dateLocale),
            value: paisaText(v),
          }))}
        />
      </div>
      {!cash && (
        <input
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder={
            ON_TERMINAL.has(method)
              ? tr('Card slip number (optional)')
              : method === 'GIFT_CARD'
                ? tr('Gift card or voucher number (optional)')
                : tr('Transaction ID (optional)')
          }
          aria-label={tr('Reference')}
          className={`${inputCls} mt-3`}
        />
      )}
      <button
        disabled={busy || typed <= 0 || tooMuch || tipShort}
        onClick={take}
        className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 text-lg font-extrabold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.99] disabled:bg-stone-300 disabled:shadow-none"
      >
        {busy ? (
          tr('Taking payment…')
        ) : cash && change > 0 ? (
          <span className="flex flex-col leading-tight">
            <span>
              {tr('Take')} {money(owed + tipNow)}
            </span>
            <span className="text-sm font-bold text-white/85">
              {tr('give')} {money(change)} {tr('change')}
            </span>
          </span>
        ) : (
          tr('Take {0} by {1}', [money(applied + tipNow), PAYMENT_METHOD_LABEL[method]])
        )}
      </button>
    </div>
  );
}

/** A tip for whoever served (Day 27), on top of the bill and never part of the sales. */
function TipPicker(props: {
  tip: number;
  change: number;
  disabled: boolean;
  onTip: (paisa: number) => void;
}) {
  const money = useMoney();
  const [typing, setTyping] = useState(false);
  const presets = [100, 200, 500];
  const chip = (on: boolean) =>
    `num min-h-9 shrink-0 rounded-full px-3 text-sm font-bold transition disabled:opacity-40 ${
      on ? 'bg-ink text-white' : 'border border-line text-stone-700 hover:bg-sand'
    }`;
  const other = props.tip > 0 && !presets.includes(props.tip) && props.tip !== props.change;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={tr('Tip')}>
      <span className="me-1 text-xs font-semibold text-muted">{tr('Tip')}</span>
      <button
        disabled={props.disabled}
        onClick={() => {
          setTyping(false);
          props.onTip(0);
        }}
        className={chip(props.tip === 0 && !typing)}
      >
        {tr('None')}
      </button>
      {presets.map((p) => (
        <button
          key={p}
          disabled={props.disabled}
          onClick={() => {
            setTyping(false);
            props.onTip(p);
          }}
          className={chip(props.tip === p && !typing)}
        >
          {money(p).replace(/\.00$/, '')}
        </button>
      ))}
      {props.change > 0 && !presets.includes(props.change) && (
        <button
          disabled={props.disabled}
          onClick={() => {
            setTyping(false);
            props.onTip(props.change);
          }}
          className={chip(props.tip === props.change && !typing)}
        >
          {tr('Keep the change')} {money(props.change)}
        </button>
      )}
      {typing || other ? (
        <input
          autoFocus={typing}
          inputMode="decimal"
          aria-label={tr('Tip amount')}
          placeholder="£"
          defaultValue={other ? paisaText(props.tip) : ''}
          onChange={(e) => props.onTip(typedPaisa(e.target.value) ?? 0)}
          className="num h-9 w-20 rounded-full border border-line px-3 text-sm font-bold outline-none focus:border-brand-400"
        />
      ) : (
        <button disabled={props.disabled} onClick={() => setTyping(true)} className={chip(false)}>
          {tr('Other')}
        </button>
      )}
    </div>
  );
}

// ───────────────────────── Paid: receipt and sharing (Day 14) ─────────────────────────

function PaidPanel(props: {
  invoice: Invoice;
  change: number | null;
  canPay: boolean;
  onRefund: () => void;
  onDone: () => void;
}) {
  const inv = props.invoice;
  const money = useMoney();
  const [phone, setPhone] = useState(inv.customerPhone ?? '');
  const link = receiptLink(inv.shareToken);
  const message = `Thank you for visiting ${inv.restaurant.name}! Your receipt ${inv.number} (${money(inv.total)}): ${link}`;

  return (
    <div className="flex h-full flex-col">
      <div className="rounded-3xl bg-emerald-50 p-5 text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-emerald-600 text-white">
          <Icon name="check" size={26} />
        </span>
        <p className="mt-2 text-lg font-extrabold text-emerald-900">
          {tr('Paid')} {money(inv.total)}
        </p>
        {props.change ? (
          <p
            className="num mt-1 text-3xl font-extrabold text-emerald-800"
            data-testid="final-change"
          >
            {tr('Give')} {money(props.change)} {tr('change')}
          </p>
        ) : null}
        {inv.refunded > 0 && (
          <p className="mt-1 text-sm font-semibold text-red-700">
            {money(inv.refunded)} {tr('refunded')}
          </p>
        )}
      </div>

      <button
        onClick={() => printBill(inv.id, { paid: true })}
        className="mt-4 flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-ink font-bold text-white hover:bg-espresso-700"
      >
        <Icon name="printer" size={18} />{' '}
        {inv.printCount > 0 ? tr('Reprint receipt') : tr('Print receipt')}
      </button>

      <p className="mt-5 mb-2 text-sm font-bold">{tr('Send the receipt')}</p>
      <input
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
        placeholder={tr("Guest's mobile, e.g. 07700 900123")}
        inputMode="tel"
        aria-label={tr("Guest's mobile")}
        className={inputCls}
      />
      <div className="mt-2 grid grid-cols-3 gap-2">
        <a
          href={`https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(message)}`}
          target="_blank"
          rel="noreferrer"
          className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl bg-[#25D366] text-sm font-bold text-white"
        >
          <Icon name="message" size={16} /> {tr('WhatsApp')}
        </a>
        <a
          href={`sms:${phone.replace(/\s/g, '')}?&body=${encodeURIComponent(message)}`}
          className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border-2 border-line text-sm font-bold"
        >
          <Icon name="message" size={16} /> {tr('SMS')}
        </a>
        <button
          onClick={() =>
            navigator.clipboard
              .writeText(link)
              .then(() => toast({ text: tr('Receipt link copied'), tone: 'success' }))
              .catch(() => toast({ text: link }))
          }
          className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border-2 border-line text-sm font-bold"
        >
          <Icon name="share" size={16} /> {tr('Copy link')}
        </button>
      </div>
      <a
        href={link}
        target="_blank"
        rel="noreferrer"
        className="mt-2 text-center text-xs font-semibold text-brand-600"
      >
        {tr('Open the PDF receipt')}
      </a>

      <div className="mt-auto flex gap-2 pt-5">
        {props.canPay && inv.refunded < inv.total && (
          <button
            onClick={props.onRefund}
            className="rounded-2xl px-4 py-3 font-semibold text-red-600 hover:bg-red-50"
          >
            {tr('Refund')}
          </button>
        )}
        <button
          onClick={props.onDone}
          className="min-h-13 flex-1 rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember"
        >
          {tr('Done')}
        </button>
      </div>
    </div>
  );
}

// ───────────────────────── Reopen (Day 11) ─────────────────────────

function ReopenSheet(props: { invoice: Invoice; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function reopen() {
    setBusy(true);
    try {
      const done = await withApproval((approvalPin) =>
        post(`/orders/${props.invoice.orderId}/reopen`, { reason: reason.trim(), approvalPin }),
      );
      if (done) {
        toast({
          text: tr('Bill {0} reopened: the order can change again', [props.invoice.number]),
          tone: 'success',
        });
        props.onDone();
      }
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={tr('Reopen bill {0}?', [props.invoice.number])}
      subtitle={tr(
        'The bill is cancelled (its number stays in the series) and the order can take more items. Needs a manager.',
      )}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || reason.trim().length < 3}
          onClick={reopen}
          className="min-h-13 w-full rounded-2xl bg-ink text-lg font-bold text-white disabled:bg-stone-300"
        >
          {tr('Reopen bill')}
        </button>
      }
    >
      <div className="flex flex-wrap gap-2">
        {['Guest added items', 'Wrong item billed', 'Discount to add'].map((r) => (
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
        aria-label={tr('Reason')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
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

function Chip(props: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      onClick={props.onClick}
      className="flex min-h-10 items-center gap-1.5 rounded-full border border-line px-3.5 text-sm font-semibold text-stone-700 hover:bg-sand"
    >
      <Icon name={props.icon} size={15} /> {tr(props.label)}
    </button>
  );
}
