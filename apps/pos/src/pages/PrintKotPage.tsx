import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { clock } from '../lib/board';
import type { Kot } from '../lib/orders';
import { useSession } from '../lib/session';

const TYPE = { DINE_IN: 'DINE-IN', TAKEAWAY: 'TAKEAWAY', DELIVERY: 'DELIVERY' } as const;

/**
 * The 80 mm kitchen ticket, printed from the browser (QZ Tray for silent printing comes
 * later). Big, plain and black: it has to be read from across a hot kitchen.
 */
export function PrintKotPage() {
  const { id } = useParams();
  const restaurant = useSession((s) => s.session?.restaurant.name);
  const kot = useQuery({ queryKey: ['kot', id], queryFn: () => api<Kot>(`/kots/${id}`) });

  // Inside the till's hidden print frame (lib/print.ts) the till is told if the ticket fails.
  const embedded = new URLSearchParams(window.location.search).has('embed');

  useEffect(() => {
    if (!kot.data) return;
    document.title = `KOT #${kot.data.kotNo}`;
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
  }, [kot.data]);

  useEffect(() => {
    if (embedded && kot.isError)
      window.parent.postMessage({ type: 'print-failed' }, window.location.origin);
  }, [embedded, kot.isError]);

  if (kot.isError) return <p className="p-6">Could not load this ticket.</p>;
  if (!kot.data) return <p className="p-6">Loading ticket…</p>;
  const k = kot.data;
  const sent = new Date(k.createdAt);
  const lines = k.items.filter((i) => i.status !== 'VOIDED');

  return (
    <div className="min-h-dvh bg-stone-200 py-6 print:bg-white print:py-0">
      <style>{`
        @page { size: 80mm auto; margin: 0; }
        @media print { body { background: none !important; } .no-print { display: none !important; } }
      `}</style>
      <div className="no-print mx-auto mb-4 flex w-[80mm] gap-2">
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
        <p className="text-center text-[11px] uppercase">{restaurant}</p>
        <p className="mt-0.5 text-center text-[13px] font-bold tracking-widest">KITCHEN ORDER</p>
        <div className="my-2 border-y-2 border-black py-1.5 text-center">
          <p className="text-[30px] leading-none font-black">KOT #{k.kotNo}</p>
          <p className="mt-1 text-[16px] font-bold">
            {k.type === 'DINE_IN' ? `TABLE ${k.table ?? '-'}` : TYPE[k.type]}
            {k.type === 'DINE_IN' && k.guests ? ` · ${k.guests} PAX` : ''}
          </p>
          {k.customerName && k.type !== 'DINE_IN' && <p className="font-bold">{k.customerName}</p>}
          {k.dueAt && k.type !== 'DINE_IN' && (
            <p className="font-bold">
              {k.type === 'TAKEAWAY' ? 'PICKUP' : 'DELIVER BY'} {clock(k.dueAt)}
            </p>
          )}
        </div>
        {/* Black on white would be missed on paper too: the allergy prints inverted. */}
        {k.allergies && (
          <p className="my-2 bg-black px-2 py-1.5 text-center text-[16px] font-black text-white uppercase [print-color-adjust:exact]">
            !! Allergy: {k.allergies} !!
          </p>
        )}
        <div className="flex justify-between text-[11px]">
          <span>Order #{k.orderNo}</span>
          <span>{sent.toLocaleDateString('en-PK')}</span>
        </div>
        <div className="flex justify-between text-[11px]">
          <span>By {k.sentBy}</span>
          <span>{sent.toLocaleTimeString('en-PK', { hour: 'numeric', minute: '2-digit' })}</span>
        </div>
        <div className="my-2 border-t border-dashed border-black" />
        <ul className="space-y-1.5">
          {lines.map((i) => (
            <li key={i.id}>
              <p className="text-[15px] font-bold">
                {i.quantity} x {i.name}
                {i.variantName ? ` (${i.variantName})` : ''}
              </p>
              {[...i.contents, ...i.modifiers].map((m) => (
                <p key={m} className="pl-5">
                  + {m}
                </p>
              ))}
              {i.note && <p className="pl-5 font-bold">** {i.note} **</p>}
            </li>
          ))}
        </ul>
        <div className="my-2 border-t border-dashed border-black" />
        <p className="text-center text-[11px]">
          {lines.reduce((a, i) => a + i.quantity, 0)} item(s) · dinecentral
        </p>
      </article>
    </div>
  );
}
