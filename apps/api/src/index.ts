import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import type { User } from '@tact/shared';
import { users } from './db/schema';
import type { Env, Variables } from './env';
import { authMiddleware } from './auth';
import { apiError } from './errors';

type AppEnv = { Bindings: Env; Variables: Variables };

const cacheControl = createMiddleware<AppEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const app = new Hono<AppEnv>();

app.use('/api', cacheControl);
app.use('/api/*', cacheControl);
app.use('/api', authMiddleware);
app.use('/api/*', authMiddleware);

app.get('/api/me', async (c) => {
  const email = c.get('email');

  try {
    const db = drizzle(c.env.DB);
    const existing = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    let row = existing[0];

    if (!row) {
      const inserted = await db
        .insert(users)
        .values({
          id: crypto.randomUUID(),
          email,
          createdAt: new Date().toISOString(),
        })
        .onConflictDoNothing()
        .returning();
      row =
        inserted[0] ??
        (await db.select().from(users).where(eq(users.email, email)).limit(1))[0];
    }

    if (!row) {
      return c.json(apiError('INTERNAL_ERROR', 'Unable to load account.'), 500);
    }

    const user: User = {
      id: row.id,
      email: row.email,
      createdAt: row.createdAt,
    };
    return c.json(user, 200);
  } catch {
    return c.json(apiError('INTERNAL_ERROR', 'Unable to load account.'), 500);
  }
});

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
