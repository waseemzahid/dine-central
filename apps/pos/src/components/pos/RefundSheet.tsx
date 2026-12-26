import { PAYMENT_METHOD_LABEL, type TillPaymentMethod } from '@dine/shared';
import { useState } from 'react';
import { post } from '../../lib/api';
import { withApproval, type Invoice } from '../../lib/billing';
import { useMoney, useTillMethods } from '../../lib/menu';
import { Modal, inputCls } from '../ui';
import { MoneyPad, paisaText, typedPaisa } from './MoneyPad';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Money back on a paid bill (Day 13): part or all, with a reason and a manager's PIN. */
export function RefundSheet(props: {
  invoice: Invoice;
  onClose: () => void;
  onSaved: (i: Invoice) => void;
}) {
  const inv = props.invoice;
  const money = useMoney();
  const refundable = inv.paid - inv.refunded;
  const methods = useTillMethods();
  const paidBy = inv.payments.find((p) => p.kind === 'PAYMENT')?.method;
  // Back the way it came, when the till still takes that way; otherwise cash.
  const firstMethod = methods.find((m) => m === paidBy) ?? 'CASH';
  const [text, setText] = useState(paisaText(refundable));
  const [method, setMethod] = useState<TillPaymentMethod>(firstMethod);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = typedPaisa(text) ?? 0;

  async function refund() {
    setBusy(true);
    try {
      const next = await withApproval((approvalPin) =>
        post<Invoice>(`/invoices/${inv.id}/refunds`, {
          amount,
          method,
          reason: reason.trim(),
          approvalPin,
        }),
      );
      if (next) {
        toast({
          text: tr('Refunded {0} by {1}', [money(amount), PAYMENT_METHOD_LABEL[method]]),
          tone: 'success',
        });
        props.onSaved(next);
      }
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={tr('Refund on {0}', [inv.number])}
      subtitle={tr("Up to {0}. Needs a manager's PIN.", [money(refundable)])}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy || amount <= 0 || amount > refundable || reason.trim().length < 3}
          onClick={refund}
          className="min-h-13 w-full rounded-2xl bg-red-600 text-lg font-bold text-white disabled:bg-stone-300"
        >
          {tr('Refund')} {money(amount)}
        </button>
      }
    >
      <div className="mb-3 rounded-2xl bg-cream px-4 py-3 text-end">
        <p className="text-xs font-semibold text-muted">{tr('Refund amount')}</p>
        <p className="num text-3xl font-extrabold">{money(amount)}</p>
        {amount > refundable && <p className="text-sm text-red-600">{tr('More than was paid')}</p>}
      </div>
      <MoneyPad
        value={text}
        onChange={setText}
        quick={[{ label: tr('All'), value: paisaText(refundable) }]}
      />
      <p className="mt-4 mb-2 text-sm font-bold">{tr('Give it back by')}</p>
      <div className="flex flex-wrap gap-2">
        {methods.map((m) => (
          <button
            key={m}
            onClick={() => setMethod(m)}
            className={`min-h-10 rounded-full px-3.5 text-sm font-semibold ${
              method === m ? 'bg-ink text-white' : 'border border-line text-stone-700'
            }`}
          >
            {tr(PAYMENT_METHOD_LABEL[m])}
          </button>
        ))}
      </div>
      <p className="mt-4 mb-2 text-sm font-bold">{tr('Why?')}</p>
      <div className="flex flex-wrap gap-2">
        {['Food quality', 'Wrong item served', 'Charged twice', 'Guest complaint'].map((r) => (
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
        aria-label={tr('Refund reason')}
        className={`${inputCls} mt-3`}
      />
    </Modal>
  );
}
