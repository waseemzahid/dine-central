import {
  AT_RISK_DAYS,
  GUEST_SOURCES,
  GUEST_SOURCE_LABEL,
  GUEST_TAGS,
  GUEST_TAG_LABEL,
  REGULAR_VISITS,
  type GuestSource,
  type GuestTag,
  type OrderStatus,
  type OrderType,
  type ReservationStatus,
} from '@dine/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { STATUS, time } from '../components/bookings/data';
import { Icon } from '../components/icons';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { api, patch, post } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { tr, dateLocale } from '../lib/i18n';

interface Guest {
  id: string;
  phone: string;
  name: string | null;
  birthday: string | null;
  anniversary: string | null;
  source: GuestSource;
  allergies: string | null;
  seatingPreference: string | null;
  notes: string | null;
  isVip: boolean;
  tags: GuestTag[];
  visits: number;
  lastVisitAt: string | null;
  spentPaisa: number;
  addresses: { id: string; label: string | null; address: string }[];
  createdAt: string;
}
interface Profile extends Guest {
  favourites: { name: string; quantity: number }[];
  orders: {
    id: string;
    orderNo: number;
    type: OrderType;
    status: OrderStatus;
    table: string | null;
    createdAt: string;
    items: string[];
    total: number;
    bill: string | null;
  }[];
  reservations: {
    id: string;
    startsAt: string;
    partySize: number;
    status: ReservationStatus;
    table: string | null;
  }[];
}

const TAG: Record<GuestTag, string> = {
  VIP: 'bg-violet-100 text-violet-800',
  REGULAR: 'bg-emerald-50 text-emerald-800',
  NEW: 'bg-blue-50 text-blue-800',
  AT_RISK: 'bg-amber-100 text-amber-900',
};
const TAG_MEANS: Record<GuestTag, string> = {
  VIP: 'Marked by you',
  REGULAR: `${REGULAR_VISITS} or more visits`,
  NEW: `Fewer than ${REGULAR_VISITS} visits`,
  AT_RISK: `No visit for ${AT_RISK_DAYS} days`,
};
const PLACE: Record<OrderType, string> = {
  DINE_IN: 'Dine-in',
  TAKEAWAY: 'Takeaway',
  DELIVERY: 'Delivery',
};
const date = (d: string) =>
  new Date(d).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' });
/** "20 December" from 1988-12-20, without a time zone moving it a day. */
const dayMonth = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString(dateLocale, { day: 'numeric', month: 'long' });

/**
 * The guest book (Day 20). Guests appear by themselves the first time their number is used on
 * an order or a booking; their visits, spending and tags follow from what they order.
 */
export function GuestsPage() {
  const money = useMoney();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState<GuestTag | ''>('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => setPage(1), [q, tag]);

  const qs = new URLSearchParams({ q: q.trim(), page: String(page), ...(tag && { tag }) });
  const list = useQuery({
    queryKey: ['guests', qs.toString()],
    queryFn: () => api<{ total: number; pages: number; guests: Guest[] }>(`/guests?${qs}`),
    placeholderData: keepPreviousData,
  });
  const rows = list.data?.guests ?? [];

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">{tr('Guests & Orders')}</p>
          <h1 className="text-3xl font-extrabold tracking-tight">{tr('Guest book')}</h1>
          <p className="mt-1 text-sm text-muted">
            {tr(
              'A guest is added by themselves when their phone number is used on an order or booking.',
            )}
          </p>
        </div>
        <button onClick={() => setAdding(true)} className={btn.primary}>
          <Icon name="plus" size={16} /> {tr('Add guest')}
        </button>
      </div>

      <section className="mt-6 rounded-[28px] border border-line bg-white p-6 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={tr('Search phone, name, allergy or note')}
            aria-label={tr('Search guests')}
            className="min-w-[240px] flex-1 rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
          />
          {(['', ...GUEST_TAGS] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTag(t)}
              title={t ? TAG_MEANS[t] : undefined}
              aria-pressed={tag === t}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${tag === t ? 'bg-ink text-white' : 'border border-line hover:bg-sand'}`}
            >
              {t ? GUEST_TAG_LABEL[t] : tr('Everyone')}
            </button>
          ))}
        </div>
        <p className="num mt-3 text-sm text-muted">
          {list.data?.total ?? 0} {tr('guest')}
          {list.data?.total === 1 ? '' : 's'}
          {tag ? ` · ${TAG_MEANS[tag].toLowerCase()}` : ''}
        </p>

        {list.error ? (
          <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {(list.error as Error).message}
          </p>
        ) : list.isLoading ? (
          <div className="mt-4 h-40 animate-pulse rounded-2xl bg-sand" />
        ) : rows.length === 0 ? (
          <p className="py-12 text-center text-muted">
            {tr('No guests')} {q || tag ? tr('match') : tr('yet')}.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="num w-full min-w-[820px] text-sm">
              <thead className="text-start text-xs text-muted">
                <tr>
                  <th className="pb-2 font-semibold">{tr('Guest')}</th>
                  <th className="pb-2 font-semibold">{tr('Tags')}</th>
                  <th className="pb-2 font-semibold">{tr('Allergies')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Visits')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Spent')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Last visit')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((g) => (
                  <tr
                    key={g.id}
                    onClick={() => setOpenId(g.id)}
                    className="cursor-pointer hover:bg-cream"
                  >
                    <td className="py-3">
                      <button className="text-start font-bold">
                        {g.name ?? tr('No name yet')}
                      </button>
                      <span className="block text-xs text-muted">{g.phone}</span>
                    </td>
                    <td className="py-3">
                      <Tags tags={g.tags} />
                    </td>
                    <td className="max-w-52 truncate py-3 font-semibold text-red-700">
                      {g.allergies}
                    </td>
                    <td className="py-3 text-end">{g.visits}</td>
                    <td className="py-3 text-end font-semibold">{money(g.spentPaisa)}</td>
                    <td className="py-3 text-end">{g.lastVisitAt ? date(g.lastVisitAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(list.data?.pages ?? 1) > 1 && (
          <div className="mt-4 flex items-center justify-end gap-3 text-sm">
            <button
              disabled={page === 1}
              onClick={() => setPage(page - 1)}
              className={btn.secondary}
            >
              {tr('Newer')}
            </button>
            <span className="num text-muted">
              {page} {tr('of')} {list.data!.pages}
            </span>
            <button
              disabled={page >= list.data!.pages}
              onClick={() => setPage(page + 1)}
              className={btn.secondary}
            >
              {tr('Older')}
            </button>
          </div>
        )}
      </section>

      {openId && <GuestProfile id={openId} onClose={() => setOpenId(null)} />}
      {adding && (
        <Modal title={tr('Add a guest')} onClose={() => setAdding(false)} width="max-w-2xl">
          <GuestForm
            onSaved={(g) => {
              setAdding(false);
              setOpenId(g.id);
            }}
          />
        </Modal>
      )}
    </div>
  );
}

const Tags = ({ tags }: { tags: GuestTag[] }) => (
  <span className="flex gap-1">
    {tags.map((t) => (
      <span
        key={t}
        title={TAG_MEANS[t]}
        className={`rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${TAG[t]}`}
      >
        {tr(GUEST_TAG_LABEL[t])}
      </span>
    ))}
  </span>
);

function GuestProfile({ id, onClose }: { id: string; onClose: () => void }) {
  const money = useMoney();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['guests', 'one', id],
    queryFn: () => api<Profile>(`/guests/${id}`),
  });
  const g = q.data;
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      void qc.invalidateQueries({ queryKey: ['guests'] });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Modal
      title={g?.name ?? g?.phone ?? tr('Guest')}
      subtitle={g ? tr('{0} · guest since {1}', [g.phone, date(g.createdAt)]) : undefined}
      onClose={onClose}
      width="max-w-5xl"
    >
      {q.error && <p className="text-red-600">{(q.error as Error).message}</p>}
      {!g ? (
        <div className="h-72 animate-pulse rounded-2xl bg-sand" />
      ) : (
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <Tags tags={g.tags} />
              <span className="num text-sm text-muted">
                {g.visits} {tr('visit')}
                {g.visits === 1 ? '' : 's'} · {money(g.spentPaisa)} {tr('spent')}
                {g.lastVisitAt ? tr(' · last {0}', [date(g.lastVisitAt)]) : ''}
              </span>
            </div>
            <GuestForm guest={g} onSaved={() => undefined} />

            <h3 className="mt-6 mb-2 font-bold">{tr('Addresses')}</h3>
            <ul className="space-y-1.5 text-sm">
              {g.addresses.map((a) => (
                <li key={a.id} className="flex items-center gap-2 rounded-xl bg-cream px-3 py-2">
                  <span className="flex-1">
                    {a.label && <b>{tr(a.label)}: </b>}
                    {a.address}
                  </span>
                  <button
                    aria-label={tr('Remove {0}', [a.address])}
                    onClick={() =>
                      run(() => api(`/guests/${g.id}/addresses/${a.id}`, { method: 'DELETE' }))
                    }
                    className="rounded-full p-1.5 text-muted hover:text-red-600"
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="mt-2 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await post(`/guests/${g.id}/addresses`, { address });
                  setAddress('');
                });
              }}
            >
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={tr('Add an address')}
                aria-label={tr('Add an address')}
                className={`${inputCls} py-2 text-sm`}
              />
              <button disabled={address.trim().length < 5} className={btn.secondary}>
                {tr('Add')}
              </button>
            </form>
            {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
          </div>

          <div>
            {g.favourites.length > 0 && (
              <p className="mb-4 rounded-2xl bg-cream p-4 text-sm">
                <b>{tr('Usually orders')}</b>{' '}
                {g.favourites.map((f) => `${f.name} (${f.quantity}×)`).join(', ')}
              </p>
            )}
            <h3 className="mb-2 font-bold">{tr('Orders')}</h3>
            {g.orders.length === 0 && <p className="text-sm text-muted">{tr('No orders yet.')}</p>}
            <ul className="num max-h-96 divide-y divide-line overflow-y-auto text-sm">
              {g.orders.map((o) => (
                <li key={o.id} className="py-2.5">
                  <p className="flex justify-between gap-3">
                    <span>
                      <b>{date(o.createdAt)}</b>{' '}
                      <span className="text-muted">
                        · #{o.orderNo} · {o.table ? tr('Table {0}', [o.table]) : PLACE[o.type]}
                        {o.status === 'VOIDED'
                          ? tr(' · voided')
                          : o.status !== 'PAID'
                            ? tr(' · not paid')
                            : ''}
                      </span>
                    </span>
                    <b className={o.status === 'VOIDED' ? 'text-stone-400 line-through' : ''}>
                      {money(o.total)}
                    </b>
                  </p>
                  <p className="text-muted">{o.items.join(', ') || tr('Nothing on it')}</p>
                </li>
              ))}
            </ul>
            <h3 className="mt-6 mb-2 font-bold">{tr('Bookings')}</h3>
            {g.reservations.length === 0 && (
              <p className="text-sm text-muted">{tr('No bookings yet.')}</p>
            )}
            <ul className="num max-h-52 divide-y divide-line overflow-y-auto text-sm">
              {g.reservations.map((r) => (
                <li key={r.id} className="flex items-center justify-between py-2">
                  <span>
                    <b>{date(r.startsAt)}</b>, {time(r.startsAt)} · {r.partySize} {tr('guests')}
                    {r.table ? ` · ${r.table}` : ''}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-bold ${STATUS[r.status].pill}`}
                  >
                    {tr(STATUS[r.status].label)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Modal>
  );
}

function GuestForm({ guest, onSaved }: { guest?: Guest; onSaved: (g: Guest) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    phone: guest?.phone ?? '',
    name: guest?.name ?? '',
    allergies: guest?.allergies ?? '',
    seatingPreference: guest?.seatingPreference ?? '',
    birthday: guest?.birthday ?? '',
    anniversary: guest?.anniversary ?? '',
    source: guest?.source ?? ('WALK_IN' as GuestSource),
    notes: guest?.notes ?? '',
    isVip: guest?.isVip ?? false,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    setMsg(null);
    setF({ ...f, [k]: e.target.value });
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const body = {
      ...f,
      name: f.name || null,
      allergies: f.allergies || null,
      seatingPreference: f.seatingPreference || null,
      birthday: f.birthday || null,
      anniversary: f.anniversary || null,
      notes: f.notes || null,
    };
    try {
      const saved = guest
        ? await patch<Guest>(`/guests/${guest.id}`, body)
        : await post<Guest>('/guests', body);
      void qc.invalidateQueries({ queryKey: ['guests'] });
      setMsg({ ok: true, text: tr('Saved') });
      onSaved(saved);
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field
          label={tr('Allergies')}
          hint={tr('in red on the till, the kitchen screen and the ticket')}
        >
          <input
            value={f.allergies}
            onChange={set('allergies')}
            placeholder={tr('Peanuts, shellfish…')}
            className={`${inputCls} ${f.allergies ? 'border-red-300 bg-red-50 font-semibold text-red-800' : ''}`}
          />
        </Field>
      </div>
      <Field label={tr('Name')}>
        <input value={f.name} onChange={set('name')} className={inputCls} />
      </Field>
      <Field label={tr('Phone')}>
        <input
          value={f.phone}
          onChange={set('phone')}
          required
          inputMode="tel"
          placeholder="07700 900123"
          className={inputCls}
        />
      </Field>
      <Field label={tr('Birthday')} hint={f.birthday ? dayMonth(f.birthday) : undefined}>
        <input type="date" value={f.birthday} onChange={set('birthday')} className={inputCls} />
      </Field>
      <Field label={tr('Anniversary')} hint={f.anniversary ? dayMonth(f.anniversary) : undefined}>
        <input
          type="date"
          value={f.anniversary}
          onChange={set('anniversary')}
          className={inputCls}
        />
      </Field>
      <Field label={tr('Likes to sit')}>
        <input
          value={f.seatingPreference}
          onChange={set('seatingPreference')}
          placeholder={tr('Window, quiet corner…')}
          className={inputCls}
        />
      </Field>
      <Field label={tr('Found us through')}>
        <select value={f.source} onChange={set('source')} className={inputCls}>
          {GUEST_SOURCES.map((s) => (
            <option key={s} value={s}>
              {tr(GUEST_SOURCE_LABEL[s])}
            </option>
          ))}
        </select>
      </Field>
      <div className="sm:col-span-2">
        <Field label={tr('Notes')}>
          <input value={f.notes} onChange={set('notes')} className={inputCls} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          checked={f.isVip}
          onChange={(e) => setF({ ...f, isVip: e.target.checked })}
          className="size-4 accent-brand-600"
        />
        {tr('VIP guest')}
      </label>
      <div className="flex items-center justify-end gap-3">
        {msg && (
          <span role="status" className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>
            {msg.text}
          </span>
        )}
        <button disabled={busy || !f.phone.trim()} className={btn.primary}>
          {guest ? tr('Save') : tr('Add guest')}
        </button>
      </div>
    </form>
  );
}
