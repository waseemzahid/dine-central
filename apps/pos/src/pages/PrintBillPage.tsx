import { PAYMENT_METHOD_LABEL, formatPaisa } from '@dine/shared';
import { useParams, useSearchParams } from 'react-router-dom';
import { useInvoice } from '../lib/billing';
import { Pair, Rule, Slip, usePrintWhenReady } from './PrintSlip';

const PLACE = { DINE_IN: 'DINE-IN', TAKEAWAY: 'TAKEAWAY', DELIVERY: 'DELIVERY' } as const;

/**
 * The 80 mm bill / receipt (Days 11 and 14): logo, the restaurant's details and VAT number, the lines,
 * the tax breakdown, payments and change, and the footer. Before payment it is the BILL the
 * guest checks; after payment, the SALES RECEIPT (reprints say DUPLICATE). ?split= prints
 * one guest's share of a split bill.
 */
export function PrintBillPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const inv = useInvoice(id ?? null);
  const split = inv.data?.splits.find((s) => s.id === params.get('split'));
  usePrintWhenReady(inv.data ? inv.data.number : null, inv.isError);

  if (inv.isError) return <p className="p-6">Could not load this bill.</p>;
  if (!inv.data) return <p className="p-6">Loading bill…</p>;
  const b = inv.data;
  const r = b.restaurant;
  const money = (p: number) => formatPaisa(p, r.currencySymbol);
  const when = (d: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: r.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(d));
  const paid = b.status === 'PAID';
  const title =
    b.status === 'CANCELLED'
      ? 'CANCELLED'
      : split
        ? 'BILL · SHARE'
        : paid
          ? 'SALES RECEIPT'
          : 'BILL';

  return (
    <Slip>
      {r.logoUrl && (
        <img
          src={r.logoUrl}
          alt=""
          className="mx-auto mb-2 max-h-[18mm] max-w-[40mm] object-contain grayscale"
        />
      )}
      <p className="text-center text-[15px] font-black uppercase">{r.name}</p>
      {r.address && <p className="text-center text-[11px]">{r.address}</p>}
      {r.phone && <p className="text-center text-[11px]">Tel: {r.phone}</p>}
      {r.taxNumber && <p className="text-center text-[11px]">VAT No: {r.taxNumber}</p>}
      {r.receiptHeader && (
        <p className="mt-1 text-center text-[11px] whitespace-pre-line">{r.receiptHeader}</p>
      )}
      <Rule />
      <p className="text-center text-[14px] font-black tracking-widest">{title}</p>
      {paid && b.printCount > 1 && (
        <p className="mt-0.5 text-center text-[12px] font-bold">** DUPLICATE COPY **</p>
      )}
      <Pair left={<b>{b.number}</b>} right={when(b.createdAt)} />
      <Pair
        left={`Order #${b.orderNo}`}
        right={
          b.orderType === 'DINE_IN'
            ? `TABLE ${b.table ?? '-'}${b.guests ? ` · ${b.guests} PAX` : ''}`
            : PLACE[b.orderType]
        }
      />
      {b.customerName && <p>Guest: {b.customerName}</p>}
      {b.orderType === 'DELIVERY' && (
        <p className="text-[14px] font-bold">
          {b.customerPhone}
          <br />
          {b.address}
        </p>
      )}
      <p>Served by {b.billedBy}</p>
      <Rule dashed />

      <ul className="space-y-1">
        {b.lines.map((l) => (
          <li key={l.id}>
            <Pair
              strong
              left={`${l.quantity} x ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`}
              right={money(l.amountPaisa)}
            />
            {l.extras.length > 0 && <p className="ps-4 text-[11px]">{l.extras.join(', ')}</p>}
            {l.quantity > 1 && <p className="ps-4 text-[11px]">{money(l.unitPaisa)} each</p>}
          </li>
        ))}
      </ul>
      <Rule dashed />

      <Pair left="Subtotal" right={money(b.subtotal)} />
      {b.discount > 0 && (
        <Pair left={b.discountLabel ?? 'Discount'} right={`- ${money(b.discount)}`} />
      )}
      {b.serviceCharge > 0 && (
        <Pair
          left={`Service charge (${b.serviceChargeBp / 100}%)`}
          right={money(b.serviceCharge)}
        />
      )}
      <Pair
        left={`${b.taxLabel} (${b.taxRateBp / 100}%)${b.pricesIncludeTax ? ' incl.' : ''}`}
        right={money(b.tax)}
      />
      {b.deliveryCharge > 0 && <Pair left="Delivery" right={money(b.deliveryCharge)} />}
      <Rule />
      <Pair big left="TOTAL" right={money(b.total)} />
      <Rule />

      {split && (
        <>
          <Pair big left={split.label.toUpperCase()} right={money(split.amount)} />
          {split.lines.length > 0 && (
            <p className="text-[11px]">
              {split.lines.map((l) => `${l.quantity} x ${l.name}`).join(', ')}
            </p>
          )}
          <Rule dashed />
        </>
      )}

      {b.payments.map((p) =>
        p.kind === 'REFUND' ? (
          <Pair
            key={p.id}
            left={`Refund (${PAYMENT_METHOD_LABEL[p.method]})`}
            right={`- ${money(p.amount)}`}
          />
        ) : (
          <div key={p.id}>
            <Pair left={`Paid by ${PAYMENT_METHOD_LABEL[p.method]}`} right={money(p.amount)} />
            {p.tip > 0 && <Pair left="  Tip, thank you" right={money(p.tip)} />}
            {p.tendered !== null && p.change ? (
              <p className="ps-4 text-[11px]">
                Given {money(p.tendered)} · change {money(p.change)}
              </p>
            ) : null}
            {p.reference && <p className="ps-4 text-[11px]">Ref {p.reference}</p>}
          </div>
        ),
      )}
      {!paid && b.status === 'ISSUED' && (
        <Pair strong left="Balance due" right={money(b.balance)} />
      )}

      <div className="mt-3 text-center text-[11px]">
        {r.receiptFooter && <p className="whitespace-pre-line">{r.receiptFooter}</p>}
        <p className="mt-1">Powered by DineLume</p>
      </div>
    </Slip>
  );
}
