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
