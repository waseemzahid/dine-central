import { useState } from 'react';
import type { CartLine, CartModifier } from '../../lib/cart';
import { useMoney, type PosItem, type PosModifierGroup } from '../../lib/menu';
import { Icon } from '../icons';
import { DishArt, Modal, TagPill } from '../ui';
import { local, tr } from '../../lib/i18n';

/** Fewest picks a group can actually ask for, if some of its choices are sold out today. */
const neededIn = (g: PosModifierGroup) => Math.min(g.minSelect, g.modifiers.length);

export function ruleLabel(g: PosModifierGroup) {
  const need = neededIn(g);
  if (need && need === g.maxSelect) return `Pick ${need}`;
  if (need) return `Pick ${need}–${g.maxSelect}`;
  return g.maxSelect === 1 ? 'Optional' : `Optional · up to ${g.maxSelect}`;
}

/**
 * Size and add-on picker (Day 7). Opens when a dish has sizes or add-ons, and when a cart
 * line is tapped to change it. Enforces each group's min / max picks.
 */
export function ItemSheet(props: {
  item: PosItem;
  groups: PosModifierGroup[];
  /** Present when changing a line already in the cart. */
  line?: CartLine;
  onSave: (line: Omit<CartLine, 'key'>) => void;
  onClose: () => void;
}) {
  const { item, groups, line } = props;
  const money = useMoney();
  const defaultVariant = item.variants.find((v) => v.isDefault) ?? item.variants[0];
  const [variantId, setVariantId] = useState<string | null>(
    line?.variantId ?? defaultVariant?.id ?? null,
  );
  const [picked, setPicked] = useState<Record<string, string[]>>(() => {
    const start: Record<string, string[]> = {};
    for (const g of groups) start[g.id] = [];
    for (const m of line?.modifiers ?? []) start[m.groupId]?.push(m.id);
    return start;
  });
  const [quantity, setQuantity] = useState(line?.quantity ?? 1);
  const [note, setNote] = useState(line?.note ?? '');

  const variant = item.variants.find((v) => v.id === variantId) ?? null;
  const chosen: CartModifier[] = groups.flatMap((g) =>
    g.modifiers
      .filter((m) => picked[g.id]?.includes(m.id))
      .map((m) => ({ id: m.id, groupId: g.id, name: m.name, pricePaisa: m.pricePaisa })),
  );
  const unitPaisa =
    (variant?.pricePaisa ?? item.pricePaisa) + chosen.reduce((a, m) => a + m.pricePaisa, 0);
  const missing = groups.find((g) => (picked[g.id]?.length ?? 0) < neededIn(g));

  function tap(g: PosModifierGroup, id: string) {
    setPicked((p) => {
      const now = p[g.id] ?? [];
      if (now.includes(id)) return { ...p, [g.id]: now.filter((x) => x !== id) };
      if (g.maxSelect === 1) return { ...p, [g.id]: [id] }; // radio: swap
      if (now.length >= g.maxSelect) return p; // full
      return { ...p, [g.id]: [...now, id] };
    });
  }

  function save() {
    if (missing) return;
    props.onSave({
      kind: 'item',
      refId: item.id,
      name: item.name,
      variantId: variant?.id ?? null,
      variantName: variant?.name ?? null,
      modifiers: chosen,
      unitPaisa,
      quantity,
      note: note.trim(),
      taxInclusive: item.taxInclusive,
    });
  }

  const choice = (on: boolean, disabled = false) =>
    `flex min-h-14 items-center gap-3 rounded-2xl border-2 px-4 py-3 text-start transition active:scale-[.98] ${
      on
        ? 'border-brand-600 bg-brand-50'
        : disabled
          ? 'border-line opacity-40'
          : 'border-line bg-white hover:border-brand-200'
    }`;

  return (
    <Modal
      title={local(item)}
      subtitle={item.description ?? undefined}
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <div className="flex items-center gap-4">
          <div className="flex items-center rounded-full bg-white p-1 shadow-card ring-1 ring-line">
            <button
              type="button"
              aria-label={tr('One less')}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              className="flex size-11 items-center justify-center rounded-full text-ink hover:bg-sand active:scale-95"
            >
              <Icon name="minus" />
            </button>
            <span className="num w-10 text-center text-lg font-bold" aria-label={tr('Quantity')}>
              {quantity}
            </span>
            <button
              type="button"
              aria-label={tr('One more')}
              onClick={() => setQuantity((q) => Math.min(99, q + 1))}
              className="flex size-11 items-center justify-center rounded-full text-ink hover:bg-sand active:scale-95"
            >
              <Icon name="plus" />
            </button>
          </div>
          <button
            type="button"
            onClick={save}
            disabled={Boolean(missing)}
            className="flex min-h-14 flex-1 items-center justify-between rounded-2xl bg-brand-600 px-6 text-lg font-bold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.99] disabled:bg-stone-300 disabled:shadow-none"
          >
            <span>
              {missing
                ? tr('Choose {0}', [missing.name.toLowerCase()])
                : line
                  ? tr('Update order')
                  : tr('Add to order')}
            </span>
            <span className="num">{money(unitPaisa * quantity)}</span>
          </button>
        </div>
      }
    >
      <div className="flex items-center gap-4">
        <DishArt
          name={local(item)}
          imageUrl={item.imageUrl}
          className="size-20 shrink-0 rounded-2xl"
          plate="size-14"
        />
        <div className="flex flex-wrap gap-1.5">
          {item.tags.map((t) => (
            <TagPill key={t} tag={t} />
          ))}
        </div>
      </div>

      {item.variants.length > 0 && (
        <section className="mt-6">
          <h3 className="flex items-baseline justify-between font-bold">
            {tr('Size')}{' '}
            <span className="text-xs font-semibold text-brand-600">{tr('Pick 1')}</span>
          </h3>
          <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {item.variants.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setVariantId(v.id)}
                className={choice(v.id === variantId)}
              >
                <span className="flex-1 font-semibold">{v.name}</span>
                <span className="num text-sm font-bold text-brand-600">{money(v.pricePaisa)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {groups.map((g) => {
        const now = picked[g.id] ?? [];
        const full = g.maxSelect > 1 && now.length >= g.maxSelect;
        const short = now.length < neededIn(g);
        return (
          <section key={g.id} className="mt-6">
            <h3 className="flex items-baseline justify-between font-bold">
              {g.name}
              <span className={`text-xs font-semibold ${short ? 'text-brand-600' : 'text-muted'}`}>
                {ruleLabel(g)}
                {g.maxSelect > 1 && tr(' · {0} chosen', [now.length])}
              </span>
            </h3>
            <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {g.modifiers.map((m) => {
                const on = now.includes(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!on && full}
                    onClick={() => tap(g, m.id)}
                    className={choice(on, !on && full)}
                  >
                    <span
                      className={`flex size-5 shrink-0 items-center justify-center border-2 ${
                        g.maxSelect === 1 ? 'rounded-full' : 'rounded-md'
                      } ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-stone-300'}`}
                    >
                      {on && <Icon name="check" size={12} strokeWidth={3} />}
                    </span>
                    <span className="flex-1 text-[15px] font-semibold">{m.name}</span>
                    {m.pricePaisa > 0 && (
                      <span className="num text-xs font-bold text-brand-600">
                        +{money(m.pricePaisa)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}

      <section className="mt-6">
        <h3 className="font-bold">{tr('Note for the kitchen')}</h3>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {['Less spicy', 'No onion', 'Extra raita', 'Pack separately'].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setNote((cur) => (cur.includes(n) ? cur : cur ? `${cur}, ${n}` : n))}
              className="rounded-full bg-sand px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-brand-50 hover:text-brand-700"
            >
              {n}
            </button>
          ))}
        </div>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, 140))}
          rows={2}
          placeholder={tr('Anything the chef should know')}
          aria-label={tr('Note for the kitchen')}
          className="mt-2.5 w-full rounded-2xl border border-line px-4 py-3 outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
        />
      </section>
    </Modal>
  );
}
