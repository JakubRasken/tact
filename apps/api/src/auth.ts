import { createMiddleware } from 'hono/factory';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { UserSchema } from '@tact/shared';
import type { AuthEnv, Env, Variables } from './env';
import { apiError } from './errors';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0:0:0:0:0:0:0:1']);

const jwksCache = new Map<string, JWTVerifyGetKey>();

function getJwks(teamDomain: string): JWTVerifyGetKey {
  const cached = jwksCache.get(teamDomain);
  if (cached) {
    return cached;
  }
  // jose's remote JWK set caches keys internally and refetches on unknown kids.
  const jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
  jwksCache.set(teamDomain, jwks);
  return jwks;
}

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

async function verifyAccessJwt(request: Request, env: AuthEnv): Promise<string> {
  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim();
  const audience = env.ACCESS_AUD?.trim();
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  const headerEmail = request.headers.get('Cf-Access-Authenticated-User-Email');

  if (!teamDomain || !audience || !token || !headerEmail) {
    throw new Error('Missing Cloudflare Access credentials');
  }

  const { payload } = await jwtVerify(token, getJwks(teamDomain), {
    issuer: `https://${teamDomain}`,
    audience,
    algorithms: ['RS256'],
  });

  if (typeof payload.exp !== 'number') {
    throw new Error('Access token is missing the exp claim');
  }

  const claimEmail = typeof payload.email === 'string' ? payload.email.trim() : '';
  if (!claimEmail) {
    throw new Error('Access token has no email claim');
  }
  if (claimEmail.toLowerCase() !== headerEmail.trim().toLowerCase()) {
    throw new Error('Access email header does not match token');
  }

  return claimEmail;
}

/**
 * Resolve the authenticated identity email for a request.
 *
 * - Local development is allowed only with an explicit `APP_ENV=development`
 *   AND a loopback request host. In that case the identity comes solely from
 *   `DEV_USER_EMAIL`; any client-supplied identity headers are ignored.
 * - Everything else fails closed through Cloudflare Access JWT verification.
 */
async function resolveIdentityEmail(request: Request, env: AuthEnv): Promise<string> {
  if (env.APP_ENV === 'development' && isLoopback(request.url)) {
    const devEmail = env.DEV_USER_EMAIL?.trim();
    if (!devEmail) {
      throw new Error('DEV_USER_EMAIL is not configured');
    }
    return devEmail;
  }

  return verifyAccessJwt(request, env);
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
