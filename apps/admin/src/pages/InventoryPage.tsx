import {
  UNITS,
  UNIT_INFO,
  marginBp,
  recipeCost,
  rupeesToPaisa,
  toBase,
  unitsFor,
  type Unit,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Icon } from '../components/icons';
import { Purchases, type Dialog } from '../components/inventory/Purchases';
import { Stock } from '../components/inventory/Stock';
import { StockReport } from '../components/inventory/StockReport';
import { Modal, btn, inputBase, inputCls } from '../components/ui';
import { api, del, patch, post } from '../lib/api';
import { matches, toRupeesText, useMoney } from '../lib/menuData';
import { tr } from '../lib/i18n';

interface Ingredient {
  id: string;
  name: string;
  unit: Unit;
  costPaisa: number;
  usedIn: number;
}
interface Cost {
  pricePaisa: number;
  netPaisa: number;
  costPaisa: number | null;
  marginBp: number | null;
}
interface CostSheet {
  dishes: {
    id: string;
    name: string;
    category: string;
    sizes: (Cost & { variantId: string | null; name: string | null })[];
  }[];
  combos: (Cost & { id: string; name: string })[];
}
interface Recipe {
  id: string;
  name: string;
  sizes: {
    variantId: string | null;
    name: string | null;
    lines: { ingredientId: string; quantity: number; unit: Unit }[];
  }[];
}

const useIngredients = () =>
  useQuery({
    queryKey: ['inventory', 'ingredients'],
    queryFn: () => api<Ingredient[]>('/inventory/ingredients'),
  });
const useCosts = () =>
  useQuery({ queryKey: ['inventory', 'costs'], queryFn: () => api<CostSheet>('/inventory/costs') });

const percent = (bp: number) => `${(bp / 100).toFixed(1)}%`;
/** Food usually takes about a third of the price; under half left over needs a look. */
const tone = (bp: number) =>
  bp >= 6500
    ? { text: 'text-emerald-700', bar: 'bg-emerald-500' }
    : bp >= 5000
      ? { text: 'text-amber-700', bar: 'bg-amber-500' }
      : { text: 'text-red-600', bar: 'bg-red-500' };

const TABS = [
  ['stock', 'Stock', 'Stock'],
  ['purchases', 'Purchases', 'Suppliers and purchases'],
  ['report', 'Report', 'Stock report'],
  ['cost', 'Food cost', 'Food cost'],
  ['ingredients', 'Ingredients', 'Ingredients'],
] as const;

/** Stock and purchasing (Days 24-25), and ingredients, recipes and food cost (Day 23). */
export function InventoryPage() {
  // The tab is in the address, so the dashboard can link to one and Back works.
  const [params, setParams] = useSearchParams();
  const [tab, , title] = TABS.find(([id]) => id === params.get('tab')) ?? TABS[0];
  const [dialog, setDialog] = useState<Dialog>(
    params.get('new') === 'order' ? { kind: 'order' } : null,
  );
  const setTab = (id: string) => {
    setDialog(null);
    setParams({ tab: id });
  };
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-brand-600">{tr('Inventory')}</p>
          <h1 className="text-3xl font-extrabold tracking-tight">{title}</h1>
        </div>
        <div role="tablist" className="flex max-w-full overflow-x-auto rounded-full bg-sand p-1">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`rounded-full px-4 py-2 text-sm font-bold whitespace-nowrap ${tab === id ? 'bg-ink text-white' : 'text-muted'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <section className="mt-6 rounded-[28px] border border-line bg-white p-6 shadow-card">
        {tab === 'stock' && (
          <Stock
            onReceive={() => {
              setTab('purchases');
              setDialog({ kind: 'receive' });
            }}
          />
        )}
        {tab === 'purchases' && <Purchases dialog={dialog} setDialog={setDialog} />}
        {tab === 'report' && <StockReport />}
        {tab === 'cost' && <FoodCost />}
        {tab === 'ingredients' && <Ingredients />}
      </section>
    </div>
  );
}

// ───────────────────────── Food cost and margin ─────────────────────────

function FoodCost() {
  const money = useMoney();
  const costs = useCosts();
  const [q, setQ] = useState('');
  const [worst, setWorst] = useState(false);
  const [editing, setEditing] = useState<{ id: string; variantId: string | null } | null>(null);

  if (costs.error) return <p className="text-red-600">{(costs.error as Error).message}</p>;
  if (!costs.data) return <div className="h-64 animate-pulse rounded-2xl bg-sand" />;
  const all = costs.data.dishes.flatMap((d) =>
    d.sizes.map((s) => ({
      ...s,
      key: `${d.id}|${s.variantId ?? ''}`,
      dishId: d.id,
      dish: d.name,
      size: s.name,
      category: d.category,
    })),
  );
  const missing = all.filter((r) => r.costPaisa === null).length;
  const known = all.flatMap((r) => (r.marginBp === null ? [] : [r.marginBp]));
  const rows = all.filter((r) => matches(q, r.dish, r.category));
  // Lowest margin first; dishes without a recipe at the end.
  if (worst) rows.sort((a, b) => (a.marginBp ?? Infinity) - (b.marginBp ?? Infinity));

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr('Search dishes')}
          aria-label={tr('Search dishes')}
          className="min-w-[220px] flex-1 rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
        />
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={worst}
            onChange={(e) => setWorst(e.target.checked)}
            className="size-4 accent-brand-600"
          />
          {tr('Lowest margin first')}
        </label>
      </div>
      <p className="num mt-3 text-sm text-muted">
        {known.length > 0 &&
          tr('Average margin {0} · ', [percent(known.reduce((a, b) => a + b, 0) / known.length)])}
        {missing
          ? tr('{0} without a recipe yet: click one to add it', [missing])
          : tr('every dish has a recipe')}
        {tr('. Margins are worked out on the price without tax.')}
      </p>

      <div className="mt-4 overflow-x-auto">
        <table className="num w-full min-w-[760px] text-sm">
          <thead className="text-start text-xs text-muted">
            <tr>
              <th className="pb-2 font-semibold">{tr('Dish')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Price without tax')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Food cost')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Left over')}</th>
              <th className="w-56 pb-2 ps-6 font-semibold">{tr('Margin')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <Fragment key={r.key}>
                {!worst && r.category !== rows[i - 1]?.category && (
                  <tr>
                    <td
                      colSpan={5}
                      className="pt-5 pb-1 text-xs font-bold tracking-wider text-muted uppercase"
                    >
                      {r.category}
                    </td>
                  </tr>
                )}
                <tr
                  onClick={() => setEditing({ id: r.dishId, variantId: r.variantId })}
                  className="cursor-pointer border-t border-line hover:bg-cream"
                >
                  <td className="py-2.5">
                    <button className="text-start font-semibold">
                      {r.dish}
                      {r.size && <span className="text-muted"> · {r.size}</span>}
                    </button>
                  </td>
                  <CostCells row={r} money={money} />
                </tr>
              </Fragment>
            ))}
            {!worst && costs.data.combos.filter((c) => matches(q, c.name)).length > 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="pt-5 pb-1 text-xs font-bold tracking-wider text-muted uppercase"
                >
                  {tr('Deals, from the dishes in them')}
                </td>
              </tr>
            )}
            {!worst &&
              costs.data.combos
                .filter((c) => matches(q, c.name))
                .map((c) => (
                  <tr key={c.id} className="border-t border-line">
                    <td className="py-2.5 font-semibold">{c.name}</td>
                    <CostCells row={c} money={money} />
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {editing && <RecipeEditor {...editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CostCells({ row: r, money }: { row: Cost; money: (p: number) => string }) {
  if (r.costPaisa === null || r.marginBp === null)
    return (
      <>
        <td className="py-2.5 text-end">{money(r.netPaisa)}</td>
        <td colSpan={3} className="py-2.5 ps-6 text-end font-semibold text-brand-600">
          {tr('No recipe yet')}
        </td>
      </>
    );
  const t = tone(r.marginBp);
  return (
    <>
      <td className="py-2.5 text-end">{money(r.netPaisa)}</td>
      <td className="py-2.5 text-end font-semibold">{money(r.costPaisa)}</td>
      <td className="py-2.5 text-end">{money(r.netPaisa - r.costPaisa)}</td>
      <td className="py-2.5 ps-6">
        <span className="flex items-center gap-3">
          <span className={`w-14 font-extrabold ${t.text}`}>{percent(r.marginBp)}</span>
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-sand">
            <span
              className={`block h-full rounded-full ${t.bar}`}
              style={{ width: `${Math.max(0, Math.min(100, r.marginBp / 100))}%` }}
            />
          </span>
        </span>
      </td>
    </>
  );
}

// ───────────────────────── Recipe ─────────────────────────

interface DraftLine {
  ingredientId: string;
  quantity: string;
  unit: Unit;
}

function RecipeEditor(props: { id: string; variantId: string | null; onClose: () => void }) {
  const recipe = useQuery({
    queryKey: ['inventory', 'recipe', props.id],
    queryFn: () => api<Recipe>(`/inventory/recipes/${props.id}`),
    // Always what is saved now, not a copy from an earlier visit.
    staleTime: 0,
    gcTime: 0,
  });
  const ingredients = useIngredients();
  const costs = useCosts();
  const [variantId, setVariantId] = useState(props.variantId);
  const r = recipe.data;
  return (
    <Modal
      title={r ? tr('Recipe: {0}', [r.name]) : tr('Recipe')}
      subtitle={tr('What goes into one portion.')}
      onClose={props.onClose}
      width="max-w-2xl"
    >
      {r && r.sizes.length > 1 && (
        <div role="tablist" className="mb-4 flex w-fit rounded-full bg-sand p-1">
          {r.sizes.map((s) => (
            <button
              key={s.variantId}
              role="tab"
              aria-selected={variantId === s.variantId}
              onClick={() => setVariantId(s.variantId)}
              className={`rounded-full px-4 py-1.5 text-sm font-bold ${variantId === s.variantId ? 'bg-ink text-white' : 'text-muted'}`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      {!r || !ingredients.data || !costs.data ? (
        <div className="h-48 animate-pulse rounded-2xl bg-sand" />
      ) : (
        <SizeRecipe
          key={variantId}
          recipe={r}
          variantId={variantId}
          ingredients={ingredients.data}
          netPaisa={
            costs.data.dishes
              .find((d) => d.id === r.id)
              ?.sizes.find((s) => s.variantId === variantId)?.netPaisa ?? 0
          }
          onClose={props.onClose}
        />
      )}
    </Modal>
  );
}

function SizeRecipe(props: {
  recipe: Recipe;
  variantId: string | null;
  ingredients: Ingredient[];
  netPaisa: number;
  onClose: () => void;
}) {
  const { recipe, variantId, ingredients, netPaisa } = props;
  const money = useMoney();
  const qc = useQueryClient();
  const mine = recipe.sizes.find((s) => s.variantId === variantId);
  const draft = (ls: Recipe['sizes'][number]['lines'], times = 1): DraftLine[] =>
    ls.map((l) => ({
      ingredientId: l.ingredientId,
      quantity: String(Math.round(l.quantity * times * 1000) / 1000),
      unit: l.unit,
    }));
  const [lines, setLines] = useState<DraftLine[]>(() => draft(mine?.lines ?? []));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const change = (next: DraftLine[]) => {
    setSaved(false);
    setLines(next);
  };
  const edit = (i: number, part: Partial<DraftLine>) =>
    change(lines.map((l, j) => (j === i ? { ...l, ...part } : l)));

  const of = (l: DraftLine) => ingredients.find((i) => i.id === l.ingredientId);
  const costOf = (ls: DraftLine[]) =>
    recipeCost(
      ls.flatMap((l) => {
        const ing = of(l);
        const n = Number(l.quantity);
        return ing && n > 0
          ? [{ baseQuantity: toBase(n, l.unit), unit: ing.unit, costPaisa: ing.costPaisa }]
          : [];
      }),
    );
  const cost = costOf(lines);
  const margin = lines.length ? marginBp(netPaisa, cost) : null;
  const unused = ingredients.filter((i) => !lines.some((l) => l.ingredientId === i.id));
  const others = recipe.sizes.filter((s) => s.variantId !== variantId && s.lines.length > 0);
  const valid = lines.every((l) => l.ingredientId && Number(l.quantity) > 0);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/inventory/recipes/${recipe.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          variantId,
          lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity) })),
        }),
      });
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ['inventory'] });
      // Dishes with sizes stay open for the next size.
      if (recipe.sizes.length === 1) props.onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!ingredients.length)
    return <p className="py-8 text-center text-muted">{tr('Add your ingredients first.')}</p>;
  return (
    <>
      <div className="num mb-4 grid grid-cols-3 gap-3 rounded-2xl bg-cream p-4 text-sm">
        <p>
          <span className="block text-xs text-muted">{tr('Price without tax')}</span>
          <b className="text-lg">{money(netPaisa)}</b>
        </p>
        <p>
          <span className="block text-xs text-muted">{tr('Food cost')}</span>
          <b className="text-lg" data-testid="recipe-cost">
            {money(cost)}
          </b>
        </p>
        <p>
          <span className="block text-xs text-muted">{tr('Margin')}</span>
          <b className={`text-lg ${margin === null ? '' : tone(margin).text}`}>
            {margin === null ? '—' : percent(margin)}
          </b>
        </p>
      </div>

      {lines.length === 0 && others.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          {tr('Start from')}
          {others.flatMap((s) =>
            [1, 2].map((times) => (
              <button
                key={`${s.variantId}${times}`}
                onClick={() => change(draft(s.lines, times))}
                className="rounded-full border border-line px-3 py-1.5 font-semibold hover:bg-sand"
              >
                {s.name}
                {times === 2 ? ' × 2' : ''}
              </button>
            )),
          )}
        </div>
      )}

      <ul className="space-y-2">
        {lines.map((l, i) => {
          const ing = of(l);
          return (
            <li key={i} className="flex items-center gap-2">
              <select
                value={l.ingredientId}
                aria-label={tr('Ingredient {0}', [i + 1])}
                onChange={(e) => {
                  const next = ingredients.find((x) => x.id === e.target.value)!;
                  // Small units suit a recipe: 30 g, not 0.03 kg.
                  const unit = unitsFor(next.unit).at(-1)!;
                  edit(i, {
                    ingredientId: next.id,
                    ...(!unitsFor(next.unit).includes(l.unit) && { unit }),
                  });
                }}
                className={`${inputBase} min-w-0 flex-1 px-3 py-2`}
              >
                {ing && <option value={ing.id}>{ing.name}</option>}
                {unused.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <input
                value={l.quantity}
                onChange={(e) => edit(i, { quantity: e.target.value })}
                inputMode="decimal"
                aria-label={tr('Amount of {0}', [ing?.name ?? 'ingredient'])}
                className={`${inputBase} num w-24 px-3 py-2 text-end`}
              />
              <select
                value={l.unit}
                aria-label={tr('Unit of {0}', [ing?.name ?? 'ingredient'])}
                onChange={(e) => edit(i, { unit: e.target.value as Unit })}
                className={`${inputBase} w-20 px-2 py-2`}
              >
                {(ing ? unitsFor(ing.unit) : UNITS).map((u) => (
                  <option key={u} value={u}>
                    {tr(UNIT_INFO[u].label)}
                  </option>
                ))}
              </select>
              <span className="num w-24 text-end text-sm font-semibold">{money(costOf([l]))}</span>
              <button
                aria-label={tr('Remove {0}', [ing?.name ?? 'ingredient'])}
                onClick={() => change(lines.filter((_, j) => j !== i))}
                className="rounded-full p-2 text-muted hover:text-red-600"
              >
                <Icon name="x" size={15} />
              </button>
            </li>
          );
        })}
      </ul>
      <button
        disabled={!unused.length}
        onClick={() =>
          change([
            ...lines,
            { ingredientId: unused[0]!.id, quantity: '', unit: unitsFor(unused[0]!.unit).at(-1)! },
          ])
        }
        className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-600 disabled:opacity-40"
      >
        <Icon name="plus" size={16} /> {tr('Add ingredient')}
      </button>

      <div className="mt-6 flex items-center justify-end gap-3 border-t border-line pt-4">
        {error && (
          <p role="alert" className="me-auto text-sm text-red-600">
            {error}
          </p>
        )}
        {saved && (
          <p role="status" className="me-auto text-sm text-emerald-700">
            {tr('Saved')}
          </p>
        )}
        <button onClick={props.onClose} className={btn.ghost}>
          {tr('Close')}
        </button>
        <button onClick={save} disabled={busy || !valid || saved} className={btn.primary}>
          {tr('Save recipe')}
        </button>
      </div>
    </>
  );
}

// ───────────────────────── Ingredients ─────────────────────────

function Ingredients() {
  const qc = useQueryClient();
  const list = useIngredients();
  const [q, setQ] = useState('');
  const [f, setF] = useState({ name: '', unit: 'KG' as Unit, cost: '' });
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    }
  }
  const price = (text: string) => {
    try {
      return rupeesToPaisa(text);
    } catch {
      throw new Error('Enter a price, like 800 or 62.50');
    }
  };
  const rows = (list.data ?? []).filter((i) => matches(q, i.name));

  return (
    <>
      <form
        className="flex flex-wrap items-end gap-3 rounded-2xl bg-cream p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() =>
            Promise.resolve().then(() =>
              post('/inventory/ingredients', {
                name: f.name,
                unit: f.unit,
                costPaisa: price(f.cost),
              }),
            ),
          ).then((ok) => ok && setF({ ...f, name: '', cost: '' }));
        }}
      >
        <label className="min-w-48 flex-1 text-sm font-semibold">
          {tr('New ingredient')}
          <input
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder={tr('Mayo')}
            className={`${inputCls} mt-1`}
          />
        </label>
        <label className="text-sm font-semibold">
          {tr('Bought by the')}
          <select
            value={f.unit}
            onChange={(e) => setF({ ...f, unit: e.target.value as Unit })}
            className={`${inputCls} mt-1`}
          >
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {tr(UNIT_INFO[u].label)}
              </option>
            ))}
          </select>
        </label>
        <label className="w-36 text-sm font-semibold">
          {tr('Price for 1')} {tr(UNIT_INFO[f.unit].label)}
          <input
            value={f.cost}
            onChange={(e) => setF({ ...f, cost: e.target.value })}
            inputMode="decimal"
            placeholder="800"
            className={`${inputCls} num mt-1`}
          />
        </label>
        <button disabled={!f.name.trim() || !f.cost.trim()} className={btn.primary}>
          <Icon name="plus" size={16} /> {tr('Add')}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={tr('Search ingredients')}
        aria-label={tr('Search ingredients')}
        className="mt-4 w-full rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
      />
      <p className="mt-2 text-sm text-muted">
        {tr(
          'Change a price here and the food cost of every dish that uses it follows. Receiving goods moves the price by itself, to the average of what is in the house.',
        )}
      </p>
      {list.isLoading && <div className="mt-4 h-40 animate-pulse rounded-2xl bg-sand" />}
      {list.data && rows.length === 0 && (
        <p className="py-10 text-center text-muted">
          {q ? tr('Nothing matches.') : tr('No ingredients yet.')}
        </p>
      )}
      <ul className="mt-2 divide-y divide-line">
        {rows.map((i) => (
          <li
            // A new price from elsewhere refills the boxes.
            key={`${i.id}${i.costPaisa}${i.unit}${i.name}`}
            className="flex flex-wrap items-center gap-3 py-2 text-sm"
          >
            <input
              defaultValue={i.name}
              aria-label={tr('Name of {0}', [i.name])}
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (name && name !== i.name)
                  void run(() => patch(`/inventory/ingredients/${i.id}`, { name }));
              }}
              className="min-w-40 flex-1 rounded-lg border border-transparent px-2 py-1.5 font-semibold hover:border-line focus:border-brand-400 focus:outline-none"
            />
            <span className="num flex items-center gap-2">
              <input
                defaultValue={toRupeesText(i.costPaisa)}
                aria-label={tr('Price of {0}', [i.name])}
                inputMode="decimal"
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                onBlur={(e) => {
                  const text = e.target.value;
                  if (text.trim() !== toRupeesText(i.costPaisa))
                    void run(() =>
                      Promise.resolve().then(() =>
                        patch(`/inventory/ingredients/${i.id}`, { costPaisa: price(text) }),
                      ),
                    );
                }}
                className="w-28 rounded-lg border border-line px-2 py-1.5 text-end"
              />
              {tr('per')}
              <select
                value={i.unit}
                aria-label={tr('Unit of {0}', [i.name])}
                onChange={(e) =>
                  run(() =>
                    patch(`/inventory/ingredients/${i.id}`, {
                      unit: e.target.value,
                      // The same price, said per other unit: £8 a kg is £0.008 a g.
                      ...(unitsFor(i.unit).includes(e.target.value as Unit) && {
                        costPaisa: Math.round(
                          (i.costPaisa * UNIT_INFO[e.target.value as Unit].factor) /
                            UNIT_INFO[i.unit].factor,
                        ),
                      }),
                    }),
                  )
                }
                className="rounded-lg border border-line bg-white px-1.5 py-1.5"
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>
                    {tr(UNIT_INFO[u].label)}
                  </option>
                ))}
              </select>
            </span>
            <span className="num w-28 text-end text-muted">
              {i.usedIn
                ? tr('in {0} recipe{1}', [i.usedIn, i.usedIn === 1 ? '' : 's'])
                : tr('not used yet')}
            </span>
            <button
              aria-label={tr('Delete {0}', [i.name])}
              onClick={() =>
                confirm(tr('Delete {0}?', [i.name])) &&
                void run(() => del(`/inventory/ingredients/${i.id}`))
              }
              className="rounded-full p-2 text-muted hover:text-red-600"
            >
              <Icon name="trash" size={15} />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
