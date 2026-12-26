import {
  UNIT_INFO,
  WASTE_LABEL,
  WASTE_REASONS,
  fromBase,
  showAmount,
  toBase,
  unitsFor,
  valueOf,
  type StockState,
  type Unit,
  type WasteReason,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, patch, post } from '../../lib/api';
import { matches, useMoney } from '../../lib/menuData';
import { Icon } from '../icons';
import { Field, Modal, btn, inputBase, inputCls } from '../ui';
import {
  expiryText,
  showTime,
  useAlerts,
  useRun,
  useStock,
  wasteLabel,
  type Lot,
  type Movement,
  type StockItem,
} from './data';
import { tr } from '../../lib/i18n';

const STATE: Record<StockState, { label: string; cls: string }> = {
  OK: { label: tr('Enough'), cls: 'bg-emerald-100 text-emerald-700' },
  LOW: { label: tr('Low'), cls: 'bg-amber-100 text-amber-800' },
  OUT: { label: tr('Out'), cls: 'bg-red-100 text-red-700' },
  BELOW_ZERO: { label: tr('Count it'), cls: 'bg-red-600 text-white' },
};
export function StatePill({ item }: { item: Pick<StockItem, 'state' | 'started'> }) {
  if (!item.started)
    return (
      <span className="rounded-full bg-sand px-2.5 py-0.5 text-xs font-bold text-muted">
        {tr('Not counted yet')}
      </span>
    );
  const s = STATE[item.state];
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${s.cls}`}>{tr(s.label)}</span>
  );
}

/** What is in the house (Day 24): live amounts, warnings, counts and wastage. */
export function Stock({ onReceive }: { onReceive: () => void }) {
  const money = useMoney();
  const stock = useStock();
  const alerts = useAlerts();
  const { run, error } = useRun();
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [open, setOpen] = useState<'count' | 'waste' | null>(null);
  const [history, setHistory] = useState<StockItem | null>(null);

  if (stock.error) return <p className="text-red-600">{(stock.error as Error).message}</p>;
  if (!stock.data) return <div className="h-64 animate-pulse rounded-2xl bg-sand" />;
  const { items, valuePaisa } = stock.data;
  const low = items.filter((i) => i.state !== 'OK');
  const rows = items.filter((i) => matches(q, i.name) && (!onlyLow || i.state !== 'OK'));
  const fresh = items.length > 0 && items.every((i) => !i.started);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <p className="num me-auto">
          <span className="block text-xs font-semibold text-muted">{tr('In the house now')}</span>
          <b className="text-2xl" data-testid="stock-value">
            {money(valuePaisa)}
          </b>
        </p>
        <button onClick={() => setOpen('waste')} className={btn.secondary}>
          <Icon name="trash" size={16} /> {tr('Enter wastage')}
        </button>
        <button onClick={() => setOpen('count')} className={btn.secondary}>
          <Icon name="check" size={16} /> {tr('Count stock')}
        </button>
        <button onClick={onReceive} className={btn.primary}>
          <Icon name="plus" size={16} /> {tr('Receive goods')}
        </button>
      </div>

      {fresh && (
        <p className="mt-4 rounded-2xl bg-brand-50 p-4 text-sm">
          <b>{tr('Start with a count.')}</b>{' '}
          {tr(
            'Enter what is on the shelves today. From then on every dish sent to the kitchen takes its ingredients off by itself.',
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {!!alerts.data?.expiring.length && (
        <div className="mt-4 rounded-2xl bg-amber-50 p-4">
          <h2 className="mb-1 text-sm font-bold text-amber-900">{tr('Use these first')}</h2>
          <Expiring lots={alerts.data.expiring} />
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr('Search ingredients')}
          aria-label={tr('Search ingredients')}
          className="min-w-[220px] flex-1 rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
        />
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={onlyLow}
            onChange={(e) => setOnlyLow(e.target.checked)}
            className="size-4 accent-brand-600"
          />
          {tr('Only what is low (')}
          {low.length})
        </label>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="num w-full min-w-[760px] text-sm">
          <thead className="text-start text-xs text-muted">
            <tr>
              <th className="pb-2 font-semibold">{tr('Ingredient')}</th>
              <th className="pb-2 text-end font-semibold">{tr('In stock')}</th>
              <th className="pb-2 ps-6 font-semibold">{tr('State')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Warn me at')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Cost')}</th>
              <th className="pb-2 text-end font-semibold">{tr('Value')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <tr key={i.id} className="border-t border-line hover:bg-cream">
                <td className="py-2.5">
                  <button
                    onClick={() => setHistory(i)}
                    title={tr('Show every change')}
                    className="text-start font-semibold hover:text-brand-600"
                  >
                    {i.name}
                  </button>
                </td>
                <td
                  className={`py-2.5 text-end font-extrabold ${i.stock < 0 ? 'text-red-600' : ''}`}
                >
                  {showAmount(i.stock, i.unit)}
                </td>
                <td className="py-2.5 ps-6">
                  <StatePill item={i} />
                </td>
                <td className="py-1.5 text-end whitespace-nowrap">
                  <input
                    key={`${i.lowStock}${i.unit}`}
                    defaultValue={i.lowStock === null ? '' : fromBase(i.lowStock, i.unit)}
                    placeholder={tr('never')}
                    inputMode="decimal"
                    aria-label={tr('Warn when {0} is down to', [i.name])}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    onBlur={(e) => {
                      const text = e.target.value.trim();
                      const now = i.lowStock === null ? '' : String(fromBase(i.lowStock, i.unit));
                      if (text === now) return;
                      void run(() => {
                        const n = Number(text);
                        if (text && !(n >= 0)) throw new Error('Enter an amount, like 5 or 2.5');
                        return patch(`/inventory/ingredients/${i.id}`, {
                          lowStock: text ? n : null,
                        });
                      });
                    }}
                    className="w-20 rounded-lg border border-line px-2 py-1.5 text-end"
                  />{' '}
                  <span className="inline-block w-7 text-start text-muted">
                    {tr(UNIT_INFO[i.unit].label)}
                  </span>
                </td>
                <td className="py-2.5 text-end text-muted">
                  {money(i.costPaisa)} / {tr(UNIT_INFO[i.unit].label)}
                </td>
                <td className="py-2.5 text-end font-semibold">{money(i.valuePaisa)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="py-10 text-center text-muted">
            {items.length === 0
              ? tr('Add your ingredients first, under Ingredients.')
              : onlyLow && !q
                ? tr('Nothing is low.')
                : tr('Nothing matches.')}
          </p>
        )}
      </div>

      {open === 'count' && <CountSheet items={items} onClose={() => setOpen(null)} />}
      {open === 'waste' && <WasteForm items={items} onClose={() => setOpen(null)} />}
      {history && <History item={history} onClose={() => setHistory(null)} />}
    </>
  );
}

// ───────────────────────── Expiry reminders (also on the dashboard) ─────────────────────────

export function Expiring({ lots }: { lots: Lot[] }) {
  const { run, error, busy } = useRun();
  const money = useMoney();
  return (
    <>
      <ul className="divide-y divide-line">
        {lots.map((l) => (
          <li key={l.id} className="num flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <span className="min-w-48 flex-1">
              <b>
                {showAmount(l.left, l.unit)} {l.name}
              </b>{' '}
              <span className={l.days < 0 ? 'font-bold text-red-600' : 'font-bold text-amber-700'}>
                {expiryText(l.days)}
              </span>
              <span className="block text-xs text-muted">
                {tr('GRN-')}
                {l.grnNo}
                {l.supplier && ` · ${l.supplier}`} · {money(l.valuePaisa)}
              </span>
            </span>
            <button
              disabled={busy}
              onClick={() => void run(() => post(`/stock/lots/${l.id}/clear`, {}))}
              className="rounded-full px-3 py-1.5 font-semibold text-muted hover:bg-white hover:text-ink"
            >
              {tr('Used up')}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                confirm(tr('Throw away {0} {1}?', [showAmount(l.left, l.unit), l.name])) &&
                void run(() =>
                  post('/stock/waste', {
                    ingredientId: l.ingredientId,
                    quantity: fromBase(l.left, l.unit),
                    unit: l.unit,
                    reason: 'EXPIRED',
                    lotId: l.id,
                  }),
                )
              }
              className="rounded-full border border-line bg-white px-3 py-1.5 font-semibold hover:border-red-300 hover:text-red-600"
            >
              {tr('Throw away')}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-600">
          {error}
        </p>
      )}
    </>
  );
}

// ───────────────────────── Stock count ─────────────────────────

function CountSheet({ items, onClose }: { items: StockItem[]; onClose: () => void }) {
  const money = useMoney();
  const { run, error, busy } = useRun();
  const [q, setQ] = useState('');
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');

  const lines = items.flatMap((i) => {
    const text = (counted[i.id] ?? '').trim();
    if (!text) return [];
    const n = Number(text);
    const diff = toBase(n, i.unit) - i.stock;
    return [{ item: i, n, diff, value: n >= 0 ? valueOf(diff, i.unit, i.costPaisa) : 0 }];
  });
  const valid = lines.length > 0 && lines.every((l) => l.n >= 0);
  const difference = lines.reduce((a, l) => a + l.value, 0);

  return (
    <Modal
      title={tr('Count stock')}
      subtitle={tr(
        'Type what is really there and leave the rest empty. Best done while the kitchen is quiet.',
      )}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <div className="flex flex-wrap items-center gap-3">
          <p className="num me-auto text-sm">
            {error ? (
              <span role="alert" className="text-red-600">
                {error}
              </span>
            ) : (
              <>
                {lines.length} {tr('counted · difference')}{' '}
                <b className={difference < 0 ? 'text-red-600' : ''}>{money(difference)}</b>
              </>
            )}
          </p>
          <button onClick={onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button
            disabled={!valid || busy}
            onClick={() =>
              void run(() =>
                post('/stock/counts', {
                  note: note || null,
                  lines: lines.map((l) => ({
                    ingredientId: l.item.id,
                    quantity: l.n,
                    unit: l.item.unit,
                  })),
                }),
              ).then((ok) => ok && onClose())
            }
            className={btn.primary}
          >
            {tr('Save count')}
          </button>
        </div>
      }
    >
      <div className="mb-3 flex gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tr('Find an ingredient')}
          aria-label={tr('Find an ingredient')}
          className="flex-1 rounded-full bg-sand px-4 py-2 text-sm outline-none focus:ring-4 focus:ring-brand-100"
        />
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={tr('Note (optional)')}
          aria-label={tr('Note')}
          className={`${inputBase} w-52 py-2`}
        />
      </div>
      <ul className="num divide-y divide-line text-sm">
        {items
          .filter((i) => matches(q, i.name))
          .map((i) => {
            const l = lines.find((x) => x.item.id === i.id);
            return (
              <li key={i.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{i.name}</b>
                  <span className="text-xs text-muted">
                    {i.started
                      ? tr('should be {0}', [showAmount(i.stock, i.unit)])
                      : 'first count: the opening stock'}
                  </span>
                </span>
                <span
                  className={`w-36 text-end text-xs font-semibold ${!l || l.diff === 0 ? 'text-muted' : l.diff < 0 ? 'text-red-600' : 'text-emerald-700'}`}
                >
                  {l &&
                    (!(l.n >= 0)
                      ? tr('not a number')
                      : l.diff === 0
                        ? tr('matches')
                        : `${l.diff > 0 ? '+' : ''}${showAmount(l.diff, i.unit)}`)}
                </span>
                <input
                  value={counted[i.id] ?? ''}
                  onChange={(e) => setCounted({ ...counted, [i.id]: e.target.value })}
                  inputMode="decimal"
                  aria-label={tr('Counted {0}', [i.name])}
                  className={`${inputBase} w-28 px-3 py-2 text-end`}
                />
                <span className="w-8 text-muted">{tr(UNIT_INFO[i.unit].label)}</span>
              </li>
            );
          })}
      </ul>
    </Modal>
  );
}

// ───────────────────────── Wastage ─────────────────────────

function WasteForm({ items, onClose }: { items: StockItem[]; onClose: () => void }) {
  const money = useMoney();
  const { run, error, busy } = useRun();
  const [f, setF] = useState({
    id: '',
    quantity: '',
    unit: 'KG' as Unit,
    reason: 'SPOILED' as WasteReason,
    note: '',
  });
  const item = items.find((i) => i.id === f.id);
  const n = Number(f.quantity);
  const base = item && n > 0 ? toBase(n, f.unit) : 0;
  return (
    <Modal
      title={tr('Enter wastage')}
      subtitle={tr('Food that was bought but not sold. It comes off the stock.')}
      onClose={onClose}
      width="max-w-lg"
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() =>
            post('/stock/waste', {
              ingredientId: f.id,
              quantity: n,
              unit: f.unit,
              reason: f.reason,
              note: f.note || null,
            }),
          ).then((ok) => ok && onClose());
        }}
      >
        <Field
          label={tr('Ingredient')}
          hint={item ? tr('{0} in stock', [showAmount(item.stock, item.unit)]) : undefined}
        >
          <select
            value={f.id}
            autoFocus
            onChange={(e) => {
              const next = items.find((i) => i.id === e.target.value);
              setF({ ...f, id: e.target.value, ...(next && { unit: next.unit }) });
            }}
            className={inputCls}
          >
            <option value="">{tr('Pick one')}</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field
            label={tr('How much')}
            hint={base && item ? money(valueOf(base, item.unit, item.costPaisa)) : undefined}
          >
            <input
              value={f.quantity}
              onChange={(e) => setF({ ...f, quantity: e.target.value })}
              inputMode="decimal"
              className={`${inputCls} num`}
            />
          </Field>
          <Field label={tr('Unit')}>
            <select
              value={f.unit}
              onChange={(e) => setF({ ...f, unit: e.target.value as Unit })}
              className={inputCls}
            >
              {(item ? unitsFor(item.unit) : [f.unit]).map((u) => (
                <option key={u} value={u}>
                  {tr(UNIT_INFO[u].label)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset>
          <legend className="mb-1.5 text-sm font-semibold text-stone-700">{tr('Why')}</legend>
          <div className="flex flex-wrap gap-2">
            {WASTE_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={f.reason === r}
                onClick={() => setF({ ...f, reason: r })}
                className={`rounded-full border px-3.5 py-2 text-sm font-semibold ${f.reason === r ? 'border-ink bg-ink text-white' : 'border-line hover:bg-sand'}`}
              >
                {tr(WASTE_LABEL[r])}
              </button>
            ))}
          </div>
        </fieldset>
        <Field
          label={tr('Note')}
          hint={f.reason === 'OTHER' ? tr('say what happened') : tr('optional')}
        >
          <input
            value={f.note}
            onChange={(e) => setF({ ...f, note: e.target.value })}
            className={inputCls}
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button
            disabled={busy || !base || (f.reason === 'OTHER' && !f.note.trim())}
            className={btn.primary}
          >
            {tr('Take off the stock')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────────────────── Every change of one ingredient ─────────────────────────

const what = (m: Movement) =>
  m.kind === 'SALE'
    ? `Sold: ${m.dish ?? 'a dish'}${m.orderNo ? ` · order #${m.orderNo}` : ''}`
    : m.kind === 'VOID'
      ? `Void: ${m.dish ?? 'a dish'}${m.orderNo ? ` · order #${m.orderNo}` : ''}`
      : m.kind === 'RECEIVE'
        ? `Received${m.grnNo ? ` · GRN-${m.grnNo}` : ''}${m.supplier ? ` · ${m.supplier}` : ''}`
        : m.kind === 'WASTE'
          ? `Wastage: ${wasteLabel(m.reason)}${m.orderNo ? ` · order #${m.orderNo}` : ''}`
          : m.kind === 'OPENING'
            ? 'Opening stock'
            : 'Counted';

function History({ item, onClose }: { item: StockItem; onClose: () => void }) {
  const money = useMoney();
  const list = useQuery({
    queryKey: ['inventory', 'movements', item.id],
    queryFn: () => api<Movement[]>(`/stock/movements?ingredientId=${item.id}`),
    staleTime: 0,
  });
  return (
    <Modal
      title={item.name}
      subtitle={tr('{0} in stock. Every change, newest first.', [
        showAmount(item.stock, item.unit),
      ])}
      onClose={onClose}
      width="max-w-2xl"
    >
      {list.error && <p className="text-red-600">{(list.error as Error).message}</p>}
      {list.isLoading && <div className="h-40 animate-pulse rounded-2xl bg-sand" />}
      {list.data?.length === 0 && (
        <p className="py-8 text-center text-muted">
          {tr('Nothing yet. Count it or receive some.')}
        </p>
      )}
      <ul className="num divide-y divide-line text-sm">
        {list.data?.map((m) => (
          <li key={m.id} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <b className="block truncate">{what(m)}</b>
              <span className="text-xs text-muted">
                {showTime(m.createdAt)} · {m.by}
                {m.note && ` · ${m.note}`}
              </span>
            </span>
            <span className="text-end">
              <b className={m.quantity < 0 ? 'text-red-600' : 'text-emerald-700'}>
                {m.quantity > 0 ? '+' : ''}
                {showAmount(m.quantity, m.unit)}
              </b>
              <span className="block text-xs text-muted">{money(m.valuePaisa)}</span>
            </span>
            <span className="w-24 text-end">
              <span className="block text-xs text-muted">{tr('then')}</span>
              {showAmount(m.balance, m.unit)}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
