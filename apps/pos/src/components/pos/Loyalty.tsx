import { TIER_LABEL, tierFor, type Tier } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, post } from '../../lib/api';
import { useMoney } from '../../lib/menu';
import type { Order } from '../../lib/orders';
import { Icon } from '../icons';
import { Modal, btn, inputCls } from '../ui';
import { toast } from './Toasts';
import { tr, dateLocale } from '../../lib/i18n';

/**
 * Loyalty on the till (Days 31-32): who is a member and in which tier, signing a guest up with
 * one tap, and taking points off the bill.
 */

export interface LoyaltySettings {
  loyaltyEnabled: boolean;
  earnPaisaPerPoint: number;
  pointValuePaisa: number;
  minRedeemPoints: number;
  silverAt: number;
  goldAt: number;
  platinumAt: number;
}

export const useLoyalty = () =>
  useQuery({
    queryKey: ['loyalty-settings'],
    queryFn: () => api<LoyaltySettings>('/loyalty/settings'),
    staleTime: 5 * 60_000,
  });

const TIER_LOOK: Record<Tier, string> = {
  BRONZE: 'bg-[#f3e2d3] text-[#8a4b1f]',
  SILVER: 'bg-stone-200 text-stone-700',
  GOLD: 'bg-amber-100 text-amber-800',
  PLATINUM: 'bg-espresso text-white',
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Under the guest's phone number: their tier and points, or a button to sign them up. */
export function MemberChip(props: {
  phone: string;
  name: string;
  member: { points: number; lifetimePoints: number } | null;
  /** A known profile or a full number: something to sign up. */
  known: boolean;
  disabled?: boolean;
}) {
  const settings = useLoyalty().data;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!settings?.loyaltyEnabled) return null;

  if (props.member) {
    const tier = tierFor(props.member.lifetimePoints, settings);
    return (
      <p className="flex items-center gap-2 text-xs font-semibold" data-testid="member-chip">
        <span className={`rounded-full px-2 py-0.5 font-bold ${TIER_LOOK[tier]}`}>
          {tr(TIER_LABEL[tier])}
        </span>
        <span className="num text-ink">
          {props.member.points.toLocaleString(dateLocale)} {tr('points')}
        </span>
        <span className="text-muted">{tr('loyalty member')}</span>
      </p>
    );
  }
  if (!props.known) return null;
  async function join() {
    setBusy(true);
    try {
      await post('/loyalty/members', { phone: props.phone, name: props.name || null });
      toast({ text: tr('Signed up for loyalty: points from this bill on'), tone: 'success' });
      await qc.invalidateQueries({ queryKey: ['guests'] });
      await qc.invalidateQueries({ queryKey: ['order'] });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      onClick={join}
      disabled={busy || props.disabled}
      className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-bold text-brand-700 hover:bg-brand-100 disabled:opacity-50"
    >
      <Icon name="loyalty" size={14} /> {busy ? tr('Signing up…') : tr('Join loyalty')}
    </button>
  );
}

/** The points line in the bill totals: what they take off, or a button to use some. */
export function PointsRow(props: {
  order: Order | undefined;
  value: number;
  points: number;
  locked: boolean;
  onChanged: (o: Order) => void;
}) {
  const settings = useLoyalty().data;
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const guest = props.order?.guest;
  if (!settings?.loyaltyEnabled || !guest?.loyaltyJoinedAt) return null;
  return (
    <>
      <div className="flex justify-between">
        {props.points > 0 ? (
          <>
            <button
              onClick={() => setOpen(true)}
              disabled={props.locked}
              className="font-semibold text-emerald-700 underline-offset-2 hover:underline disabled:no-underline"
            >
              {props.points.toLocaleString(dateLocale)} {tr('points')}
            </button>
            <span className="text-emerald-700">− {money(props.value)}</span>
          </>
        ) : (
          <button
            onClick={() => setOpen(true)}
            disabled={props.locked || guest.points === 0}
            className="inline-flex items-center gap-1 font-semibold text-brand-600 disabled:opacity-40"
          >
            <Icon name="loyalty" size={14} /> {tr('Use points')}
            <span className="num font-normal text-muted">
              ({guest.points.toLocaleString(dateLocale)} {tr('available)')}
            </span>
          </button>
        )}
      </div>
      {open && props.order && (
        <PointsSheet
          order={props.order}
          settings={settings}
          onClose={() => setOpen(false)}
          onChanged={props.onChanged}
        />
      )}
    </>
  );
}

function PointsSheet(props: {
  order: Order;
  settings: LoyaltySettings;
  onClose: () => void;
  onChanged: (o: Order) => void;
}) {
  const money = useMoney();
  const balance = props.order.guest?.points ?? 0;
  const [text, setText] = useState(String(props.order.points.asked || balance));
  const [busy, setBusy] = useState(false);
  const n = Math.max(0, Math.floor(Number(text) || 0));
  const s = props.settings;

  async function apply(points: number) {
    setBusy(true);
    try {
      const o = await post<Order>(`/orders/${props.order.id}/points`, { points });
      props.onChanged(o);
      if (points && o.points.used < points)
        toast(`Only ${o.points.used} points fit this bill: the rest stay on the card`);
      props.onClose();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={tr('Use loyalty points')}
      subtitle={tr('{0} points on the card · 1 point = {1}', [
        balance.toLocaleString(dateLocale),
        money(s.pointValuePaisa),
      ])}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <div className="flex gap-3">
          {props.order.points.asked > 0 && (
            <button className={btn.ghost} disabled={busy} onClick={() => apply(0)}>
              {tr('Take points off')}
            </button>
          )}
          <button
            className={`${btn.primary} flex-1`}
            disabled={busy || n === 0 || n > balance}
            onClick={() => apply(n)}
          >
            {tr('Take')} {money(n * s.pointValuePaisa)} {tr('off')}
          </button>
        </div>
      }
    >
      <input
        className={`${inputCls} num text-center text-3xl font-extrabold`}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\D/g, ''))}
        inputMode="numeric"
        aria-label={tr('Points')}
        autoFocus
      />
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {[100, 200, 500]
          .filter((p) => p <= balance)
          .map((p) => (
            <button
              key={p}
              onClick={() => setText(String(p))}
              className="num rounded-full bg-sand px-4 py-2 font-bold hover:bg-brand-100"
            >
              {p}
            </button>
          ))}
        <button
          onClick={() => setText(String(balance))}
          className="rounded-full bg-sand px-4 py-2 font-bold hover:bg-brand-100"
        >
          {tr('All')}
        </button>
      </div>
      {n > balance && (
        <p className="mt-3 text-center text-sm font-semibold text-red-600">
          {tr('The guest has only')} {balance} {tr('points.')}
        </p>
      )}
      {s.minRedeemPoints > 0 && n > 0 && n < s.minRedeemPoints && (
        <p className="mt-3 text-center text-sm font-semibold text-red-600">
          {tr('At least')} {s.minRedeemPoints} {tr('points at a time.')}
        </p>
      )}
      <p className="mt-4 text-center text-sm text-muted">
        {tr(
          'The points leave the card when the bill is printed. Reopening the bill gives them back.',
        )}
      </p>
    </Modal>
  );
}

// ───────────────────────── QR orders (Day 35) ─────────────────────────

export interface QrOrder {
  id: string;
  table: { id: string; label: string };
  lines: {
    name: string;
    extras: string[];
    note: string | null;
    quantity: number;
    amountPaisa: number;
  }[];
  totalPaisa: number;
  name: string | null;
  note: string | null;
  createdAt: string;
}

export const useQrOrders = () =>
  useQuery({
    queryKey: ['qr-orders'],
    queryFn: () => api<QrOrder[]>('/qr/orders'),
    refetchInterval: 30_000,
  });

const REJECT_REASONS = [
  'Sold out',
  'Kitchen is closing',
  'Please order with a waiter',
  'Sent twice',
];

/** Guest orders from table codes, waiting for someone to accept them. */
export function QrInbox(props: { onClose: () => void; onPrintKot: (kotId: string) => void }) {
  const qc = useQueryClient();
  const money = useMoney();
  const list = useQrOrders();
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);

  async function accept(q: QrOrder) {
    setBusy(q.id);
    try {
      const r = await post<{ order: Order; kotId: string | null }>(`/qr/orders/${q.id}/accept`, {});
      toast({
        tone: 'success',
        text: tr('Table {0}: order #{1} sent to the kitchen', [q.table.label, r.order.orderNo]),
        action: r.kotId
          ? { label: tr('Print KOT'), onClick: () => props.onPrintKot(r.kotId!) }
          : undefined,
      });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: ['qr-orders'] });
    }
  }
  async function reject(id: string, reason: string) {
    setBusy(id);
    try {
      await post(`/qr/orders/${id}/reject`, { reason });
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      setBusy(null);
      setRejecting(null);
      await qc.invalidateQueries({ queryKey: ['qr-orders'] });
    }
  }
  const mins = (iso: string) =>
    Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));

  return (
    <Modal
      title={tr('Orders from table codes')}
      subtitle={tr('Nothing reaches the kitchen until you accept it.')}
      onClose={props.onClose}
      width="max-w-2xl"
    >
      {list.data?.length === 0 && (
        <p className="py-10 text-center text-muted">{tr('No orders waiting.')}</p>
      )}
      <ul className="space-y-3">
        {list.data?.map((q) => (
          <li key={q.id} className="rounded-2xl border border-line p-4" data-testid="qr-order">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-ink px-3 py-1 text-sm font-bold text-white">
                {tr('Table')} {tr(q.table.label)}
              </span>
              {q.name && <b>{q.name}</b>}
              <span className="text-sm text-muted">
                {mins(q.createdAt)} {tr('min ago')}
              </span>
              <span className="num ms-auto text-lg font-extrabold">{money(q.totalPaisa)}</span>
            </div>
            <ul className="mt-2 space-y-1 text-sm">
              {q.lines.map((l, i) => (
                <li key={i} className="flex gap-2">
                  <span className="num w-7 font-bold">{l.quantity}×</span>
                  <span className="flex-1">
                    {l.name}
                    {l.extras.length > 0 && (
                      <span className="text-muted"> · {l.extras.join(', ')}</span>
                    )}
                    {l.note && (
                      <span className="block text-xs font-semibold text-brand-700">“{l.note}”</span>
                    )}
                  </span>
                  <span className="num text-muted">{money(l.amountPaisa)}</span>
                </li>
              ))}
            </ul>
            {q.note && (
              <p className="mt-2 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-800">
                {q.note}
              </p>
            )}
            {rejecting === q.id ? (
              <div className="mt-3 flex flex-wrap gap-2">
                {REJECT_REASONS.map((r) => (
                  <button
                    key={r}
                    disabled={busy === q.id}
                    onClick={() => reject(q.id, r)}
                    className="rounded-full bg-red-50 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
                  >
                    {r}
                  </button>
                ))}
                <button className={btn.ghost} onClick={() => setRejecting(null)}>
                  {tr('Back')}
                </button>
              </div>
            ) : (
              <div className="mt-3 flex gap-2">
                <button
                  className={`${btn.primary} flex-1`}
                  disabled={busy === q.id}
                  onClick={() => accept(q)}
                >
                  <Icon name="check" size={18} /> {tr('Accept and send to kitchen')}
                </button>
                <button
                  className={btn.secondary}
                  disabled={busy === q.id}
                  onClick={() => setRejecting(q.id)}
                >
                  {tr('Turn down')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
