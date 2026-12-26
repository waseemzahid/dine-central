import { UNIT_INFO, showAmount } from '@dine/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../lib/api';
import { useMoney } from '../../lib/menuData';
import { inputBase } from '../ui';
import { localToday, showTime, wasteLabel, type Movement, type Report } from './data';
import { tr } from '../../lib/i18n';

/** Stock value now, and where the food went between two days (Day 25). */
export function StockReport() {
  const money = useMoney();
  const [from, setFrom] = useState(() => `${localToday().slice(0, 8)}01`);
  const [to, setTo] = useState(localToday);
  const period = `from=${from}&to=${to}`;
  const ready = Boolean(from && to);
  const report = useQuery({
    queryKey: ['inventory', 'report', from, to],
    queryFn: () => api<Report>(`/stock/report?${period}`),
    enabled: ready,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const waste = useQuery({
    queryKey: ['inventory', 'waste', from, to],
    queryFn: () => api<Movement[]>(`/stock/movements?kind=WASTE&${period}`),
    enabled: ready,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const r = report.data;
  const amount = (n: number, unit: Report['items'][number]['unit']) =>
    n === 0 ? <span className="text-stone-300">–</span> : showAmount(n, unit);
  const most = Math.max(1, ...(r?.reasons.map((x) => x.valuePaisa) ?? []));

  return (
    <>
      <div className="flex flex-wrap items-center gap-3 text-sm font-semibold">
        <label>
          {tr('From')}{' '}
          <input
            type="date"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
            className={`${inputBase} ms-1 py-2`}
          />
        </label>
        <label>
          {tr('to')}{' '}
          <input
            type="date"
            value={to}
            min={from}
            max={localToday()}
            onChange={(e) => setTo(e.target.value)}
            className={`${inputBase} ms-1 py-2`}
          />
        </label>
      </div>
      {report.error && (
        <p role="alert" className="mt-4 text-red-600">
          {(report.error as Error).message}
        </p>
      )}
      {!r ? (
        !report.error && <div className="mt-4 h-64 animate-pulse rounded-2xl bg-sand" />
      ) : (
        <>
          <dl className="num mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <Tile label={tr('In the house now')} value={money(r.valuePaisa)} dark />
            <Tile label={tr('Opening stock')} value={money(r.opening)} />
            <Tile label={tr('Bought')} value={money(r.bought)} />
            <Tile label={tr('Used in dishes')} value={money(r.used)} />
            <Tile label={tr('Wasted')} value={money(r.wasted)} bad={r.wasted > 0} />
            <Tile
              label={tr('Found when counting')}
              value={`${r.counted > 0 ? '+' : ''}${money(r.counted)}`}
              bad={r.counted < 0}
            />
          </dl>

          <h2 className="mt-7 text-lg font-bold">{tr('Stock value')}</h2>
          <div className="mt-2 overflow-x-auto">
            <table className="num w-full min-w-[960px] text-sm">
              <thead className="text-start text-xs text-muted">
                <tr>
                  <th className="pb-2 font-semibold">{tr('Ingredient')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Opening')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Bought')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Used')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Wasted')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('Counted ±')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('In stock now')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('× Cost')}</th>
                  <th className="pb-2 text-end font-semibold">{tr('= Value')}</th>
                </tr>
              </thead>
              <tbody>
                {r.items.map((i) => (
                  <tr key={i.id} className="border-t border-line">
                    <td className="py-2 font-semibold">{i.name}</td>
                    <td className="py-2 text-end">{amount(i.opening, i.unit)}</td>
                    <td className="py-2 text-end">{amount(i.bought, i.unit)}</td>
                    <td className="py-2 text-end">{amount(i.used, i.unit)}</td>
                    <td className="py-2 text-end">{amount(i.wasted, i.unit)}</td>
                    <td className="py-2 text-end">{amount(i.counted, i.unit)}</td>
                    <td
                      className={`py-2 text-end font-semibold ${i.stock < 0 ? 'text-red-600' : ''}`}
                    >
                      {showAmount(i.stock, i.unit)}
                    </td>
                    <td className="py-2 text-end text-muted">
                      {money(i.costPaisa)} / {tr(UNIT_INFO[i.unit].label)}
                    </td>
                    <td className="py-2 text-end font-bold">{money(i.valuePaisa)}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-ink font-extrabold">
                  <td className="py-2.5" colSpan={8}>
                    {tr('Total')}
                  </td>
                  <td className="py-2.5 text-end">{money(r.valuePaisa)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2 className="mt-7 text-lg font-bold">{tr('Wastage')}</h2>
          {r.reasons.length === 0 ? (
            <p className="py-4 text-muted">{tr('Nothing was wasted in this period.')}</p>
          ) : (
            <div className="num mt-3 grid gap-8 text-sm lg:grid-cols-[2fr_3fr]">
              <ul className="space-y-3">
                {r.reasons.map((x) => (
                  <li key={x.reason}>
                    <span className="flex justify-between">
                      <span className="font-semibold">{wasteLabel(x.reason)}</span>
                      <b>{money(x.valuePaisa)}</b>
                    </span>
                    <span className="mt-1 block h-2 overflow-hidden rounded-full bg-sand">
                      <span
                        className="block h-full rounded-full bg-brand-500"
                        style={{ width: `${(x.valuePaisa / most) * 100}%` }}
                      />
                    </span>
                  </li>
                ))}
              </ul>
              <ul className="divide-y divide-line">
                {waste.data?.map((m) => (
                  <li key={m.id} className="flex items-baseline gap-3 py-2 first:pt-0">
                    <span className="min-w-0 flex-1">
                      <b>
                        {showAmount(-m.quantity, m.unit)} {m.name}
                      </b>{' '}
                      · {wasteLabel(m.reason)}
                      <span className="block text-xs text-muted">
                        {showTime(m.createdAt)} · {m.by}
                        {m.orderNo && tr(' · order #{0}', [m.orderNo])}
                        {m.note && ` · ${m.note}`}
                      </span>
                    </span>
                    <b>{money(-m.valuePaisa)}</b>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </>
  );
}

function Tile(props: { label: string; value: string; dark?: boolean; bad?: boolean }) {
  return (
    <div className={`rounded-2xl p-4 ${props.dark ? 'bg-ink text-white' : 'bg-cream'}`}>
      <dt className={`text-xs font-semibold ${props.dark ? 'text-stone-300' : 'text-muted'}`}>
        {tr(props.label)}
      </dt>
      <dd className={`mt-0.5 text-xl font-extrabold ${props.bad ? 'text-red-600' : ''}`}>
        {props.value}
      </dd>
    </div>
  );
}
