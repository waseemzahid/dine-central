import { totalsWithPoints, type Discount } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from './prisma.js';

const lineInclude = {
  modifiers: { select: { name: true, groupName: true, pricePaisa: true } },
  addedBy: { select: { name: true } },
  voidedBy: { select: { name: true } },
  kot: { select: { kotNo: true } },
} satisfies Prisma.OrderItemInclude;

export const orderInclude = {
  table: { select: { id: true, label: true } },
  createdBy: { select: { name: true } },
  guest: {
    select: {
      id: true,
      allergies: true,
      isVip: true,
      loyaltyJoinedAt: true,
      points: true,
      lifetimePoints: true,
    },
  },
  rider: { select: { id: true, name: true } },
  items: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: lineInclude },
  // The current bill, if one is printed (cancelled ones stay in the series but not here).
  invoices: {
    where: { status: { not: 'CANCELLED' } },
    select: { id: true, number: true, status: true, total: true },
    take: 1,
  },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;
type Settings = {
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  /** What a loyalty point takes off a bill (Day 32). */
  pointValuePaisa?: number;
};

export async function loadSettings(restaurantId: string): Promise<Settings> {
  const s = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  return {
    taxRateBp: s?.taxRateBp ?? 2000,
    serviceChargeBp: s?.serviceChargeBp ?? 0,
    pricesIncludeTax: s?.pricesIncludeTax ?? false,
    pointValuePaisa: s?.loyaltyEnabled === false ? 0 : (s?.pointValuePaisa ?? 100),
  };
}

export function orderDiscount(o: {
  discountKind: 'FLAT' | 'PERCENT' | null;
  discountValue: number | null;
}): Discount | null {
  if (o.discountKind === 'FLAT') return { kind: 'flat', paisa: o.discountValue ?? 0 };
  if (o.discountKind === 'PERCENT') return { kind: 'percent', bp: o.discountValue ?? 0 };
  return null;
}

/** The order as the till sees it, with totals worked out the same way the till does. */
export function serializeOrder(o: OrderRow, settings: Settings) {
  const live = o.items.filter((i) => i.status !== 'VOIDED');
  const discount = orderDiscount(o);
  const priced = totalsWithPoints(
    {
      lines: live.map((i) => ({
        unitPaisa: i.unitPaisa,
        quantity: i.quantity,
        taxInclusive: i.taxInclusive,
      })),
      discount,
      taxRateBp: settings.taxRateBp,
      serviceChargeBp: o.type === 'DINE_IN' ? settings.serviceChargeBp : 0,
      pricesIncludeTax: settings.pricesIncludeTax,
      deliveryCharge: o.deliveryChargePaisa,
    },
    o.guestId ? o.pointsRedeemed : 0,
    settings.pointValuePaisa ?? 100,
  );
  const totals = priced.totals;
  return {
    id: o.id,
    orderNo: o.orderNo,
    type: o.type,
    status: o.status,
    table: o.table,
    guests: o.guests,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    customerAddress: o.customerAddress,
    /** The profile behind the phone number, with what the kitchen must know (Day 20). */
    guest: o.guest,
    dueAt: o.dueAt,
    deliveryChargePaisa: o.deliveryChargePaisa,
    rider: o.rider,
    dispatchedAt: o.dispatchedAt,
    deliveredAt: o.deliveredAt,
    discount,
    /** Loyalty points the guest asked to use, and what they take off (Day 32). */
    points: { asked: o.pointsRedeemed, used: priced.points, value: priced.pointsValue },
    createdBy: o.createdBy.name,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    heldAt: o.heldAt,
    voidReason: o.voidReason,
    items: o.items.map((i) => ({
      id: i.id,
      kind: i.kind,
      menuItemId: i.menuItemId,
      comboId: i.comboId,
      variantId: i.variantId,
      name: i.name,
      variantName: i.variantName,
      contents: i.contents,
      modifiers: i.modifiers,
      unitPaisa: i.unitPaisa,
      quantity: i.quantity,
      note: i.note,
      taxInclusive: i.taxInclusive,
      status: i.status,
      kotId: i.kotId,
      kotNo: i.kot?.kotNo ?? null,
      addedBy: i.addedBy.name,
      createdAt: i.createdAt,
      voidReason: i.voidReason,
      voidedBy: i.voidedBy?.name ?? null,
    })),
    pendingCount: live.filter((i) => i.status === 'PENDING').length,
    readyCount: live.filter((i) => i.status === 'READY').length,
    bill: o.invoices[0] ?? null,
    totals,
  };
}
export type OrderView = ReturnType<typeof serializeOrder>;

export async function loadOrder(restaurantId: string, id: string) {
  const [order, settings] = await Promise.all([
    prisma.order.findFirst({ where: { id, restaurantId }, include: orderInclude }),
    loadSettings(restaurantId),
  ]);
  return order ? serializeOrder(order, settings) : null;
}

// ───────────────────────── Kitchen tickets ─────────────────────────

export const kotInclude = {
  order: {
    select: {
      orderNo: true,
      type: true,
      guests: true,
      customerName: true,
      dueAt: true,
      guest: { select: { allergies: true } },
      table: { select: { label: true } },
    },
  },
  createdBy: { select: { name: true } },
  items: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { modifiers: { select: { name: true, groupName: true } } },
  },
} satisfies Prisma.KotInclude;

type KotRow = Prisma.KotGetPayload<{ include: typeof kotInclude }>;

export function serializeKot(k: KotRow) {
  return {
    id: k.id,
    kotNo: k.kotNo,
    status: k.status,
    orderId: k.orderId,
    orderNo: k.order.orderNo,
    type: k.order.type,
    table: k.order.table?.label ?? null,
    guests: k.order.guests,
    customerName: k.order.customerName,
    /** Read from the guest's profile each time, so a late note still reaches the cook. */
    allergies: k.order.guest?.allergies ?? null,
    dueAt: k.order.dueAt,
    sentBy: k.createdBy.name,
    createdAt: k.createdAt,
    startedAt: k.startedAt,
    readyAt: k.readyAt,
    servedAt: k.servedAt,
    items: k.items.map((i) => ({
      id: i.id,
      name: i.name,
      variantName: i.variantName,
      quantity: i.quantity,
      note: i.note,
      contents: i.contents,
      modifiers: i.modifiers.map((m) => m.name),
      status: i.status,
      voidReason: i.voidReason,
    })),
  };
}
export type KotView = ReturnType<typeof serializeKot>;

export async function loadKot(restaurantId: string, id: string) {
  const k = await prisma.kot.findFirst({ where: { id, restaurantId }, include: kotInclude });
  return k ? serializeKot(k) : null;
}
