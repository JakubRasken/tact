import { afterEach, expect, it, vi } from 'vitest';
import app from '../apps/api/src/index';
const env = {
  APP_ENV: 'development',
  DEV_USER_EMAIL: 'owner@example.com',
  HELICON_OWNER_EMAIL: 'owner@example.com',
  HELICON_TOKEN: 'fixture',
};
const request = (path: string, method = 'GET', bindings = env) =>
  app.request(
    'http://localhost/api/agents/' + path,
    { method, headers: { 'Content-Type': 'application/json' } },
    bindings,
  );
afterEach(() => {
  vi.unstubAllGlobals();
});
it('fails closed without configuration or owner identity', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(
    (await request('overview', 'GET', { ...env, HELICON_TOKEN: '' })).status,
  ).toBe(503);
  expect(
    (
      await request('overview', 'GET', {
        ...env,
        DEV_USER_EMAIL: 'other@example.com',
      })
    ).status,
  ).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});
it('filters the overview and keeps approval responses private', async () => {
  const data = {
    tasks: [],
    runners: [],
    generated_at: new Date().toISOString(),
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...data, private: 'hidden' }))
    .mockResolvedValueOnce(Response.json({ task: { prompt: 'hidden' } }));
  vi.stubGlobal('fetch', fetch);
  const response = await request('overview');
  expect(await response.json()).toEqual(data);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect((await request('tasks/test/approve', 'POST')).status).toBe(204);
  expect(fetch).toHaveBeenLastCalledWith(
    'https://helicon.jakubrasken.com/tasks/test/approve',
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: 'Bearer fixture' },
    }),
  );
  expect((await request('tasks/test/merge', 'POST')).status).toBe(404);
  expect(fetch).toHaveBeenCalledTimes(2);
});
