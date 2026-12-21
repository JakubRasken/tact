import { ApiErrorSchema } from '@tact/shared';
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
    const parsed = ApiErrorSchema.safeParse(data);
    if (!parsed.success) throw new Error('Unable to reach Tact.');
    const { message, fields } = parsed.data.error;
    throw new Error(Object.values(fields ?? {}).flat()[0] ?? message);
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
