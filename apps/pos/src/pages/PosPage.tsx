import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/icons';
import { ApprovalPad } from '../components/pos/ApprovalPad';
import { BoardView } from '../components/pos/BoardView';
import { CartPanel } from '../components/pos/CartPanel';
import { CashDrawerSheet } from '../components/pos/CashDrawerSheet';
import { SoldOutSheet } from '../components/pos/SoldOutSheet';
import { FloorView } from '../components/pos/FloorView';
import { ItemSheet, ruleLabel } from '../components/pos/ItemSheet';
import { QrInbox, useLoyalty, useQrOrders } from '../components/pos/Loyalty';
import { OrdersDrawer } from '../components/pos/OrdersDrawer';
import { Toasts, toast } from '../components/pos/Toasts';
import { ComboArt, DishArt, initials, TagPill } from '../components/ui';
import { post } from '../lib/api';
import { useCan, useMe, useShift } from '../lib/billing';
import { useBoard } from '../lib/board';
import { cartTotals, useCart, type CartLine } from '../lib/cart';
import { useMenu, useMoney, type PosCombo, type PosItem } from '../lib/menu';
import { orderPlace, useOrder, useOrders } from '../lib/orders';
import { onLive, useLive } from '../lib/realtime';
import { useSession } from '../lib/session';
import { printKot } from '../lib/print';
import { chimeNewTicket, chimeReady, unlockSound } from '../lib/sound';
import { Logo } from '../components/Logo';
import { local, tr, dateLocale } from '../lib/i18n';
import { LanguagePicker } from '../components/LanguagePicker';

type View = 'menu' | 'tables' | 'board';

/** The back office, on the same address under /manage. */
const ADMIN_URL = '/manage/';
const DEALS = '__deals';

/**
 * The till (Days 6–10): category tabs, a tap-to-add grid, search, and the order panel.
 * Orders are saved and sent to the kitchen from here; the kitchen's progress comes back live.
 */
export function PosPage() {
  const menu = useMenu();
  const money = useMoney();
  const cart = useCart();
  const [tab, setTab] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sheet, setSheet] = useState<{ item: PosItem; line?: CartLine } | null>(null);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [soldOutOpen, setSoldOutOpen] = useState(false);
  // The middle column: the menu, the live tables and bookings (Days 16–17), or the takeaway
  // and delivery board (Day 21).
  const [view, setView] = useState<View>('menu');
  const [tablesTab, setTablesTab] = useState<'map' | 'bookings'>('map');
  const [cartOpen, setCartOpen] = useState(false);
  const [bump, setBump] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const data = menu.data;
  const groupsById = useMemo(
    () => new Map((data?.modifierGroups ?? []).map((g) => [g.id, g])),
    [data],
  );
  const allItems = useMemo(() => data?.categories.flatMap((c) => c.items) ?? [], [data]);

  // "/" jumps to search, Esc clears it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Sound needs one tap on the page before the browser allows it.
  useEffect(() => {
    const unlock = () => unlockSound();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  // The kitchen marked food ready: tell whoever is on this till, once per ticket.
  useEffect(() => {
    const told = new Set<string>();
    const offReady = onLive('kot:changed', (k) => {
      if (k.status !== 'READY' || told.has(k.id)) return;
      told.add(k.id);
      chimeReady();
      const mine = useCart.getState().orderId === k.orderId;
      if (k.type !== 'DINE_IN') {
        toast({
          tone: 'ready',
          text: tr('{0} · order #{1} is ready {2}', [
            orderPlace(k),
            k.orderNo,
            k.type === 'TAKEAWAY' ? 'for pickup' : 'for the rider',
          ]),
          action: { label: tr('Open board'), onClick: () => setView('board') },
        });
        return;
      }
      toast({
        tone: 'ready',
        text: tr('{0} · KOT #{1} is ready to serve', [orderPlace(k), k.kotNo]),
        action: mine ? undefined : { label: tr('Orders'), onClick: () => setOrdersOpen(true) },
      });
    });
    const offMenu = onLive('menu:changed', () => toast('Menu updated: sold-out dishes refreshed'));
    // A guest ordered from a table's QR code (Day 35): someone has to accept it.
    const offQr = onLive('qr:new', (q) => {
      chimeNewTicket();
      toast({
        tone: 'ready',
        text: tr('Table {0} sent an order from the QR menu', [q.table.label]),
        action: { label: tr('Review'), onClick: () => setQrOpen(true) },
      });
    });
    return () => {
      offReady();
      offMenu();
      offQr();
    };
  }, []);

  const needle = q.trim().toLowerCase();
  const showDeals = !needle && tab === DEALS;
  const items = needle
    ? allItems.filter((i) => i.name.toLowerCase().includes(needle))
    : tab && tab !== DEALS
      ? (data?.categories.find((c) => c.id === tab)?.items ?? [])
      : tab === DEALS
        ? []
        : allItems;
  const combos = needle
    ? (data?.combos ?? []).filter((c) => c.name.toLowerCase().includes(needle))
    : showDeals || !tab
      ? (data?.combos ?? [])
      : [];

  const groupsFor = (item: PosItem) =>
    item.modifierGroupIds
      .flatMap((id) => groupsById.get(id) ?? [])
      .filter((g) => g.modifiers.length);

  function flashCard(id: string) {
    setBump(id);
    setTimeout(() => setBump((b) => (b === id ? null : b)), 350);
  }

  /** One tap adds a plain dish; dishes with sizes or add-ons open the picker. */
  function tapItem(item: PosItem) {
    if (item.variants.length || groupsFor(item).length) return setSheet({ item });
    cart.add({
      kind: 'item',
      refId: item.id,
      name: item.name,
      variantId: null,
      variantName: null,
      modifiers: [],
      unitPaisa: item.pricePaisa,
      quantity: 1,
      note: '',
      taxInclusive: item.taxInclusive,
    });
    flashCard(item.id);
  }

  function tapCombo(c: PosCombo) {
    cart.add({
      kind: 'combo',
      refId: c.id,
      name: c.name,
      variantId: null,
      variantName: null,
      modifiers: [],
      unitPaisa: c.pricePaisa,
      quantity: 1,
      note: '',
      taxInclusive: null,
      contents: c.items.map(
        (i) => `${i.quantity}× ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`,
      ),
    });
    flashCard(c.id);
  }

  function editLine(line: CartLine) {
    const item = allItems.find((i) => i.id === line.refId);
    if (line.kind === 'item' && item) setSheet({ item, line });
  }

  const saved = useOrder(cart.orderId).data;
  const loyalty = useLoyalty().data;
  const mine = saved?.id === cart.orderId ? saved : undefined;
  const totals = cartTotals(
    cart.lines,
    cart.discount,
    cart.orderType,
    data?.settings,
    mine?.items ?? [],
    cart.deliveryCharge,
    mine?.guest?.loyaltyJoinedAt && loyalty?.loyaltyEnabled
      ? { asked: mine.points.asked, valuePaisa: loyalty.pointValuePaisa }
      : undefined,
  );

  /** A new takeaway or phone order from the board: an empty order of that kind. */
  function startOrder(type: 'DELIVERY' | 'TAKEAWAY') {
    if (cart.lines.length && !confirm(tr('Discard the items on the till that are not sent yet?')))
      return;
    cart.clear();
    cart.setOrderType(type);
    setView('menu');
    if (window.innerWidth < 1024) setCartOpen(true);
  }
  const tabs = [
    { id: null as string | null, name: 'All' },
    ...(data?.categories.filter((c) => c.items.length) ?? []),
    ...(data?.combos.length ? [{ id: DEALS, name: 'Deals' }] : []),
  ];

  return (
    <div className="flex h-dvh overflow-hidden">
      <Rail
        view={view}
        onView={setView}
        onOrders={() => setOrdersOpen(true)}
        onDrawer={() => setDrawerOpen(true)}
        onSoldOut={() => setSoldOutOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          q={q}
          setQ={setQ}
          searchRef={searchRef}
          onOrders={() => setOrdersOpen(true)}
          onDrawer={() => setDrawerOpen(true)}
          onQr={() => setQrOpen(true)}
        />
        <Paused />

        <div className="flex min-h-0 flex-1 gap-5 px-5 pt-5 lg:px-6">
          {view === 'board' ? (
            <main className="flex min-w-0 flex-1 flex-col">
              <BoardView
                onNew={startOrder}
                onOpened={() => {
                  setView('menu');
                  if (window.innerWidth < 1024) setCartOpen(true);
                }}
              />
            </main>
          ) : view === 'tables' ? (
            <main className="flex min-w-0 flex-1 flex-col">
              <FloorView
                tab={tablesTab}
                onTab={setTablesTab}
                onOpened={() => {
                  // What was tapped is now in the order panel: back to the menu to add dishes.
                  setView('menu');
                  if (window.innerWidth < 1024) setCartOpen(true);
                }}
              />
            </main>
          ) : (
            /* ───── Menu ───── */
            <main className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-3.5">
                <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-600">
                  <Icon name="pos" size={24} />
                </span>
                <div>
                  <h1 className="text-[26px] leading-tight font-extrabold tracking-tight">
                    {tr('Point of Sale')}
                  </h1>
                  <Subtitle />
                </div>
              </div>

              <nav
                aria-label={tr('Categories')}
                className="-mx-1 mt-4 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]"
              >
                {tabs.map((t) => {
                  const on = !needle && tab === t.id;
                  return (
                    <button
                      key={t.id ?? 'all'}
                      onClick={() => {
                        setTab(t.id);
                        setQ('');
                      }}
                      className={`min-h-11 shrink-0 rounded-full px-5 text-[15px] font-semibold transition active:scale-95 ${
                        on
                          ? 'bg-ink text-white shadow-md'
                          : 'border border-line bg-white text-stone-700 hover:border-stone-300'
                      }`}
                    >
                      {tr(local(t))}
                    </button>
                  );
                })}
              </nav>

              <div className="-mx-2 mt-3 flex-1 overflow-y-auto px-2 pb-28 lg:pb-6">
                {menu.isLoading && <SkeletonGrid />}
                {menu.isError && (
                  <p className="mt-10 text-center text-red-600">
                    {tr('Could not load the menu. Check the connection.')}
                  </p>
                )}
                {needle && !items.length && !combos.length && (
                  <p className="mt-16 text-center text-muted">
                    {tr('Nothing on the menu matches “')}
                    {q}”.
                  </p>
                )}

                <ul className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-3.5">
                  {combos.map((c) => (
                    <li key={c.id}>
                      <Card
                        bumped={bump === c.id}
                        onTap={() => tapCombo(c)}
                        art={
                          <ComboArt
                            names={c.items.map((i) => i.name)}
                            photos={c.items.map((i) => i.imageUrl)}
                            imageUrl={c.imageUrl}
                            className="aspect-[4/3] rounded-2xl"
                          />
                        }
                        badge={
                          <span className="rounded-full bg-ink px-2.5 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                            {tr('Deal')}
                          </span>
                        }
                        name={c.name}
                        sub={c.items.map((i) => i.name).join(' + ')}
                        price={money(c.pricePaisa)}
                      />
                    </li>
                  ))}
                  {items.map((item) => {
                    const groups = groupsFor(item);
                    const sub = [
                      item.variants.length ? item.variants.map((v) => v.name).join(' / ') : null,
                      groups.length ? 'add-ons' : null,
                    ].filter(Boolean);
                    const qty = cart.lines
                      .filter((l) => l.refId === item.id)
                      .reduce((a, l) => a + l.quantity, 0);
                    return (
                      <li key={item.id}>
                        <Card
                          bumped={bump === item.id}
                          onTap={() => tapItem(item)}
                          art={
                            <DishArt
                              name={local(item)}
                              imageUrl={item.imageUrl}
                              className="aspect-[4/3] rounded-2xl"
                              plate="h-[66%] w-auto"
                            />
                          }
                          badge={item.tags.slice(0, 2).map((t) => (
                            <TagPill key={t} tag={t} className="shadow-sm" />
                          ))}
                          name={local(item)}
                          sub={
                            sub.length
                              ? tr('Tap to choose · {0}', [sub.join(' · ')])
                              : tr('Tap to add')
                          }
                          price={
                            item.variants.length > 1
                              ? tr('from {0}', [money(item.pricePaisa)])
                              : money(item.pricePaisa)
                          }
                          count={qty}
                          hint={groups.length ? groups.map(ruleLabel).join(' · ') : undefined}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            </main>
          )}

          {/* ───── Order (side panel on wide screens) ───── */}
          {view !== 'board' && (
            <aside className="hidden w-[380px] shrink-0 pb-5 lg:block xl:w-[400px]">
              <CartPanel onEditLine={editLine} />
            </aside>
          )}
        </div>
      </div>

      {/* ───── Order (drawer on tablets in portrait) ───── */}
      <button
        onClick={() => setCartOpen(true)}
        className="fixed inset-x-5 bottom-5 z-30 flex min-h-16 items-center justify-between rounded-2xl bg-ink px-6 text-white shadow-lift lg:hidden"
      >
        <span className="flex items-center gap-3 font-bold">
          <span className="num flex size-8 items-center justify-center rounded-full bg-brand-600 text-sm">
            {totals.itemCount}
          </span>
          {tr('View order')}
        </span>
        <span className="num text-lg font-extrabold">{money(totals.total)}</span>
      </button>
      {cartOpen && (
        <div
          className="fixed inset-0 z-40 flex animate-fade justify-end bg-espresso/45 lg:hidden"
          onMouseDown={(e) => e.target === e.currentTarget && setCartOpen(false)}
        >
          <div className="h-full w-full max-w-[420px] animate-rise p-3">
            <CartPanel onEditLine={editLine} />
          </div>
        </div>
      )}

      {sheet && (
        <ItemSheet
          item={sheet.item}
          line={sheet.line}
          groups={groupsFor(sheet.item)}
          onClose={() => setSheet(null)}
          onSave={(line) => {
            if (sheet.line) cart.replace(sheet.line.key, line);
            else {
              cart.add(line);
              flashCard(sheet.item.id);
            }
            setSheet(null);
          }}
        />
      )}

      {ordersOpen && <OrdersDrawer onClose={() => setOrdersOpen(false)} />}
      {qrOpen && (
        <QrInbox onClose={() => setQrOpen(false)} onPrintKot={(id) => void printKot(id)} />
      )}
      {drawerOpen && <CashDrawerSheet onClose={() => setDrawerOpen(false)} />}
      {soldOutOpen && <SoldOutSheet onClose={() => setSoldOutOpen(false)} />}
      <ApprovalPad />
      <Toasts />
    </div>
  );
}

function Card(props: {
  art: React.ReactNode;
  badge?: React.ReactNode;
  name: string;
  sub: string;
  price: string;
  hint?: string;
  count?: number;
  bumped: boolean;
  onTap: () => void;
}) {
  return (
    <button
      onClick={props.onTap}
      className={`group relative flex h-full w-full flex-col rounded-3xl border bg-white p-2 text-start shadow-card transition duration-150 select-none hover:-translate-y-0.5 hover:shadow-lift active:scale-[.97] ${
        props.bumped ? 'scale-[.97] border-brand-400 ring-4 ring-brand-100' : 'border-line'
      }`}
    >
      <div className="relative">
        {props.art}
        <div className="absolute top-2 start-2 flex flex-wrap gap-1">{props.badge}</div>
        {props.count ? (
          <span className="num absolute top-2 end-2 flex size-7 animate-pop items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white shadow-ember">
            {props.count}
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col px-1.5 pt-2.5 pb-1">
        <p className="leading-tight font-bold">{props.name}</p>
        <p className="mt-0.5 line-clamp-1 text-xs text-muted">{props.sub}</p>
        <div className="mt-auto flex items-center justify-between pt-2.5">
          <span className="num text-[16px] font-extrabold text-brand-600">{props.price}</span>
          <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-white shadow-ember transition group-active:scale-90">
            <Icon name="plus" size={18} strokeWidth={2.4} />
          </span>
        </div>
      </div>
    </button>
  );
}

function Subtitle() {
  const session = useSession((s) => s.session);
  const { orderType, table, orderNo } = useCart();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const where =
    orderType === 'DINE_IN'
      ? table
        ? `Table ${table.label}`
        : 'Dine-in'
      : orderType === 'TAKEAWAY'
        ? 'Takeaway'
        : 'Delivery';
  return (
    <p className="text-sm text-muted">
      {session?.restaurant.name} · {orderNo ? `#${orderNo} · ` : ''}
      {where} · {now.toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' })}
    </p>
  );
}

/** The plan ended (Day 36): new orders are refused, everything already open can be finished. */
function Paused() {
  const access = useMe().data?.access;
  const role = useSession((s) => s.session?.user.role);
  if (!access || access.canOrder) return null;
  return (
    <p role="alert" className="bg-red-600 px-5 py-2.5 text-sm font-semibold text-white lg:px-6">
      {tr(
        'New orders are paused because the DineLume plan has ended. Open orders can still be billed.',
      )}{' '}
      {role === 'OWNER' || role === 'MANAGER' ? (
        <a href="/manage/plan" className="underline underline-offset-4">
          {tr('See plans')}
        </a>
      ) : (
        tr('Please tell the owner.')
      )}
    </p>
  );
}

function TopBar(props: {
  q: string;
  setQ: (q: string) => void;
  searchRef: React.RefObject<HTMLInputElement | null>;
  onOrders: () => void;
  onDrawer: () => void;
  onQr: () => void;
}) {
  const session = useSession((s) => s.session);
  const online = useLive((s) => s.online);
  const qrWaiting = useQrOrders().data?.length ?? 0;
  const runsDrawer = useCan('drawer.manage');
  const shift = useShift();
  const orders = useOrders().data ?? [];
  const ready = orders.reduce((a, o) => a + o.readyCount, 0);
  return (
    <header className="flex items-center gap-4 border-b border-line bg-white/80 px-5 py-3 backdrop-blur-md lg:px-6">
      <label className="flex min-h-11 w-full max-w-md items-center gap-2 rounded-full bg-sand px-4 text-muted focus-within:ring-4 focus-within:ring-brand-100">
        <Icon name="search" size={18} />
        <input
          ref={props.searchRef}
          value={props.q}
          onChange={(e) => props.setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && props.setQ('')}
          placeholder={tr('Search dishes…')}
          aria-label={tr('Search dishes')}
          className="w-full bg-transparent text-[15px] text-ink outline-none placeholder:text-muted"
        />
        <kbd className="hidden rounded-md border border-line bg-white px-1.5 text-xs sm:block">
          /
        </kbd>
      </label>
      <div className="ms-auto flex items-center gap-3">
        {qrWaiting > 0 && (
          <button
            onClick={props.onQr}
            className="relative flex min-h-11 animate-pop items-center gap-2 rounded-full bg-brand-600 px-4 text-sm font-bold text-white shadow-ember"
          >
            <Icon name="bell" size={18} />
            {tr('QR orders')}
            <span className="num rounded-full bg-white px-1.5 text-xs text-brand-700">
              {qrWaiting}
            </span>
          </button>
        )}
        <button
          onClick={props.onOrders}
          className="relative flex min-h-11 items-center gap-2 rounded-full border border-line bg-white px-4 text-sm font-bold hover:border-stone-300"
        >
          <Icon name="list" size={18} className="text-brand-600" />
          {tr('Orders')}
          <span className="num rounded-full bg-ink px-1.5 text-xs text-white">{orders.length}</span>
          {ready > 0 && (
            <span className="absolute -top-1.5 -end-1.5 flex h-5 min-w-5 animate-pop items-center justify-center rounded-full bg-emerald-600 px-1 text-[11px] font-bold text-white ring-2 ring-white">
              {ready}
            </span>
          )}
        </button>
        {runsDrawer && !shift.isLoading && (
          <button
            onClick={props.onDrawer}
            title={
              shift.data
                ? tr('Cash drawer is open')
                : tr('Open the cash drawer before taking money')
            }
            className={`hidden min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold sm:flex ${
              shift.data ? 'bg-sand text-stone-700' : 'bg-amber-100 text-amber-900'
            }`}
          >
            <Icon name="drawer" size={14} />
            {shift.data ? tr('Drawer open') : tr('Drawer closed')}
          </button>
        )}
        <span
          title={online ? tr('Connected: kitchen updates arrive instantly') : tr('Reconnecting…')}
          className={`hidden items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold sm:flex ${
            online ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
          }`}
        >
          <span
            className={`size-1.5 rounded-full ${online ? 'animate-pulse bg-emerald-500' : 'bg-amber-500'}`}
          />
          {online ? tr('Live') : tr('Offline')}
        </span>
        <span className="flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
            {initials(session?.user.name ?? '')}
          </span>
          <span className="hidden text-sm leading-tight sm:block">
            <span className="block font-semibold">{session?.user.name}</span>
            <span className="text-xs text-muted capitalize">
              {session?.user.role.toLowerCase()}
            </span>
          </span>
        </span>
      </div>
    </header>
  );
}

/** Narrow dark rail on tablets, the deck's full sidebar on wide screens. */
function Rail(props: {
  view: View;
  onView: (v: View) => void;
  onOrders: () => void;
  onDrawer: () => void;
  onSoldOut: () => void;
}) {
  const { onOrders, onDrawer } = props;
  const { session, clear } = useSession();
  const runsDrawer = useCan('drawer.manage');
  const canSoldOut = useCan('menu.soldOut');
  const canAdmin = session?.user.role === 'OWNER' || session?.user.role === 'MANAGER';
  const ready = useBoard().data?.orders.filter((o) => o.stage === 'READY').length ?? 0;
  const nav = (on: boolean) =>
    on ? 'bg-brand-600 text-white shadow-ember' : 'text-stone-200 hover:bg-espresso-700';

  async function signOut() {
    if (session) await post('/auth/logout', { refreshToken: session.refreshToken }).catch(() => {});
    clear();
  }

  const row =
    'flex min-h-12 items-center justify-center gap-3 rounded-2xl px-3 text-[14px] font-medium whitespace-nowrap transition xl:justify-start';
  return (
    <aside className="flex w-[84px] shrink-0 flex-col bg-espresso px-3 py-5 text-stone-300 xl:w-[232px] xl:px-4">
      <Logo kind="mark" tone="dark" className="mx-auto h-12 xl:hidden" />
      <Logo tone="dark" className="hidden h-12 xl:block" />
      <p className="mt-1.5 hidden px-2 text-[10px] font-semibold tracking-[0.22em] text-stone-500 xl:block">
        {tr('RESTAURANT POS')}
      </p>

      <nav className="mt-8 space-y-1">
        <button
          onClick={() => props.onView('menu')}
          className={`${row} w-full ${nav(props.view === 'menu')}`}
        >
          <Icon name="pos" size={20} />
          <span className="hidden xl:inline">{tr('Point of Sale')}</span>
        </button>
        <button
          onClick={() => props.onView('tables')}
          className={`${row} w-full ${nav(props.view === 'tables')}`}
        >
          <Icon name="table" size={20} />
          <span className="hidden xl:inline">{tr('Tables')}</span>
        </button>
        <button
          onClick={() => props.onView('board')}
          aria-label={tr('Takeaway and delivery')}
          className={`${row} relative w-full ${nav(props.view === 'board')}`}
        >
          <Icon name="delivery" size={20} />
          <span className="hidden xl:inline">{tr('Takeaway & delivery')}</span>
          {ready > 0 && (
            <span
              title={tr('{0} ready', [ready])}
              className="num absolute top-1 start-8 flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-600 px-1 text-[11px] font-bold text-white ring-2 ring-espresso xl:start-6"
            >
              {ready}
            </span>
          )}
        </button>
        <button onClick={onOrders} className={`${row} w-full text-stone-200 hover:bg-espresso-700`}>
          <Icon name="billing" size={20} />
          <span className="hidden xl:inline">{tr('Orders')}</span>
        </button>
        {runsDrawer && (
          <button
            onClick={onDrawer}
            className={`${row} w-full text-stone-200 hover:bg-espresso-700`}
          >
            <Icon name="drawer" size={20} />
            <span className="hidden xl:inline">{tr('Cash drawer')}</span>
          </button>
        )}
        {canSoldOut && (
          <button
            onClick={props.onSoldOut}
            aria-label={tr('Sold out')}
            className={`${row} w-full text-stone-200 hover:bg-espresso-700`}
          >
            <Icon name="ban" size={20} />
            <span className="hidden xl:inline">{tr('Sold out')}</span>
          </button>
        )}
        <Link to="/kitchen" className={`${row} text-stone-200 hover:bg-espresso-700`}>
          <Icon name="chef" size={20} />
          <span className="hidden xl:inline">{tr('Kitchen display')}</span>
        </Link>
        {canAdmin && (
          <a href={ADMIN_URL} className={`${row} text-stone-200 hover:bg-espresso-700`}>
            <Icon name="menu" size={20} />
            <span className="hidden xl:inline">{tr('Back office')}</span>
          </a>
        )}
      </nav>

      <LanguagePicker dark className="mt-auto w-full px-1 text-xs" />
      <button
        onClick={signOut}
        className={`${row} mt-2 text-stone-400 hover:bg-espresso-700 hover:text-white`}
        title={tr('Sign out / switch staff')}
      >
        <Icon name="logout" size={20} />
        <span className="hidden xl:inline">{tr('Switch staff')}</span>
      </button>
    </aside>
  );
}

function SkeletonGrid() {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-3.5">
      {Array.from({ length: 12 }, (_, i) => (
        <li key={i} className="h-60 animate-pulse rounded-3xl bg-white/70" />
      ))}
    </ul>
  );
}
