import { afterEach, expect, it, vi } from 'vitest';
import { AccessError, api, client } from '../apps/web/src/lib/api';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [400, 'VALIDATION_ERROR', 'Invalid input. Check your entries.'],
  [403, 'FORBIDDEN', 'You do not have permission for this action.'],
  [500, 'INTERNAL_ERROR', 'Unable to reach Tact.'],
] as const)('does not expose server diagnostics on HTTP %i', async (status, code, expected) => {
  const message = 'Bearer private-token at server.ts:42';
  const error = { code, message, fields: { title: [message] } };
  vi.stubGlobal('fetch', async () => Response.json({ error }, { status }));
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

it('retains the network error type without exposing fetch diagnostics', async () => {
  const failure = new TypeError('Network unavailable');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
  await expect(api('/boards')).rejects.toMatchObject({ name: 'TypeError', message: 'Unable to reach Tact.' });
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

it.each([
  ['PATCH', '/cards/c', { title: 'Edited' }],
  ['POST', '/cards/c/comments', { body: 'Draft' }],
  ['POST', '/cards/c/attachments', new FormData()],
] as const)('reports expiry once for %s %s', async (method, path, body) => {
  if (body instanceof FormData) body.set('file', new File(['x'], 'test.txt'));
  const fetch = vi.fn(async () => new Response('<html>Denied</html>', { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  const mutation = client.getMutationCache().build(client, {
    mutationFn: () => api(path, method, body),
  });
  const result = mutation.execute(undefined);
  await expect(result).rejects.toBeInstanceOf(AccessError);
  await expect(result).rejects.toMatchObject({
    message: 'Sign in again. Copy any unsaved text before reloading.',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api' + path, expect.objectContaining({
    method, body: body instanceof FormData ? body : JSON.stringify(body),
  }));
});

it('rejects an expired search instead of returning empty results or server text', async () => {
  const fetch = vi.fn(async () => Response.json({
    error: { code: 'UNAUTHORIZED', message: 'Internal details' },
  }, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  const result = client.fetchInfiniteQuery({
    queryKey: ['search', 'card'],
    initialPageParam: 0,
    getNextPageParam: () => undefined,
    queryFn: ({ pageParam }) => api('/search?q=card&offset=' + pageParam),
  });
  await expect(result).rejects.toBeInstanceOf(AccessError);
  await expect(result).rejects.toMatchObject({
    message: 'Sign in again. Copy any unsaved text before reloading.',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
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
  expect(source('board/move.ts')).toMatch(
    /error instanceof AccessError\s*\? undefined\s*: cache.invalidateQueries/,
  );
});

it.each([
  { error: null },
  { error: { message: 'Missing code' } },
  { error: { code: 'VALIDATION_ERROR', message: 42 } },
  { error: { code: 'UNKNOWN', message: 'private-token' } },
])('uses a safe fallback for unrecognized errors %j', async (data) => {
  vi.stubGlobal('fetch', async () => Response.json(data, { status: 400 }));
  await expect(api('/boards')).rejects.toThrow(new Error('Unable to reach Tact.'));
});

it('reassembles split lists, card details, archives and array pages', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const [first, next, expected] of [
    [[1], [2], [1, 2]],
    [{ lists: [{ id: 'a', cards: [1] }] },
      { lists: [{ id: 'a', cards: [2] }, { id: 'b', cards: [] }] },
      { lists: [{ id: 'a', cards: [1, 2] }, { id: 'b', cards: [] }] }],
    [{ lists: [1], cards: [] }, { lists: [], cards: [2] }, { lists: [1], cards: [2] }],
    [{ comments: [1], assigneeIds: ['a'] }, { comments: [2], assigneeIds: ['a', 'b'] },
      { comments: [1, 2], assigneeIds: ['a', 'b'] }],
  ]) {
    fetch.mockResolvedValueOnce(Response.json(first, { headers: { 'X-Next-Offset': '90' } }))
      .mockResolvedValueOnce(Response.json(next));
    expect(await api('/boards?archived=true')).toEqual(expected);
    expect(fetch).toHaveBeenLastCalledWith('/api/boards?archived=true&offset=90', expect.anything());
  }
});

it.each(['/lists/l/cards', '/cards/c/comments', '/boards/b/lists', '/boards/b/labels',
  '/cards/c/checklists', '/cards/c/checklist'])(
  'shares overlapping submits and retries a lost response with the same key for %s',
  async path => {
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockImplementation(async () => Response.json({ id: 'created' }));
    vi.stubGlobal('fetch', fetch);
    const submit = () => api(path, 'POST', { title: 'Test' });
    await Promise.all([submit(), submit()]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const key = (i: number) => fetch.mock.calls[i]![1].headers['Idempotency-Key'];
    expect(key(0)).toBeTruthy();
    expect(key(1)).toBe(key(0));
    await submit();
    expect(key(2)).not.toBe(key(0));
  },
);

it.each(['/boards', '/cards/c/copy', '/lists/l/copy', '/cards/c/attachments'])(
  'does not retry unprotected POST %s after a transport failure',
  async path => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    await expect(api(path, 'POST', {})).rejects.toThrow('Unable to reach Tact.');
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
