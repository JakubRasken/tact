import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import app from '../apps/api/src/index';

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

it('applies security headers to every static asset and SPA path', () => {
  const file = new URL('../apps/web/public/_headers', import.meta.url);
  const [pattern, ...rules] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  expect(pattern).toBe('/*');
  for (const [name, value] of Object.entries(headers)) {
    expect(rules).toContain(`  ${name}: ${value}`);
  }
});

it.each([
  ['/api/me', 401, {}],
  ['/api/missing', 404, { APP_ENV: 'development', DEV_USER_EMAIL: 'test@example.com' }],
] as const)('protects %s responses', async (path, status, env) => {
  const response = await app.request(`http://localhost${path}`, {}, env);
  expect(response.status).toBe(status);
  expect(response.headers.has('Set-Cookie')).toBe(false);
  for (const [name, value] of Object.entries(headers)) {
    expect(response.headers.get(name)).toBe(value);
  }
});
