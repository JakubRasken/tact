import { OverviewSchema } from '@tact/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { apiError } from '../errors';

export const agents = new Hono<AppEnv>();

const TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

agents.use('*', async (c, next) => {
  const token = c.env.HELICON_TOKEN?.trim();
  const owner = c.env.HELICON_OWNER_EMAIL?.trim().toLowerCase();
  if (!token || !owner) {
    return c.json(
      apiError('INTERNAL_ERROR', 'Helicon is not configured.'),
      503,
    );
  }
  if (c.get('email') !== owner) {
    return c.json(apiError('FORBIDDEN', 'Agents access is restricted.'), 403);
  }
  await next();
});

function hub(token: string, path: string, method: 'GET' | 'POST') {
  return fetch('https://helicon.jakubrasken.com' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token },
    // This Workers compatibility date rejects 'error'. Callers reject 3xx via response.ok.
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
  });
}

// The hub owns queue order. Reject oversized snapshots rather than hiding approvals.
async function readOverview(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 2 * 1024 * 1024) {
      void reader.cancel().catch(() => {});
      throw new Error('Oversized overview');
    }
    json += decoder.decode(value, { stream: true });
  }
  const parsed = OverviewSchema.safeParse(JSON.parse(json + decoder.decode()));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    console.warn('overview schema ' + issue?.path.join('.'));
    throw new Error('Invalid overview');
  }
  return parsed.data;
}

agents.get('/overview', async (c) => {
  try {
    const response = await hub(c.env.HELICON_TOKEN!.trim(), '/overview', 'GET');
    if (response.ok) {
      return c.json(await readOverview(response));
    }
    console.warn('overview upstream ' + response.status);
    void response.body?.cancel()?.catch(() => {});
  } catch {
    console.warn('overview failed');
  }
  return c.json(
    apiError('INTERNAL_ERROR', 'Cannot load Helicon overview.'),
    502,
  );
});

agents.post('/tasks/:id/approve', async (c) => {
  const id = c.req.param('id');
  if (!TASK_ID_PATTERN.test(id)) {
    return c.json(apiError('VALIDATION_ERROR', 'Invalid task ID.'), 400);
  }
  const contentType = c.req
    .header('Content-Type')
    ?.split(';', 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== 'application/json') {
    return c.json(apiError('FORBIDDEN', 'Invalid approval request.'), 403);
  }
  try {
    const response = await hub(
      c.env.HELICON_TOKEN!.trim(),
      '/tasks/' + id + '/approve',
      'POST',
    );
    void response.body?.cancel()?.catch(() => {});
    if (response.ok) return c.body(null, 204);
    if (response.status === 404) {
      return c.json(apiError('NOT_FOUND', 'Task not found.'), 404);
    }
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
