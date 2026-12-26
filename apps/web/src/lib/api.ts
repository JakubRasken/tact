import {
  QueryClient,
  useQueryClient,
  useMutation,
} from '@tanstack/react-query';
import { boardQueryKey } from '../board/keys';

function parseApiErrorMessage(data: unknown): string | undefined {
  if (!data || typeof data !== 'object' || !('error' in data)) return undefined;
  const err = (data as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return undefined;
  const { message, fields } = err as {
    message?: unknown;
    fields?: Record<string, unknown>;
  };
  if (fields && typeof fields === 'object') {
    for (const val of Object.values(fields)) {
      if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
    }
  }
  return typeof message === 'string' && message.length > 0 ? message : undefined;
}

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
  if (!res.ok || !data) {
    const msg = parseApiErrorMessage(data);
    throw new Error(msg ?? 'Unable to reach Tact.');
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
