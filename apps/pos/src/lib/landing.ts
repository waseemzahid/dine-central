import type { Role } from '@dine/shared';

/**
 * Where each role starts after signing in on the one shared sign-in page.
 * Owners and managers can still open the till and kitchen from the back office sidebar.
 */
export function landingFor(role: Role): string {
  if (role === 'OWNER' || role === 'MANAGER') return '/manage/';
  if (role === 'CHEF') return '/kitchen';
  if (role === 'RIDER') return '/rider';
  return '/pos';
}
