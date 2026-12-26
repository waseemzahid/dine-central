import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Icon } from '../components/icons';
import { Toasts, toast } from '../components/pos/Toasts';
import { api, post } from '../lib/api';
import { clock, type BoardOrder } from '../lib/board';
import { useMoney } from '../lib/menu';
import { useSession } from '../lib/session';
import { tr } from '../lib/i18n';
import { useMe } from '../lib/billing';
import { LanguagePicker } from '../components/LanguagePicker';

/**
 * A rider's own phone (Day 22): where to go, whom to call and how much to collect. Riders sign
 * in with their PIN like everyone else and only ever see their own deliveries.
 */
export function RiderPage() {
  const { session, clear } = useSession();
  useMe(); // keeps the plan's languages answer fresh
  const money = useMoney();
  const mine = useQuery({
    queryKey: ['board', 'mine'],
    queryFn: () =>
      api<{ orders: BoardOrder[]; deliveredToday: number; held: number }>('/delivery/mine'),
    refetchInterval: 30_000,
  });
  const orders = mine.data?.orders ?? [];
  const out = orders.filter((o) => o.stage === 'ON_THE_WAY');
  const next = orders.filter((o) => o.stage !== 'ON_THE_WAY');

  async function signOut() {
    if (session) await post('/auth/logout', { refreshToken: session.refreshToken }).catch(() => {});
    clear();
  }

  return (
    <div className="min-h-dvh bg-cream pb-10">
      <header className="sticky top-0 z-10 bg-espresso px-5 py-4 text-white">
        <div className="mx-auto flex max-w-xl items-center justify-between">
          <div>
            <p className="text-lg font-extrabold">{session?.user.name}</p>
            <p className="text-xs text-stone-400">{session?.restaurant.name}</p>
          </div>
          <LanguagePicker dark className="ms-auto me-2" />
          <button
            onClick={signOut}
            className="flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm text-stone-300"
          >
            <Icon name="logout" size={16} /> {tr('Sign out')}
          </button>
        </div>
        <div className="mx-auto mt-3 grid max-w-xl grid-cols-2 gap-3">
          <p className="rounded-2xl bg-white/10 px-4 py-2.5">
            <span className="block text-xs text-stone-300">{tr('Cash you carry')}</span>
            <span className="num text-xl font-extrabold">{money(mine.data?.held ?? 0)}</span>
          </p>
          <p className="rounded-2xl bg-white/10 px-4 py-2.5">
            <span className="block text-xs text-stone-300">{tr('Delivered today')}</span>
            <span className="num text-xl font-extrabold">{mine.data?.deliveredToday ?? 0}</span>
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-3 p-4">
        {mine.isLoading && <div className="h-48 animate-pulse rounded-3xl bg-white" />}
        {mine.isError && (
          <p className="rounded-2xl bg-red-50 p-4 text-red-700">
            {tr('Could not load your deliveries. Check the connection.')}
          </p>
        )}
        {mine.data && !orders.length && (
          <p className="py-16 text-center text-muted">
            <Icon name="delivery" size={34} className="mx-auto mb-2 opacity-50" />
            {tr('Nothing to deliver right now.')}
          </p>
        )}
        {out.map((o) => (
          <Delivery key={o.id} order={o} />
        ))}
        {next.length > 0 && (
          <>
            <h2 className="pt-3 text-sm font-bold text-muted">
              {tr('Next for you, still in the kitchen')}
            </h2>
            {next.map((o) => (
              <p
                key={o.id}
                className="flex justify-between rounded-2xl border border-line bg-white px-4 py-3 text-sm"
              >
                <span>
                  <b>#{o.orderNo}</b> {o.customerAddress}
                </span>
                <span className="ms-3 shrink-0 font-semibold text-muted">
                  {o.stage === 'READY' ? tr('Ready') : tr('Cooking')}
                </span>
              </p>
            ))}
          </>
        )}
      </main>
      <Toasts />
    </div>
  );
}

function Delivery({ order: o }: { order: BoardOrder }) {
  const money = useMoney();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function delivered() {
    if (o.balance && !confirm(tr('Did you collect {0} in cash?', [money(o.balance)]))) return;
    setBusy(true);
    try {
      await post(`/delivery/orders/${o.id}/deliver`, { collectedCash: o.balance > 0 });
      toast({ text: tr('#{0} delivered', [o.orderNo]), tone: 'success' });
    } catch (e) {
      toast({ text: e instanceof Error ? e.message : 'Something went wrong', tone: 'error' });
    } finally {
      void qc.invalidateQueries({ queryKey: ['board'] });
      setBusy(false);
    }
  }

  const link =
    'flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-line font-bold';
  return (
    <article className="rounded-3xl border border-line bg-white p-5 shadow-card">
      <p className="flex items-center justify-between">
        <span className="text-xl font-extrabold">#{o.orderNo}</span>
        {o.dueAt && (
          <span className="text-sm font-bold text-muted">
            {tr('by')} {clock(o.dueAt)}
          </span>
        )}
      </p>
      <p className="mt-2 text-lg font-bold">{o.customerName ?? tr('Guest')}</p>
      <p className="text-base">{o.customerAddress}</p>
      <p className="mt-2 text-sm text-muted">{o.items.join(', ')}</p>
      <div className="mt-4 flex gap-2">
        {o.customerPhone && (
          <a href={`tel:${o.customerPhone}`} className={link}>
            <Icon name="phone" size={18} /> {tr('Call')}
          </a>
        )}
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.customerAddress ?? '')}`}
          target="_blank"
          rel="noreferrer"
          className={link}
        >
          <Icon name="external" size={18} /> {tr('Map')}
        </a>
      </div>
      <button
        disabled={busy}
        onClick={delivered}
        className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-brand-600 px-3 text-base font-extrabold text-white shadow-ember disabled:opacity-50"
      >
        <Icon name="check" size={20} />
        {o.balance
          ? tr('Delivered, collected {0}', [money(o.balance)])
          : tr('Delivered · already paid')}
      </button>
    </article>
  );
}
