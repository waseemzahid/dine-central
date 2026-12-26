import { create } from 'zustand';
import { Icon, type IconName } from '../icons';
import { tr } from '../../lib/i18n';

export type ToastTone = 'info' | 'success' | 'ready' | 'error';
export interface Toast {
  id: number;
  text: string;
  tone: ToastTone;
  action?: { label: string; onClick: () => void };
}

let nextId = 1;
export const useToasts = create<{
  toasts: Toast[];
  push: (t: Omit<Toast, 'id' | 'tone'> & { tone?: ToastTone }) => void;
  dismiss: (id: number) => void;
}>((set, get) => ({
  toasts: [],
  push: (t) => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts.slice(-2), { tone: 'info', ...t, id }] }));
    setTimeout(() => get().dismiss(id), t.tone === 'ready' ? 9000 : t.action ? 7000 : 4000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** Shorthand for components: toast('Saved') or toast({ text, tone, action }). */
export const toast = (t: string | Parameters<ReturnType<typeof useToasts.getState>['push']>[0]) =>
  useToasts.getState().push(typeof t === 'string' ? { text: t } : t);

const STYLE: Record<ToastTone, { cls: string; icon: IconName }> = {
  info: { cls: 'bg-ink text-white', icon: 'bell' },
  success: { cls: 'bg-ink text-white', icon: 'check' },
  ready: { cls: 'bg-emerald-600 text-white ring-4 ring-emerald-200', icon: 'bell' },
  error: { cls: 'bg-red-600 text-white', icon: 'alert' },
};

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 flex w-[min(92vw,460px)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => {
        const s = STYLE[t.tone];
        return (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex animate-rise items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold shadow-lift ${s.cls}`}
          >
            <span
              className={`flex size-8 shrink-0 items-center justify-center rounded-full bg-white/15 ${t.tone === 'ready' ? 'animate-pulse' : ''}`}
            >
              <Icon name={s.icon} size={16} />
            </span>
            <span className="flex-1">{t.text}</span>
            {t.action && (
              <button
                onClick={() => {
                  t.action!.onClick();
                  dismiss(t.id);
                }}
                className="rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/25"
              >
                {tr(t.action.label)}
              </button>
            )}
            <button
              aria-label={tr('Dismiss')}
              onClick={() => dismiss(t.id)}
              className="rounded-full p-1 opacity-60 hover:opacity-100"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
