import { rupeesToPaisa, TAGS, type CreateMenuItemInput, type Tag } from '@dine/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { del, patch, post } from '../../lib/api';
import {
  toRupeesText,
  useCategories,
  useGroups,
  useRefreshMenu,
  useSettings,
} from '../../lib/menuData';
import type { MenuItem } from '../../lib/types';
import { Icon } from '../icons';
import { btn, Field, inputBase, inputCls, Modal, TagPill, Toggle } from '../ui';
import { PhotoPicker } from './PhotoPicker';
import { tr } from '../../lib/i18n';
import { cleanTranslations, TranslationsFields, useLanguagesOn } from './Translations';

type TaxChoice = 'follow' | 'inclusive' | 'exclusive';
interface SizeRow {
  id?: string;
  name: string;
  price: string;
  isDefault: boolean;
}

export function parsePrice(text: string, what: string): number {
  try {
    return rupeesToPaisa(text);
  } catch {
    throw new Error(`Enter a price for ${what}, like 450 or 450.50`);
  }
}

export function DishForm(props: {
  item: MenuItem | null;
  defaultCategoryId: string;
  onClose: () => void;
}) {
  const { item } = props;
  const refresh = useRefreshMenu();
  const categories = useCategories().data ?? [];
  const groups = useGroups().data ?? [];
  const settings = useSettings().data;
  const taxLabel = settings?.taxLabel ?? 'VAT';
  const symbol = settings?.currencySymbol ?? '£';

  const [name, setName] = useState(item?.name ?? '');
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? props.defaultCategoryId);
  const [description, setDescription] = useState(item?.description ?? '');
  const languagesOn = useLanguagesOn();
  const [translations, setTranslations] = useState(item?.translations ?? {});
  const [price, setPrice] = useState(item ? toRupeesText(item.pricePaisa) : '');
  const [tax, setTax] = useState<TaxChoice>(
    item?.taxInclusive == null ? 'follow' : item.taxInclusive ? 'inclusive' : 'exclusive',
  );
  const [imageUrl, setImageUrl] = useState<string | null>(item?.imageUrl ?? null);
  const [isAvailable, setAvailable] = useState(item?.isAvailable ?? true);
  const [tags, setTags] = useState<Tag[]>(item?.tags ?? []);
  const [groupIds, setGroupIds] = useState<string[]>(item?.modifierGroupIds ?? []);
  const [sizes, setSizes] = useState<SizeRow[]>(
    item?.variants.map((v) => ({
      id: v.id,
      name: v.name,
      price: toRupeesText(v.pricePaisa),
      isDefault: v.isDefault,
    })) ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const done = () => {
    void refresh();
    props.onClose();
  };
  const save = useMutation({
    mutationFn: (body: CreateMenuItemInput) =>
      item ? patch(`/menu/items/${item.id}`, body) : post('/menu/items', body),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/menu/items/${item!.id}`),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const variants = sizes.map((s, i) => ({
        ...(s.id ? { id: s.id } : {}),
        name: s.name.trim(),
        pricePaisa: parsePrice(s.price, s.name.trim() || `size ${i + 1}`),
        isDefault: s.isDefault,
      }));
      if (variants.some((v) => !v.name)) throw new Error('Every size needs a name');
      save.mutate({
        categoryId,
        name: name.trim(),
        description: description.trim() || null,
        // With sizes, the server sets the base price to the cheapest size.
        pricePaisa: variants.length
          ? Math.min(...variants.map((v) => v.pricePaisa))
          : parsePrice(price, 'the dish'),
        imageUrl,
        taxInclusive: tax === 'follow' ? null : tax === 'inclusive',
        isAvailable,
        variants,
        tags,
        modifierGroupIds: groupIds,
        ...(languagesOn ? { translations: cleanTranslations(translations) } : {}),
      });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const updateSize = (i: number, change: Partial<SizeRow>) =>
    setSizes((rows) =>
      rows.map((r, j) =>
        j === i ? { ...r, ...change } : change.isDefault ? { ...r, isDefault: false } : r,
      ),
    );
  const flip = <T,>(list: T[], v: T) =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

  return (
    <Modal
      title={item ? tr('Edit {0}', [item.name]) : tr('Add a dish')}
      subtitle={
        item
          ? tr('Changes reach every till straight away.')
          : tr('It shows on the till as soon as you save.')
      }
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <div className="flex items-center gap-2">
          {item && (
            <button
              type="button"
              onClick={() =>
                confirm(tr('Remove “{0}” from the menu?', [item.name])) && remove.mutate()
              }
              className={`${btn.ghost} text-red-600 hover:bg-red-50 hover:text-red-700`}
            >
              <Icon name="trash" size={16} /> {tr('Remove')}
            </button>
          )}
          <button type="button" onClick={props.onClose} className={`${btn.ghost} ms-auto`}>
            {tr('Cancel')}
          </button>
          <button form="dish-form" disabled={save.isPending || busy} className={btn.primary}>
            {save.isPending ? tr('Saving…') : item ? tr('Save changes') : tr('Add dish')}
          </button>
        </div>
      }
    >
      <form
        id="dish-form"
        onSubmit={submit}
        className="space-y-5"
        aria-label={item ? tr('Edit dish') : tr('Add dish')}
      >
        <PhotoPicker
          name={name}
          imageUrl={imageUrl}
          onChange={setImageUrl}
          onError={setError}
          onBusy={setBusy}
        />

        <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
          <Field label={tr('Name')}>
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputCls}
              placeholder={tr('Chicken Karahi')}
            />
          </Field>
          <Field label={tr('Category')}>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className={inputCls}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field label={tr('Description')} hint={tr('optional')}>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            className={inputCls}
            placeholder={tr('Slow-cooked in a wok with tomatoes and green chillies')}
          />
        </Field>

        {languagesOn && (
          <details className="rounded-2xl border border-line p-4" open={!!item?.translations}>
            <summary className="cursor-pointer font-semibold">
              {tr('Name in other languages')}
            </summary>
            <p className="mt-1 mb-3 text-sm text-muted">
              {tr(
                'Guests and staff who pick a language see these. Left blank, the English name shows.',
              )}
            </p>
            <TranslationsFields value={translations} onChange={setTranslations} withDescription />
          </details>
        )}

        {sizes.length === 0 && (
          <Field label={tr('Price ({0})', [symbol])}>
            <input
              required
              inputMode="decimal"
              placeholder="450"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className={`${inputCls} num max-w-[200px]`}
            />
          </Field>
        )}

        <fieldset className="rounded-2xl bg-cream p-4">
          <legend className="sr-only">{tr('Sizes')}</legend>
          <div className="flex items-baseline justify-between">
            <p className="text-sm font-semibold text-stone-700">{tr('Sizes')}</p>
            <p className="text-xs text-muted">
              {tr('Half / Full, Small / Large… the default is pre-selected on the till')}
            </p>
          </div>
          {sizes.map((s, i) => (
            <div key={i} className="mt-2.5 flex items-center gap-2">
              <input
                placeholder={tr('Half')}
                aria-label={tr('Size {0} name', [i + 1])}
                value={s.name}
                onChange={(e) => updateSize(i, { name: e.target.value })}
                className={`${inputBase} min-w-0 flex-1`}
              />
              <input
                placeholder={tr('Price')}
                inputMode="decimal"
                aria-label={tr('Size {0} price', [i + 1])}
                value={s.price}
                onChange={(e) => updateSize(i, { price: e.target.value })}
                className={`${inputBase} num w-28`}
              />
              <button
                type="button"
                onClick={() => updateSize(i, { isDefault: true })}
                className={`whitespace-nowrap rounded-full px-3 py-2 text-xs font-semibold transition ${
                  s.isDefault ? 'bg-brand-600 text-white' : 'bg-white text-muted hover:text-ink'
                }`}
              >
                {s.isDefault ? tr('Default') : tr('Make default')}
              </button>
              <button
                type="button"
                aria-label={tr('Remove size {0}', [i + 1])}
                onClick={() => setSizes((rows) => rows.filter((_, j) => j !== i))}
                className="rounded-full p-2 text-muted hover:bg-white hover:text-red-600"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setSizes((rows) => [...rows, { name: '', price: '', isDefault: rows.length === 0 }])
            }
            className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-600"
          >
            <Icon name="plus" size={16} /> {tr('Add size')}
          </button>
        </fieldset>

        <div>
          <p className="mb-2 text-sm font-semibold text-stone-700">{tr('Tags')}</p>
          <div className="flex flex-wrap gap-2">
            {TAGS.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={tags.includes(t)}
                onClick={() => setTags(flip(tags, t))}
                className={`rounded-full border-2 p-0.5 transition ${
                  tags.includes(t)
                    ? 'border-ink'
                    : 'border-transparent opacity-60 hover:opacity-100'
                }`}
              >
                <TagPill tag={t} className="!text-xs" />
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="mb-2 flex items-baseline justify-between text-sm font-semibold text-stone-700">
            {tr('Add-ons')}
            <span className="text-xs font-normal text-muted">
              {tr('pop up on the till when this dish is tapped')}
            </span>
          </p>
          {groups.length ? (
            <div className="flex flex-wrap gap-2">
              {groups.map((g) => {
                const on = groupIds.includes(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setGroupIds(flip(groupIds, g.id))}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${
                      on
                        ? 'border-brand-600 bg-brand-50 text-brand-700'
                        : 'border-line text-muted hover:border-stone-300'
                    }`}
                  >
                    {on && <Icon name="check" size={14} />}
                    {g.name}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted">
              {tr('No add-on groups yet. Create them in the Add-ons tab.')}
            </p>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={taxLabel}>
            <select
              value={tax}
              onChange={(e) => setTax(e.target.value as TaxChoice)}
              className={inputCls}
            >
              <option value="follow">
                {tr('Restaurant default (')}
                {settings?.pricesIncludeTax ? tr('included') : tr('added on top')})
              </option>
              <option value="inclusive">
                {tr('Price includes')} {taxLabel}
              </option>
              <option value="exclusive">
                {taxLabel} {tr('added on top')}
              </option>
            </select>
          </Field>
          <div className="flex items-end">
            <div className="flex w-full items-center justify-between rounded-xl border border-line px-3.5 py-2.5">
              <span
                className={`text-sm font-semibold ${isAvailable ? 'text-emerald-600' : 'text-red-600'}`}
              >
                {isAvailable ? tr('Available today') : tr('Sold out today')}
              </span>
              <Toggle checked={isAvailable} onChange={setAvailable} label={tr('Available today')} />
            </div>
          </div>
        </div>

        {error && (
          <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p>
        )}
      </form>
    </Modal>
  );
}
