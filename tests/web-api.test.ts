import { ApiErrorSchema } from '@tact/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../apps/web/src/lib/api';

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
