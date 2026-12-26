import { formatPaisa } from '@dine/shared';
import { tr } from '../lib/i18n';

/** Calls to the public API: no sign-in, nothing stored but what the guest asked for. */
export class GuestError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(tr(message));
  }
}

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/public${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new GuestError(
      body?.error?.message ?? 'Something went wrong. Please try again.',
      res.status,
      body?.error?.code,
    );
  return body as T;
}

export const send = <T>(path: string, data: unknown, method = 'POST') =>
  call<T>(path, { method, body: JSON.stringify(data) });

export const rupees = (paisa: number, symbol = '£') => formatPaisa(paisa, symbol);

export interface RestaurantInfo {
  name: string;
  slug: string;
  logoUrl: string | null;
  phone: string | null;
  address: string | null;
  currencySymbol: string;
  loyalty: {
    enabled: boolean;
    earnPaisaPerPoint: number;
    pointValuePaisa: number;
    tiers: { silverAt: number; goldAt: number; platinumAt: number };
  };
  qrMenuEnabled: boolean;
  qrOrderingEnabled: boolean;
  languages: boolean;
}
