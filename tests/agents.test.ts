import { afterEach, expect, it, vi } from 'vitest';
import app from '../apps/api/src/index';

const env = {
  APP_ENV: 'development',
  DEV_USER_EMAIL: 'owner@example.com',
  HELICON_OWNER_EMAIL: 'owner@example.com',
  HELICON_TOKEN: 'fixture',
};

const request = (
  path: string,
  method = 'GET',
  bindings = env,
  headers: Record<string, string> = { 'Content-Type': 'application/json' },
) =>
  app.request(
    'http://localhost/api/agents/' + path,
    { method, headers },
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
    (await request('overview', 'GET', { ...env, HELICON_TOKEN: '   ' })).status,
  ).toBe(503);
  expect(
    (await request('overview', 'GET', { ...env, HELICON_OWNER_EMAIL: '' }))
      .status,
  ).toBe(503);
  expect(
    (await request('overview', 'GET', { ...env, HELICON_OWNER_EMAIL: '   ' }))
      .status,
  ).toBe(503);
  expect(
    (
      await request('tasks/test/approve', 'POST', {
        ...env,
        HELICON_TOKEN: '',
      })
    ).status,
  ).toBe(503);
  expect(
    (
      await request('overview', 'GET', {
        ...env,
        DEV_USER_EMAIL: 'other@example.com',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request('tasks/test/approve', 'POST', {
        ...env,
        DEV_USER_EMAIL: 'other@example.com',
      })
    ).status,
  ).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

it('matches owner email case-insensitively and trims token config', async () => {
  const data = {
    tasks: [],
    runners: [],
    generated_at: new Date().toISOString(),
  };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(data));
  vi.stubGlobal('fetch', fetch);

  const response = await request('overview', 'GET', {
    ...env,
    HELICON_OWNER_EMAIL: ' Owner@Example.com ',
    HELICON_TOKEN: ' fixture ',
  });
  expect(response.status).toBe(200);
  expect(fetch).toHaveBeenCalledWith(
    'https://helicon.jakubrasken.com/overview',
    expect.objectContaining({
      method: 'GET',
      redirect: 'manual',
      headers: { Authorization: 'Bearer fixture' },
    }),
  );
});

it('strips private fields at every level and handles quota edge cases', async () => {
  const now = new Date().toISOString();
  const resetAt = new Date(Date.now() + 3600_000).toISOString();
  const upstream = {
    generated_at: now,
    private: 'hidden',
    runners: [
      {
        name: 'mac-mini',
        last_heartbeat_at: now,
        stale: true,
        current_task_id: null,
        quota_checked_at: now,
        secret: 'runner-secret',
        quota: [
          {
            provider: 'claude',
            group: 'sonnet',
            window: '5h',
            remaining_percent: 0,
            reset_at: null,
            raw_headers: 'hidden',
          },
          {
            provider: 'commandcode',
            group: 'default',
            window: 'monthly',
            remaining_percent: 100,
          },
          {
            provider: 'codex',
            group: 'gpt',
            window: 'daily',
            remaining_percent: 42,
            reset_at: resetAt,
          },
        ],
      },
      {
        name: 'worker-empty',
        last_heartbeat_at: now,
        stale: false,
      },
    ],
    tasks: [
      {
        id: 'task_1-a',
        repo: 'jakup/tact',
        title: 'Audit agents',
        description: 'Inspect the queue',
        prompt_summary: 'Review pending jobs',
        created_at: now,
        agent: 'codex',
        profile: null,
        risk: 'low',
        status: 'queued',
        claimed_at: null,
        updated_at: now,
        pr_url: null,
        prompt: 'secret prompt',
        result_summary: 'secret result',
        logs: 'secret logs',
      },
    ],
  };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(upstream));
  vi.stubGlobal('fetch', fetch);

  const response = await request('overview');
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toEqual({
    generated_at: now,
    runners: [
      {
        name: 'mac-mini',
        last_heartbeat_at: now,
        stale: true,
        current_task_id: null,
        quota_checked_at: now,
        quota: [
          {
            provider: 'claude',
            group: 'sonnet',
            window: '5h',
            remaining_percent: 0,
            reset_at: null,
          },
          {
            provider: 'commandcode',
            group: 'default',
            window: 'monthly',
            remaining_percent: 100,
            reset_at: null,
          },
          {
            provider: 'codex',
            group: 'gpt',
            window: 'daily',
            remaining_percent: 42,
            reset_at: resetAt,
          },
        ],
      },
      {
        name: 'worker-empty',
        last_heartbeat_at: now,
        stale: false,
        current_task_id: null,
        quota_checked_at: null,
        quota: [],
      },
    ],
    tasks: [
      {
        id: 'task_1-a',
        repo: 'jakup/tact',
        title: 'Audit agents',
        description: 'Inspect the queue',
        prompt_summary: 'Review pending jobs',
        created_at: now,
        agent: 'codex',
        profile: null,
        risk: 'low',
        status: 'queued',
        claimed_at: null,
        updated_at: now,
        pr_url: null,
      },
    ],
  });
});

it('validates task IDs, content types, and fixed routes on approve', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ task: { prompt: 'hidden' } }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'secret conflict' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    .mockResolvedValueOnce(new Response('not found', { status: 404 }))
    .mockResolvedValueOnce(new Response('boom', { status: 500 }))
    .mockRejectedValueOnce(new Error('network timeout'));
  vi.stubGlobal('fetch', fetch);

  expect((await request('tasks/..%2Foverview/approve', 'POST')).status).toBe(
    400,
  );
  expect((await request('tasks/bad.id/approve', 'POST')).status).toBe(400);
  expect((await request('tasks/a%3Fb=1/approve', 'POST')).status).toBe(400);
  expect((await request('tasks/a%23frag/approve', 'POST')).status).toBe(400);
  expect(
    (await request(`tasks/${'a'.repeat(129)}/approve`, 'POST')).status,
  ).toBe(400);
  expect((await request('tasks/test/approve', 'POST', env, {})).status).toBe(
    403,
  );
  expect(
    (
      await request('tasks/test/approve', 'POST', env, {
        'Content-Type': 'text/plain',
      })
    ).status,
  ).toBe(403);
  expect((await request('tasks/test/merge', 'POST')).status).toBe(404);
  expect(fetch).not.toHaveBeenCalled();

  const approved = await request('tasks/task_1-a/approve', 'POST', env, {
    'Content-Type': 'application/json; charset=utf-8',
  });
  expect(approved.status).toBe(204);
  expect(await approved.text()).toBe('');
  expect(fetch).toHaveBeenLastCalledWith(
    'https://helicon.jakubrasken.com/tasks/task_1-a/approve',
    expect.objectContaining({
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: 'Bearer fixture' },
    }),
  );

  const conflict = await request('tasks/task_1-a/approve', 'POST');
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({
    error: { code: 'CONFLICT', message: 'Task is no longer queued.' },
  });

  const missing = await request('tasks/task_1-a/approve', 'POST');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({
    error: { code: 'NOT_FOUND', message: 'Task not found.' },
  });

  const failed = await request('tasks/task_1-a/approve', 'POST');
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Approval unconfirmed. Check the queue.',
    },
  });

  const errored = await request('tasks/task_1-a/approve', 'POST');
  expect(errored.status).toBe(502);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('rejects hub redirects without forwarding the token or replaying approval', async () => {
  const fetch = vi.fn(async () => Response.redirect('https://example.invalid/', 307));
  vi.stubGlobal('fetch', fetch);

  expect((await request('overview')).status).toBe(502);
  expect((await request('tasks/task_1-a/approve', 'POST')).status).toBe(502);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps upstream overview errors and malformed payloads private', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'secret stack' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    .mockResolvedValueOnce(Response.json({ unexpected: true }))
    .mockRejectedValueOnce(new Error('dns failure'));
  vi.stubGlobal('fetch', fetch);

  for (let i = 0; i < 3; i++) {
    const res = await request('overview');
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Cannot load Helicon overview.',
      },
    });
  }
});

it('accepts nullable quota_stale, null quota arrays, and partial bucket metadata', async () => {
  const now = new Date().toISOString();
  const upstream = {
    generated_at: now,
    runners: [
      {
        name: 'null-quota',
        last_heartbeat_at: now,
        stale: false,
        quota_stale: null,
        quota_checked_at: null,
        quota: null,
      },
      {
        name: 'partial-bucket',
        last_heartbeat_at: now,
        stale: false,
        quota_stale: false,
        quota_checked_at: now,
        quota: [
          {
            provider: 'codex',
            group: null,
            remaining_percent: 55,
          },
        ],
      },
    ],
    tasks: [],
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(upstream)));

  const response = await request('overview');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    generated_at: now,
    runners: [
      {
        name: 'null-quota',
        last_heartbeat_at: now,
        stale: false,
        current_task_id: null,
        quota_stale: null,
        quota_checked_at: null,
        quota: [],
      },
      {
        name: 'partial-bucket',
        last_heartbeat_at: now,
        stale: false,
        current_task_id: null,
        quota_stale: false,
        quota_checked_at: now,
        quota: [
          {
            provider: 'codex',
            group: '',
            window: '',
            remaining_percent: 55,
            reset_at: null,
          },
        ],
      },
    ],
    tasks: [],
  });
});

it('accepts a 2 MiB overview and rejects one byte more without truncating the queue', async () => {
  const snapshot = { generated_at: new Date().toISOString(), runners: [], tasks: [] };
  const exact = JSON.stringify(snapshot).padEnd(2 * 1024 * 1024);
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(exact))
    .mockResolvedValueOnce(new Response(exact + ' ')));
  expect(await (await request('overview')).json()).toEqual(snapshot);
  expect((await request('overview')).status).toBe(502);
});
