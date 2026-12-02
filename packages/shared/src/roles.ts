export const ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER', 'RIDER', 'CHEF'] as const;
export type Role = (typeof ROLES)[number];

/** Roles that sign in with email + password. The rest use a 4-digit PIN on a shared till. */
export const PASSWORD_ROLES: readonly Role[] = ['OWNER', 'MANAGER'];
