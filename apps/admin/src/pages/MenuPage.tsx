import { suggestDishPhoto } from '@dine/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Icon } from '../components/icons';
import { useSearch } from '../components/Layout';
import { CategoryPanel } from '../components/menu/CategoryPanel';
import { ComboForm } from '../components/menu/ComboForm';
import { DishForm } from '../components/menu/DishForm';
import { ModifierGroupForm } from '../components/menu/ModifierGroupForm';
import { MenuImport } from '../components/MenuImport';
import { btn, ComboArt, DishArt, Modal, TagPill, Toggle } from '../components/ui';
import { patch, post } from '../lib/api';
import {
  keys,
  matches,
  useCategories,
  useCombos,
  useGroups,
  useItems,
  useMoney,
} from '../lib/menuData';
import { useCan } from '../lib/me';
import type { Combo, MenuItem, ModifierGroup } from '../lib/types';
import { tr } from '../lib/i18n';

type Tab = 'dishes' | 'addons' | 'combos';
type Editing =
  | { kind: 'dish'; item: MenuItem | null }
  | { kind: 'group'; group: ModifierGroup | null }
  | { kind: 'combo'; combo: Combo | null }
  | { kind: 'import' }
  | null;

export function MenuPage() {
  const [tab, setTab] = useState<Tab>('dishes');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [error, setError] = useState<string | null>(null);
  const can = useCan();

  const categories = useCategories();
  const items = useItems();
  const groups = useGroups();
  const combos = useCombos();

  const dishCount = items.data?.length ?? 0;
  const soldOut = items.data?.filter((i) => !i.isAvailable).length ?? 0;
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'dishes', label: tr('Dishes'), count: dishCount },
    { id: 'addons', label: tr('Add-ons'), count: groups.data?.length ?? 0 },
    { id: 'combos', label: tr('Combos'), count: combos.data?.length ?? 0 },
  ];
  const addLabel = { dishes: 'Add dish', addons: 'Add add-on group', combos: 'Add combo' }[tab];

  function add() {
    if (tab === 'dishes') setEditing({ kind: 'dish', item: null });
    if (tab === 'addons') setEditing({ kind: 'group', group: null });
    if (tab === 'combos') setEditing({ kind: 'combo', combo: null });
  }

  return (
    <div className="mx-auto max-w-[1400px]">
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-600">
          <Icon name="menu" size={24} />
        </span>
        <div>
          <h1 className="text-[28px] leading-tight font-extrabold tracking-tight">{tr('Menu')}</h1>
          <p className="text-sm text-muted">
            {dishCount} {tr('dishes ·')} {categories.data?.length ?? 0} {tr('categories')}
            {soldOut > 0 && (
              <span className="text-red-600">
                {' '}
                · {soldOut} {tr('sold out')}
              </span>
            )}{' '}
            {tr('· synced to every till')}
          </p>
        </div>
        <span className="ms-auto flex flex-wrap gap-2">
          <ReadyPhotos items={items.data ?? []} onError={setError} />
          {tab === 'dishes' && can('menu.edit') && (
            <button onClick={() => setEditing({ kind: 'import' })} className={btn.secondary}>
              <Icon name="upload" size={18} /> {tr('Import from Excel')}
            </button>
          )}
          <button
            onClick={add}
            disabled={tab === 'dishes' && !categories.data?.length}
            className={btn.primary}
          >
            <Icon name="plus" size={18} /> {addLabel}
          </button>
        </span>
      </div>

      <div className="mt-6 inline-flex rounded-full border border-line bg-white p-1 shadow-card">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-2 rounded-full px-5 py-2 text-sm font-semibold transition ${
              tab === t.id ? 'bg-ink text-white' : 'text-muted hover:text-ink'
            }`}
          >
            {tr(t.label)}
            <span
              className={`num rounded-full px-1.5 text-xs ${
                tab === t.id ? 'bg-white/15' : 'bg-sand'
              }`}
            >
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-5 flex animate-rise items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} className="font-semibold">
            {tr('Dismiss')}
          </button>
        </div>
      )}

      <div className="mt-6">
        {tab === 'dishes' && (
          <div className="grid gap-6 lg:grid-cols-[270px_1fr]">
            <div className="space-y-4">
              <CategoryPanel
                categories={categories.data ?? []}
                totalDishes={dishCount}
                selectedId={categoryId}
                onSelect={setCategoryId}
                onError={setError}
              />
              <MenuHealth items={items.data ?? []} />
            </div>
            <DishGrid
              items={(items.data ?? []).filter((i) => !categoryId || i.categoryId === categoryId)}
              loading={items.isLoading}
              hasCategories={Boolean(categories.data?.length)}
              groups={groups.data ?? []}
              onEdit={(item) => setEditing({ kind: 'dish', item })}
              onError={setError}
            />
          </div>
        )}
        {tab === 'addons' && (
          <AddonGrid
            groups={groups.data ?? []}
            onEdit={(group) => setEditing({ kind: 'group', group })}
            onError={setError}
          />
        )}
        {tab === 'combos' && (
          <ComboGrid
            combos={combos.data ?? []}
            items={items.data ?? []}
            onEdit={(combo) => setEditing({ kind: 'combo', combo })}
            onError={setError}
          />
        )}
      </div>

      {editing?.kind === 'import' && (
        <Modal
          title={tr('Import your menu')}
          subtitle={tr('Dishes already on the menu stay as they are.')}
          onClose={() => setEditing(null)}
        >
          <MenuImport onDone={() => setEditing(null)} />
        </Modal>
      )}
      {editing?.kind === 'dish' && (
        <DishForm
          item={editing.item}
          defaultCategoryId={categoryId ?? categories.data?.[0]?.id ?? ''}
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === 'group' && (
        <ModifierGroupForm group={editing.group} onClose={() => setEditing(null)} />
      )}
      {editing?.kind === 'combo' && (
        <ComboForm combo={editing.combo} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

// ───────────────────────── Dishes ─────────────────────────

/** One-tap sold-out switch with an instant (optimistic) flip. */
function useAvailability(onError: (msg: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; isAvailable: boolean }) =>
      patch(`/menu/items/${v.id}/availability`, { isAvailable: v.isAvailable }),
    onMutate: (v) => {
      qc.setQueryData<MenuItem[]>(keys.items, (list) =>
        list?.map((i) => (i.id === v.id ? { ...i, isAvailable: v.isAvailable } : i)),
      );
    },
    onError: (e) => {
      onError(e.message);
      void qc.invalidateQueries({ queryKey: keys.items });
    },
  });
}

function DishGrid(props: {
  items: MenuItem[];
  loading: boolean;
  hasCategories: boolean;
  groups: ModifierGroup[];
  onEdit: (item: MenuItem) => void;
  onError: (msg: string) => void;
}) {
  const q = useSearch((s) => s.q);
  const money = useMoney();
  const availability = useAvailability(props.onError);
  const shown = props.items.filter((i) => matches(q, i.name, i.description));
  const groupName = (id: string) => props.groups.find((g) => g.id === id)?.name;

  if (props.loading) return <SkeletonGrid />;
  if (!props.hasCategories) {
    return (
      <EmptyState
        title={tr('Your menu starts with a category')}
        body="Add one on the left, such as “Karahi”, “BBQ” or “Drinks”, then add dishes to it."
      />
    );
  }
  if (!shown.length) {
    return (
      <EmptyState
        title={q ? tr('Nothing matches “{0}”', [q]) : tr('No dishes here yet')}
        body={q ? 'Try another word.' : 'Use “Add dish” to put the first one on the menu.'}
      />
    );
  }

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
      {shown.map((item) => {
        const extras = [
          item.variants.length ? item.variants.map((v) => v.name).join(' · ') : null,
          ...item.modifierGroupIds.map(groupName),
        ].filter(Boolean);
        return (
          <li
            key={item.id}
            className={`group flex flex-col rounded-3xl border border-line bg-white p-2.5 shadow-card transition hover:-translate-y-0.5 hover:shadow-lift ${
              item.isAvailable ? '' : 'bg-stone-50'
            }`}
          >
            <button onClick={() => props.onEdit(item)} className="text-start">
              <div className="relative">
                <DishArt
                  name={item.name}
                  imageUrl={item.imageUrl}
                  className={`aspect-[16/10] rounded-2xl transition ${
                    item.isAvailable ? '' : 'opacity-50 grayscale'
                  }`}
                  plate="h-[64%] w-auto"
                />
                <div className="absolute top-2.5 start-2.5 flex flex-wrap gap-1">
                  {item.tags.map((t) => (
                    <TagPill key={t} tag={t} className="shadow-sm" />
                  ))}
                </div>
                <span className="absolute top-2.5 end-2.5 rounded-full bg-white/90 p-1.5 text-muted opacity-0 shadow-sm transition group-hover:opacity-100">
                  <Icon name="pencil" size={14} />
                </span>
              </div>
              <div className="px-1.5 pt-3">
                <p className="truncate text-[15px] font-bold">{item.name}</p>
                <p className="mt-0.5 truncate text-xs text-muted">
                  {extras.length ? extras.join(' · ') : tr('Tap to edit')}
                </p>
                <p className="num mt-2 text-[17px] font-extrabold text-brand-600">
                  {item.variants.length > 1 && (
                    <span className="me-1 text-xs font-semibold text-muted">{tr('from')}</span>
                  )}
                  {money(item.pricePaisa)}
                </p>
              </div>
            </button>
            <div className="mx-1.5 mt-3 flex items-center justify-between border-t border-line pt-2.5 pb-0.5">
              <span
                className={`text-xs font-bold ${item.isAvailable ? 'text-emerald-600' : 'text-red-600'}`}
              >
                {item.isAvailable ? tr('Available') : tr('Sold out')}
              </span>
              <Toggle
                checked={item.isAvailable}
                label={tr('{0} available', [item.name])}
                onChange={(isAvailable) => availability.mutate({ id: item.id, isAvailable })}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** One tap gives dishes without a photo the one from the app's library that fits their name. */
function ReadyPhotos(props: { items: MenuItem[]; onError: (msg: string) => void }) {
  const qc = useQueryClient();
  const ready = props.items.filter((i) => !i.imageUrl && suggestDishPhoto(i.name)).length;
  const fill = useMutation({
    mutationFn: () => post('/menu/images/library', {}),
    onSuccess: () =>
      Promise.all([keys.items, keys.combos].map((queryKey) => qc.invalidateQueries({ queryKey }))),
    onError: (e) => props.onError(e.message),
  });
  if (!ready) return null;
  return (
    <button onClick={() => fill.mutate()} disabled={fill.isPending} className={btn.secondary}>
      <Icon name="image" size={18} />
      {fill.isPending
        ? tr('Adding photos…')
        : tr('Add photos to {0} {1}', [ready, ready === 1 ? 'dish' : 'dishes'])}
    </button>
  );
}

function MenuHealth({ items }: { items: MenuItem[] }) {
  const soldOut = items.filter((i) => !i.isAvailable);
  const withPhoto = items.filter((i) => i.imageUrl).length;
  const tagged = items.filter((i) => i.tags.length).length;
  return (
    <div className="rounded-3xl bg-gradient-to-br from-espresso to-espresso-700 p-5 text-stone-300 shadow-card">
      <p className="text-[10px] font-semibold tracking-[0.22em] text-brand-400">
        {tr('TODAY ON THE TILL')}
      </p>
      <p className="mt-1.5 text-lg font-bold text-white">
        {items.length - soldOut.length} {tr('of')} {items.length} {tr('dishes on sale')}
      </p>
      <dl className="mt-4 space-y-2 text-sm">
        <div className="flex justify-between">
          <dt>{tr('Sold out')}</dt>
          <dd className={`num font-semibold ${soldOut.length ? 'text-brand-400' : 'text-white'}`}>
            {soldOut.length}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt>{tr('With a photo')}</dt>
          <dd className="num font-semibold text-white">{withPhoto}</dd>
        </div>
        <div className="flex justify-between">
          <dt>{tr('Tagged')}</dt>
          <dd className="num font-semibold text-white">{tagged}</dd>
        </div>
      </dl>
      {soldOut.length > 0 && (
        <p className="mt-4 border-t border-white/10 pt-3 text-xs leading-relaxed">
          {tr('Off today:')} {soldOut.map((i) => i.name).join(', ')}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Add-ons ─────────────────────────

function AddonGrid(props: {
  groups: ModifierGroup[];
  onEdit: (g: ModifierGroup) => void;
  onError: (msg: string) => void;
}) {
  const q = useSearch((s) => s.q);
  const money = useMoney();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (v: { id: string; isAvailable: boolean }) =>
      patch(`/menu/modifier-groups/modifiers/${v.id}/availability`, {
        isAvailable: v.isAvailable,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.groups }),
    onError: (e) => props.onError(e.message),
  });
  const shown = props.groups.filter((g) => matches(q, g.name, ...g.modifiers.map((m) => m.name)));

  if (!shown.length) {
    return (
      <EmptyState
        title={q ? tr('Nothing matches “{0}”', [q]) : tr('No add-on groups yet')}
        body="Groups like “Spice level (pick 1)” or “Extras (up to 3)” pop up on the till when a dish is tapped."
      />
    );
  }
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
      {shown.map((g) => (
        <li key={g.id} className="rounded-3xl border border-line bg-white p-5 shadow-card">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[17px] font-bold">{g.name}</p>
              <p className="mt-1 flex flex-wrap gap-1.5 text-xs">
                <span
                  className={`rounded-full px-2.5 py-0.5 font-semibold ${
                    g.minSelect > 0 ? 'bg-brand-100 text-brand-700' : 'bg-sand text-muted'
                  }`}
                >
                  {g.minSelect > 0 ? tr('Required') : tr('Optional')}
                </span>
                <span className="rounded-full bg-sand px-2.5 py-0.5 font-semibold text-muted">
                  {ruleText(g)}
                </span>
                <span className="rounded-full bg-sand px-2.5 py-0.5 font-semibold text-muted">
                  {g.dishCount} {g.dishCount === 1 ? tr('dish') : tr('dishes')}
                </span>
              </p>
            </div>
            <button
              onClick={() => props.onEdit(g)}
              className={btn.ghost}
              aria-label={tr('Edit {0}', [g.name])}
            >
              <Icon name="pencil" size={16} />
            </button>
          </div>
          <ul className="mt-4 divide-y divide-line">
            {g.modifiers.map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-2">
                <span
                  className={`flex-1 text-sm ${m.isAvailable ? '' : 'text-muted line-through'}`}
                >
                  {m.name}
                </span>
                <span className="num text-sm font-semibold text-brand-600">
                  {m.pricePaisa ? `+${money(m.pricePaisa)}` : tr('Free')}
                </span>
                <Toggle
                  checked={m.isAvailable}
                  label={tr('{0} available', [m.name])}
                  onChange={(isAvailable) => toggle.mutate({ id: m.id, isAvailable })}
                />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

export const ruleText = (g: { minSelect: number; maxSelect: number }) =>
  g.minSelect === g.maxSelect
    ? `Pick ${g.maxSelect}`
    : g.minSelect === 0
      ? `Up to ${g.maxSelect}`
      : `Pick ${g.minSelect}–${g.maxSelect}`;

// ───────────────────────── Combos ─────────────────────────

function ComboGrid(props: {
  combos: Combo[];
  items: MenuItem[];
  onEdit: (c: Combo) => void;
  onError: (msg: string) => void;
}) {
  const q = useSearch((s) => s.q);
  const money = useMoney();
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (v: { id: string; isAvailable: boolean }) =>
      patch(`/menu/combos/${v.id}/availability`, { isAvailable: v.isAvailable }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.combos }),
    onError: (e) => props.onError(e.message),
  });

  /** What the dishes would cost one by one, to show the saving. */
  const partsPrice = (c: Combo) =>
    c.items.reduce((sum, ci) => {
      const dish = props.items.find((i) => i.id === ci.menuItemId);
      const unit =
        dish?.variants.find((v) => v.id === ci.variantId)?.pricePaisa ?? dish?.pricePaisa ?? 0;
      return sum + unit * ci.quantity;
    }, 0);

  const shown = props.combos.filter((c) => matches(q, c.name, ...c.items.map((i) => i.name)));
  if (!shown.length) {
    return (
      <EmptyState
        title={q ? tr('Nothing matches “{0}”', [q]) : tr('No combos yet')}
        body="Bundle dishes at one price, like “Zinger Meal: burger + drink”."
      />
    );
  }
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
      {shown.map((c) => {
        const parts = partsPrice(c);
        const blocked = c.items.filter((i) => !i.ready);
        return (
          <li
            key={c.id}
            className="flex flex-col rounded-3xl border border-line bg-white p-2.5 shadow-card"
          >
            <button onClick={() => props.onEdit(c)} className="text-start">
              <div className="relative">
                <ComboArt
                  names={c.items.map((i) => i.name)}
                  photos={c.items.map((i) => i.imageUrl)}
                  imageUrl={c.imageUrl}
                  className="aspect-[16/9] rounded-2xl"
                />
                <span className="absolute top-2.5 start-2.5 rounded-full bg-ink px-2.5 py-0.5 text-[11px] font-semibold text-white">
                  {tr('Combo')}
                </span>
                {parts > c.pricePaisa && (
                  <span className="absolute top-2.5 end-2.5 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                    {tr('Save')} {money(parts - c.pricePaisa)}
                  </span>
                )}
              </div>
              <div className="px-1.5 pt-3">
                <p className="text-[15px] font-bold">{c.name}</p>
                <p className="mt-0.5 text-xs text-muted">
                  {c.items
                    .map(
                      (i) =>
                        `${i.quantity}× ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`,
                    )
                    .join(' + ')}
                </p>
                <p className="num mt-2 text-[17px] font-extrabold text-brand-600">
                  {money(c.pricePaisa)}
                </p>
              </div>
            </button>
            <div className="mx-1.5 mt-3 flex items-center justify-between border-t border-line pt-2.5 pb-0.5">
              <span
                className={`text-xs font-bold ${
                  c.isAvailable && !blocked.length ? 'text-emerald-600' : 'text-red-600'
                }`}
              >
                {!c.isAvailable
                  ? tr('Off')
                  : blocked.length
                    ? tr('{0} sold out', [blocked[0].name])
                    : tr('On sale')}
              </span>
              <Toggle
                checked={c.isAvailable}
                label={tr('{0} on sale', [c.name])}
                onChange={(isAvailable) => toggle.mutate({ id: c.id, isAvailable })}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// ───────────────────────── Bits ─────────────────────────

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col items-center rounded-3xl border border-dashed border-brand-200 bg-white/60 px-6 py-16 text-center">
      <DishArt name={title} className="size-24 rounded-full" plate="size-16" />
      <p className="mt-5 text-lg font-bold">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-muted">{body}</p>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="h-64 animate-pulse rounded-3xl bg-white/70" />
      ))}
    </ul>
  );
}
