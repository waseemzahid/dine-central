import { rupeesToPaisa } from '@dine/shared';
import { tr } from '../../lib/i18n';

/** Rupees as typed ("1250.5") to paisa, or null while it is not a number yet. */
export function typedPaisa(text: string): number | null {
  if (!text.trim()) return null;
  try {
    return rupeesToPaisa(text);
  } catch {
    return null;
  }
}

/** "1250.50" from 125050, for putting an amount back into a pad. */
export const paisaText = (p: number) => (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

/**
 * A touch keypad for money amounts, with optional quick buttons (Exact, £20, ...).
 * The amount itself is shown by the caller.
 */
export function MoneyPad(props: {
  value: string;
  onChange: (v: string) => void;
  quick?: { label: string; value: string }[];
}) {
  const press = (k: string) => {
    if (k === '⌫') return props.onChange(props.value.slice(0, -1));
    if (k === '.' && props.value.includes('.')) return;
    const next = (props.value === '0' && k !== '.' ? k : props.value + k).slice(0, 10);
    if (/\.\d{3}$/.test(next)) return; // two decimals at most
    props.onChange(next);
  };
  return (
    <div>
      {props.quick && props.quick.length > 0 && (
        <div className="mb-2 grid grid-cols-4 gap-2">
          {props.quick.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => props.onChange(q.value)}
              className={`min-h-11 rounded-2xl text-sm font-bold ${
                props.value === q.value ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-700'
              }`}
            >
              {tr(q.label)}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'].map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => press(k)}
            aria-label={k === '⌫' ? tr('Delete') : k}
            className="min-h-12 rounded-2xl bg-sand text-xl font-semibold transition active:scale-95 active:bg-brand-100"
          >
            {k}
          </button>
        ))}
      </div>
    </div>
  );
}
