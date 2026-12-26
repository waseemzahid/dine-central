import { formatPaisa } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/icons';
import { Card, Failed, PageHead } from '../components/page';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { api, post } from '../lib/api';
import { useSession, type Session } from '../lib/session';
import { tr } from '../lib/i18n';

interface Location {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  address: string | null;
  isFirst: boolean;
}
export interface Locations {
  current: string;
  canManage: boolean;
  allowed: boolean;
  max: number;
  canAdd: boolean;
  locations: Location[];
}
interface Overview {
  locations: {
    id: string;
    name: string;
    city: string | null;
    isFirst: boolean;
    sales: number;
    bills: number;
    guests: number;
    openOrders: number;
    busyTables: number;
  }[];
  total: { sales: number; bills: number; guests: number; openOrders: number; busyTables: number };
}

const money = (p: number) => formatPaisa(p, '£');

export const useLocations = () =>
  useQuery({
    queryKey: ['locations'],
    queryFn: () => api<Locations>('/locations'),
    staleTime: 60_000,
  });

/** Moves this session to another location and opens its dashboard. */
export async function switchTo(id: string) {
  const s = await post<Session>('/auth/switch', { restaurantId: id });
  useSession.getState().setSession(s);
  window.location.assign('/manage/dashboard');
}

/** Multi-location (Premium): every location's day side by side, and adding a new one. */
export function LocationsPage() {
  const l = useLocations();
  const o = useQuery({
    queryKey: ['locations', 'overview'],
    queryFn: () => api<Overview>('/locations/overview'),
    refetchInterval: 60_000,
  });
  const [adding, setAdding] = useState(false);
  const d = l.data;

  return (
    <div>
      <PageHead kicker={tr('Group')} title={tr('Locations')}>
        {d?.canAdd && (
          <button onClick={() => setAdding(true)} className={btn.primary}>
            <Icon name="plus" size={18} />
            {tr('Add location')}
          </button>
        )}
      </PageHead>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {tr(
          'Each location has its own menu, tables, staff and stock. You sign in once and switch between them from the top bar. Up to',
        )}{' '}
        {d?.max ?? 3} {tr('locations are included in Premium.')}
      </p>
      <Failed error={l.error ?? o.error} />

      {o.data && (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              ['Sales today', money(o.data.total.sales)],
              ['Bills today', String(o.data.total.bills)],
              ['Guests today', String(o.data.total.guests)],
              ['Busy tables now', String(o.data.total.busyTables)],
            ] as const
          ).map(([k, v]) => (
            <section key={k} className="rounded-[28px] bg-espresso p-5 text-white shadow-card">
              <p className="text-sm text-stone-300">
                {tr(k)}
                {tr(', all locations')}
              </p>
              <p className="num mt-1 text-3xl font-extrabold tracking-tight">{v}</p>
            </section>
          ))}
        </div>
      )}

      <Card title={tr('Your locations')} className="mt-6">
        <ul className="divide-y divide-line">
          {(d?.locations ?? []).map((loc) => {
            const row = o.data?.locations.find((r) => r.id === loc.id);
            const here = loc.id === d?.current;
            return (
              <li key={loc.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-4">
                <span className="min-w-0 flex-1">
                  <b className="block">
                    {loc.name}
                    {loc.isFirst && (
                      <span className="ms-2 rounded-full bg-sand px-2 py-0.5 text-xs font-bold text-muted">
                        {tr('First location')}
                      </span>
                    )}
                  </b>
                  <span className="text-sm text-muted">
                    {[loc.address, loc.city].filter(Boolean).join(', ') || tr('No address yet')}
                  </span>
                </span>
                {row && (
                  <span className="flex gap-6 text-sm">
                    <span>
                      <span className="block text-xs text-muted">{tr('Sales today')}</span>
                      <b className="num">{money(row.sales)}</b>
                    </span>
                    <span>
                      <span className="block text-xs text-muted">{tr('Bills')}</span>
                      <b className="num">{row.bills}</b>
                    </span>
                    <span>
                      <span className="block text-xs text-muted">{tr('Open orders')}</span>
                      <b className="num">{row.openOrders}</b>
                    </span>
                  </span>
                )}
                {here ? (
                  <span className="rounded-full bg-brand-100 px-3 py-1 text-sm font-bold text-brand-700">
                    {tr('You are here')}
                  </span>
                ) : (
                  d?.canManage && (
                    <button onClick={() => switchTo(loc.id)} className={btn.secondary}>
                      {tr('Switch to this location')}
                    </button>
                  )
                )}
              </li>
            );
          })}
        </ul>
        {d && !d.canAdd && d.canManage && d.allowed && d.locations.length >= d.max && (
          <p className="mt-3 text-sm text-muted">
            {tr('You have all')} {d.max} {tr('locations of your plan.')}
          </p>
        )}
      </Card>

      {adding && <AddLocation onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddLocation({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [copyMenu, setCopyMenu] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await post('/locations', { name, city, address, phone, copyMenu });
      await qc.invalidateQueries({ queryKey: ['locations'] });
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={tr('Add a location')}
      subtitle={tr(
        'It starts with the same tax, payment and receipt settings as your first location.',
      )}
      onClose={onClose}
      footer={
        <button
          onClick={save}
          disabled={busy || name.trim().length < 2}
          className={`${btn.primary} w-full`}
        >
          {busy ? tr('Opening…') : tr('Open location')}
        </button>
      }
    >
      <div className="space-y-4">
        <Field label={tr('Name')}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputCls}
            placeholder={tr('Demo Kitchen Soho')}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('City')}>
            <input value={city} onChange={(e) => setCity(e.target.value)} className={inputCls} />
          </Field>
          <Field label={tr('Phone')}>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className={inputCls}
              placeholder="020 7946 0000"
            />
          </Field>
        </div>
        <Field label={tr('Address')}>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className={inputCls}
          />
        </Field>
        <label className="flex items-start gap-3 rounded-2xl border border-line p-4">
          <input
            type="checkbox"
            checked={copyMenu}
            onChange={(e) => setCopyMenu(e.target.checked)}
            className="mt-1 size-4 accent-brand-600"
          />
          <span>
            <b className="block text-sm">{tr('Copy the menu from your first location')}</b>
            <span className="text-sm text-muted">
              {tr(
                'Dishes, sizes, add-ons and deals. You can change prices here afterwards without touching the other locations.',
              )}
            </span>
          </span>
        </label>
        <p className="text-sm text-muted">
          {tr(
            'Tables, staff and stock start empty: set up the floor plan and add the team once the location is open.',
          )}
        </p>
        <Failed error={error} />
      </div>
    </Modal>
  );
}

/** In the top bar: which location this is, and (for the group owner) a menu to switch. */
export function LocationSwitcher() {
  const l = useLocations();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) =>
      box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const d = l.data;
  if (!d || !d.canManage || d.locations.length < 2) return null;
  const here = d.locations.find((x) => x.id === d.current);
  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold"
      >
        <Icon name="layers" size={16} />
        <span className="max-w-40 truncate">{here?.name}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <ul className="absolute end-0 z-30 mt-2 w-64 overflow-hidden rounded-2xl border border-line bg-white py-1 shadow-lift">
          {d.locations.map((x) => (
            <li key={x.id}>
              <button
                onClick={() => (x.id === d.current ? setOpen(false) : switchTo(x.id))}
                className="flex w-full items-center gap-2 px-4 py-2.5 text-start text-sm hover:bg-cream"
              >
                <span className="min-w-0 flex-1 truncate font-semibold">{x.name}</span>
                {x.id === d.current && <Icon name="check" size={16} className="text-brand-600" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
