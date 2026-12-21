import { calculateTotals, formatPaisa } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Pair, Rule, Slip, usePrintWhenReady } from './PrintSlip';

interface Settings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  receiptHeader: string | null;
  receiptFooter: string | null;
  taxNumber: string | null;
}
interface Info {
  name: string;
  phone: string | null;
  address: string | null;
  logoUrl: string | null;
}

const LINES = [
  { name: 'Sample dish', quantity: 2, unitPaisa: 65_000, taxInclusive: null },
  { name: 'Sample drink', quantity: 1, unitPaisa: 20_000, taxInclusive: null },
];

/**
 * The test receipt of the setup wizard (Day 37): this restaurant's own details, tax and logo
 * around two made-up lines. ?preview shows it without printing. It is no bill and is not saved.
 */
export function PrintTestPage() {
  const preview = new URLSearchParams(window.location.search).has('preview');
  const settings = useQuery({
    queryKey: ['test-settings'],
    queryFn: () => api<Settings>('/settings'),
  });
  const info = useQuery({
    queryKey: ['test-restaurant'],
    queryFn: () => api<Info>('/settings/restaurant'),
  });
  const s = settings.data;
  const r = info.data;
  usePrintWhenReady(s && r && !preview ? 'Test receipt' : null, settings.isError || info.isError);

  if (settings.isError || info.isError) return <p className="p-6">Could not load the receipt.</p>;
  if (!s || !r) return <p className="p-6">Loading…</p>;
  const money = (p: number) => formatPaisa(p, s.currencySymbol);
  const t = calculateTotals({
    lines: LINES,
    taxRateBp: s.taxRateBp,
    serviceChargeBp: s.serviceChargeBp,
    pricesIncludeTax: s.pricesIncludeTax,
  });

  return (
    <Slip bare={preview}>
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
      {s.taxNumber && <p className="text-center text-[11px]">NTN: {s.taxNumber}</p>}
      {s.receiptHeader && (
        <p className="mt-1 text-center text-[11px] whitespace-pre-line">{s.receiptHeader}</p>
      )}
      <Rule />
      <p className="text-center text-[14px] font-black tracking-widest">TEST RECEIPT</p>
      <p className="text-center text-[11px]">Not a bill</p>
      <Rule dashed />
      <ul className="space-y-1">
        {LINES.map((l) => (
          <li key={l.name}>
            <Pair
              strong
              left={`${l.quantity} x ${l.name}`}
              right={money(l.quantity * l.unitPaisa)}
            />
          </li>
        ))}
      </ul>
      <Rule dashed />
      <Pair left="Subtotal" right={money(t.subtotal)} />
      {t.serviceCharge > 0 && (
        <Pair
          left={`Service charge (${s.serviceChargeBp / 100}%)`}
          right={money(t.serviceCharge)}
        />
      )}
      <Pair
        left={`${s.taxLabel} (${s.taxRateBp / 100}%)${s.pricesIncludeTax ? ' incl.' : ''}`}
        right={money(t.tax)}
      />
      <Rule />
      <Pair big left="TOTAL" right={money(t.total)} />
      <Rule />
      <div className="mt-3 text-center text-[11px]">
        {s.receiptFooter && <p className="whitespace-pre-line">{s.receiptFooter}</p>}
        <p className="mt-1">Powered by Dine Central</p>
      </div>
    </Slip>
  );
}
