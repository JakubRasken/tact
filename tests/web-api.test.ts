import { ApiErrorSchema } from '@tact/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { AccessError, api, client } from '../apps/web/src/lib/api';

afterEach(() => vi.unstubAllGlobals());

const base = { code: 'VALIDATION_ERROR', message: 'Invalid input.' };

it.each([
  { error: base },
  { error: { ...base, fields: { title: [], body: ['First', 'Second'] } } },
  { error: { ...base, fields: { title: ['First'], body: [42] } } },
  { error: { ...base, fields: [] } },
  { error: { message: 'Missing code' } },
  { error: null },
])('matches the shared error contract for %j', async (data) => {
  vi.stubGlobal('fetch', async () => Response.json(data, { status: 400 }));
  const parsed = ApiErrorSchema.safeParse(data);
  const expected = parsed.success
    ? Object.values(parsed.data.error.fields ?? {}).flat()[0] ?? parsed.data.error.message
    : 'Unable to reach Tact.';
  await expect(api('/boards')).rejects.toThrow(new Error(expected));
});

it('accepts an empty board collection', async () => {
  vi.stubGlobal('fetch', async () => Response.json([]));
  await expect(api('/boards')).resolves.toEqual([]);
});

it('accepts a 204 without a JSON body', async () => {
  vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
  await expect(api('/boards/b/members/u', 'DELETE')).resolves.toBeUndefined();
});

it.each([
  [200, ''],
  [200, '{'],
  [200, 'null'],
  [502, '<html>Bad gateway</html>'],
] as const)('rejects unusable HTTP %i body %j', async (status, body) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
  await expect(api('/boards')).rejects.toThrow(new Error('Unable to reach Tact.'));
});

it('propagates a network failure before a response arrives', async () => {
  const failure = new TypeError('Network unavailable');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
  await expect(api('/boards')).rejects.toBe(failure);
});

it.each([401, 403])('keeps cached data and stops after each HTTP %i failure', async (status) => {
  const fetch = vi.fn(async () => new Response('<html>Denied</html>', { status }));
  vi.stubGlobal('fetch', fetch);
  const queryKey = ['board', 'draft-' + status];
  const board = { id: 'b' };
  client.setQueryData(queryKey, board);
  try {
    for (const count of [1, 2]) {
      await expect(client.fetchQuery({
        queryKey,
        queryFn: () => api('/boards/b'),
      })).rejects.toThrow(AccessError);
      expect(fetch).toHaveBeenCalledTimes(count);
      expect(client.getQueryState(queryKey)?.fetchStatus).toBe('idle');
      expect(client.getQueryData(queryKey)).toBe(board);
      expect(client.getQueryState(queryKey)?.error?.message).toContain(
        status === 401 ? 'Copy any unsaved text' : 'permission',
      );
    }
  } finally {
    client.removeQueries({ queryKey });
  }
});

it('preserves the API permission reason on a rejected write without retrying', async () => {
  const message = 'Only owners can manage board members.';
  const fetch = vi.fn(async () =>
    Response.json({ error: { code: 'FORBIDDEN', message } }, { status: 403 }),
  );
  vi.stubGlobal('fetch', fetch);
  const mutation = client.getMutationCache().build(client, {
    mutationFn: () => api('/boards/b/members', 'POST', {}),
  });
  await expect(mutation.execute(undefined)).rejects.toThrow(message);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('stops polling and follow-up refreshes after access errors', async () => {
  const { readFileSync } = await import('node:fs');
  const source = (path: string) =>
    readFileSync(new URL('../apps/web/src/' + path, import.meta.url), 'utf8');
  expect(source('Agents.tsx')).toContain('state.error instanceof AccessError ? false');
  expect(source('Agents.tsx')).toContain('if (error instanceof AccessError) return');
  expect(source('board/BoardCanvas.tsx')).toMatch(
    /error instanceof AccessError\s*\? undefined\s*: cache.invalidateQueries/,
  );
});
