import { importTrello } from './routes/trello';
import { limitLogin, login, logout } from './session';
import { agents } from './routes/agents';
import { detailRoutes } from './routes/details';
import { attachmentRoutes } from './routes/attachments';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from './env';
import { authMiddleware } from './auth';
import { apiError } from './errors';
import { getDb } from './db/client';
import { getOrCreateUser } from './db/users';
import { boardRoutes } from './routes/boards';
import { listRoutes } from './routes/lists';
import { cardRoutes } from './routes/cards';
import { memberRoutes } from './routes/members';
import { searchRoutes } from './routes/search';

const cacheControl = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'DENY');
  // Attachment responses already carry restrictive content and sandbox policies.
  if (!c.res.headers.has('Content-Security-Policy')) {
    c.header('Content-Security-Policy', "frame-ancestors 'none'");
  }
});

app.use('/api/*', cacheControl);
app.post('/api/auth/login', limitLogin, login);
app.use('/api/*', authMiddleware);
app.post('/api/auth/logout', logout);

app.get('/api/me', async (c) => {
  try {
    const db = getDb(c.env);
    const user = await getOrCreateUser(db, c.get('email'));
    return c.json(user, 200);
  } catch {
    return c.json(apiError('INTERNAL_ERROR', 'Unable to load account.'), 500);
  }
});

app.route('/api/agents', agents);
app.post('/api/imports/trello', importTrello);
app.route('/api', boardRoutes);
app.route('/api', listRoutes);
app.route('/api', cardRoutes);
app.route('/api', detailRoutes);
app.route('/api', attachmentRoutes);
app.route('/api', memberRoutes);
app.route('/api', searchRoutes);

app.notFound((c) => {
  const { pathname } = new URL(c.req.url);
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return c.json(apiError('NOT_FOUND', 'Not found.'), 404);
  }
  return c.text('Not Found', 404);
});

app.onError((_err, c) => {
  c.header('Cache-Control', 'private, no-store');
  return c.json(apiError('INTERNAL_ERROR', 'Something went wrong.'), 500);
});

export default app;
