import type { CreateModifierGroupInput } from '@dine/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { del, patch, post } from '../../lib/api';
import { toRupeesText, useRefreshMenu, useSettings } from '../../lib/menuData';
import type { ModifierGroup } from '../../lib/types';
import { Icon } from '../icons';
import { btn, Field, inputBase, inputCls, Modal } from '../ui';
import { parsePrice } from './DishForm';
import { tr } from '../../lib/i18n';

interface Row {
  id?: string;
  name: string;
  price: string;
}

export function ModifierGroupForm(props: { group: ModifierGroup | null; onClose: () => void }) {
  const { group } = props;
  const refresh = useRefreshMenu();
  const symbol = useSettings().data?.currencySymbol ?? '£';
  const [name, setName] = useState(group?.name ?? '');
  const [minSelect, setMin] = useState(group?.minSelect ?? 0);
  const [maxSelect, setMax] = useState(group?.maxSelect ?? 1);
  const [rows, setRows] = useState<Row[]>(
    group?.modifiers.map((m) => ({
      id: m.id,
      name: m.name,
      price: toRupeesText(m.pricePaisa),
    })) ?? [
      { name: '', price: '0' },
      { name: '', price: '0' },
    ],
  );
  const [error, setError] = useState<string | null>(null);

  const done = () => {
    void refresh();
    props.onClose();
  };
  const save = useMutation({
    mutationFn: (body: CreateModifierGroupInput) =>
      group
        ? patch(`/menu/modifier-groups/${group.id}`, body)
        : post('/menu/modifier-groups', body),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/menu/modifier-groups/${group!.id}`),
    onSuccess: done,
    onError: (e) => setError(e.message),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const modifiers = rows
        .filter((r) => r.name.trim() || r.id)
        .map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          name: r.name.trim(),
          pricePaisa: parsePrice(r.price || '0', r.name.trim() || 'an add-on'),
        }));
      if (modifiers.some((m) => !m.name)) throw new Error('Every choice needs a name');
      save.mutate({ name: name.trim(), minSelect, maxSelect, modifiers });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // Presets cover nearly every real case; numbers stay editable below.
  const presets = [
    { label: tr('Pick exactly 1'), min: 1, max: 1, hint: tr('Spice level, Doneness') },
    {
      label: tr('Optional, up to…'),
      min: 0,
      max: Math.max(2, maxSelect),
      hint: tr('Extras, Sides'),
    },
  ];

  return (
    <Modal
      title={group ? tr('Edit {0}', [group.name]) : tr('New add-on group')}
      subtitle={tr('A set of choices the till asks for when a dish is tapped.')}
      onClose={props.onClose}
      footer={
        <div className="flex items-center gap-2">
          {group && (
            <button
              type="button"
              onClick={() =>
                confirm(
                  tr('Delete “{0}”? It comes off {1} dish(es).', [group.name, group.dishCount]),
                ) && remove.mutate()
              }
              className={`${btn.ghost} text-red-600 hover:bg-red-50`}
            >
              <Icon name="trash" size={16} /> {tr('Delete')}
            </button>
          )}
          <button type="button" onClick={props.onClose} className={`${btn.ghost} ms-auto`}>
            {tr('Cancel')}
          </button>
          <button form="group-form" disabled={save.isPending} className={btn.primary}>
            {save.isPending ? tr('Saving…') : tr('Save group')}
          </button>
        </div>
      }
    >
      <form id="group-form" onSubmit={submit} className="space-y-5" aria-label={tr('Add-on group')}>
        <Field label={tr('Group name')}>
          <input
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputCls}
            placeholder={tr('Spice level')}
          />
        </Field>

        <div className="grid grid-cols-2 gap-2">
          {presets.map((p) => {
            const on =
              p.min === minSelect &&
              (p.min === 1 ? maxSelect === 1 : minSelect === 0 && maxSelect > 1);
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setMin(p.min);
                  setMax(p.max);
                }}
                className={`rounded-2xl border-2 p-3 text-start transition ${on ? 'border-brand-600 bg-brand-50' : 'border-line hover:border-stone-300'}`}
              >
                <p className="text-sm font-bold">{tr(p.label)}</p>
                <p className="text-xs text-muted">{tr(p.hint)}</p>
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label={tr('Guest must pick at least')} hint={tr('0 = optional')}>
            <input
              type="number"
              min={0}
              max={20}
              value={minSelect}
              onChange={(e) => setMin(Number(e.target.value))}
              className={`${inputCls} num`}
            />
          </Field>
          <Field label={tr('Guest may pick at most')}>
            <input
              type="number"
              min={1}
              max={20}
              value={maxSelect}
              onChange={(e) => setMax(Number(e.target.value))}
              className={`${inputCls} num`}
            />
          </Field>
        </div>

        <div className="rounded-2xl bg-cream p-4">
          <p className="text-sm font-semibold text-stone-700">{tr('Choices')}</p>
          {rows.map((r, i) => (
            <div key={i} className="mt-2.5 flex items-center gap-2">
              <input
                placeholder={i === 0 ? tr('Mild') : tr('Hot')}
                aria-label={tr('Choice {0} name', [i + 1])}
                value={r.name}
                onChange={(e) =>
                  setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                }
                className={`${inputBase} min-w-0 flex-1`}
              />
              <span className="text-sm text-muted">+{symbol}</span>
              <input
                inputMode="decimal"
                aria-label={tr('Choice {0} price', [i + 1])}
                value={r.price}
                onChange={(e) =>
                  setRows(rows.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))
                }
                className={`${inputBase} num w-24`}
              />
              <button
                type="button"
                aria-label={tr('Remove choice {0}', [i + 1])}
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
                className="rounded-full p-2 text-muted hover:bg-white hover:text-red-600"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setRows([...rows, { name: '', price: '0' }])}
            className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand-600"
          >
            <Icon name="plus" size={16} /> {tr('Add choice')}
          </button>
        </div>

        {error && (
          <p className="rounded-xl bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</p>
        )}
      </form>
    </Modal>
  );
}
