import { GUEST_TAG_LABEL, guestPhone } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { patch, post } from '../../lib/api';
import { clock, dueFrom, timeValue } from '../../lib/board';
import { useCart, type Customer } from '../../lib/cart';
import { TAG_LOOK, useGuestLookup, type Guest } from '../../lib/guests';
import { useMenu, useMoney } from '../../lib/menu';
import type { Order } from '../../lib/orders';
import { Icon } from '../icons';
import { Modal, inputCls } from '../ui';
import { paisaText, typedPaisa } from './MoneyPad';
import { MemberChip } from './Loyalty';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const field =
  'min-w-0 w-full rounded-xl border border-line px-3 py-2 text-sm outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100 disabled:bg-sand/50';

/** The red line nobody should miss: shown wherever this guest's order is being handled. */
export function AllergyNote({ text, className = '' }: { text: string; className?: string }) {
  return (
    <p
      role="alert"
      className={`flex items-center gap-2 rounded-xl bg-red-600 px-3 py-2 text-sm font-bold text-white ${className}`}
    >
      <Icon name="alert" size={17} className="shrink-0" />
      {tr('Allergy:')} {text}
    </p>
  );
}

/** Saves changed customer details of an order that is already on the server. */
function useStore(order: Order | undefined, onSaved: (o: Order) => void) {
  return (change: Partial<Customer> & { dueAt?: string | null; deliveryCharge?: number } = {}) => {
    const c = { ...useCart.getState().customer, ...change };
    if (!order || order.status === 'BILLED') return;
    const same =
      c.name === (order.customerName ?? '') &&
      c.phone === (order.customerPhone ?? '') &&
      c.address === (order.customerAddress ?? '') &&
      change.dueAt === undefined &&
      change.deliveryCharge === undefined;
    if (same) return;
    patch<Order>(`/orders/${order.id}`, {
      customerName: c.name,
      customerPhone: c.phone,
      ...(order.type === 'DELIVERY' && { customerAddress: c.address }),
      ...(change.dueAt !== undefined && { dueAt: change.dueAt }),
      ...(change.deliveryCharge !== undefined && { deliveryChargePaisa: change.deliveryCharge }),
    })
      .then(onSaved)
      .catch((e) => toast({ text: errorText(e), tone: 'error' }));
  };
}

/**
 * Who the order is for. A phone number finds the guest (Day 20): name, saved addresses and, in
 * red, their allergies. Takeaway adds a pickup time; delivery the address, time and charge.
 */
export function GuestFields(props: { order: Order | undefined; onSaved: (o: Order) => void }) {
  const { customer, setCustomer, orderType, dueAt, deliveryCharge, setDelivery } = useCart();
  const usual = useMenu().data?.settings.deliveryChargePaisa ?? 0;
  const money = useMoney();
  const { guest, suggestions } = useGuestLookup(customer.phone);
  const [focus, setFocus] = useState<'phone' | 'address' | null>(null);
  const [profile, setProfile] = useState(false);
  const store = useStore(props.order, props.onSaved);
  const delivery = orderType === 'DELIVERY';
  const locked = props.order?.status === 'BILLED';
  const charge = deliveryCharge ?? usual;
  const [chargeText, setChargeText] = useState<string | null>(null);

  // A known number fills the name in, unless someone already typed one.
  useEffect(() => {
    if (!guest?.name || useCart.getState().customer.name) return;
    setCustomer({ name: guest.name });
    store({ name: guest.name });
    // Runs when another guest is found, not while the name is being typed.
  }, [guest?.id]);

  const pick = (g: Guest) => {
    const next = { name: g.name ?? customer.name, phone: g.phone };
    setCustomer(next);
    store(next);
    setFocus(null);
  };
  const others = (guest?.addresses ?? []).filter(
    (a) => a.address.toLowerCase() !== customer.address.trim().toLowerCase(),
  );

  return (
    <div className="w-full space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <div className="relative">
          <input
            value={customer.phone}
            disabled={locked}
            onChange={(e) => setCustomer({ phone: e.target.value })}
            onFocus={() => setFocus('phone')}
            onBlur={() => {
              store();
              setFocus(null);
            }}
            placeholder={tr('Phone 07…')}
            inputMode="tel"
            aria-label={tr('Phone')}
            autoComplete="off"
            className={field}
          />
          {focus === 'phone' && !guest && suggestions.length > 0 && (
            <ul className="absolute top-full start-0 z-30 mt-1 w-72 overflow-hidden rounded-2xl border border-line bg-white shadow-lift">
              {suggestions.map((g) => (
                <li key={g.id}>
                  {/* mousedown, so the choice lands before the box loses focus */}
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(g);
                    }}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-start text-sm hover:bg-sand"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-bold">{g.name ?? tr('Guest')}</span>
                      <span className="num text-xs text-muted">{g.phone}</span>
                    </span>
                    {g.allergies && <Icon name="alert" size={15} className="text-red-600" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <input
          value={customer.name}
          disabled={locked}
          onChange={(e) => setCustomer({ name: e.target.value })}
          onBlur={() => store()}
          placeholder={tr('Guest name')}
          aria-label={tr('Guest name')}
          className={field}
        />
      </div>

      <MemberChip
        phone={customer.phone}
        name={customer.name}
        member={
          guest?.loyalty ??
          (props.order?.guest?.loyaltyJoinedAt && guest?.id === props.order.guest.id
            ? props.order.guest
            : null)
        }
        known={!!guest}
        disabled={locked}
      />

      {delivery && (
        <div className="relative">
          <input
            value={customer.address}
            disabled={locked}
            onChange={(e) => setCustomer({ address: e.target.value })}
            onFocus={() => setFocus('address')}
            onBlur={() => {
              store();
              setFocus(null);
            }}
            placeholder={tr('Delivery address')}
            aria-label={tr('Delivery address')}
            autoComplete="off"
            className={field}
          />
          {others.length > 0 && !locked && (focus === 'address' || !customer.address) && (
            <ul className="mt-1.5 space-y-1" aria-label={tr('Saved addresses')}>
              {others.slice(0, 3).map((a) => (
                <li key={a.id}>
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setCustomer({ address: a.address });
                      store({ address: a.address });
                      setFocus(null);
                    }}
                    className="flex w-full items-center gap-2 truncate rounded-xl bg-brand-50 px-3 py-1.5 text-start text-xs font-semibold text-brand-800 hover:bg-brand-100"
                  >
                    <Icon name="table" size={13} className="shrink-0" />
                    <span className="truncate">
                      {a.label && `${a.label}: `}
                      {a.address}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {orderType !== 'DINE_IN' && (
        <div className="flex items-center gap-2 text-xs font-semibold text-muted">
          <label className="flex items-center gap-1.5">
            <Icon name="clock" size={14} />
            {delivery ? tr('Deliver by') : tr('Pickup')}
            <input
              type="time"
              value={timeValue(dueAt)}
              disabled={locked}
              onChange={(e) => {
                const due = dueFrom(e.target.value);
                setDelivery({ dueAt: due });
                store({ dueAt: due });
              }}
              aria-label={delivery ? tr('Deliver by') : tr('Pickup time')}
              className="rounded-lg border border-line px-2 py-1 text-ink outline-none focus:border-brand-400"
            />
          </label>
          {!dueAt && <span>{tr('as soon as possible')}</span>}
          {delivery && (
            <label className="ms-auto flex items-center gap-1.5">
              {tr('Charge')}
              <input
                value={chargeText ?? paisaText(charge)}
                disabled={locked}
                inputMode="decimal"
                onChange={(e) => setChargeText(e.target.value)}
                onBlur={() => {
                  if (chargeText === null) return;
                  const p = typedPaisa(chargeText || '0');
                  setChargeText(null);
                  if (p === null) return;
                  setDelivery({ deliveryCharge: p });
                  store({ deliveryCharge: p });
                }}
                aria-label={tr('Delivery charge')}
                title={tr('Usually {0}', [money(usual)])}
                className="num w-16 rounded-lg border border-line px-2 py-1 text-end text-ink outline-none focus:border-brand-400"
              />
            </label>
          )}
        </div>
      )}

      {guest?.allergies && <AllergyNote text={guest.allergies} />}
      {guestPhone(customer.phone) && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {guest?.tags.map((t) => (
            <span key={t} className={`rounded-full px-2 py-0.5 font-bold ${TAG_LOOK[t]}`}>
              {tr(GUEST_TAG_LABEL[t])}
            </span>
          ))}
          {guest && (
            <span className="text-muted">
              {guest.visits} {tr('visit')}
              {guest.visits === 1 ? '' : 's'}
              {guest.seatingPreference ? ` · ${guest.seatingPreference}` : ''}
            </span>
          )}
          <button
            onClick={() => setProfile(true)}
            className="ms-auto flex min-h-8 items-center gap-1 rounded-full px-2 font-bold text-brand-600 hover:bg-brand-50"
          >
            <Icon name="pencil" size={13} />{' '}
            {guest?.allergies ? tr('Guest notes') : tr('Add allergy')}
          </button>
        </div>
      )}
      {profile && <GuestSheet guest={guest} onClose={() => setProfile(false)} />}
    </div>
  );
}

/** The few things staff fill in at the till; the full profile is in the back office. */
function GuestSheet({ guest, onClose }: { guest: Guest | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { customer } = useCart();
  const [f, setF] = useState({
    name: guest?.name ?? customer.name,
    allergies: guest?.allergies ?? '',
    seatingPreference: guest?.seatingPreference ?? '',
    birthday: guest?.birthday ?? '',
    anniversary: guest?.anniversary ?? '',
    notes: guest?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  async function save() {
    setBusy(true);
    const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]));
    try {
      if (guest) await patch(`/guests/${guest.id}`, body);
      else await post('/guests', { ...body, phone: customer.phone });
      toast({ text: tr('Guest profile saved'), tone: 'success' });
      onClose();
    } catch (e) {
      toast({ text: errorText(e), tone: 'error' });
    } finally {
      void qc.invalidateQueries({ queryKey: ['guests'] });
      setBusy(false);
    }
  }
  const row = (k: keyof typeof f, label: string, placeholder = '', type = 'text') => (
    <label className="block text-sm font-semibold">
      {label}
      <input
        type={type}
        value={f[k]}
        onChange={set(k)}
        placeholder={placeholder}
        className={`${inputCls} mt-1`}
      />
    </label>
  );
  return (
    <Modal
      title={guest?.name ?? tr('New guest')}
      subtitle={guest?.phone ?? customer.phone}
      onClose={onClose}
      width="max-w-md"
      footer={
        <button
          disabled={busy}
          onClick={save}
          className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember disabled:bg-stone-300"
        >
          {busy ? tr('Saving…') : tr('Save profile')}
        </button>
      }
    >
      <div className="space-y-3">
        {row('allergies', 'Allergies', 'Peanuts, shellfish…')}
        <p className="-mt-1 text-xs text-muted">
          {tr(
            'Shown in red on every order of this guest, on the kitchen screen and on the ticket.',
          )}
        </p>
        {row('name', 'Name')}
        {row('seatingPreference', 'Likes to sit', 'Window, quiet corner…')}
        <div className="grid grid-cols-2 gap-3">
          {row('birthday', 'Birthday', '', 'date')}
          {row('anniversary', 'Anniversary', '', 'date')}
        </div>
        {row('notes', 'Notes')}
      </div>
    </Modal>
  );
}

/** Dine-in: a small button next to the table, as most guests are not asked for a number. */
export function GuestButton(props: { order: Order | undefined; onSaved: (o: Order) => void }) {
  const { customer } = useCart();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex min-h-10 max-w-40 items-center gap-1.5 rounded-xl px-2 text-xs font-bold text-brand-600 hover:bg-brand-50"
      >
        <Icon name="guests" size={15} className="shrink-0" />
        <span className="truncate">{customer.name || customer.phone || tr('Add guest')}</span>
      </button>
      {open && (
        <Modal
          title={tr('Who is this table for?')}
          subtitle={tr('Their number brings up their profile, and any allergy for the kitchen.')}
          onClose={() => setOpen(false)}
          width="max-w-md"
          footer={
            <button
              onClick={() => setOpen(false)}
              className="min-h-13 w-full rounded-2xl bg-brand-600 text-lg font-bold text-white shadow-ember"
            >
              {tr('Done')}
            </button>
          }
        >
          <div className="min-h-64">
            <GuestFields {...props} />
          </div>
        </Modal>
      )}
    </>
  );
}

/** Dine-in shows the allergy right in the order panel, not behind the button. */
export function GuestAllergy() {
  const { guest } = useGuestLookup(useCart((s) => s.customer.phone));
  return guest?.allergies ? <AllergyNote text={guest.allergies} className="mt-2" /> : null;
}

export const dueLabel = (dueAt: string | null) => (dueAt ? clock(dueAt) : 'ASAP');
