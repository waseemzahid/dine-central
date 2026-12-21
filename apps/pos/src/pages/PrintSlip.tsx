import { useEffect, type ReactNode } from 'react';

/**
 * Shared frame for the 80 mm slips (bill, receipt, shift report): prints itself once its data
 * is in, tells the till if loading failed, and shows Print again / Close when opened in a tab.
 */
export function usePrintWhenReady(title: string | null, failed: boolean) {
  const embedded = new URLSearchParams(window.location.search).has('embed');
  useEffect(() => {
    if (!title) return;
    document.title = title;
    let cancelled = false;
    // Wait for the fonts, or the first print can come out in a fallback font.
    void document.fonts.ready.then(() =>
      setTimeout(() => {
        if (!cancelled) window.print();
      }, 150),
    );
    return () => {
      cancelled = true;
    };
  }, [title]);
  useEffect(() => {
    if (embedded && failed)
      window.parent.postMessage({ type: 'print-failed' }, window.location.origin);
  }, [embedded, failed]);
}

/** `bare`: a picture of the slip, without its buttons. */
export function Slip({ children, bare }: { children: ReactNode; bare?: boolean }) {
  return (
    <div className="min-h-dvh bg-stone-200 py-6 print:bg-white print:py-0">
      <style>{`
        @page { size: 80mm auto; margin: 0; }
        @media print { body { background: none !important; } .no-print { display: none !important; } }
      `}</style>
      <div className={`no-print mx-auto mb-4 w-[80mm] gap-2 ${bare ? 'hidden' : 'flex'}`}>
        <button
          onClick={() => window.print()}
          className="flex-1 rounded-xl bg-ink py-2.5 text-sm font-bold text-white"
        >
          Print again
        </button>
        <button
          onClick={() => window.close()}
          className="rounded-xl bg-white px-4 py-2.5 text-sm font-bold"
        >
          Close
        </button>
      </div>
      <article className="mx-auto w-[80mm] bg-white px-[4mm] py-[5mm] font-mono text-[12px] leading-snug text-black shadow-lg print:shadow-none">
        {children}
      </article>
    </div>
  );
}

export const Rule = ({ dashed }: { dashed?: boolean }) => (
  <div className={`my-2 border-t border-black ${dashed ? 'border-dashed' : 'border-t-2'}`} />
);

export function Pair(props: {
  left: ReactNode;
  right: ReactNode;
  strong?: boolean;
  big?: boolean;
}) {
  return (
    <div
      className={`flex justify-between gap-2 ${props.strong ? 'font-bold' : ''} ${props.big ? 'text-[16px] font-black' : ''}`}
    >
      <span>{props.left}</span>
      <span className="shrink-0 text-right">{props.right}</span>
    </div>
  );
}
