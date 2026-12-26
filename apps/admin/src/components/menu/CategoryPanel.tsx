import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, del, patch, post } from '../../lib/api';
import { keys } from '../../lib/menuData';
import type { Category } from '../../lib/types';
import { Icon } from '../icons';
import { tr } from '../../lib/i18n';
import { btn, Modal } from '../ui';
import { cleanTranslations, TranslationsFields, useLanguagesOn } from './Translations';

/**
 * Category list with drag-to-sort (Day 5). Works with mouse, touch (press and hold) and
 * keyboard (focus the handle, Space, arrows, Space).
 */
export function CategoryPanel(props: {
  categories: Category[];
  totalDishes: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onError: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: keys.categories });
  const onError = (e: Error) => props.onError(e.message);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      api<void>('/menu/categories/order', { method: 'PUT', body: JSON.stringify({ ids }) }),
    onError: (e) => {
      onError(e);
      void refresh();
    },
  });

  const add = useMutation({
    mutationFn: (name: string) => post<Category>('/menu/categories', { name }),
    onSuccess: (c) => {
      setNewName('');
      setAdding(false);
      props.onSelect(c.id);
      void refresh();
    },
    onError,
  });

  function onDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = props.categories.findIndex((c) => c.id === active.id);
    const to = props.categories.findIndex((c) => c.id === over.id);
    const next = arrayMove(props.categories, from, to);
    qc.setQueryData(keys.categories, next); // show the new order at once
    reorder.mutate(next.map((c) => c.id));
  }

  return (
    <aside className="h-fit rounded-3xl border border-line bg-white p-3 shadow-card">
      <h3 className="px-3 pt-2 pb-3 text-[15px] font-bold">{tr('Categories')}</h3>

      <button
        onClick={() => props.onSelect(null)}
        className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-start text-[15px] transition ${
          props.selectedId === null ? 'bg-brand-50 font-semibold text-brand-700' : 'hover:bg-sand'
        }`}
      >
        {tr('All dishes')}
        <span className="num text-sm text-muted">{props.totalDishes}</span>
      </button>

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext
          items={props.categories.map((c) => c.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul className="mt-0.5 space-y-0.5">
            {props.categories.map((c) => (
              <CategoryRow
                key={c.id}
                category={c}
                selected={c.id === props.selectedId}
                onSelect={() => props.onSelect(c.id)}
                onRemoved={() => {
                  if (c.id === props.selectedId) props.onSelect(null);
                  void refresh();
                }}
                onError={props.onError}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>

      {adding ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) add.mutate(newName.trim());
          }}
          className="mt-3 flex gap-2 px-1"
        >
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
            placeholder={tr('e.g. Karahi')}
            aria-label={tr('New category name')}
            className="min-w-0 flex-1 rounded-xl border border-line px-3 py-2 outline-none focus:border-brand-400 focus:ring-4 focus:ring-brand-100"
          />
          <button
            disabled={add.isPending || !newName.trim()}
            className="rounded-xl bg-brand-600 px-3.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {tr('Add')}
          </button>
        </form>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-brand-200 py-2.5 text-sm font-semibold text-brand-600 transition hover:border-brand-400 hover:bg-brand-50"
        >
          <Icon name="plus" size={16} /> {tr('Add category')}
        </button>
      )}
      {props.categories.length > 1 && (
        <p className="mt-3 px-3 pb-1 text-xs text-muted">
          {tr('Drag ⠿ to change the order on the till.')}
        </p>
      )}
    </aside>
  );
}

function CategoryRow(props: {
  category: Category;
  selected: boolean;
  onSelect: () => void;
  onRemoved: () => void;
  onError: (msg: string) => void;
}) {
  const { category: c } = props;
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [languages, setLanguages] = useState(false);
  const languagesOn = useLanguagesOn();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: c.id,
  });

  const rename = useMutation({
    mutationFn: (name: string) => patch(`/menu/categories/${c.id}`, { name }),
    onSuccess: () => {
      setRenaming(null);
      void qc.invalidateQueries({ queryKey: keys.categories });
    },
    onError: (e) => props.onError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/menu/categories/${c.id}`),
    onSuccess: props.onRemoved,
    onError: (e) => props.onError(e.message),
  });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`group relative flex items-center rounded-xl ${
        isDragging ? 'z-10 bg-white shadow-lift ring-1 ring-brand-200' : ''
      }`}
    >
      <button
        {...attributes}
        {...listeners}
        aria-label={tr('Move {0}', [c.name])}
        className="cursor-grab touch-none rounded-lg p-1.5 text-stone-300 hover:text-muted active:cursor-grabbing"
      >
        <Icon name="grip" size={16} strokeWidth={3} />
      </button>
      {renaming !== null ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (renaming.trim()) rename.mutate(renaming.trim());
          }}
          className="flex flex-1 gap-1 py-1 pe-1"
        >
          <input
            autoFocus
            value={renaming}
            onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)}
            aria-label={tr('Category name')}
            className="min-w-0 flex-1 rounded-lg border border-brand-300 px-2 py-1.5 outline-none focus:ring-4 focus:ring-brand-100"
          />
          <button className="px-2 text-sm font-semibold text-brand-600">{tr('Save')}</button>
        </form>
      ) : (
        <>
          <button
            onClick={props.onSelect}
            className={`flex flex-1 items-center justify-between rounded-xl py-2.5 pe-3 ps-1 text-start text-[15px] transition ${
              props.selected ? 'bg-brand-50 font-semibold text-brand-700' : 'hover:bg-sand'
            }`}
          >
            <span className="truncate">{c.name}</span>
            <span className="num text-sm text-muted group-hover:invisible">{c.itemCount}</span>
          </button>
          <div className="invisible absolute end-1 flex gap-0.5 group-hover:visible">
            <button
              title={tr('Rename')}
              onClick={() => setRenaming(c.name)}
              className="rounded-lg p-1.5 text-muted hover:bg-white hover:text-ink"
            >
              <Icon name="pencil" size={15} />
            </button>
            {languagesOn && (
              <button
                title={tr('Name in other languages')}
                onClick={() => setLanguages(true)}
                className="rounded-lg p-1.5 text-muted hover:bg-white hover:text-ink"
              >
                <Icon name="globe" size={15} />
              </button>
            )}
            <button
              title={tr('Remove')}
              onClick={() => confirm(tr('Remove the category “{0}”?', [c.name])) && remove.mutate()}
              className="rounded-lg p-1.5 text-muted hover:bg-white hover:text-red-600"
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        </>
      )}
      {languages && <CategoryLanguages category={c} onClose={() => setLanguages(false)} />}
    </li>
  );
}

/** The category's name in Arabic, Urdu and Hindi (Premium). */
function CategoryLanguages(props: { category: Category; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(props.category.translations ?? {});
  const save = useMutation({
    mutationFn: () =>
      patch(`/menu/categories/${props.category.id}`, { translations: cleanTranslations(value) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.categories });
      props.onClose();
    },
  });
  return (
    <Modal
      title={tr('Name in other languages')}
      subtitle={props.category.name}
      onClose={props.onClose}
      footer={
        <>
          {save.error && <p className="me-auto text-sm text-red-600">{tr(save.error.message)}</p>}
          <button onClick={props.onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button onClick={() => save.mutate()} disabled={save.isPending} className={btn.primary}>
            {tr('Save')}
          </button>
        </>
      }
    >
      <TranslationsFields value={value} onChange={setValue} />
    </Modal>
  );
}
