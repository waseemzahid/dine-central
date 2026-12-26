import { TIER_LABEL, type Tier } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { call, rupees, send, type RestaurantInfo } from './api';
import { Brand, Notice, Shell, btnPrimary, field } from './ui';
import { tr, dateLocale } from '../lib/i18n';

/** Loyalty for guests (Day 31): joining from the restaurant's one QR poster, and the card. */

const TIER_CARD: Record<Tier, string> = {
  BRONZE: 'from-[#7a4a2a] via-[#a2653b] to-[#c98b5a]',
  SILVER: 'from-[#4b4f55] via-[#7b818a] to-[#b9bec5]',
  GOLD: 'from-[#8a5a00] via-[#c98d12] to-[#f0c75e]',
  PLATINUM: 'from-[#1f1915] via-[#3a2f28] to-[#6b5a4e]',
};

export function JoinPage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const info = useQuery({
    queryKey: ['r', slug],
    queryFn: () => call<RestaurantInfo>(`/r/${slug}`),
  });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [birthday, setBirthday] = useState('');
  const [offers, setOffers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [already, setAlready] = useState<{ sent: boolean } | null>(null);
  const r = info.data;

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await send<{
        status: 'JOINED' | 'ALREADY_MEMBER';
        cardToken?: string;
        sentOnWhatsApp?: boolean;
      }>(`/r/${slug}/join`, {
        name,
        phone,
        birthday: birthday || null,
        offers,
      });
      if (res.status === 'JOINED' && res.cardToken) {
        localStorage.setItem(`card:${slug}`, res.cardToken);
        navigate(`/c/${res.cardToken}?welcome=1`, { replace: true });
      } else setAlready({ sent: !!res.sentOnWhatsApp });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (info.error)
    return (
      <Shell>
        <p className="px-6 py-24 text-center text-muted">{(info.error as Error).message}</p>
      </Shell>
    );
  if (!r)
    return (
      <Shell>
        <div className="h-40 animate-pulse rounded-b-[32px] bg-espresso" />
      </Shell>
    );
  const saved = localStorage.getItem(`card:${slug}`);

  return (
    <Shell>
      <Brand name={r.name} logoUrl={r.logoUrl} sub="Rewards" languages={r.languages} />
      <div className="px-5 pt-6">
        {!r.loyalty.enabled ? (
          <Notice>{tr('This restaurant has no loyalty programme right now.')}</Notice>
        ) : already ? (
          <div className="rounded-[28px] border border-line bg-white p-6 text-center shadow-card">
            <p className="text-2xl font-extrabold tracking-tight">
              {tr('You are already a member')}
            </p>
            <p className="mt-2 text-muted">
              {already.sent
                ? tr('We have sent your card to this number on WhatsApp.')
                : tr('Ask a member of staff to send your card link to your phone.')}
            </p>
          </div>
        ) : (
          <>
            <h2 className="text-3xl leading-tight font-extrabold tracking-tight">
              {tr('Earn points on')} <span className="text-brand-600">{tr('every bill')}</span>
            </h2>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-[22px] bg-white p-4 shadow-card">
                <p className="num text-2xl font-extrabold">{tr('1 point')}</p>
                <p className="text-sm text-muted">
                  {tr('for every')} {rupees(r.loyalty.earnPaisaPerPoint, r.currencySymbol)}
                </p>
              </div>
              <div className="rounded-[22px] bg-white p-4 shadow-card">
                <p className="num text-2xl font-extrabold">
                  {rupees(r.loyalty.pointValuePaisa, r.currencySymbol)}
                </p>
                <p className="text-sm text-muted">{tr('off your bill for each point')}</p>
              </div>
            </div>
            {saved && (
              <a
                href={`/c/${saved}`}
                className="mt-4 block rounded-2xl bg-brand-50 px-4 py-3 text-center font-bold text-brand-700"
              >
                {tr('Open my card')}
              </a>
            )}
            <form onSubmit={join} className="mt-6 space-y-3">
              <input
                className={field}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tr('Your name')}
                autoComplete="name"
                required
              />
              <input
                className={field}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder={tr('Mobile number, 07700 900123')}
                inputMode="tel"
                autoComplete="tel"
                required
              />
              <label className="block">
                <span className="mb-1 block px-1 text-sm font-semibold text-stone-700">
                  {tr('Birthday')}{' '}
                  <span className="font-normal text-muted">
                    {tr('(optional, for a treat on the day)')}
                  </span>
                </span>
                <input
                  className={field}
                  type="date"
                  value={birthday}
                  onChange={(e) => setBirthday(e.target.value)}
                  max={new Date().toISOString().slice(0, 10)}
                />
              </label>
              <label className="flex items-start gap-3 rounded-2xl bg-white px-4 py-3 text-sm">
                <input
                  type="checkbox"
                  checked={offers}
                  onChange={(e) => setOffers(e.target.checked)}
                  className="mt-0.5 size-5 accent-brand-600"
                />
                <span>{tr('Send me offers on WhatsApp. I can reply STOP at any time.')}</span>
              </label>
              {error && <Notice tone="error">{error}</Notice>}
              <button className={`${btnPrimary} w-full`} disabled={busy}>
                {busy ? tr('Joining…') : tr('Join and get my card')}
              </button>
            </form>
          </>
        )}
      </div>
    </Shell>
  );
}

interface Card {
  restaurant: {
    name: string;
    slug: string;
    logoUrl: string | null;
    currencySymbol: string;
    earnPaisaPerPoint: number;
    tiers: { silverAt: number; goldAt: number; platinumAt: number; pointValuePaisa: number };
  };
  name: string | null;
  phoneEnd: string;
  member: {
    points: number;
    lifetimePoints: number;
    worthPaisa: number;
    tier: Tier;
    next: { tier: Tier; pointsToGo: number } | null;
  };
  offers: boolean;
  history: { kind: string; points: number; note: string | null; at: string }[];
}

const HISTORY_LABEL: Record<string, string> = {
  EARN: 'Earned',
  REDEEM: 'Used on a bill',
  RESTORE: 'Given back',
  REVERSE: 'Refund',
  ADJUST: 'From the restaurant',
};

export function CardPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const card = useQuery({
    queryKey: ['card', token],
    queryFn: () => call<Card>(`/cards/${token}`),
    refetchInterval: 30_000,
  });
  const welcome = new URLSearchParams(location.search).has('welcome');
  const c = card.data;

  async function setOffers(offers: boolean) {
    await send(`/cards/${token}`, { offers }, 'PATCH');
    await qc.invalidateQueries({ queryKey: ['card', token] });
  }
  if (card.error)
    return (
      <Shell>
        <p className="px-6 py-24 text-center text-muted">{(card.error as Error).message}</p>
      </Shell>
    );
  if (!c)
    return (
      <Shell>
        <div className="m-5 h-52 animate-pulse rounded-[28px] bg-espresso" />
      </Shell>
    );
  const { tiers } = c.restaurant;
  const nextAt = c.member.next ? c.member.lifetimePoints + c.member.next.pointsToGo : null;
  const prevAt = {
    BRONZE: 0,
    SILVER: tiers.silverAt,
    GOLD: tiers.goldAt,
    PLATINUM: tiers.platinumAt,
  }[c.member.tier];
  const progress = nextAt
    ? Math.min(100, Math.round(((c.member.lifetimePoints - prevAt) / (nextAt - prevAt)) * 100))
    : 100;

  return (
    <Shell>
      <div className="px-5 pt-6">
        {welcome && (
          <div className="mb-4">
            <Notice tone="success">
              {tr('Welcome! Save this page or add it to your home screen: it is your card.')}
            </Notice>
          </div>
        )}
        <div
          className={`relative overflow-hidden rounded-[28px] bg-gradient-to-br ${TIER_CARD[c.member.tier]} p-6 text-white shadow-lift`}
        >
          <div className="pointer-events-none absolute -top-16 -end-16 size-48 rounded-full bg-white/15 blur-2xl" />
          <div className="relative flex items-start justify-between">
            <div>
              <p className="text-sm font-semibold text-white/80">{c.restaurant.name}</p>
              <p className="text-xl font-extrabold">{c.name ?? tr('Member')}</p>
            </div>
            <span className="rounded-full bg-white/20 px-3 py-1 text-sm font-bold backdrop-blur">
              {tr(TIER_LABEL[c.member.tier])}
            </span>
          </div>
          <p
            className="num relative mt-8 text-5xl font-extrabold tracking-tight"
            data-testid="card-points"
          >
            {c.member.points.toLocaleString(dateLocale)}
          </p>
          <p className="relative text-white/85">
            {tr('points · worth')} {rupees(c.member.worthPaisa, c.restaurant.currencySymbol)}{' '}
            {tr('off your bill')}
          </p>
          <div className="relative mt-5">
            <div className="h-2 overflow-hidden rounded-full bg-white/25">
              <div className="h-full rounded-full bg-white" style={{ width: `${progress}%` }} />
            </div>
            <p className="mt-1.5 text-xs text-white/85">
              {c.member.next
                ? tr('{0} more points to {1}', [
                    c.member.next.pointsToGo.toLocaleString(dateLocale),
                    TIER_LABEL[c.member.next.tier],
                  ])
                : tr('You are in the top tier')}
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-[22px] bg-white p-4 text-sm shadow-card">
          {tr('At the till, give your number ending in')} <b className="num">…{c.phoneEnd}</b>
          {tr('. You earn 1 point for every')}{' '}
          {rupees(c.restaurant.earnPaisaPerPoint, c.restaurant.currencySymbol)}
          {tr(', and can ask to use your points on the bill.')}
        </div>

        <h2 className="mt-6 mb-2 px-1 font-extrabold">{tr('Recent points')}</h2>
        {c.history.length === 0 ? (
          <p className="px-1 text-sm text-muted">
            {tr('Nothing yet: your first paid bill adds points.')}
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-[22px] bg-white px-4 shadow-card">
            {c.history.map((h, i) => (
              <li key={i} className="flex items-center justify-between py-3 text-sm">
                <span>
                  <b className="block">{HISTORY_LABEL[h.kind] ?? h.kind}</b>
                  <span className="text-muted">
                    {new Date(h.at).toLocaleDateString(dateLocale, {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </span>
                </span>
                <b className={`num ${h.points > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                  {h.points > 0 ? '+' : ''}
                  {h.points.toLocaleString(dateLocale)}
                </b>
              </li>
            ))}
          </ul>
        )}

        <label className="mt-6 flex items-center justify-between gap-4 rounded-[22px] bg-white px-4 py-3 text-sm shadow-card">
          <span>
            <b className="block">{tr('Offers on WhatsApp')}</b>
            <span className="text-muted">{tr('Booking messages always reach you.')}</span>
          </span>
          <input
            type="checkbox"
            checked={c.offers}
            onChange={(e) => void setOffers(e.target.checked)}
            className="size-6 accent-brand-600"
            aria-label={tr('Offers on WhatsApp')}
          />
        </label>
        <a
          href={`/m/${c.restaurant.slug}`}
          className="mt-4 block text-center font-bold text-brand-600"
        >
          {tr('See the menu')}
        </a>
      </div>
    </Shell>
  );
}
