import { createMiddleware } from 'hono/factory';
import { sessionEmail } from './session';
import { UserSchema } from '@tact/shared';
import type { Env, Variables } from './env';
import { apiError } from './errors';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);

function isLoopback(requestUrl: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(requestUrl).hostname;
  } catch {
    return false;
  }
  const bare =
    hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1)
      : hostname;
  return LOOPBACK_HOSTS.has(bare.toLowerCase());
}

async function resolveIdentityEmail(request: Request, env: Env): Promise<string> {
  if (env.APP_ENV === 'development' && isLoopback(request.url)) {
    const devEmail = env.DEV_USER_EMAIL?.trim();
    if (!devEmail) {
      throw new Error('DEV_USER_EMAIL is not configured');
    }
    return devEmail;
  }

  return sessionEmail(request, env);
}

/**
 * Reusable Hono middleware for the `/api/*` surface. Resolves the caller
 * identity, normalizes and validates the email via the shared `UserSchema`,
 * and exposes it as the `email` context variable. Fails closed with a JSON
 * 401 otherwise.
 */
export const authMiddleware = createMiddleware<{
  Bindings: Env;
  Variables: Variables;
}>(async (c, next) => {
  let identity: string;
  try {
    identity = await resolveIdentityEmail(c.req.raw, c.env);
  } catch {
    return c.json(apiError('UNAUTHORIZED', 'Authentication required.'), 401);
  }

  const parsed = UserSchema.shape.email.safeParse(identity.trim().toLowerCase());
  if (!parsed.success) {
    return c.json(apiError('UNAUTHORIZED', 'Authentication required.'), 401);
  }

  c.set('email', parsed.data);
  await next();
});
