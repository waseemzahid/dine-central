import type { CreateComboInput } from '@dine/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { del, patch, post } from '../../lib/api';
import { toRupeesText, useItems, useMoney, useRefreshMenu, useSettings } from '../../lib/menuData';
import type { Combo } from '../../lib/types';
import { Icon } from '../icons';
import { btn, Field, inputCls, Modal } from '../ui';
import { parsePrice } from './DishForm';
import { PhotoPicker } from './PhotoPicker';
import { tr } from '../../lib/i18n';

interface Row {
  menuItemId: string;
  variantId: string | null;
  quantity: number;
}

export function ComboForm(props: { combo: Combo | null; onClose: () => void }) {
  const { combo } = props;
  const refresh = useRefreshMenu();
  const money = useMoney();
  const items = useItems().data ?? [];
  const symbol = useSettings().data?.currencySymbol ?? '£';

  const [name, setName] = useState(combo?.name ?? '');
  const [description, setDescription] = useState(combo?.description ?? '');
  const [price, setPrice] = useState(combo ? toRupeesText(combo.pricePaisa) : '');
  const [imageUrl, setImageUrl] = useState<string | null>(combo?.imageUrl ?? null);
  const [rows, setRows] = useState<Row[]>(
    combo?.items.map((i) => ({
      menuItemId: i.menuItemId,
      variantId: i.variantId,
      quantity: i.quantity,
    })) ?? [],
  );
  const [picking, setPicking] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const dish = (id: string) => items.find((i) => i.id === id);
  const unit = (r: Row) => {
    const d = dish(r.menuItemId);
    return d?.variants.find((v) => v.id === r.variantId)?.pricePaisa ?? d?.pricePaisa ?? 0;
  };
  const partsTotal = rows.reduce((sum, r) => sum + unit(r) * r.quantity, 0);
  let pricePaisa: number | null = null;
  try {
    pricePaisa = price ? parsePrice(price, 'the combo') : null;
  } catch {
    pricePaisa = null;
  }

  const done = () => {
    void refresh();
    props.onClose();
  };
  const save = useMutation({
    mutationFn: (body: CreateComboInput) =>
      combo ? patch(`/menu/combos/${combo.id}`, body) : post('/menu/combos', body),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/menu/combos/${combo!.id}`),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });

  function addDish(id: string) {
    const d = dish(id);
    if (!d) return;
    const variantId = d.variants.find((v) => v.isDefault)?.id ?? d.variants[0]?.id ?? null;
    setRows([...rows, { menuItemId: id, variantId, quantity: 1 }]);
    setPicking('');
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      if (!rows.length) throw new Error('Add at least one dish to the combo');
      save.mutate({
        name: name.trim(),
        description: description.trim() || null,
        pricePaisa: parsePrice(price, 'the combo'),
        imageUrl,
        items: rows,
      });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal
      title={combo ? tr('Edit {0}', [combo.name]) : tr('New combo')}
      subtitle={tr('Dishes sold together at one price.')}
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <div className="flex items-center gap-2">
          {combo && (
            <button
              type="button"
              onClick={() => confirm(tr('Remove “{0}”?', [combo.name])) && remove.mutate()}
              className={`${btn.ghost} text-red-600 hover:bg-red-50`}
            >
              <Icon name="trash" size={16} /> {tr('Remove')}
            </button>
          )}
          <button type="button" onClick={props.onClose} className={`${btn.ghost} ms-auto`}>
            {tr('Cancel')}
          </button>
          <button form="combo-form" disabled={save.isPending || busy} className={btn.primary}>
            {save.isPending ? tr('Saving…') : tr('Save combo')}
          </button>
        </div>
      }
    >
      <form id="combo-form" onSubmit={submit} className="space-y-5" aria-label={tr('Combo')}>
        <PhotoPicker
          name={name}
          imageUrl={imageUrl}
          onChange={setImageUrl}
          onError={setError}
          onBusy={setBusy}
        />
        <Field label={tr('Combo name')}>
          <input
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputCls}
            placeholder={tr('Zinger Meal')}
          />
        </Field>
        <Field label={tr('Description')} hint={tr('optional')}>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={inputCls}
            placeholder={tr('Burger, fries and a drink')}
          />
        </Field>

        <div className="rounded-2xl bg-cream p-4">
          <p className="text-sm font-semibold text-stone-700">{tr('What’s inside')}</p>
          {rows.map((r, i) => {
            const d = dish(r.menuItemId);
            return (
              <div key={i} className="mt-2.5 flex items-center gap-2 rounded-xl bg-white p-2 ps-3">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                  {d?.name ?? tr('Removed dish')}
                </span>
                {d && d.variants.length > 0 && (
                  <select
                    aria-label={tr('{0} size', [d.name])}
                    value={r.variantId ?? ''}
                    onChange={(e) =>
                      setRows(
                        rows.map((x, j) => (j === i ? { ...x, variantId: e.target.value } : x)),
                      )
                    }
                    className="rounded-lg border border-line px-2 py-1.5 text-sm"
                  >
                    {d.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                )}
                <input
                  type="number"
                  min={1}
                  max={20}
                  aria-label={tr('Quantity')}
                  value={r.quantity}
                  onChange={(e) =>
                    setRows(
                      rows.map((x, j) =>
                        j === i ? { ...x, quantity: Math.max(1, Number(e.target.value)) } : x,
                      ),
                    )
                  }
                  className="num w-16 rounded-lg border border-line px-2 py-1.5 text-sm"
                />
                <span className="num w-24 text-end text-sm text-muted">
                  {money(unit(r) * r.quantity)}
                </span>
                <button
                  type="button"
                  aria-label={tr('Remove from combo')}
                  onClick={() => setRows(rows.filter((_, j) => j !== i))}
                  className="rounded-full p-1.5 text-muted hover:text-red-600"
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            );
          })}
          <select
            value={picking}
            onChange={(e) => addDish(e.target.value)}
            aria-label={tr('Add a dish to the combo')}
            className={`${inputCls} mt-3`}
          >
            <option value="">{tr('+ Add a dish…')}</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Field label={tr('Combo price ({0})', [symbol])}>
            <input
              required
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              className={`${inputCls} num`}
              placeholder="900"
            />
          </Field>
          <div className="rounded-xl bg-sand px-4 py-2.5 text-sm">
            <p className="text-muted">
              {tr('Dishes on their own:')}{' '}
              <span className="num font-semibold text-ink">{money(partsTotal)}</span>
            </p>
            {pricePaisa !== null && partsTotal > 0 && (
              <p
                className={
                  pricePaisa < partsTotal
                    ? 'font-semibold text-emerald-700'
                    : 'font-semibold text-red-600'
                }
              >
                {pricePaisa < partsTotal
                  ? tr('Guest saves {0}', [money(partsTotal - pricePaisa)])
                  : tr('The combo costs more than the dishes alone')}
              </p>
            )}
          </div>
        </div>

        {error && (
          <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p>
        )}
      </form>
    </Modal>
  );
}
