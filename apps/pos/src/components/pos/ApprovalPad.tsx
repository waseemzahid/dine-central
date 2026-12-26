import { useEffect, useState } from 'react';
import { usePinRequest } from '../../lib/billing';
import { Icon } from '../icons';
import { tr } from '../../lib/i18n';

/**
 * The manager's PIN pad, opened by withApproval() when an action needs approval: a discount,
 * voiding food the kitchen has, reopening a bill or a refund. The manager types their PIN on
 * this till; it approves this one action and signs no one in.
 */
export function ApprovalPad() {
  const request = usePinRequest((s) => s.request);
  const [pin, setPin] = useState('');

  useEffect(() => setPin(''), [request]);

  const finish = (value: string | null) => {
    request?.resolve(value);
    usePinRequest.setState({ request: null });
  };

  const press = (k: string) => {
    if (k === '⌫') return setPin((p) => p.slice(0, -1));
    const next = (pin + k).slice(0, 4);
    setPin(next);
    if (next.length === 4) setTimeout(() => finish(next), 120);
  };

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === 'Escape') finish(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!request) return null;
  return (
    <div className="fixed inset-0 z-[60] flex animate-fade items-center justify-center bg-espresso/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-label={tr('Approval needed')}
        className="w-full max-w-sm animate-rise rounded-[28px] bg-white p-6 text-center shadow-lift"
      >
        <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-brand-100 text-brand-600">
          <Icon name="lock" size={26} />
        </span>
        <h2 className="mt-3 text-xl font-extrabold tracking-tight">{tr('Approval needed')}</h2>
        <p className="mt-1 text-sm text-muted">
          {request.message}
          {tr('. They type it on this till.')}
        </p>
        <div
          className="mt-5 flex justify-center gap-3"
          aria-label={tr('{0} of 4 digits entered', [pin.length])}
        >
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className={`size-4 rounded-full transition ${i < pin.length ? 'scale-110 bg-ink' : 'bg-line'}`}
            />
          ))}
        </div>
        <p className="mt-3 h-5 text-sm font-semibold text-red-600" role="alert">
          {request.error && pin.length === 0 ? request.error : ''}
        </p>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].map((k, i) =>
            k ? (
              <button
                key={i}
                onClick={() => press(k)}
                aria-label={k === '⌫' ? tr('Delete') : k}
                className="min-h-14 rounded-2xl bg-sand text-2xl font-semibold transition active:scale-95 active:bg-brand-100"
              >
                {k}
              </button>
            ) : (
              <span key={i} />
            ),
          )}
        </div>
        <button
          onClick={() => finish(null)}
          className="mt-4 w-full rounded-2xl py-3 font-semibold text-muted hover:bg-sand"
        >
          {tr('Cancel')}
        </button>
      </div>
    </div>
  );
}
