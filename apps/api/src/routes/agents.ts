import { OverviewSchema } from '@tact/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { apiError } from '../errors';

export const agents = new Hono<AppEnv>();

agents.use('*', async (c, next) => {
  if (!c.env.HELICON_TOKEN || !c.env.HELICON_OWNER_EMAIL?.trim()) {
    return c.json(
      apiError('INTERNAL_ERROR', 'Helicon is not configured.'),
      503,
    );
  }
  if (c.get('email') !== c.env.HELICON_OWNER_EMAIL.trim().toLowerCase()) {
    return c.json(apiError('FORBIDDEN', 'Agents access is restricted.'), 403);
  }
  await next();
});

function hub(token: string, path: string, method: 'GET' | 'POST') {
  return fetch('https://helicon.jakubrasken.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
}

agents.get('/overview', async (c) => {
  try {
    const response = await hub(c.env.HELICON_TOKEN!, '/overview', 'GET');
    if (response.ok) {
      return c.json(OverviewSchema.parse(await response.json()));
    }
  } catch {
    /* Keep upstream errors private. */
  }
  return c.json(
    apiError('INTERNAL_ERROR', 'Cannot load Helicon overview.'),
    502,
  );
});

agents.post('/tasks/:id/approve', async (c) => {
  const id = c.req.param('id');
  if (
    !/^[\w-]{1,128}$/.test(id) ||
    c.req.header('Content-Type') !== 'application/json'
  ) {
    return c.json(apiError('FORBIDDEN', 'Invalid approval request.'), 403);
  }
  try {
    const response = await hub(
      c.env.HELICON_TOKEN!,
      '/tasks/' + id + '/approve',
      'POST',
    );
    if (response.ok) return c.body(null, 204);
    if (response.status === 409) {
      return c.json(apiError('CONFLICT', 'Task is no longer queued.'), 409);
    }
  } catch {
    /* Never retry a mutation automatically. */
  }
  return c.json(
    apiError('INTERNAL_ERROR', 'Approval unconfirmed. Check the queue.'),
    502,
  );
});
