import type { Role } from './roles.js';

/**
 * What each role may do (Day 26). The owner can do everything and edits the rest in the back
 * office (Staff → Permissions); the defaults here are used until they change something.
 *
 *  - kind 'approve': anyone on the till can ask for it. A role that has the permission just does
 *    it; everybody else needs the PIN of someone who has it.
 *  - kind 'access': without it the action is not offered at all.
 */
export const PERMISSIONS = [
  {
    key: 'discount.apply',
    group: 'Orders and bills',
    kind: 'approve',
    label: 'Give a discount',
    hint: 'On any order, flat or percent',
    roles: ['MANAGER', 'CASHIER', 'WAITER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'order.void',
    group: 'Orders and bills',
    kind: 'approve',
    label: 'Void food the kitchen has',
    hint: 'A line already sent, or a whole order',
    roles: ['MANAGER', 'CASHIER', 'WAITER'],
    defaults: ['MANAGER', 'CASHIER'],
  },
  {
    key: 'bill.reopen',
    group: 'Orders and bills',
    kind: 'approve',
    label: 'Reopen a printed bill',
    hint: 'The old bill number is cancelled, never reused',
    roles: ['MANAGER', 'CASHIER', 'WAITER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'payment.take',
    group: 'Money',
    kind: 'access',
    label: 'Take payments',
    hint: 'Settle bills, deposits and rider cash',
    roles: ['MANAGER', 'CASHIER', 'WAITER'],
    defaults: ['MANAGER', 'CASHIER'],
  },
  {
    key: 'bill.refund',
    group: 'Money',
    kind: 'approve',
    label: 'Refund money',
    hint: 'Paid bills and booking deposits',
    roles: ['MANAGER', 'CASHIER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'drawer.manage',
    group: 'Money',
    kind: 'access',
    label: 'Run the cash drawer',
    hint: 'Open, pay in or out, count and close',
    roles: ['MANAGER', 'CASHIER', 'WAITER'],
    defaults: ['MANAGER', 'CASHIER'],
  },
  {
    key: 'rider.short',
    group: 'Money',
    kind: 'approve',
    label: 'Accept less cash from a rider',
    hint: 'The difference is written down with their name',
    roles: ['MANAGER', 'CASHIER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'menu.soldOut',
    group: 'Menu and kitchen',
    kind: 'access',
    label: 'Mark dishes sold out',
    hint: 'And back on again',
    roles: ['MANAGER', 'CASHIER', 'WAITER', 'CHEF'],
    defaults: ['MANAGER', 'CASHIER', 'CHEF'],
  },
  {
    key: 'menu.edit',
    group: 'Back office',
    kind: 'access',
    label: 'Change the menu and prices',
    hint: 'Dishes, sizes, add-ons and deals',
    roles: ['MANAGER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'inventory.manage',
    group: 'Back office',
    kind: 'access',
    label: 'Inventory, recipes and buying',
    hint: 'Includes what dishes cost',
    roles: ['MANAGER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'staff.manage',
    group: 'Back office',
    kind: 'access',
    label: 'Staff, roster and attendance',
    hint: 'Only the owner can change managers and permissions',
    roles: ['MANAGER'],
    defaults: ['MANAGER'],
  },
  {
    key: 'reports.view',
    group: 'Back office',
    kind: 'access',
    label: 'Sales, reports and activity log',
    hint: 'Dashboard, day closing, revenue and who voided what',
    roles: ['MANAGER'],
    defaults: ['MANAGER'],
  },
] as const satisfies readonly {
  key: string;
  group: string;
  kind: 'approve' | 'access';
  label: string;
  hint: string;
  /** Roles the owner can give it to. The owner always has it. */
  roles: readonly Role[];
  defaults: readonly Role[];
}[];

export type Permission = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key) as [Permission, ...Permission[]];

/** One changed cell of the matrix. */
export interface PermissionRule {
  role: Role;
  permission: string;
  allowed: boolean;
}

/** Whether a role may do something, given what the owner changed (nothing: the defaults). */
export function roleCan(role: Role, key: Permission, rules: readonly PermissionRule[] = []) {
  if (role === 'OWNER') return true;
  const p = PERMISSIONS.find((x) => x.key === key)!;
  if (!(p.roles as readonly Role[]).includes(role)) return false;
  const rule = rules.find((r) => r.role === role && r.permission === key);
  return rule ? rule.allowed : (p.defaults as readonly Role[]).includes(role);
}
