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
      {TIER_LABEL[tier]}
    </span>
  );
}

const pts = (n: number) => n.toLocaleString('en-GB');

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
      <PageHead kicker="Loyalty" title="Points, tiers and members">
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
        <Tile label="Members" value={s ? pts(s.members) : '—'} sub={s && `${pts(s.joinedLast30)} joined in 30 days`} dark />
        <Tile label="Points not yet used" value={s ? pts(s.pointsOutstanding) : '—'} sub={s && `worth ${money(s.outstandingPaisa)} off bills`} />
        <Tile label="Earned, last 30 days" value={s ? pts(s.earnedLast30) : '—'} />
        <Tile label="Used on bills, last 30 days" value={s ? pts(s.redeemedLast30) : '—'} />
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
    queryFn: () => api<{ total: number; members: MemberRow[] }>(`/loyalty/members?q=${encodeURIComponent(q)}`),
  });
  return (
    <Card title="Members" count={list.data?.total} note="Most points first. Click a member to see their points history.">
      <div className="mb-4 flex flex-wrap gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by name or phone"
          aria-label="Search members"
          className={`${inputCls} max-w-sm`}
        />
        <AddMember />
      </div>
      <Failed error={list.error} />
      {list.data?.members.length === 0 ? (
        <p className="py-8 text-center text-muted">
          {q ? 'Nobody matches that.' : 'No members yet. Put the join poster on the tables, or sign guests up at the till.'}
        </p>
      ) : (
        <div className="-mx-5 overflow-x-auto sm:mx-0">
          <table className="w-full min-w-[620px] text-sm">
            <thead className="text-left text-xs font-semibold tracking-wide text-muted uppercase">
              <tr>
                <th className="px-5 py-2 sm:px-2">Guest</th>
                <th className="px-2 py-2">Tier</th>
                <th className="px-2 py-2 text-right">Points</th>
                <th className="px-2 py-2 text-right">Worth</th>
                <th className="px-2 py-2 text-right">Ever earned</th>
                <th className="px-2 py-2">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data?.members.map((m) => (
                <tr key={m.id} onClick={() => setOpen(m.id)} className="cursor-pointer hover:bg-cream">
                  <td className="px-5 py-3 sm:px-2">
                    <b className="block">{m.name ?? 'No name'}</b>
                    <span className="num text-muted">{m.phone}</span>
                  </td>
                  <td className="px-2"><TierPill tier={m.tier} /></td>
                  <td className="num px-2 text-right font-bold">{pts(m.points)}</td>
                  <td className="num px-2 text-right text-muted">{money(m.worthPaisa)}</td>
                  <td className="num px-2 text-right text-muted">{pts(m.lifetimePoints)}</td>
                  <td className="px-2 text-muted">{new Date(m.joinedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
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
        <Icon name="plus" size={18} /> Sign a guest up
      </button>
      {openForm && (
        <Modal
          title="Sign a guest up"
          subtitle="They start earning on their next paid bill."
          onClose={() => setOpenForm(false)}
          footer={<button form="add-member" className={btn.primary}>Make them a member</button>}
        >
          <form id="add-member" onSubmit={save} className="space-y-4">
            <Field label="Phone number">
              <input className={inputCls} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="07700 900123" inputMode="tel" required />
            </Field>
            <Field label="Name" hint="Optional">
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
  member: { points: number; lifetimePoints: number; worthPaisa: number; tier: Tier; next: { tier: Tier; pointsToGo: number } | null } | null;
  history: { id: string; kind: LoyaltyKind; points: number; balance: number; note: string | null; by: string | null; createdAt: string }[];
}

function MemberSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const money = useMoney();
  const role = useSession((s) => s.session?.user.role);
  const detail = useQuery({ queryKey: ['loyalty-member', id], queryFn: () => api<Detail>(`/loyalty/members/${id}`) });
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
      await Promise.all(['loyalty-member', 'loyalty-members', 'loyalty-summary'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (err) {
      setError(err);
    }
  }
  async function sendCard() {
    const r = await post<{ status: string; error: string | null; link: string }>(`/loyalty/members/${id}/send-card`, {});
    setSent(r.status === 'SENT' ? 'Card link sent on WhatsApp.' : `Not sent: ${r.error}. Link: ${r.link}`);
  }

  return (
    <Modal title={d?.name ?? 'Member'} subtitle={d?.phone} onClose={onClose} width="max-w-2xl">
      <Failed error={detail.error} />
      {d?.member && (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-espresso p-4 text-white">
            <TierPill tier={d.member.tier} />
            <span className="num text-3xl font-extrabold">{pts(d.member.points)}</span>
            <span className="text-stone-300">points · worth {money(d.member.worthPaisa)}</span>
            <span className="ml-auto text-sm text-stone-300">
              {d.member.next ? `${pts(d.member.next.pointsToGo)} more to ${TIER_LABEL[d.member.next.tier]}` : 'Top tier'}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
            <span>{d.offers ? 'Gets offers on WhatsApp' : 'Asked for no offers'}</span>
            <button className={`${btn.ghost} ml-auto`} onClick={sendCard}>
              <Icon name="send" size={16} /> Send card link
            </button>
          </div>
          {sent && <p className="mt-2 rounded-xl bg-sand px-3 py-2 text-sm break-all">{sent}</p>}
        </>
      )}
      {(role === 'OWNER' || role === 'MANAGER') && d?.member && (
        <form onSubmit={adjust} className="mt-5 grid gap-3 rounded-2xl border border-line p-4 sm:grid-cols-[120px_1fr_auto] sm:items-end">
          <Field label="Points" hint="minus to take away">
            <input className={inputCls} value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" placeholder="50" required />
          </Field>
          <Field label="Why">
            <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Sorry for the wait" required />
          </Field>
          <button className={btn.primary}>Change points</button>
          <div className="sm:col-span-3"><Failed error={error} /></div>
        </form>
      )}
      <h3 className="mt-6 mb-2 font-bold">History</h3>
      {d?.history.length === 0 && <p className="text-sm text-muted">No points yet.</p>}
      <ul className="divide-y divide-line text-sm">
        {d?.history.map((h) => (
          <li key={h.id} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <b className="block">{LOYALTY_KIND_LABEL[h.kind]}</b>
              <span className="text-muted">
                {[h.note, h.by, new Date(h.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className={`num font-bold ${h.points > 0 ? 'text-emerald-700' : 'text-red-600'}`}>
              {h.points > 0 ? '+' : ''}{pts(h.points)}
            </span>
            <span className="num w-16 text-right text-muted">{pts(h.balance)}</span>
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
      title="Top guests"
      note="By points earned (refunds taken off)."
      action={
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink" aria-label="Period">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={365}>Last year</option>
        </select>
      }
    >
      <Failed error={board.error} />
      {board.data?.rows.length === 0 && <p className="py-8 text-center text-muted">No points earned in this period yet.</p>}
      <ol className="space-y-2">
        {board.data?.rows.map((r) => (
          <li key={r.id} className="flex items-center gap-4 rounded-2xl bg-cream px-4 py-3">
            <span className={`num flex size-10 items-center justify-center rounded-full text-lg font-extrabold ${r.rank === 1 ? 'bg-brand-600 text-white shadow-ember' : 'bg-white text-ink'}`}>
              {r.rank}
            </span>
            <span className="min-w-0 flex-1">
              <b className="block truncate">{r.name ?? r.phone}</b>
              <span className="num text-sm text-muted">{r.phone}</span>
            </span>
            <TierPill tier={r.tier} />
            <span className="num w-24 text-right text-lg font-extrabold">{pts(r.earned ?? 0)}</span>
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
  const settings = useQuery({ queryKey: ['loyalty-settings'], queryFn: () => api<Settings>('/loyalty/settings') });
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
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  // In pence, for the example: a £25 bill.
  const earn = Math.round((Number(form.earn) || 0) * 100);
  const value = Math.round((Number(form.value) || 0) * 100);
  const bill = 2500;

  return (
    <form onSubmit={save} className="grid gap-6 xl:grid-cols-2">
      <Card title="Earning and spending" note={isOwner ? undefined : 'Only the owner can change these.'}>
        <div className="mb-5 flex items-center justify-between rounded-2xl bg-cream px-4 py-3">
          <span>
            <b className="block">Loyalty points</b>
            <span className="text-sm text-muted">Off: nobody earns or spends points.</span>
          </span>
          <Toggle checked={enabled} onChange={setEnabled} label="Loyalty points" disabled={!isOwner} />
        </div>
        <fieldset disabled={!isOwner} className="grid gap-4 sm:grid-cols-3">
          <Field label="1 point for every" hint="£">
            <input className={inputCls} value={form.earn} onChange={set('earn')} inputMode="decimal" />
          </Field>
          <Field label="1 point takes off" hint="£, e.g. 0.05 for 5p">
            <input className={inputCls} value={form.value} onChange={set('value')} inputMode="decimal" />
          </Field>
          <Field label="Fewest points at once">
            <input className={inputCls} value={form.min} onChange={set('min')} inputMode="numeric" />
          </Field>
        </fieldset>
        {earn > 0 && value > 0 && (
          <p className="mt-4 rounded-2xl bg-brand-50 px-4 py-3 text-sm text-brand-700">
            A {money(bill)} bill earns <b>{Math.floor(bill / earn)} points</b>, worth {money(Math.floor(bill / earn) * value)} off a later bill:
            about <b>{((value / earn) * 100).toFixed(1)}%</b> back.
          </p>
        )}
      </Card>
      <Card title="Tiers" note="Points ever earned decide the tier, so spending points never drops a guest a tier.">
        <fieldset disabled={!isOwner} className="grid gap-4 sm:grid-cols-4">
          <Field label="Bronze"><input className={inputCls} value="0" disabled /></Field>
          <Field label="Silver from"><input className={inputCls} value={form.silver} onChange={set('silver')} inputMode="numeric" /></Field>
          <Field label="Gold from"><input className={inputCls} value={form.gold} onChange={set('gold')} inputMode="numeric" /></Field>
          <Field label="Platinum from"><input className={inputCls} value={form.platinum} onChange={set('platinum')} inputMode="numeric" /></Field>
        </fieldset>
        <div className="mt-4 flex flex-wrap gap-2">
          {(['BRONZE', 'SILVER', 'GOLD', 'PLATINUM'] as Tier[]).map((t) => <TierPill key={t} tier={t} />)}
        </div>
      </Card>
      {isOwner && (
        <div className="flex items-center gap-3 xl:col-span-2">
          <button className={btn.primary}>Save rules</button>
          {saved && <span className="font-semibold text-emerald-700">Saved</span>}
          <Failed error={error} />
        </div>
      )}
    </form>
  );
}

function Poster() {
  const qr = useQuery({ queryKey: ['qr-links'], queryFn: () => api<{ restaurant: string; joinUrl: string }>('/qr') });
  const settings = useQuery({ queryKey: ['loyalty-settings'], queryFn: () => api<Settings>('/loyalty/settings') });
  const svg = useQrSvg(qr.data?.joinUrl);
  const money = useMoney();
  const lines = [`Earn 1 point for every ${money(settings.data?.earnPaisaPerPoint ?? 100)} you spend.`, 'Use your points on your next bill.'];
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,420px)_1fr]">
      <Card title="Join poster" note="One code for the whole restaurant: on tables, the counter, the bill folder.">
        <Failed error={qr.error} />
        <div className="rounded-[24px] border border-line bg-white p-6 text-center">
          <p className="text-lg font-extrabold">{qr.data?.restaurant}</p>
          <p className="mt-2 text-3xl font-extrabold tracking-tight">Scan to join</p>
          <div className="mx-auto my-4 w-56" dangerouslySetInnerHTML={{ __html: svg }} />
          {lines.map((l) => <p key={l} className="text-sm text-muted">{l}</p>)}
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <button className={btn.primary} disabled={!qr.data} onClick={() => qr.data && printCards(qr.data.restaurant, [{ title: 'Scan to join', lines, url: qr.data.joinUrl }], true)}>
            Print poster
          </button>
          {qr.data && <a className={btn.secondary} href={qr.data.joinUrl} target="_blank" rel="noreferrer">Open the join page <Icon name="external" size={16} /></a>}
        </div>
      </Card>
      <Card title="How it works">
        <ol className="list-decimal space-y-3 pl-5 text-[15px]">
          <li>The guest scans the code and types their name and number. They get their card on their phone straight away.</li>
          <li>At the till, put their number on the order. When the bill is paid, the points are added by themselves.</li>
          <li>Next time, tap <b>Use points</b> before printing the bill. The points come off the bill and the balance together.</li>
          <li>If someone types a number that is already a member, the card link goes to that number on WhatsApp, never to the screen.</li>
        </ol>
      </Card>
    </div>
  );
}
