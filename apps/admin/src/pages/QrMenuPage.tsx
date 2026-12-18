import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Icon } from '../components/icons';
import { Card, Failed, PageHead } from '../components/page';
import { Toggle, btn } from '../components/ui';
import { api, patch, post } from '../lib/api';
import { printCards, useQrSvg } from '../lib/qr';

interface QrInfo {
  restaurant: string;
  menuUrl: string;
  joinUrl: string;
  qrMenuEnabled: boolean;
  qrOrderingEnabled: boolean;
  tables: { id: string; label: string; area: string; url: string }[];
}

/**
 * Digital QR menu (Day 35): one code for the whole menu, and one per table that also lets the
 * table order (staff accept each order on the till before the kitchen sees it).
 */
export function QrMenuPage() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ['qr-links'], queryFn: () => api<QrInfo>('/qr') });
  const d = info.data;
  const menuSvg = useQrSvg(d?.menuUrl);
  const [error, setError] = useState<unknown>(null);

  async function set(data: Partial<Pick<QrInfo, 'qrMenuEnabled' | 'qrOrderingEnabled'>>) {
    setError(null);
    try {
      await patch('/qr/settings', data);
      await qc.invalidateQueries({ queryKey: ['qr-links'] });
    } catch (e) {
      setError(e);
    }
  }
  async function rotate(id: string, label: string) {
    if (!confirm(`Make a new code for ${label}? The old sticker stops working.`)) return;
    await post(`/qr/tables/${id}/rotate`, {});
    await qc.invalidateQueries({ queryKey: ['qr-links'] });
  }

  return (
    <div>
      <PageHead kicker="QR menu" title="Menu on the guest's phone">
        {d && (
          <a className={btn.secondary} href={d.menuUrl} target="_blank" rel="noreferrer">
            Open the menu <Icon name="external" size={16} />
          </a>
        )}
      </PageHead>
      <Failed error={info.error ?? error} />
      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,420px)_1fr]">
        <Card title="Menu code" note="Prices and sold-out dishes follow the menu by themselves, within seconds.">
          <div className="rounded-[24px] border border-line bg-white p-6 text-center">
            <p className="text-lg font-extrabold">{d?.restaurant}</p>
            <p className="mt-1 text-2xl font-extrabold tracking-tight">Scan for the menu</p>
            <div className="mx-auto my-4 w-52" dangerouslySetInnerHTML={{ __html: menuSvg }} />
          </div>
          <div className="mt-4 space-y-3">
            <label className="flex items-center justify-between gap-4 rounded-2xl bg-cream px-4 py-3">
              <span>
                <b className="block">Online menu</b>
                <span className="text-sm text-muted">Off: the codes show a short note instead.</span>
              </span>
              <Toggle checked={!!d?.qrMenuEnabled} onChange={(v) => set({ qrMenuEnabled: v })} label="Online menu" disabled={!d} />
            </label>
            <label className="flex items-center justify-between gap-4 rounded-2xl bg-cream px-4 py-3">
              <span>
                <b className="block">Order from the table</b>
                <span className="text-sm text-muted">Table codes get an Order button. Staff accept each order on the till.</span>
              </span>
              <Toggle checked={!!d?.qrOrderingEnabled} onChange={(v) => set({ qrOrderingEnabled: v })} label="Order from the table" disabled={!d} />
            </label>
          </div>
          <button className={`${btn.primary} mt-4`} disabled={!d} onClick={() => d && printCards(d.restaurant, [{ title: 'Scan for the menu', lines: ['Prices include everything shown on the menu.'], url: d.menuUrl }], true)}>
            Print menu poster
          </button>
        </Card>

        <Card
          title="Table codes"
          count={d?.tables.length}
          note="Each table has its own code, so an order from it arrives with the table number. Print and stick one on each table."
          action={
            <button
              className={btn.primary}
              disabled={!d?.tables.length}
              onClick={() =>
                d &&
                printCards(
                  d.restaurant,
                  d.tables.map((t) => ({
                    title: `Table ${t.label}`,
                    lines: [d.qrOrderingEnabled ? 'Scan to see the menu and order' : 'Scan to see the menu'],
                    url: t.url,
                  })),
                )
              }
            >
              Print all
            </button>
          }
        >
          {d?.tables.length === 0 && <p className="py-6 text-center text-muted">Add tables on the Floor plan first.</p>}
          <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {d?.tables.map((t) => <TableCode key={t.id} table={t} onRotate={() => rotate(t.id, t.label)} />)}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function TableCode({ table, onRotate }: { table: QrInfo['tables'][number]; onRotate: () => void }) {
  const svg = useQrSvg(table.url);
  return (
    <li className="flex items-center gap-3 rounded-2xl border border-line p-3">
      <div className="w-20 shrink-0" dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="min-w-0 flex-1">
        <b className="block text-lg">{table.label}</b>
        <span className="text-sm text-muted">{table.area}</span>
        <div className="mt-1 flex gap-1">
          <a className="rounded-full px-2 py-1 text-xs font-semibold text-brand-600 hover:bg-brand-50" href={table.url} target="_blank" rel="noreferrer">Open</a>
          <button className="rounded-full px-2 py-1 text-xs font-semibold text-muted hover:bg-sand" onClick={onRotate}>New code</button>
        </div>
      </div>
    </li>
  );
}
