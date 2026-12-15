import { PAYMENT_METHOD_LABEL, formatPaisa } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { ShiftReport } from '../lib/billing';
import { useMenu } from '../lib/menu';
import { useSession } from '../lib/session';
import { Pair, Rule, Slip, usePrintWhenReady } from './PrintSlip';

/** The day closing slip (Day 15): sales by mode, the drawer's cash, counted and variance. */
export function PrintShiftPage() {
  const { id } = useParams();
  const restaurant = useSession((s) => s.session?.restaurant.name);
  const symbol = useMenu().data?.settings.currencySymbol ?? 'Rs';
  const q = useQuery({ queryKey: ['shift', id], queryFn: () => api<ShiftReport>(`/shifts/${id}`) });
  usePrintWhenReady(q.data ? 'Shift report' : null, q.isError);

  if (q.isError) return <p className="p-6">Could not load this shift.</p>;
  if (!q.data) return <p className="p-6">Loading…</p>;
  const s = q.data;
  const money = (p: number) => formatPaisa(p, symbol);
  const when = (d: string) =>
    new Date(d).toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <Slip>
      <p className="text-center text-[11px] uppercase">{restaurant}</p>
      <p className="text-center text-[15px] font-black tracking-widest">
        {s.status === 'CLOSED' ? 'DAY CLOSING' : 'SHIFT (OPEN)'}
      </p>
      <Rule />
      <Pair left="Opened" right={`${when(s.openedAt)}`} />
      <Pair left="" right={`by ${s.openedBy}`} />
      {s.closedAt && (
        <>
          <Pair left="Closed" right={when(s.closedAt)} />
          <Pair left="" right={`by ${s.closedBy}`} />
        </>
      )}
      <Rule dashed />
      <p className="font-bold">SALES BY MODE</p>
      {s.modes
        .filter((m) => m.received || m.refunded)
        .map((m) => (
          <div key={m.method}>
            <Pair
              left={`${PAYMENT_METHOD_LABEL[m.method]} (${m.count})`}
              right={money(m.received)}
            />
            {m.refunded > 0 && <Pair left="  refunds" right={`- ${money(m.refunded)}`} />}
          </div>
        ))}
      <Pair strong left="Total received" right={money(s.received - s.refunded)} />
      <Rule dashed />
      <p className="font-bold">BILLS</p>
      <Pair left="Bills paid" right={s.bills.bills} />
      <Pair left="Gross" right={money(s.bills.subtotal)} />
      <Pair left="Discounts" right={`- ${money(s.bills.discount)}`} />
      <Pair left="Service charge" right={money(s.bills.serviceCharge)} />
      <Pair left="Tax" right={money(s.bills.tax)} />
      {s.bills.deliveryCharge > 0 && (
        <Pair left="Delivery charges" right={money(s.bills.deliveryCharge)} />
      )}
      <Pair strong left="Net sales" right={money(s.bills.total)} />
      {s.bills.unpaidBills > 0 && (
        <Pair left={`Unpaid bills (${s.bills.unpaidBills})`} right={money(s.bills.unpaidTotal)} />
      )}
      <Rule dashed />
      <p className="font-bold">CASH DRAWER</p>
      <Pair left="Opening float" right={money(s.cash.float)} />
      <Pair left="+ Cash sales" right={money(s.cash.sales)} />
      {s.cash.tips > 0 && <Pair left="+ Cash tips" right={money(s.cash.tips)} />}
      <Pair left="- Cash refunds" right={money(s.cash.refunds)} />
      <Pair left="+ Pay-ins" right={money(s.cash.payIns)} />
      <Pair left="- Pay-outs" right={money(s.cash.payOuts)} />
      <Pair strong left="Expected cash" right={money(s.cash.expected)} />
      {s.cash.counted !== null && (
        <>
          <Pair strong left="Counted cash" right={money(s.cash.counted)} />
          <Pair
            big
            left="VARIANCE"
            right={`${(s.cash.variance ?? 0) > 0 ? '+' : ''}${money(s.cash.variance ?? 0)}`}
          />
          <p className="text-[11px]">
            {(s.cash.variance ?? 0) === 0
              ? 'Drawer matches.'
              : (s.cash.variance ?? 0) < 0
                ? 'SHORT: less cash than expected.'
                : 'OVER: more cash than expected.'}
          </p>
        </>
      )}
      {s.riders.length > 0 && (
        <>
          <Rule dashed />
          <p className="font-bold">STILL WITH RIDERS</p>
          {s.riders.map((r) => (
            <Pair key={r.riderId} left={`${r.name} (${r.orders})`} right={money(r.held)} />
          ))}
        </>
      )}
      {s.movements.length > 0 && (
        <>
          <Rule dashed />
          <p className="font-bold">PAY-INS / PAY-OUTS</p>
          {s.movements.map((m) => (
            <Pair
              key={m.id}
              left={`${m.kind === 'PAY_IN' ? 'In' : 'Out'}: ${m.reason}`}
              right={`${m.kind === 'PAY_IN' ? '' : '- '}${money(m.amount)}`}
            />
          ))}
        </>
      )}
      {s.closeNote && <p className="mt-2 text-[11px]">Note: {s.closeNote}</p>}
      <Rule />
      <p className="mt-6 text-[11px]">Cashier signature: ____________________</p>
      <p className="mt-4 text-[11px]">Manager signature: ____________________</p>
    </Slip>
  );
}
