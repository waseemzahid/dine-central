import { FEATURES, SUBSCRIPTION_STATE_LABEL, type Access, type Feature } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useMe } from '../lib/me';
import { useSession } from '../lib/session';
import { Icon } from './icons';
import { btn } from './ui';
import { tr } from '../lib/i18n';

/** Parts of the plan that show on many screens (Day 36). */

const STATE_LOOK: Record<Access['state'], string> = {
  AWAITING_CARD: 'bg-amber-100 text-amber-800',
  TRIAL: 'bg-brand-100 text-brand-700',
  ACTIVE: 'bg-emerald-100 text-emerald-800',
  PAST_DUE: 'bg-amber-100 text-amber-800',
  EXPIRED: 'bg-red-100 text-red-700',
  SUSPENDED: 'bg-red-100 text-red-700',
};
export const StateBadge = ({ state }: { state: Access['state'] }) => (
  <span
    className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${STATE_LOOK[state]}`}
  >
    {tr(SUBSCRIPTION_STATE_LABEL[state])}
  </span>
);

export const daysText = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

/** Under the top bar: setup not finished, a plan that needs attention. Quiet otherwise. */
export function PlanBanner() {
  const me = useMe().data;
  const owner = useSession((s) => s.session?.user.role === 'OWNER');
  // Whether DineLume takes cards (Stripe): else a new account pays by bank transfer.
  const card =
    useQuery({
      queryKey: ['public-plans'],
      queryFn: () => api<{ card: boolean }>('/public/plans'),
      staleTime: 300_000,
      enabled: me?.access.state === 'AWAITING_CARD',
    }).data?.card ?? true;
  if (!me) return null;
  const { access: a } = me;
  const line = (tone: string, text: ReactNode, action?: { to: string; label: string }) => (
    <div
      role="status"
      className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm font-medium sm:px-6 lg:px-8 ${tone}`}
    >
      <span className="min-w-0 flex-1">{typeof text === 'string' ? tr(text) : text}</span>
      {action && (
        <Link to={action.to} className="font-bold whitespace-nowrap underline underline-offset-4">
          {tr(action.label)}
        </Link>
      )}
    </div>
  );
  const plan = { to: '/plan', label: owner ? 'See plans' : 'Details' };
  if (a.state === 'SUSPENDED')
    return line('bg-red-600 text-white', 'This account is suspended. New orders are paused.', plan);
  if (a.state === 'AWAITING_CARD')
    return line(
      'bg-amber-400 text-amber-950',
      owner
        ? card
          ? 'Add your card to start taking orders: £1 for your first month.'
          : 'Pay for your plan to start taking orders.'
        : 'Orders start once the owner pays for the plan under Plan.',
      owner ? { to: '/plan', label: card ? 'Add card' : 'Pay now' } : undefined,
    );
  if (!a.canOrder)
    return line(
      'bg-red-600 text-white',
      `${a.plan && a.state === 'EXPIRED' && a.endsAt ? 'Your time on DineLume has ended.' : 'There is no plan.'} New orders are paused; everything you have is safe and readable.`,
      plan,
    );
  if (a.state === 'PAST_DUE')
    return line(
      'bg-amber-400 text-amber-950',
      'Your plan has run out. New orders stop in a few days unless it is renewed.',
      plan,
    );
  if (!me.onboarded && owner)
    return line('bg-ink text-white', 'Your restaurant is not set up yet.', {
      to: '/setup',
      label: tr('Continue setup'),
    });
  if (a.daysLeft !== null && a.daysLeft <= (a.state === 'TRIAL' ? 14 : 7))
    return line(
      'bg-brand-50 text-brand-700',
      a.state === 'TRIAL'
        ? `Free trial: ${daysText(a.daysLeft)} left, everything included.`
        : `Your ${a.plan?.name} plan ends in ${daysText(a.daysLeft)}.`,
      plan,
    );
  return null;
}

/** Shows a module only when the plan has it; otherwise what it is, and where to get it. */
export function Gate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const { data: me, isError } = useMe();
  // Wait for the answer: a locked page would otherwise ask for data it may not have.
  if (!me && !isError) return <div className="h-96 animate-pulse rounded-[28px] bg-white" />;
  if (!me || me.access.features.includes(feature)) return children;
  const f = FEATURES.find((x) => x.key === feature)!;
  return (
    <section className="mx-auto mt-10 max-w-lg rounded-[28px] border border-line bg-white p-8 text-center shadow-card">
      <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-brand-100 text-brand-600">
        <Icon name="lock" size={28} />
      </span>
      <h1 className="mt-5 text-2xl font-extrabold tracking-tight">{tr(f.label)}</h1>
      <p className="mt-2 text-muted">{tr(f.hint)}.</p>
      <p className="mt-4 text-sm">
        {tr('This is not in your')} {me.access.plan?.name}{' '}
        {tr('plan. Anything you entered before is kept and comes back when you upgrade.')}
      </p>
      <Link to="/plan" className={`${btn.primary} mt-6`}>
        {tr('See plans')}
      </Link>
    </section>
  );
}
