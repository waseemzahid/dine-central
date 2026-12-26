import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { GuestError, call, rupees, send } from './api';
import { Brand, Notice, Sheet, Shell, btnPrimary, field } from './ui';
import { local, tr } from '../lib/i18n';

interface MenuItem {
  id: string;
  name: string;
  translations?: unknown;
  description: string | null;
  pricePaisa: number;
  imageUrl: string | null;
  taxInclusive: boolean | null;
  tags: string[];
  variants: { id: string; name: string; pricePaisa: number }[];
  modifierGroupIds: string[];
}
interface Group {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: { id: string; name: string; pricePaisa: number }[];
}
interface Combo {
  id: string;
  name: string;
  description: string | null;
  pricePaisa: number;
  imageUrl: string | null;
  contents: string[];
}
interface Menu {
  restaurant: { name: string; logoUrl: string | null; currencySymbol: string; languages: boolean };
  prices: {
    taxLabel: string;
    taxRateBp: number;
    pricesIncludeTax: boolean;
    serviceChargeBp: number;
  };
  table: { label: string } | null;
  ordering: boolean;
  categories: { id: string; name: string; translations?: unknown; items: MenuItem[] }[];
  modifierGroups: Group[];
  combos: Combo[];
  credits: { label: string; by: string; source: string; licence: string; licenceUrl: string }[];
}

interface Line {
  key: string;
  kind: 'ITEM' | 'COMBO';
  refId: string;
  name: string;
  variantId: string | null;
  modifierIds: string[];
  extras: string[];
  unitPaisa: number;
  quantity: number;
  note: string;
}

const TAG_LOOK: Record<string, [string, string]> = {
  BESTSELLER: ['Bestseller', 'bg-brand-100 text-brand-700'],
  SPICY: ['Spicy', 'bg-red-50 text-red-700'],
  VEGETARIAN: ['Veg', 'bg-emerald-50 text-emerald-800'],
  NEW: ['New', 'bg-sky-50 text-sky-800'],
};
const TINTS = ['bg-blush', 'bg-wheat', 'bg-sage', 'bg-mocha'];

/**
 * The digital QR menu (Day 35). It asks for the menu every 5 seconds (an unchanged menu costs a
 * 304 and no data), so a dish marked sold out on the till leaves this page within seconds and a
 * new price shows at once. A table's own code can also send an order for staff to accept.
 */
export function MenuPage() {
  const { slug = '' } = useParams();
  const [params] = useSearchParams();
  const table = params.get('table');
  const menu = useQuery({
    queryKey: ['menu', slug, table],
    queryFn: () =>
      call<Menu>(`/r/${slug}/menu${table ? `?table=${encodeURIComponent(table)}` : ''}`),
    refetchInterval: 5_000,
    refetchIntervalInBackground: false,
  });
  const [lines, setLines] = useState<Line[]>([]);
  const [picking, setPicking] = useState<MenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [sentToken, setSentToken] = useState<string | null>(() =>
    table ? sessionStorage.getItem(`qr-order:${table}`) : null,
  );
  const [active, setActive] = useState<string | null>(null);
  const [gone, setGone] = useState<string[]>([]);
  const m = menu.data;
  const sym = m?.restaurant.currencySymbol ?? '£';

  // A dish that sells out while it is in the order comes out of it, with a word why.
  useEffect(() => {
    if (!m) return;
    const items = new Set(m.categories.flatMap((c) => c.items.map((i) => i.id)));
    const combos = new Set(m.combos.map((c) => c.id));
    const out = lines.filter((l) => !(l.kind === 'ITEM' ? items : combos).has(l.refId));
    if (out.length) {
      setGone(out.map((l) => l.name));
      setLines((ls) => ls.filter((l) => !out.includes(l)));
    }
  }, [m]);

  const groupsById = useMemo(() => new Map((m?.modifierGroups ?? []).map((g) => [g.id, g])), [m]);
  const count = lines.reduce((a, l) => a + l.quantity, 0);
  const total = lines.reduce((a, l) => a + l.unitPaisa * l.quantity, 0);

  if (menu.error)
    return (
      <Shell>
        <div className="px-6 py-24 text-center">
          <p className="text-2xl font-extrabold">{tr('Menu not available')}</p>
          <p className="mt-2 text-muted">
            {(menu.error as GuestError).code === 'MENU_OFF'
              ? tr('This restaurant does not have an online menu right now.')
              : (menu.error as Error).message}
          </p>
        </div>
      </Shell>
    );
  if (!m)
    return (
      <Shell>
        <div className="h-40 animate-pulse rounded-b-[32px] bg-espresso" />
      </Shell>
    );

  if (sentToken)
    return (
      <OrderStatus
        token={sentToken}
        sym={sym}
        brand={m.restaurant}
        onDone={() => {
          sessionStorage.removeItem(`qr-order:${table}`);
          setSentToken(null);
        }}
      />
    );

  const sections = [
    ...(m.combos.length ? [{ id: 'deals', name: 'Deals' }] : []),
    ...m.categories.map((c) => ({ id: c.id, name: local(c) })),
  ];
  const taxNote = m.prices.pricesIncludeTax
    ? tr('Prices include {0}.', [m.prices.taxLabel])
    : tr('{0} ({1}%) is added to the bill unless a price says "incl."', [
        m.prices.taxLabel,
        m.prices.taxRateBp / 100,
      ]);

  function add(line: Omit<Line, 'key'>) {
    setLines((ls) => {
      const same = ls.find(
        (l) =>
          l.refId === line.refId &&
          l.variantId === line.variantId &&
          l.modifierIds.join() === line.modifierIds.join() &&
          l.note === line.note,
      );
      if (same)
        return ls.map((l) =>
          l === same ? { ...l, quantity: Math.min(20, l.quantity + line.quantity) } : l,
        );
      return [...ls, { ...line, key: crypto.randomUUID() }];
    });
  }

  return (
    <Shell>
      <Brand
        name={m.restaurant.name}
        logoUrl={m.restaurant.logoUrl}
        languages={m.restaurant.languages}
        sub={
          m.table ? (
            <span className="mt-1 inline-flex rounded-full bg-white/15 px-2.5 py-0.5 font-semibold text-white">
              {tr('Table')} {tr(m.table.label)}
            </span>
          ) : (
            'Menu'
          )
        }
      />
      <nav
        className="sticky top-0 z-20 -mt-3 overflow-x-auto bg-cream/90 px-4 pt-5 pb-3 backdrop-blur-md"
        aria-label={tr('Sections')}
      >
        <div className="flex w-max gap-2">
          {sections.map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              onClick={() => setActive(s.id)}
              className={`rounded-full px-4 py-2 text-sm font-bold whitespace-nowrap ${active === s.id ? 'bg-ink text-white' : 'bg-white text-ink shadow-card'}`}
            >
              {tr(s.name)}
            </a>
          ))}
        </div>
      </nav>

      {gone.length > 0 && (
        <div className="px-4 pt-2">
          <Notice tone="error">
            {tr('Sorry,')} {gone.join(', ')} {tr('just sold out and came off your order.')}
          </Notice>
        </div>
      )}

      <main className="space-y-8 px-4 pt-3 pb-32">
        {m.combos.length > 0 && (
          <section id="deals" className="scroll-mt-20">
            <h2 className="mb-3 text-xl font-extrabold tracking-tight">{tr('Deals')}</h2>
            <ul className="space-y-3">
              {m.combos.map((c, i) => (
                <Dish
                  key={c.id}
                  name={local(c)}
                  description={c.description ?? c.contents.join(' · ')}
                  price={rupees(c.pricePaisa, sym)}
                  imageUrl={c.imageUrl}
                  tint={TINTS[i % 4]}
                  tags={[]}
                  onAdd={
                    m.ordering
                      ? () =>
                          add({
                            kind: 'COMBO',
                            refId: c.id,
                            name: c.name,
                            variantId: null,
                            modifierIds: [],
                            extras: c.contents,
                            unitPaisa: c.pricePaisa,
                            quantity: 1,
                            note: '',
                          })
                      : undefined
                  }
                />
              ))}
            </ul>
          </section>
        )}
        {m.categories.map((cat) => (
          <section key={cat.id} id={cat.id} className="scroll-mt-20">
            <h2 className="mb-3 text-xl font-extrabold tracking-tight">{local(cat)}</h2>
            <ul className="space-y-3">
              {cat.items.map((it, i) => {
                const from = it.variants.length
                  ? Math.min(...it.variants.map((v) => v.pricePaisa))
                  : it.pricePaisa;
                const simple = it.variants.length === 0 && it.modifierGroupIds.length === 0;
                return (
                  <Dish
                    key={it.id}
                    name={local(it)}
                    description={it.description && local(it, 'description')}
                    price={`${it.variants.length > 1 ? tr('from {0}', [rupees(from, sym)]) : rupees(from, sym)}${it.taxInclusive && !m.prices.pricesIncludeTax ? ` ${tr('incl.')}` : ''}`}
                    imageUrl={it.imageUrl}
                    tint={TINTS[i % 4]}
                    tags={it.tags}
                    onAdd={
                      m.ordering
                        ? () =>
                            simple
                              ? add({
                                  kind: 'ITEM',
                                  refId: it.id,
                                  name: it.name,
                                  variantId: null,
                                  modifierIds: [],
                                  extras: [],
                                  unitPaisa: it.pricePaisa,
                                  quantity: 1,
                                  note: '',
                                })
                              : setPicking(it)
                        : undefined
                    }
                  />
                );
              })}
            </ul>
          </section>
        ))}
        <div className="space-y-2 text-center text-xs text-muted">
          <p>{taxNote}</p>
          {m.prices.serviceChargeBp > 0 && (
            <p>
              A {m.prices.serviceChargeBp / 100}
              {tr('% service charge is added for dining in.')}
            </p>
          )}
          {m.credits.length > 0 && (
            <details className="mx-auto max-w-sm text-start">
              <summary className="cursor-pointer text-center font-semibold">
                {tr('Photo credits')}
              </summary>
              <ul className="mt-2 space-y-1">
                {m.credits.map((c) => (
                  <li key={c.source}>
                    {tr(c.label)}:{' '}
                    <a className="underline" href={c.source} target="_blank" rel="noreferrer">
                      {tr('photo')}
                    </a>{' '}
                    {tr('by')} {c.by},{' '}
                    <a className="underline" href={c.licenceUrl} target="_blank" rel="noreferrer">
                      {c.licence}
                    </a>
                    {tr(', cropped')}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </main>

      {m.ordering && count > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-md px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button
            onClick={() => setCartOpen(true)}
            className={`${btnPrimary} w-full justify-between text-base`}
          >
            <span className="num rounded-full bg-white/20 px-2.5 py-0.5">{count}</span>
            {tr('View your order')}
            <span className="num">{rupees(total, sym)}</span>
          </button>
        </div>
      )}

      {picking && (
        <ItemSheet
          item={picking}
          groups={picking.modifierGroupIds
            .map((g) => groupsById.get(g))
            .filter((g): g is Group => !!g)}
          sym={sym}
          onClose={() => setPicking(null)}
          onAdd={(l) => {
            add(l);
            setPicking(null);
          }}
        />
      )}
      {cartOpen && table && (
        <CartSheet
          slug={slug}
          table={table}
          tableLabel={m.table?.label ?? ''}
          sym={sym}
          lines={lines}
          setLines={setLines}
          onClose={() => setCartOpen(false)}
          onSent={(token) => {
            sessionStorage.setItem(`qr-order:${table}`, token);
            setLines([]);
            setCartOpen(false);
            setSentToken(token);
          }}
        />
      )}
    </Shell>
  );
}

function Dish(props: {
  name: string;
  description: string | null;
  price: string;
  imageUrl: string | null;
  tint: string;
  tags: string[];
  onAdd?: () => void;
}) {
  return (
    <li className="flex gap-3 overflow-hidden rounded-[22px] border border-line bg-white p-2.5 shadow-card">
      <div className={`size-24 shrink-0 overflow-hidden rounded-2xl ${props.tint}`}>
        {props.imageUrl ? (
          <img src={props.imageUrl} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center text-3xl font-extrabold text-brand-600/40">
            {props.name.charAt(0)}
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col py-0.5 pe-1">
        <div className="flex flex-wrap gap-1">
          {props.tags.map(
            (t) =>
              TAG_LOOK[t] && (
                <span
                  key={t}
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${TAG_LOOK[t][1]}`}
                >
                  {tr(TAG_LOOK[t][0])}
                </span>
              ),
          )}
        </div>
        <h3 className="font-bold leading-snug">{props.name}</h3>
        {props.description && (
          <p className="line-clamp-2 text-sm text-muted">{props.description}</p>
        )}
        <div className="mt-auto flex items-center justify-between pt-1">
          <span className="num font-extrabold text-ink">{props.price}</span>
          {props.onAdd && (
            <button
              onClick={props.onAdd}
              aria-label={tr('Add {0}', [props.name])}
              className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-xl font-bold text-white shadow-ember active:scale-95"
            >
              +
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function ItemSheet(props: {
  item: MenuItem;
  groups: Group[];
  sym: string;
  onClose: () => void;
  onAdd: (l: Omit<Line, 'key'>) => void;
}) {
  const it = props.item;
  const [variantId, setVariantId] = useState<string | null>(it.variants[0]?.id ?? null);
  const [picked, setPicked] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const variant = it.variants.find((v) => v.id === variantId);
  const mods = props.groups.flatMap((g) => g.modifiers).filter((x) => picked.includes(x.id));
  const unit = (variant?.pricePaisa ?? it.pricePaisa) + mods.reduce((a, x) => a + x.pricePaisa, 0);
  const missing = props.groups.find(
    (g) => g.modifiers.filter((x) => picked.includes(x.id)).length < g.minSelect,
  );

  function toggle(g: Group, id: string) {
    setPicked((p) => {
      if (p.includes(id)) return p.filter((x) => x !== id);
      const inGroup = p.filter((x) => g.modifiers.some((mm) => mm.id === x));
      if (g.maxSelect === 1) return [...p.filter((x) => !inGroup.includes(x)), id];
      return inGroup.length >= g.maxSelect ? p : [...p, id];
    });
  }
  return (
    <Sheet
      title={local(it)}
      onClose={props.onClose}
      footer={
        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-full bg-sand">
            <button
              className="size-11 text-xl font-bold"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              aria-label={tr('One less')}
            >
              −
            </button>
            <span className="num w-6 text-center font-bold">{qty}</span>
            <button
              className="size-11 text-xl font-bold"
              onClick={() => setQty((q) => Math.min(20, q + 1))}
              aria-label={tr('One more')}
            >
              +
            </button>
          </div>
          <button
            className={`${btnPrimary} flex-1`}
            disabled={!!missing}
            onClick={() =>
              props.onAdd({
                kind: 'ITEM',
                refId: it.id,
                name: variant ? `${local(it)} (${tr(variant.name)})` : local(it),
                variantId,
                modifierIds: picked,
                extras: mods.map((x) => x.name),
                unitPaisa: unit,
                quantity: qty,
                note: note.trim(),
              })
            }
          >
            {missing
              ? tr('Choose {0}', [missing.name])
              : tr('Add · {0}', [rupees(unit * qty, props.sym)])}
          </button>
        </div>
      }
    >
      {it.description && <p className="mb-4 text-muted">{local(it, 'description')}</p>}
      {it.variants.length > 0 && (
        <fieldset className="mb-5">
          <legend className="mb-2 font-bold">{tr('Size')}</legend>
          <div className="space-y-2">
            {it.variants.map((v) => (
              <label
                key={v.id}
                className={`flex items-center justify-between rounded-2xl border px-4 py-3 ${variantId === v.id ? 'border-brand-400 bg-brand-50' : 'border-line'}`}
              >
                <span className="flex items-center gap-3">
                  <input
                    type="radio"
                    name="size"
                    checked={variantId === v.id}
                    onChange={() => setVariantId(v.id)}
                    className="accent-brand-600"
                  />
                  {v.name}
                </span>
                <span className="num font-semibold">{rupees(v.pricePaisa, props.sym)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {props.groups.map((g) => (
        <fieldset key={g.id} className="mb-5">
          <legend className="mb-2 flex w-full justify-between font-bold">
            {g.name}
            <span className="text-xs font-semibold text-muted">
              {g.minSelect > 0
                ? tr('Choose {0}', [
                    g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`,
                  ])
                : tr('Up to {0}', [g.maxSelect])}
            </span>
          </legend>
          <div className="space-y-2">
            {g.modifiers.map((x) => (
              <label
                key={x.id}
                className={`flex items-center justify-between rounded-2xl border px-4 py-3 ${picked.includes(x.id) ? 'border-brand-400 bg-brand-50' : 'border-line'}`}
              >
                <span className="flex items-center gap-3">
                  <input
                    type={g.maxSelect === 1 ? 'radio' : 'checkbox'}
                    name={g.id}
                    checked={picked.includes(x.id)}
                    onChange={() => toggle(g, x.id)}
                    className="accent-brand-600"
                  />
                  {x.name}
                </span>
                {x.pricePaisa > 0 && (
                  <span className="num text-sm text-muted">
                    + {rupees(x.pricePaisa, props.sym)}
                  </span>
                )}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <label className="block">
        <span className="mb-1.5 block font-bold">{tr('Anything we should know?')}</span>
        <input
          className={field}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={120}
          placeholder={tr('Less spicy, no onions…')}
        />
      </label>
    </Sheet>
  );
}

function CartSheet(props: {
  slug: string;
  table: string;
  tableLabel: string;
  sym: string;
  lines: Line[];
  setLines: (f: (l: Line[]) => Line[]) => void;
  onClose: () => void;
  onSent: (token: string) => void;
}) {
  const [name, setName] = useState(() => localStorage.getItem('guest-name') ?? '');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = props.lines.reduce((a, l) => a + l.unitPaisa * l.quantity, 0);
  const sending = useRef(false);

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (name.trim()) localStorage.setItem('guest-name', name.trim());
      const r = await send<{ token: string }>(`/r/${props.slug}/qr-orders`, {
        tableToken: props.table,
        name: name.trim() || null,
        note: note.trim() || null,
        items: props.lines.map((l) =>
          l.kind === 'ITEM'
            ? {
                kind: 'ITEM',
                menuItemId: l.refId,
                variantId: l.variantId,
                modifierIds: l.modifierIds,
                quantity: l.quantity,
                note: l.note || null,
              }
            : { kind: 'COMBO', comboId: l.refId, quantity: l.quantity, note: l.note || null },
        ),
      });
      props.onSent(r.token);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const change = (key: string, by: number) =>
    props.setLines((ls) =>
      ls.flatMap((l) =>
        l.key !== key
          ? [l]
          : l.quantity + by <= 0
            ? []
            : [{ ...l, quantity: Math.min(20, l.quantity + by) }],
      ),
    );

  return (
    <Sheet
      title={tr('Your order · Table {0}', [props.tableLabel])}
      onClose={props.onClose}
      footer={
        <button
          className={`${btnPrimary} w-full justify-between`}
          disabled={busy || props.lines.length === 0}
          onClick={submit}
        >
          <span>{busy ? tr('Sending…') : tr('Send to the staff')}</span>
          <span className="num">{rupees(total, props.sym)}</span>
        </button>
      }
    >
      <ul className="divide-y divide-line">
        {props.lines.map((l) => (
          <li key={l.key} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-bold">{l.name}</p>
              {(l.extras.length > 0 || l.note) && (
                <p className="text-sm text-muted">
                  {[...l.extras, l.note && `“${l.note}”`].filter(Boolean).join(' · ')}
                </p>
              )}
              <p className="num text-sm font-semibold">
                {rupees(l.unitPaisa * l.quantity, props.sym)}
              </p>
            </div>
            <div className="flex items-center rounded-full bg-sand">
              <button
                className="size-9 text-lg font-bold"
                onClick={() => change(l.key, -1)}
                aria-label={tr('One less {0}', [l.name])}
              >
                −
              </button>
              <span className="num w-5 text-center font-bold">{l.quantity}</span>
              <button
                className="size-9 text-lg font-bold"
                onClick={() => change(l.key, 1)}
                aria-label={tr('One more {0}', [l.name])}
              >
                +
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-4 space-y-3">
        <input
          className={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={tr('Your name (optional)')}
          maxLength={60}
        />
        <input
          className={field}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tr('A note for the staff (optional)')}
          maxLength={200}
        />
        <p className="text-xs text-muted">
          {tr(
            'A member of staff checks your order before it goes to the kitchen. Menu prices; tax and any service charge are added to the bill.',
          )}
        </p>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Sheet>
  );
}

function OrderStatus(props: {
  token: string;
  sym: string;
  brand: { name: string; logoUrl: string | null };
  onDone: () => void;
}) {
  const status = useQuery({
    queryKey: ['qr-order', props.token],
    queryFn: () =>
      call<{
        status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
        table: string;
        lines: { name: string; quantity: number; amountPaisa: number }[];
        totalPaisa: number;
        rejectReason: string | null;
      }>(`/qr-orders/${props.token}`),
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? 4_000 : false),
  });
  const s = status.data;
  const look =
    s?.status === 'ACCEPTED'
      ? [
          'bg-emerald-600',
          '✓',
          'The kitchen has your order',
          'It is being made now. Enjoy your meal!',
        ]
      : s?.status === 'REJECTED'
        ? [
            'bg-red-600',
            '!',
            'The staff could not take this order',
            s.rejectReason ?? 'Please ask a member of staff.',
          ]
        : ['bg-brand-600', '…', 'Order sent', 'A member of staff will check it in a moment.'];
  return (
    <Shell>
      <Brand
        name={props.brand.name}
        logoUrl={props.brand.logoUrl}
        sub={s ? tr('Table {0}', [s.table]) : undefined}
      />
      <div className="px-6 pt-10 text-center">
        <span
          className={`mx-auto flex size-20 items-center justify-center rounded-full text-4xl font-extrabold text-white ${look[0]} ${s?.status === 'PENDING' ? 'animate-pulse' : 'animate-pop'}`}
        >
          {look[1]}
        </span>
        <h2 className="mt-5 text-2xl font-extrabold tracking-tight">{tr(look[2])}</h2>
        <p className="mt-1 text-muted">{tr(look[3])}</p>
        {s && (
          <ul className="mt-6 divide-y divide-line rounded-2xl border border-line bg-white px-4 text-start">
            {s.lines.map((l, i) => (
              <li key={i} className="flex justify-between py-2.5 text-sm">
                <span>
                  <b className="num">{l.quantity}×</b> {l.name}
                </span>
                <span className="num text-muted">{rupees(l.amountPaisa, props.sym)}</span>
              </li>
            ))}
          </ul>
        )}
        <button className={`${btnPrimary} mt-8 w-full`} onClick={props.onDone}>
          {tr('Back to the menu')}
        </button>
      </div>
    </Shell>
  );
}
