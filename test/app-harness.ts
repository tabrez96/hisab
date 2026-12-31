import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach } from 'vitest';
import { buildApp } from '../server/app.ts';
import { ORIGIN, config, store, syncer } from './harness.ts';

/* The whole server on top of harness.ts, with a stand-in for Google sign-in. */

export let app: FastifyInstance;
export let revoked: string[];

beforeEach(async () => {
  revoked = [];
  app = await buildApp({ config, store, syncer, demoLogin: () => store.findOrCreateUser('sub-1', 'a@example.com'), revokeToken: async (t) => (revoked.push(t), true) });
});
afterEach(() => app.close());

export const VERIFIER = 'a'.repeat(50);
export const hash = (s: string): string => createHash('sha256').update(s).digest('base64url');
/** The code the browser hands to the app, read from the page that opens it. */
export async function appCode(purpose = 'login'): Promise<string> {
  const { body } = await app.inject(`/auth/app?purpose=${purpose}&challenge=${hash(VERIFIER)}`);
  return new URL(body.match(/href="(hisab:[^"]+)"/)![1]!.replaceAll('&#38;', '&')).searchParams.get('code')!;
}
/** Signs in as the app does. */
export async function signIn(): Promise<Record<string, string>> {
  const { token } = (await app.inject({ method: 'POST', url: '/auth/app/token', payload: { code: await appCode(), verifier: VERIFIER } })).json();
  return { authorization: `Bearer ${token}` };
}
/** Signs in as a browser does on its way to approve a chatbot. */
export async function browser(): Promise<Record<string, string>> {
  const c = (await app.inject('/auth/login?next=%2Foauth%2Fauthorize%3Fx')).cookies[0]!;
  return { cookie: `${c.name}=${c.value}`, origin: ORIGIN };
}
