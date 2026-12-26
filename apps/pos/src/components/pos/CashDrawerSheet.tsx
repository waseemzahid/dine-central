import { PAYMENT_METHOD_LABEL } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { post } from '../../lib/api';
import { useCan, useShift, type ShiftReport } from '../../lib/billing';
import { useMoney } from '../../lib/menu';
import { printShift } from '../../lib/print';
import { Icon } from '../icons';
import { Modal, inputCls } from '../ui';
import { MoneyPad, typedPaisa } from './MoneyPad';
import { toast } from './Toasts';
import { tr, dateLocale } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * The cash drawer (Day 15). Closed: open a shift with the float in the drawer. Open: the
 * running totals, pay in / pay out, and the day closing (count the cash, see the variance).
 */
export function CashDrawerSheet(props: { onClose: () => void; onOpened?: () => void }) {
  const shift = useShift();
  const runsDrawer = useCan('drawer.manage');
  const [view, setView] = useState<'main' | 'in' | 'out' | 'close'>('main');
  const [closed, setClosed] = useState<ShiftReport | null>(null);

  if (!runsDrawer)
    return (
      <Modal title={tr('The cash drawer is closed')} onClose={props.onClose} width="max-w-md">
        <p className="text-muted">
          {tr('Payments need an open drawer. Ask a cashier or manager to open it, then try again.')}
        </p>
      </Modal>
    );
  if (closed) return <ClosedReport report={closed} onClose={props.onClose} />;
  if (shift.isLoading)
    return (
      <Modal title={tr('Cash drawer')} onClose={props.onClose} width="max-w-md">
        <div className="h-40 animate-pulse rounded-2xl bg-sand" />
      </Modal>
    );
  if (!shift.data) return <OpenShift onClose={props.onClose} onOpened={props.onOpened} />;
  if (view === 'in' || view === 'out')
    return <Movement shift={shift.data} kind={view} onDone={() => setView('main')} />;
  if (view === 'close')
    return <CloseShift shift={shift.data} onBack={() => setView('main')} onClosed={setClosed} />;
  return <DrawerSummary shift={shift.data} onClose={props.onClose} onView={setView} />;
}

function OpenShift(props: { onClose: () => void; onOpened?: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const float = typedPaisa(text) ?? 0;

  async function open() {
    setBusy(true);
    try {
      qc.setQueryData(['shift'], await post<ShiftReport>('/shifts', { openingFloat: float }));
      toast({ text: tr('Cash drawer open with {0} float', [money(float)]), tone: 'success' });
      props.onOpened?.();
      props.onClose();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
      void qc.invalidateQueries({ queryKey: ['shift'] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={tr('Open the cash drawer')}
      subtitle={tr(
        'Count the change in the drawer before the first sale. Payments need an open drawer.',
      )}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy}
          onClick={open}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300"
        >
          {busy ? tr('Opening…') : tr('Open with {0} float', [money(float)])}
        </button>
      }
    >
      <BigAmount label={tr('Opening float')} value={money(float)} />
      <MoneyPad
        value={text}
        onChange={setText}
        quick={['0', '50', '100', '200'].map((v) => ({
          label: v === '0' ? 'None' : `${Number(v).toLocaleString(dateLocale)}`,
          value: v,
        }))}
      />
    </Modal>
  );
}

/** Money that is not in the drawer because it is still with a rider (Day 22). */
function RidersHold({ shift }: { shift: ShiftReport }) {
  const money = useMoney();
  if (!shift.riders.length) return null;
  return (
    <div
      className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-950"
      data-testid="riders-hold"
    >
      <p className="font-bold">{tr('Cash still with riders, not in the drawer')}</p>
      <ul className="num mt-1.5 space-y-1">
        {shift.riders.map((r) => (
          <li key={r.riderId} className="flex justify-between">
            <span>
              {r.name} · {r.orders} {tr('deliver')}
              {r.orders === 1 ? 'y' : tr('ies')}
            </span>
            <b>{money(r.held)}</b>
          </li>
        ))}
      </ul>
      {shift.status === 'OPEN' && (
        <p className="mt-2 text-xs">
          {tr('Settle it under Takeaway & delivery when they are back.')}
        </p>
      )}
    </div>
  );
}

function DrawerSummary(props: {
  shift: ShiftReport;
  onClose: () => void;
  onView: (v: 'in' | 'out' | 'close') => void;
}) {
  const s = props.shift;
  const money = useMoney();
  return (
    <Modal
      title={tr('Cash drawer')}
      subtitle={tr('Open since {0} · {1}', [
        new Date(s.openedAt).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' }),
        s.openedBy,
      ])}
      onClose={props.onClose}
      width="max-w-lg"
      footer={
        <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-2">
          <button
            onClick={() => props.onView('in')}
            className="flex min-h-13 items-center justify-center gap-1.5 rounded-2xl border-2 border-line font-bold hover:bg-sand"
          >
            <Icon name="arrowDown" size={16} /> {tr('Pay in')}
          </button>
          <button
            onClick={() => props.onView('out')}
            className="flex min-h-13 items-center justify-center gap-1.5 rounded-2xl border-2 border-line font-bold hover:bg-sand"
          >
            <Icon name="arrowUp" size={16} /> {tr('Pay out')}
          </button>
          <button
            onClick={() => props.onView('close')}
            className="min-h-13 rounded-2xl bg-ink font-bold text-white hover:bg-espresso-700"
          >
            {tr('Close the day')}
          </button>
        </div>
      }
    >
      <div className="rounded-3xl bg-espresso p-5 text-white">
        <p className="text-xs font-semibold tracking-wider text-stone-400 uppercase">
          {tr('Cash that should be in the drawer')}
        </p>
        <p className="num mt-1 text-4xl font-extrabold tracking-tight" data-testid="expected-cash">
          {money(s.cash.expected)}
        </p>
        <dl className="num mt-4 grid grid-cols-2 gap-x-6 gap-y-1 text-sm text-stone-300">
          <Line label={tr('Float')} value={money(s.cash.float)} />
          <Line label={tr('+ Cash sales')} value={money(s.cash.sales)} />
          <Line label={tr('+ Pay-ins')} value={money(s.cash.payIns)} />
          <Line label={tr('− Refunds')} value={money(s.cash.refunds)} />
          <Line label={tr('+ Tips')} value={money(s.cash.tips)} />
          <Line label={tr('− Pay-outs')} value={money(s.cash.payOuts)} />
        </dl>
      </div>
      <RidersHold shift={s} />
      <p className="mt-5 mb-2 text-sm font-bold">{tr('Taken this shift')}</p>
      <ul className="divide-y divide-line rounded-2xl border border-line">
        {s.modes.map((m) => (
          <li key={m.method} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <span className="font-semibold">
              {tr(PAYMENT_METHOD_LABEL[m.method])}{' '}
              <span className="font-normal text-muted">
                · {m.count} {tr('payment')}
                {m.count === 1 ? '' : 's'}
              </span>
            </span>
            <span className="num font-bold">{money(m.net)}</span>
          </li>
        ))}
      </ul>
      {s.bills.unpaidBills > 0 && (
        <p className="mt-3 flex items-center gap-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-900">
          <Icon name="alert" size={16} />
          {s.bills.unpaidBills} {tr('bill')}
          {s.bills.unpaidBills === 1 ? '' : 's'} {tr('printed but not paid (')}
          {money(s.bills.unpaidTotal)})
        </p>
      )}
      {s.movements.length > 0 && (
        <>
          <p className="mt-5 mb-2 text-sm font-bold">{tr('Pay-ins and pay-outs')}</p>
          <ul className="space-y-1 text-sm">
            {s.movements.map((m) => (
              <li key={m.id} className="flex justify-between">
                <span>
                  {m.kind === 'PAY_IN' ? tr('In') : tr('Out')}: {m.reason}{' '}
                  <span className="text-muted">· {m.by.split(' ')[0]}</span>
                </span>
                <span className="num font-semibold">
                  {m.kind === 'PAY_OUT' && '− '}
                  {money(m.amount)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <button
        onClick={() => printShift(s.id)}
        className="mt-4 flex items-center gap-1.5 text-sm font-semibold text-brand-600"
      >
        <Icon name="printer" size={15} /> {tr('Print shift so far')}
      </button>
    </Modal>
  );
}

function Movement(props: { shift: ShiftReport; kind: 'in' | 'out'; onDone: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = typedPaisa(text) ?? 0;
  const out = props.kind === 'out';
  const reasons = out
    ? ['Supplier', 'Petty cash', 'Tips to staff', 'Staff advance', 'Bank deposit']
    : ['Change top-up', 'Owner cash'];

  async function save() {
    setBusy(true);
    try {
      qc.setQueryData(
        ['shift'],
        await post<ShiftReport>(`/shifts/${props.shift.id}/movements`, {
          kind: out ? 'PAY_OUT' : 'PAY_IN',
          amount,
          reason: reason.trim(),
        }),
      );
      toast({ text: `${out ? 'Paid out' : 'Paid in'} ${money(amount)}`, tone: 'success' });
      props.onDone();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={out ? tr('Pay out of the drawer') : tr('Pay into the drawer')}
      subtitle={
        out ? tr('Cash taken out, e.g. to pay a supplier.') : tr('Cash put in, e.g. more change.')
      }
      onClose={props.onDone}
      width="max-w-md"
      footer={
        <button
          disabled={busy || amount <= 0 || reason.trim().length < 3}
          onClick={save}
          className="min-h-13 w-full rounded-2xl bg-ink text-lg font-bold text-white disabled:bg-stone-300"
        >
          {out ? tr('Pay out') : tr('Pay in')} {money(amount)}
        </button>
      }
    >
      <BigAmount label={tr('Amount')} value={money(amount)} />
      <MoneyPad value={text} onChange={setText} />
      <div className="mt-4 flex flex-wrap gap-2">
        {reasons.map((r) => (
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
        placeholder={tr('What is it for?')}
        aria-label={tr('Reason')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
  );
}

function CloseShift(props: {
  shift: ShiftReport;
  onBack: () => void;
  onClosed: (r: ShiftReport) => void;
}) {
  const money = useMoney();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const counted = typedPaisa(text);
  const variance = counted === null ? null : counted - props.shift.cash.expected;

  async function close() {
    if (counted === null) return;
    setBusy(true);
    try {
      const report = await post<ShiftReport>(`/shifts/${props.shift.id}/close`, {
        countedCash: counted,
        note: note.trim() || undefined,
      });
      qc.setQueryData(['shift'], null);
      props.onClosed(report);
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={tr('Close the day')}
      subtitle={tr('Count every note and coin in the drawer and type the total.')}
      onClose={props.onBack}
      width="max-w-md"
      footer={
        <button
          disabled={busy || counted === null}
          onClick={close}
          className="min-h-13 w-full rounded-2xl bg-ink text-lg font-bold text-white disabled:bg-stone-300"
        >
          {busy ? tr('Closing…') : tr('Close shift and print')}
        </button>
      }
    >
      <BigAmount label={tr('Counted cash')} value={counted === null ? '—' : money(counted)} />
      <MoneyPad value={text} onChange={setText} />
      {variance !== null && <VarianceNote variance={variance} money={money} />}
      <RidersHold shift={props.shift} />
      {props.shift.bills.unpaidBills > 0 && (
        <p className="mt-3 text-sm text-amber-800">
          {props.shift.bills.unpaidBills}{' '}
          {tr('bill(s) are still unpaid. They stay open for the next shift.')}
        </p>
      )}
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={tr('Note (optional)')}
        aria-label={tr('Note')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
  );
}

function ClosedReport({ report: r, onClose }: { report: ShiftReport; onClose: () => void }) {
  const money = useMoney();
  return (
    <Modal
      title={tr('Day closed')}
      subtitle={tr('Shift by {0} · closed by {1}', [r.openedBy, r.closedBy])}
      onClose={onClose}
      width="max-w-md"
      footer={
        <div className="flex gap-2">
          <button
            onClick={() => printShift(r.id)}
            className="flex min-h-13 flex-1 items-center justify-center gap-2 rounded-2xl bg-ink font-bold text-white"
          >
            <Icon name="printer" size={18} /> {tr('Print closing report')}
          </button>
          <button onClick={onClose} className="rounded-2xl px-5 font-semibold hover:bg-sand">
            {tr('Done')}
          </button>
        </div>
      }
    >
      <dl className="num space-y-1.5 text-sm">
        <Line label={tr('Expected cash')} value={money(r.cash.expected)} dark />
        <Line label={tr('Counted cash')} value={money(r.cash.counted ?? 0)} dark />
      </dl>
      <VarianceNote variance={r.cash.variance ?? 0} money={money} />
      <RidersHold shift={r} />
      <p className="mt-5 mb-2 text-sm font-bold">{tr('Sales by mode')}</p>
      <ul className="divide-y divide-line rounded-2xl border border-line">
        {r.modes.map((m) => (
          <li key={m.method} className="flex justify-between px-4 py-2 text-sm">
            <span>{tr(PAYMENT_METHOD_LABEL[m.method])}</span>
            <span className="num font-bold">{money(m.net)}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function VarianceNote({ variance, money }: { variance: number; money: (p: number) => string }) {
  const tone =
    variance === 0
      ? 'bg-emerald-50 text-emerald-800'
      : variance < 0
        ? 'bg-red-50 text-red-800'
        : 'bg-amber-50 text-amber-900';
  return (
    <div className={`mt-4 rounded-2xl p-4 ${tone}`} data-testid="variance">
      <p className="text-xs font-bold tracking-wider uppercase">{tr('Variance')}</p>
      <p className="num text-2xl font-extrabold">
        {variance > 0 ? '+' : ''}
        {money(variance)}
      </p>
      <p className="text-sm">
        {variance === 0
          ? tr('The drawer matches.')
          : variance < 0
            ? tr('{0} short: there is less cash than there should be.', [money(-variance)])
            : tr('{0} over: there is more cash than there should be.', [money(variance)])}
      </p>
    </div>
  );
}

function BigAmount({ label, value }: { label: string; value: string }) {
  return (
    <div className="mb-3 rounded-2xl bg-cream px-4 py-3 text-end">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className="num text-3xl font-extrabold">{value}</p>
    </div>
  );
}

function Line({ label, value, dark }: { label: string; value: string; dark?: boolean }) {
  return (
    <div className="flex justify-between">
      <dt className={dark ? 'text-muted' : ''}>{label}</dt>
      <dd className={`font-semibold ${dark ? 'text-ink' : 'text-white'}`}>{value}</dd>
    </div>
  );
}
