import { MAX_DURATION_MIN, overlaps } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict, notFound } from './errors.js';
import { ON_TABLE, lockTable } from './tables.js';

type Tx = Prisma.TransactionClient;
const MIN = 60_000;

/**
 * The double-booking rule (Day 19). A table is taken for a stay when that stay overlaps
 *  - another booking on it (pending or confirmed), for that booking's length, or
 *  - the party sitting there now, expected to leave one turn time after they sat down
 *    (or right now, if they are already over).
 */
export interface Stay {
  start: number;
  end: number;
  /** The booking being changed, so it does not clash with itself. */
  except?: string;
}
export interface Rules {
  turnTimeMin: number;
  timezone: string;
}

export async function bookingRules(tx: Tx, restaurantId: string): Promise<Rules> {
  const s = await tx.restaurantSettings.findUnique({
    where: { restaurantId },
    select: { turnTimeMin: true, timezone: true },
  });
  return { turnTimeMin: s?.turnTimeMin ?? 90, timezone: s?.timezone ?? 'Europe/London' };
}

/** What holds tables during a stay, soonest first. `why` reads on from "Table T05 ...". */
export async function tableHolds(
  tx: Tx,
  restaurantId: string,
  rules: Rules,
  stay: Stay,
  tableId?: string,
) {
  const clock = (t: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: rules.timezone,
      hour: 'numeric',
      minute: '2-digit',
    }).format(t);
  const onTable = tableId ?? { not: null };

  const bookings = await tx.reservation.findMany({
    where: {
      restaurantId,
      tableId: onTable,
      status: { in: ['PENDING', 'CONFIRMED'] },
      id: { not: stay.except },
      startsAt: { gt: new Date(stay.start - MAX_DURATION_MIN * MIN), lt: new Date(stay.end) },
    },
    orderBy: { startsAt: 'asc' },
  });
  const orders = await tx.order.findMany({
    where: { restaurantId, tableId: onTable, status: { in: ON_TABLE } },
    select: {
      tableId: true,
      orderNo: true,
      createdAt: true,
      reservation: { select: { durationMin: true } },
    },
  });

  return [
    ...orders.map((o) => {
      const start = o.createdAt.getTime();
      const length = (o.reservation?.durationMin ?? rules.turnTimeMin) * MIN;
      const end = Math.max(start + length, Date.now());
      return {
        tableId: o.tableId,
        start,
        end,
        why: `has guests now (order #${o.orderNo}), expected until about ${clock(end)}`,
      };
    }),
    ...bookings.map((b) => {
      const start = b.startsAt.getTime();
      const end = start + b.durationMin * MIN;
      return {
        tableId: b.tableId,
        start,
        end,
        why: `is booked for ${b.guestName} (${b.partySize} guests) from ${clock(start)} to ${clock(end)}`,
      };
    }),
  ].filter((h) => overlaps(h, stay));
}

/**
 * Refuses a stay on a taken table. The table row is locked first, so two people booking the
 * same table at the same moment cannot both succeed.
 */
export async function assertTableFree(
  tx: Tx,
  restaurantId: string,
  rules: Rules,
  tableId: string,
  stay: Stay,
) {
  if (!(await lockTable(tx, restaurantId, tableId)))
    throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
  const [hold] = await tableHolds(tx, restaurantId, rules, stay, tableId);
  if (!hold) return;
  const table = await tx.diningTable.findUniqueOrThrow({ where: { id: tableId } });
  throw conflict(`Table ${table.label} ${hold.why}. Pick another table or time.`, 'TABLE_TAKEN');
}

/** Warns when the party is bigger than the table. Staff can accept it (allowSmallTable). */
export async function assertTableFits(tx: Tx, tableId: string, partySize: number) {
  const table = await tx.diningTable.findUniqueOrThrow({ where: { id: tableId } });
  if (partySize > table.capacity)
    throw conflict(
      `Table ${table.label} seats ${table.capacity}, but the party is ${partySize}`,
      'TABLE_TOO_SMALL',
    );
}
