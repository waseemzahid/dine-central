import { useSession } from './session';
import { tr } from './i18n';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(tr(message));
  }
}

let refreshing: Promise<boolean> | null = null;

/** Swaps the refresh token for a new pair. Parallel 401s share one refresh call. */
async function refreshTokens(): Promise<boolean> {
  // Another tab may already have refreshed: use its tokens rather than spend ours again.
  const before = useSession.getState().session?.accessToken;
  await useSession.persist.rehydrate();
  const session = useSession.getState().session;
  if (!session) return false;
  if (session.accessToken !== before) return true;
  refreshing ??= fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) return false;
      useSession.getState().setTokens(await res.json());
      return true;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const token = useSession.getState().session?.accessToken;
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });

  if (res.status === 401 && token && retry) {
    if (await refreshTokens()) return api<T>(path, init, false);
    useSession.getState().clear();
  }
  if (res.status === 204) return undefined as T;

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.message ?? res.statusText, body?.error?.code);
  }
  return body as T;
}

/** Saves a file from the API (a report). It needs the sign-in token, so a plain link will not do. */
export async function download(path: string, retry = true): Promise<void> {
  const token = useSession.getState().session?.accessToken;
  const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry && (await refreshTokens())) return download(path, false);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body?.error?.message ?? 'The file could not be made');
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download =
    /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'report';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const post = <T>(path: string, data: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(data) });

export const patch = <T>(path: string, data: unknown) =>
  api<T>(path, { method: 'PATCH', body: JSON.stringify(data) });

export const del = (path: string) => api<void>(path, { method: 'DELETE' });

/** Sends a photo as the raw request body; the server checks its bytes and returns its URL. */
export const uploadImage = (file: File) =>
  api<{ url: string }>('/menu/images', {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': file.type },
  });
