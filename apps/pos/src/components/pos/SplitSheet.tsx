import { allocate, shareLines, splitEvenly } from '@dine/shared';
import { useState } from 'react';
import { post } from '../../lib/api';
import type { Invoice } from '../../lib/billing';
import { useMoney } from '../../lib/menu';
import { Icon } from '../icons';
import { Modal } from '../ui';
import { toast } from './Toasts';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * Split a bill (Day 13): equally between n guests, or by item / by guest, where each guest
 * takes the dishes they had. The amounts preview here exactly as the server will save them,
 * and always add back to the bill total, paisa included.
 */
export function SplitSheet(props: {
  invoice: Invoice;
  onClose: () => void;
  onSaved: (i: Invoice) => void;
}) {
  const inv = props.invoice;
  const money = useMoney();
  const [mode, setMode] = useState<'EQUAL' | 'ITEMS'>('EQUAL');
  const [parts, setParts] = useState(Math.max(2, Math.min(inv.guests ?? 2, 10)));
  const [guests, setGuests] = useState(Math.max(2, Math.min(inv.guests ?? 2, 8)));
  // Which guest has each unit of each line: unitOwner[lineId][unit] = guest index.
  const [owner, setOwner] = useState<Record<string, number[]>>(() =>
    Object.fromEntries(inv.lines.map((l) => [l.id, Array.from({ length: l.quantity }, () => 0)])),
  );
  const [busy, setBusy] = useState(false);

  const groups = Array.from({ length: guests }, (_, g) => ({
    label: `Guest ${g + 1}`,
    lines: inv.lines
      .map((l) => ({ lineId: l.id, quantity: owner[l.id].filter((o) => o === g).length }))
      .filter((p) => p.quantity > 0),
  })).filter((g) => g.lines.length > 0);

  let preview: { label: string; amount: number }[] = [];
  let problem: string | null = null;
  if (mode === 'EQUAL') {
    preview = splitEvenly(inv.total, parts).map((amount, i) => ({
      label: `Share ${i + 1} of ${parts}`,
      amount,
    }));
  } else if (groups.length < 2) {
    problem = 'Give at least two guests something';
  } else {
    const r = shareLines(
      inv.lines,
      groups.map((g) => g.lines),
    );
    problem = r.problem;
    if (!problem) {
      const amounts = allocate(inv.total, r.weights);
      preview = groups.map((g, i) => ({ label: g.label, amount: amounts[i] }));
    }
  }

  async function save() {
    setBusy(true);
    try {
      props.onSaved(
        await post<Invoice>(
          `/invoices/${inv.id}/split`,
          mode === 'EQUAL' ? { mode, parts } : { mode, groups },
        ),
      );
      toast({ text: `Bill split ${preview.length} ways`, tone: 'success' });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const stepper = (
    value: number,
    set: (n: number) => void,
    min: number,
    max: number,
    unit: string,
  ) => (
    <div className="flex items-center rounded-full bg-white p-1 ring-1 ring-line">
      <button
        aria-label={`Fewer ${unit}`}
        onClick={() => set(Math.max(min, value - 1))}
        className="flex size-11 items-center justify-center rounded-full hover:bg-sand"
      >
        <Icon name="minus" />
      </button>
      <span className="num w-24 text-center font-bold">
        {value} {unit}
      </span>
      <button
        aria-label={`More ${unit}`}
        onClick={() => set(Math.min(max, value + 1))}
        className="flex size-11 items-center justify-center rounded-full hover:bg-sand"
      >
        <Icon name="plus" />
      </button>
    </div>
  );

  return (
    <Modal
      title={`Split bill ${inv.number}`}
      subtitle={`Total ${money(inv.total)}. Each share prints and pays on its own.`}
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <button
          disabled={busy || !!problem || preview.length < 2}
          onClick={save}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300 disabled:shadow-none"
        >
          {problem ?? `Split ${preview.length} ways`}
        </button>
      }
    >
      <div role="tablist" className="grid grid-cols-2 rounded-full bg-sand p-1">
        {(
          [
            ['EQUAL', 'Equally'],
            ['ITEMS', 'By item / guest'],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`min-h-10 rounded-full text-sm font-bold ${mode === m ? 'bg-ink text-white' : 'text-muted'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'EQUAL' ? (
        <div className="mt-5 flex justify-center">{stepper(parts, setParts, 2, 10, 'ways')}</div>
      ) : (
        <>
          <div className="mt-5 flex items-center justify-between">
            <p className="text-sm text-muted">Tap a guest under each dish.</p>
            {stepper(
              guests,
              (n) => {
                setGuests(n);
                // Anything with a guest who is gone goes back to guest 1.
                setOwner((o) =>
                  Object.fromEntries(
                    Object.entries(o).map(([k, v]) => [k, v.map((g) => (g < n ? g : 0))]),
                  ),
                );
              },
              2,
              8,
              'guests',
            )}
          </div>
          <ul className="mt-4 space-y-2">
            {inv.lines.flatMap((l) =>
              owner[l.id].map((g, unit) => (
                <li
                  key={`${l.id}-${unit}`}
                  className="flex items-center gap-3 rounded-2xl border border-line px-3 py-2"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">
                      {l.name}
                      {l.variantName ? ` (${l.variantName})` : ''}
                      {l.quantity > 1 && (
                        <span className="text-muted">
                          {' '}
                          · {unit + 1} of {l.quantity}
                        </span>
                      )}
                    </span>
                    <span className="num text-xs text-muted">{money(l.unitPaisa)}</span>
                  </span>
                  <span className="flex gap-1" role="radiogroup" aria-label={`Who had ${l.name}`}>
                    {Array.from({ length: guests }, (_, i) => (
                      <button
                        key={i}
                        role="radio"
                        aria-checked={g === i}
                        onClick={() =>
                          setOwner((o) => ({
                            ...o,
                            [l.id]: o[l.id].map((x, u) => (u === unit ? i : x)),
                          }))
                        }
                        className={`num size-9 rounded-full text-sm font-bold ${
                          g === i ? 'bg-brand-600 text-white' : 'bg-sand text-stone-600'
                        }`}
                      >
                        {i + 1}
                      </button>
                    ))}
                  </span>
                </li>
              )),
            )}
          </ul>
        </>
      )}

      {preview.length > 0 && (
        <div className="mt-5 rounded-2xl bg-cream p-4">
          <ul className="num grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
            {preview.map((p) => (
              <li key={p.label} className="flex justify-between">
                <span className="text-muted">{p.label}</span>
                <span className="font-bold">{money(p.amount)}</span>
              </li>
            ))}
          </ul>
          <p className="num mt-2 border-t border-dashed border-line pt-2 text-right text-sm font-semibold text-emerald-700">
            Adds up to {money(preview.reduce((a, p) => a + p.amount, 0))}
          </p>
        </div>
      )}
    </Modal>
  );
}
