import {
  QueryClient,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { boardQueryKey } from '../board/keys';

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Match ApiErrorSchema without pulling the schema runtime into the browser.
function apiErrorMessage(data: unknown): string | undefined {
  if (!isRecord(data) || !isRecord(data.error)) return;
  const { code, message, fields } = data.error;
  if (typeof code !== 'string' || typeof message !== 'string') return;
  if (fields === undefined) return message;
  if (!isRecord(fields)) return;

  let first: string | undefined;
  for (const errors of Object.values(fields)) {
    if (!Array.isArray(errors) || !errors.every((e) => typeof e === 'string'))
      return;
    first ??= errors[0];
  }
  return first ?? message;
}

export class AccessError extends Error {}

export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const multipart = body instanceof FormData;
  const res = await fetch('/api' + path, {
    method,
    headers:
      multipart || body === undefined
        ? {}
        : { 'Content-Type': 'application/json' },
    body: multipart ? body : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (res.status === 401)
    throw new AccessError('Sign in again. Copy any unsaved text before reloading.');
  if (res.status === 403)
    throw new AccessError(
      apiErrorMessage(data) || 'You do not have permission for this action.',
    );
  if (!res.ok || !data) {
    throw new Error(apiErrorMessage(data) ?? 'Unable to reach Tact.');
  }
  return data as T;
}
type Change = { path: string; body: unknown; method: 'POST' | 'PATCH' };
export function useChange(boardId?: string) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body, method }: Change) =>
      api<{ id: string } | undefined>(path, method, body),
    onSuccess: async (_, { path }) => {
      const keys: (readonly string[])[] = [];
      if (/^\/boards(\/[^/]+)?$/.test(path)) keys.push(['boards']);
      if (boardId && path !== '/boards') keys.push(boardQueryKey(boardId));
      await Promise.all(
        keys.map((queryKey) => cache.invalidateQueries({ queryKey })),
      );
    },
  });
}
