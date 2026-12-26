import { rupeesToPaisa, type BoardStage } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { time } from '../components/bookings/data';
import { Icon } from '../components/icons';
import { Field, btn, inputCls } from '../components/ui';
import { api, patch, post } from '../lib/api';
import { toRupeesText, useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';
import { tr } from '../lib/i18n';

interface BoardOrder {
  id: string;
  orderNo: number;
  type: 'TAKEAWAY' | 'DELIVERY';
  stage: BoardStage;
  customerName: string | null;
  customerAddress: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  rider: { id: string; name: string } | null;
  total: number;
  balance: number;
}
interface Rider {
  id: string;
  name: string;
  phone: string | null;
  out: number;
  held: number;
  heldOrders: number;
}

const STAGE: Record<BoardStage, [string, string]> = {
  NEW: ['New', 'bg-blue-50 text-blue-800'],
  PREPARING: ['Preparing', 'bg-amber-50 text-amber-800'],
  READY: ['Ready', 'bg-emerald-50 text-emerald-800'],
  ON_THE_WAY: ['On the way', 'bg-violet-50 text-violet-800'],
  DELIVERED: ['Delivered', 'bg-stone-100 text-stone-600'],
};
const minutes = (from: string, to: string) =>
  Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000));

/**
 * Delivery in the back office (Days 21–22): the riders and the cash they carry, the usual
 * delivery charge, and how today's deliveries went. The orders are worked from the till.
 */
export function DeliveryPage() {
  const money = useMoney();
  const board = useQuery({
    queryKey: ['delivery-board'],
    queryFn: () => api<{ orders: BoardOrder[]; riders: Rider[] }>('/delivery/board'),
    refetchInterval: 20_000,
  });
  const deliveries = (board.data?.orders ?? [])
    .filter((o) => o.type === 'DELIVERY')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const riders = board.data?.riders ?? [];
  const done = deliveries.filter((o) => o.dispatchedAt && o.deliveredAt);
  const average = done.length
    ? Math.round(done.reduce((a, o) => a + minutes(o.createdAt, o.deliveredAt!), 0) / done.length)
    : null;

  return (
    <div>
      <p className="text-sm font-semibold text-brand-600">{tr('Delivery')}</p>
      <h1 className="text-3xl font-extrabold tracking-tight">{tr('Riders and deliveries')}</h1>
      {board.error && (
        <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {(board.error as Error).message}
        </p>
      )}

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Stat label={tr('Deliveries today')} value={String(deliveries.length)} />
        <Stat
          label={tr('Order to door, on average')}
          value={average === null ? '—' : `${average} min`}
        />
        <Stat
          label={tr('Cash with riders now')}
          value={money(riders.reduce((a, r) => a + r.held, 0))}
          warn={riders.some((r) => r.held > 0)}
        />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Card title={tr('Riders')}>
          {riders.length === 0 ? (
            <p className="text-sm text-muted">{tr('No riders yet. Add the first one below.')}</p>
          ) : (
            <ul className="divide-y divide-line">
              {riders.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3 text-sm">
                  <span className="flex size-10 items-center justify-center rounded-full bg-brand-100 text-brand-600">
                    <Icon name="delivery" size={18} />
                  </span>
                  <span className="flex-1">
                    <b className="block text-base">{r.name}</b>
                    <span className="num text-muted">
                      {r.phone ?? tr('No phone')} ·{' '}
                      {r.out ? tr('{0} on the way', [r.out]) : tr('in the house')}
                    </span>
                  </span>
                  <span className="num text-end">
                    <b className={r.held ? 'text-amber-800' : 'text-muted'}>{money(r.held)}</b>
                    <span className="block text-xs text-muted">
                      {r.held ? tr('from {0} orders', [r.heldOrders]) : tr('no cash')}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <AddRider />
        </Card>
        <ChargeCard />
      </div>

      <div className="mt-6">
        <Card title={tr("Today's deliveries")}>
          {deliveries.length === 0 ? (
            <p className="py-6 text-center text-muted">{tr('None yet today.')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="num w-full min-w-[820px] text-sm">
                <thead className="text-start text-xs text-muted">
                  <tr>
                    <th className="pb-2 font-semibold">{tr('Order')}</th>
                    <th className="pb-2 font-semibold">{tr('Guest')}</th>
                    <th className="pb-2 font-semibold">{tr('Rider')}</th>
                    <th className="pb-2 font-semibold">{tr('Ordered')}</th>
                    <th className="pb-2 font-semibold">{tr('Left')}</th>
                    <th className="pb-2 font-semibold">{tr('Delivered')}</th>
                    <th className="pb-2 font-semibold">{tr('Where it is')}</th>
                    <th className="pb-2 text-end font-semibold">{tr('Total')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {deliveries.map((o) => (
                    <tr key={o.id}>
                      <td className="py-2.5 font-bold">#{o.orderNo}</td>
                      <td className="max-w-64 py-2.5">
                        {o.customerName ?? tr('Guest')}
                        <span className="block truncate text-xs text-muted">
                          {o.customerAddress}
                        </span>
                      </td>
                      <td className="py-2.5">{o.rider?.name ?? '—'}</td>
                      <td className="py-2.5">{time(o.createdAt)}</td>
                      <td className="py-2.5">{o.dispatchedAt ? time(o.dispatchedAt) : '—'}</td>
                      <td className="py-2.5">
                        {o.deliveredAt
                          ? tr('{0} ({1} min)', [
                              time(o.deliveredAt),
                              minutes(o.createdAt, o.deliveredAt),
                            ])
                          : '—'}
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-bold ${STAGE[o.stage][1]}`}
                        >
                          {STAGE[o.stage][0]}
                        </span>
                      </td>
                      <td className="py-2.5 text-end font-bold">{money(o.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function AddRider() {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', phone: '', pin: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await post('/staff', { ...f, phone: f.phone || undefined, role: 'RIDER' });
      setMsg({
        ok: true,
        text: tr('{0} can sign in with their PIN to see their deliveries.', [f.name]),
      });
      setF({ name: '', phone: '', pin: '' });
      void qc.invalidateQueries({ queryKey: ['delivery-board'] });
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={add} className="mt-4 border-t border-line pt-4">
      <div className="grid gap-3 sm:grid-cols-[1.3fr_1.2fr_0.8fr_auto] sm:items-end">
        <Field label={tr('New rider')}>
          <input
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder={tr('Name')}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Mobile')}>
          <input
            value={f.phone}
            onChange={(e) => setF({ ...f, phone: e.target.value })}
            inputMode="tel"
            placeholder="07700 900123"
            className={inputCls}
          />
        </Field>
        <Field label={tr('4-digit PIN')}>
          <input
            value={f.pin}
            onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })}
            inputMode="numeric"
            autoComplete="off"
            className={inputCls}
          />
        </Field>
        <button
          disabled={busy || f.name.trim().length < 2 || f.pin.length !== 4}
          className={btn.primary}
        >
          {tr('Add')}
        </button>
      </div>
      {msg && (
        <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}

function ChargeCard() {
  const qc = useQueryClient();
  const isOwner = useSession((s) => s.session?.user.role === 'OWNER');
  const settings = useQuery({
    queryKey: ['delivery-charge'],
    queryFn: () => api<{ deliveryChargePaisa: number }>('/settings'),
  });
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const now = settings.data ? toRupeesText(settings.data.deliveryChargePaisa) : '';
  async function save() {
    try {
      await patch('/settings', { deliveryChargePaisa: rupeesToPaisa(text || '0') });
      setText(null);
      setMsg({ ok: true, text: tr('Saved. New deliveries use it.') });
      void qc.invalidateQueries({ queryKey: ['delivery-charge'] });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }
  return (
    <Card title={tr('Delivery charge')}>
      <p className="text-sm text-muted">
        {tr(
          'Added to every delivery, and the till can change it on an order. No VAT or discount is worked out on it.',
        )}
      </p>
      <div className="mt-4 flex items-end gap-3">
        <Field label={tr('Usual charge')}>
          <input
            value={text ?? now}
            disabled={!isOwner}
            onChange={(e) => {
              setMsg(null);
              setText(e.target.value);
            }}
            inputMode="decimal"
            className={inputCls}
          />
        </Field>
        <button
          onClick={save}
          disabled={!isOwner || text === null || text === now}
          className={btn.primary}
        >
          {tr('Save')}
        </button>
      </div>
      {!isOwner && <p className="mt-2 text-sm text-muted">{tr('Only the owner can change it.')}</p>}
      {msg && (
        <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>
          {msg.text}
        </p>
      )}
    </Card>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[28px] border border-line bg-white p-6 shadow-card">
      <h2 className="mb-3 text-lg font-extrabold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}
function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-[28px] border border-line bg-white p-5 shadow-card">
      <p className="text-xs font-semibold tracking-wider text-muted uppercase">{label}</p>
      <p
        className={`num mt-1 text-3xl font-extrabold tracking-tight ${warn ? 'text-amber-700' : ''}`}
      >
        {value}
      </p>
    </div>
  );
}
