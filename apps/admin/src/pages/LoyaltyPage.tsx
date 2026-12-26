import {
  LOYALTY_KIND_LABEL,
  TIER_LABEL,
  rupeesToPaisa,
  type LoyaltyKind,
  type Tier,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../components/icons';
import { Card, Failed, PageHead, Tabs, Tile } from '../components/page';
import { Field, Modal, Toggle, btn, inputCls } from '../components/ui';
import { api, patch, post } from '../lib/api';
import { toRupeesText, useMoney } from '../lib/menuData';
import { printCards, useQrSvg } from '../lib/qr';
import { useSession } from '../lib/session';
import { tr, dateLocale } from '../lib/i18n';

interface Settings {
  loyaltyEnabled: boolean;
  earnPaisaPerPoint: number;
  pointValuePaisa: number;
  minRedeemPoints: number;
  silverAt: number;
  goldAt: number;
  platinumAt: number;
}
interface MemberRow {
  id: string;
  name: string | null;
  phone: string;
  points: number;
  lifetimePoints: number;
  worthPaisa: number;
  tier: Tier;
  joinedAt: string;
  offers?: boolean;
  earned?: number;
  rank?: number;
}
interface Summary {
  members: number;
  joinedLast30: number;
  pointsOutstanding: number;
  outstandingPaisa: number;
  earnedLast30: number;
  redeemedLast30: number;
}

export const TIER_STYLE: Record<Tier, string> = {
  BRONZE: 'bg-[#f3e2d3] text-[#8a4b1f]',
  SILVER: 'bg-stone-200 text-stone-700',
  GOLD: 'bg-amber-100 text-amber-800',
  PLATINUM: 'bg-espresso text-white',
};

export function TierPill({ tier }: { tier: Tier }) {
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${TIER_STYLE[tier]}`}>
      {tr(TIER_LABEL[tier])}
    </span>
  );
}

const pts = (n: number) => n.toLocaleString(dateLocale);

/**
 * Loyalty (Days 31-32): members and their points, the top guests, the rules (how points are
 * earned and what they are worth, tier thresholds) and the QR poster guests scan to join.
 */
export function LoyaltyPage() {
  const [tab, setTab] = useState<'members' | 'top' | 'rules' | 'poster'>('members');
  const money = useMoney();
  const summary = useQuery({
    queryKey: ['loyalty-summary'],
    queryFn: () => api<Summary>('/loyalty/summary'),
  });
  const s = summary.data;

  return (
    <div>
      <PageHead kicker={tr('Loyalty')} title={tr('Points, tiers and members')}>
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            ['members', 'Members'],
            ['top', 'Top guests'],
            ['rules', 'Rules and tiers'],
            ['poster', 'Join QR poster'],
          ]}
        />
      </PageHead>
      <Failed error={summary.error} />
      <dl className="mt-6 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Tile
          label={tr('Members')}
          value={s ? pts(s.members) : '—'}
          sub={s && `${pts(s.joinedLast30)} joined in 30 days`}
          dark
        />
        <Tile
          label={tr('Points not yet used')}
          value={s ? pts(s.pointsOutstanding) : '—'}
          sub={s && `worth ${money(s.outstandingPaisa)} off bills`}
        />
        <Tile label={tr('Earned, last 30 days')} value={s ? pts(s.earnedLast30) : '—'} />
        <Tile label={tr('Used on bills, last 30 days')} value={s ? pts(s.redeemedLast30) : '—'} />
      </dl>
      <div className="mt-6">
        {tab === 'members' && <Members />}
        {tab === 'top' && <Leaderboard />}
        {tab === 'rules' && <Rules />}
        {tab === 'poster' && <Poster />}
      </div>
    </div>
  );
}

function Members() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const money = useMoney();
  const list = useQuery({
    queryKey: ['loyalty-members', q],
    queryFn: () =>
      api<{ total: number; members: MemberRow[] }>(`/loyalty/members?q=${encodeURIComponent(q)}`),
  });
  return (
    <Card
      title={tr('Members')}
      count={list.data?.total}
      note={tr('Most points first. Click a member to see their points history.')}
    >
      <div className="mb-4 flex flex-wrap gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr('Search by name or phone')}
          aria-label={tr('Search members')}
          className={`${inputCls} max-w-sm`}
        />
        <AddMember />
      </div>
      <Failed error={list.error} />
      {list.data?.members.length === 0 ? (
        <p className="py-8 text-center text-muted">
          {q
            ? tr('Nobody matches that.')
            : tr(
                'No members yet. Put the join poster on the tables, or sign guests up at the till.',
              )}
        </p>
      ) : (
        <div className="-mx-5 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="text-start text-xs font-semibold tracking-wide text-muted uppercase">
              <tr>
                <th className="px-5 py-2 sm:px-2">{tr('Guest')}</th>
                <th className="px-2 py-2">{tr('Tier')}</th>
                <th className="px-2 py-2 text-end">{tr('Points')}</th>
                <th className="px-2 py-2 text-end">{tr('Worth')}</th>
                <th className="px-2 py-2 text-end">{tr('Ever earned')}</th>
                <th className="px-2 py-2">{tr('Joined')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data?.members.map((m) => (
                <tr
                  key={m.id}
                  onClick={() => setOpen(m.id)}
                  className="cursor-pointer hover:bg-cream"
                >
                  <td className="px-5 py-3 sm:px-2">
                    <b className="block">{m.name ?? tr('No name')}</b>
                    <span className="num text-muted">{m.phone}</span>
                  </td>
                  <td className="px-2">
                    <TierPill tier={m.tier} />
                  </td>
                  <td className="num px-2 text-end font-bold">{pts(m.points)}</td>
                  <td className="num px-2 text-end text-muted">{money(m.worthPaisa)}</td>
                  <td className="num px-2 text-end text-muted">{pts(m.lifetimePoints)}</td>
                  <td className="px-2 text-muted">
                    {new Date(m.joinedAt).toLocaleDateString(dateLocale, {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <MemberSheet id={open} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function AddMember() {
  const qc = useQueryClient();
  const [openForm, setOpenForm] = useState(false);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await post('/loyalty/members', { phone, name: name || null });
      await qc.invalidateQueries({ queryKey: ['loyalty-members'] });
      await qc.invalidateQueries({ queryKey: ['loyalty-summary'] });
      setOpenForm(false);
      setPhone('');
      setName('');
    } catch (err) {
      setError(err);
    }
  }
  return (
    <>
      <button className={btn.secondary} onClick={() => setOpenForm(true)}>
        <Icon name="plus" size={18} /> {tr('Sign a guest up')}
      </button>
      {openForm && (
        <Modal
          title={tr('Sign a guest up')}
          subtitle={tr('They start earning on their next paid bill.')}
          onClose={() => setOpenForm(false)}
          footer={
            <button form="add-member" className={btn.primary}>
              {tr('Make them a member')}
            </button>
          }
        >
          <form id="add-member" onSubmit={save} className="space-y-4">
            <Field label={tr('Phone number')}>
              <input
                className={inputCls}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="07700 900123"
                inputMode="tel"
                required
              />
            </Field>
            <Field label={tr('Name')} hint={tr('Optional')}>
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Failed error={error} />
          </form>
        </Modal>
      )}
    </>
  );
}

interface Detail {
  id: string;
  name: string | null;
  phone: string;
  offers: boolean;
  member: {
    points: number;
    lifetimePoints: number;
    worthPaisa: number;
    tier: Tier;
    next: { tier: Tier; pointsToGo: number } | null;
  } | null;
  history: {
    id: string;
    kind: LoyaltyKind;
    points: number;
    balance: number;
    note: string | null;
    by: string | null;
    createdAt: string;
  }[];
}

function MemberSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const money = useMoney();
  const role = useSession((s) => s.session?.user.role);
  const detail = useQuery({
    queryKey: ['loyalty-member', id],
    queryFn: () => api<Detail>(`/loyalty/members/${id}`),
  });
  const [points, setPoints] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState<string | null>(null);
  const d = detail.data;

  async function adjust(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await post(`/loyalty/members/${id}/adjust`, { points: Number(points), note });
      setPoints('');
      setNote('');
      await Promise.all(
        ['loyalty-member', 'loyalty-members', 'loyalty-summary'].map((k) =>
          qc.invalidateQueries({ queryKey: [k] }),
        ),
      );
    } catch (err) {
      setError(err);
    }
  }
  async function sendCard() {
    const r = await post<{ status: string; error: string | null; link: string }>(
      `/loyalty/members/${id}/send-card`,
      {},
    );
    setSent(
      r.status === 'SENT' ? 'Card link sent on WhatsApp.' : `Not sent: ${r.error}. Link: ${r.link}`,
    );
  }

  return (
    <Modal title={d?.name ?? tr('Member')} subtitle={d?.phone} onClose={onClose} width="max-w-2xl">
      <Failed error={detail.error} />
      {d?.member && (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-espresso p-4 text-white">
            <TierPill tier={d.member.tier} />
            <span className="num text-3xl font-extrabold">{pts(d.member.points)}</span>
            <span className="text-stone-300">
              {tr('points · worth')} {money(d.member.worthPaisa)}
            </span>
            <span className="ms-auto text-sm text-stone-300">
              {d.member.next
                ? tr('{0} more to {1}', [
                    pts(d.member.next.pointsToGo),
                    TIER_LABEL[d.member.next.tier],
                  ])
                : tr('Top tier')}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
            <span>{d.offers ? tr('Gets offers on WhatsApp') : tr('Asked for no offers')}</span>
            <button className={`${btn.ghost} ms-auto`} onClick={sendCard}>
              <Icon name="send" size={16} /> {tr('Send card link')}
            </button>
          </div>
          {sent && <p className="mt-2 rounded-xl bg-sand px-3 py-2 text-sm break-all">{sent}</p>}
        </>
      )}
      {(role === 'OWNER' || role === 'MANAGER') && d?.member && (
        <form
          onSubmit={adjust}
          className="mt-5 grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-[120px_1fr_auto] sm:items-end"
        >
          <Field label={tr('Points')} hint={tr('minus to take away')}>
            <input
              className={inputCls}
              value={points}
              onChange={(e) => setPoints(e.target.value)}
              inputMode="numeric"
              placeholder="50"
              required
            />
          </Field>
          <Field label={tr('Why')}>
            <input
              className={inputCls}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={tr('Sorry for the wait')}
              required
            />
          </Field>
          <button className={btn.primary}>{tr('Change points')}</button>
          <div className="sm:col-span-3">
            <Failed error={error} />
          </div>
        </form>
      )}
      <h3 className="mt-6 mb-2 font-bold">{tr('History')}</h3>
      {d?.history.length === 0 && <p className="text-sm text-muted">{tr('No points yet.')}</p>}
      <ul className="divide-y divide-line text-sm">
        {d?.history.map((h) => (
          <li key={h.id} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <b className="block">{tr(LOYALTY_KIND_LABEL[h.kind])}</b>
              <span className="text-muted">
                {[
                  h.note,
                  h.by,
                  new Date(h.createdAt).toLocaleString(dateLocale, {
                    day: 'numeric',
                    month: 'short',
                    hour: 'numeric',
                    minute: '2-digit',
                  }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <span className={`num font-bold ${h.points > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
              {h.points > 0 ? '+' : ''}
              {pts(h.points)}
            </span>
            <span className="num w-16 text-end text-muted">{pts(h.balance)}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function Leaderboard() {
  const [days, setDays] = useState(30);
  const board = useQuery({
    queryKey: ['loyalty-top', days],
    queryFn: () => api<{ rows: MemberRow[] }>(`/loyalty/leaderboard?days=${days}`),
  });
  return (
    <Card
      title={tr('Top guests')}
      note={tr('By points earned (refunds taken off).')}
      action={
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink"
          aria-label={tr('Period')}
        >
          <option value={7}>{tr('Last 7 days')}</option>
          <option value={30}>{tr('Last 30 days')}</option>
          <option value={90}>{tr('Last 90 days')}</option>
          <option value={365}>{tr('Last year')}</option>
        </select>
      }
    >
      <Failed error={board.error} />
      {board.data?.rows.length === 0 && (
        <p className="py-8 text-center text-muted">{tr('No points earned in this period yet.')}</p>
      )}
      <ol className="space-y-2">
        {board.data?.rows.map((r) => (
          <li key={r.id} className="flex items-center gap-4 rounded-2xl bg-cream px-4 py-3">
            <span
              className={`num flex size-10 items-center justify-center rounded-full text-lg font-extrabold ${r.rank === 1 ? 'bg-brand-600 text-white shadow-ember' : 'bg-white text-ink'}`}
            >
              {r.rank}
            </span>
            <span className="min-w-0 flex-1">
              <b className="block truncate">{r.name ?? r.phone}</b>
              <span className="num text-sm text-muted">{r.phone}</span>
            </span>
            <TierPill tier={r.tier} />
            <span className="num w-24 text-end text-lg font-extrabold">{pts(r.earned ?? 0)}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Rules() {
  const qc = useQueryClient();
  const money = useMoney();
  const isOwner = useSession((s) => s.session?.user.role) === 'OWNER';
  const settings = useQuery({
    queryKey: ['loyalty-settings'],
    queryFn: () => api<Settings>('/loyalty/settings'),
  });
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const s = settings.data;
    if (!s) return;
    setEnabled(s.loyaltyEnabled);
    setForm({
      earn: toRupeesText(s.earnPaisaPerPoint),
      value: toRupeesText(s.pointValuePaisa),
      min: String(s.minRedeemPoints),
      silver: String(s.silverAt),
      gold: String(s.goldAt),
      platinum: String(s.platinumAt),
    });
  }, [settings.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    try {
      await patch('/loyalty/settings', {
        loyaltyEnabled: enabled,
        earnPaisaPerPoint: rupeesToPaisa(form.earn),
        pointValuePaisa: rupeesToPaisa(form.value),
        minRedeemPoints: Number(form.min),
        silverAt: Number(form.silver),
        goldAt: Number(form.gold),
        platinumAt: Number(form.platinum),
      });
      await qc.invalidateQueries({ queryKey: ['loyalty-settings'] });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      setError(err);
    }
  }
  if (!form) return <Failed error={settings.error} />;
  const set = (k: string) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  // In pence, for the example: a £25 bill.
  const earn = Math.round((Number(form.earn) || 0) * 100);
  const value = Math.round((Number(form.value) || 0) * 100);
  const bill = 2500;

  return (
    <form onSubmit={save} className="grid gap-6 xl:grid-cols-2">
      <Card
        title={tr('Earning and spending')}
        note={isOwner ? undefined : tr('Only the owner can change these.')}
      >
        <div className="mb-5 flex items-center justify-between rounded-2xl bg-cream px-4 py-3">
          <span>
            <b className="block">{tr('Loyalty points')}</b>
            <span className="text-sm text-muted">{tr('Off: nobody earns or spends points.')}</span>
          </span>
          <Toggle
            checked={enabled}
            onChange={setEnabled}
            label={tr('Loyalty points')}
            disabled={!isOwner}
          />
        </div>
        <fieldset disabled={!isOwner} className="grid gap-4 sm:grid-cols-3">
          <Field label={tr('1 point for every')} hint="£">
            <input
              className={inputCls}
              value={form.earn}
              onChange={set('earn')}
              inputMode="decimal"
            />
          </Field>
          <Field label={tr('1 point takes off')} hint={tr('£, e.g. 0.05 for 5p')}>
            <input
              className={inputCls}
              value={form.value}
              onChange={set('value')}
              inputMode="decimal"
            />
          </Field>
          <Field label={tr('Fewest points at once')}>
            <input
              className={inputCls}
              value={form.min}
              onChange={set('min')}
              inputMode="numeric"
            />
          </Field>
        </fieldset>
        {earn > 0 && value > 0 && (
          <p className="mt-4 rounded-2xl bg-brand-50 px-4 py-3 text-sm text-brand-700">
            A {money(bill)} {tr('bill earns')}{' '}
            <b>
              {Math.floor(bill / earn)} {tr('points')}
            </b>
            {tr(', worth')} {money(Math.floor(bill / earn) * value)} {tr('off a later bill: about')}{' '}
            <b>{((value / earn) * 100).toFixed(1)}%</b> {tr('back.')}
          </p>
        )}
      </Card>
      <Card
        title={tr('Tiers')}
        note={tr(
          'Points ever earned decide the tier, so spending points never drops a guest a tier.',
        )}
      >
        <fieldset disabled={!isOwner} className="grid gap-4 sm:grid-cols-4">
          <Field label={tr('Bronze')}>
            <input className={inputCls} value="0" disabled />
          </Field>
          <Field label={tr('Silver from')}>
            <input
              className={inputCls}
              value={form.silver}
              onChange={set('silver')}
              inputMode="numeric"
            />
          </Field>
          <Field label={tr('Gold from')}>
            <input
              className={inputCls}
              value={form.gold}
              onChange={set('gold')}
              inputMode="numeric"
            />
          </Field>
          <Field label={tr('Platinum from')}>
            <input
              className={inputCls}
              value={form.platinum}
              onChange={set('platinum')}
              inputMode="numeric"
            />
          </Field>
        </fieldset>
        <div className="mt-4 flex flex-wrap gap-2">
          {(['BRONZE', 'SILVER', 'GOLD', 'PLATINUM'] as Tier[]).map((t) => (
            <TierPill key={t} tier={t} />
          ))}
        </div>
      </Card>
      {isOwner && (
        <div className="flex items-center gap-3 xl:col-span-2">
          <button className={btn.primary}>{tr('Save rules')}</button>
          {saved && <span className="font-semibold text-emerald-700">{tr('Saved')}</span>}
          <Failed error={error} />
        </div>
      )}
    </form>
  );
}

function Poster() {
  const qr = useQuery({
    queryKey: ['qr-links'],
    queryFn: () => api<{ restaurant: string; joinUrl: string }>('/qr'),
  });
  const settings = useQuery({
    queryKey: ['loyalty-settings'],
    queryFn: () => api<Settings>('/loyalty/settings'),
  });
  const svg = useQrSvg(qr.data?.joinUrl);
  const money = useMoney();
  const lines = [
    `Earn 1 point for every ${money(settings.data?.earnPaisaPerPoint ?? 100)} you spend.`,
    'Use your points on your next bill.',
  ];
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,420px)_1fr]">
      <Card
        title={tr('Join poster')}
        note={tr('One code for the whole restaurant: on tables, the counter, the bill folder.')}
      >
        <Failed error={qr.error} />
        <div className="rounded-[24px] border border-line bg-white p-6 text-center">
          <p className="text-lg font-extrabold">{qr.data?.restaurant}</p>
          <p className="mt-2 text-3xl font-extrabold tracking-tight">{tr('Scan to join')}</p>
          <div className="mx-auto my-4 w-56" dangerouslySetInnerHTML={{ __html: svg }} />
          {lines.map((l) => (
            <p key={l} className="text-sm text-muted">
              {l}
            </p>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            className={btn.primary}
            disabled={!qr.data}
            onClick={() =>
              qr.data &&
              printCards(
                qr.data.restaurant,
                [{ title: tr('Scan to join'), lines, url: qr.data.joinUrl }],
                true,
              )
            }
          >
            {tr('Print poster')}
          </button>
          {qr.data && (
            <a className={btn.secondary} href={qr.data.joinUrl} target="_blank" rel="noreferrer">
              {tr('Open the join page')} <Icon name="external" size={16} />
            </a>
          )}
        </div>
      </Card>
      <Card title={tr('How it works')}>
        <ol className="list-decimal space-y-3 ps-5 text-[15px]">
          <li>
            {tr(
              'The guest scans the code and types their name and number. They get their card on their phone straight away.',
            )}
          </li>
          <li>
            {tr(
              'At the till, put their number on the order. When the bill is paid, the points are added by themselves.',
            )}
          </li>
          <li>
            {tr('Next time, tap')} <b>{tr('Use points')}</b>{' '}
            {tr('before printing the bill. The points come off the bill and the balance together.')}
          </li>
          <li>
            {tr(
              'If someone types a number that is already a member, the card link goes to that number on WhatsApp, never to the screen.',
            )}
          </li>
        </ol>
      </Card>
    </div>
  );
}
