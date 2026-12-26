import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, patch } from '../../lib/api';
import { Modal, Toggle, inputCls } from '../ui';
import { toast } from './Toasts';
import { tr } from '../../lib/i18n';

interface Dish {
  id: string;
  name: string;
  isAvailable: boolean;
}

/**
 * Takes a dish off every till for today, or puts it back (permission 'menu.soldOut'). Sold-out
 * dishes come first, so they are easy to bring back in the morning.
 */
export function SoldOutSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const dishes = useQuery({
    queryKey: ['sold-out'],
    queryFn: async () => {
      const [items, combos] = await Promise.all([
        api<Dish[]>('/menu/items'),
        api<Dish[]>('/menu/combos'),
      ]);
      return [
        ...items.map((d) => ({ ...d, path: `/menu/items/${d.id}/availability` })),
        ...combos.map((d) => ({ ...d, path: `/menu/combos/${d.id}/availability` })),
      ].sort(
        (a, b) => Number(a.isAvailable) - Number(b.isAvailable) || a.name.localeCompare(b.name),
      );
    },
  });
  const shown = dishes.data?.filter((d) => d.name.toLowerCase().includes(q.trim().toLowerCase()));
  const out = dishes.data?.filter((d) => !d.isAvailable).length ?? 0;

  async function set(d: Dish & { path: string }, isAvailable: boolean) {
    try {
      await patch(d.path, { isAvailable });
      toast({
        text: tr('{0} is {1}', [d.name, isAvailable ? 'back on sale' : 'sold out']),
        tone: 'success',
      });
    } catch (e) {
      toast({ text: (e as Error).message, tone: 'error' });
    }
    void qc.invalidateQueries({ queryKey: ['sold-out'] });
    void qc.invalidateQueries({ queryKey: ['pos-menu'] });
  }

  return (
    <Modal
      title={tr('Sold out today')}
      subtitle={
        out
          ? tr('{0} off the till. Switch on what is back.', [out])
          : tr('Switch off what has run out.')
      }
      onClose={onClose}
      width="max-w-md"
    >
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={tr('Find a dish')}
        aria-label={tr('Find a dish')}
        className={inputCls}
      />
      {dishes.error && (
        <p role="alert" className="mt-4 text-red-600">
          {(dishes.error as Error).message}
        </p>
      )}
      <ul className="mt-3 h-[50vh] divide-y divide-line overflow-y-auto text-ink">
        {shown?.map((d) => (
          <li key={d.id} className="flex min-h-13 items-center justify-between gap-3">
            <span className={d.isAvailable ? 'font-semibold' : 'font-semibold text-red-700'}>
              {d.name}
              {!d.isAvailable && <span className="font-normal"> {tr('· sold out')}</span>}
            </span>
            <Toggle
              checked={d.isAvailable}
              onChange={(next) => void set(d, next)}
              label={tr('{0} on sale', [d.name])}
            />
          </li>
        ))}
        {shown?.length === 0 && (
          <li className="py-6 text-center text-muted">{tr('No dish found.')}</li>
        )}
      </ul>
    </Modal>
  );
}
