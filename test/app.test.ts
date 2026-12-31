import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../server/app.ts';
import { Store } from '../server/db.ts';
import { sample } from '../server/samples.ts';
import { VERIFIER, app, appCode, browser, hash, revoked, signIn } from './app-harness.ts';
import { TOKEN, config, dir, failGmail, logs, newUser, receive, reopenStore, store, syncer } from './harness.ts';

describe('privacy', () => {
  it('encrypts each database, under a key that is not beside it', async () => {
    await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK')]);
    store.close();
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) {
      const bytes = readFileSync(join(f.parentPath, f.name)).toString('latin1');
      for (const text of ['SQLite format 3', 'BOOKNOOK', 'a@example.com', TOKEN]) expect(bytes).not.toContain(text);
    }
    expect(() => new Store(dir, randomBytes(32))).toThrow();
    reopenStore();
  });
  it('shows a person only their own data', async () => {
    await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK')], 'sub-other');
    const headers = await signIn();
    expect((await app.inject({ url: '/api/transactions?currency=INR', headers })).json().total).toBe(0);
  });
  it('wipes everything when an account is deleted', async () => {
    await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK')]);
    const headers = await signIn();
    const { user } = newUser();
    const path = join(dir, 'users', `${user.id}.db`);
    expect(existsSync(path)).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: '/api/account', headers })).json()).toEqual({ revoked: true });
    expect(revoked).toEqual([TOKEN]);
    expect(readdirSync(join(dir, 'users'))).toEqual([]);
    expect(store.userIds()).toEqual([]);
    expect(store.control.prepare('SELECT count(*) FROM sessions').pluck().get()).toBe(0);
    expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(401);
    await syncer.sync(user.id);
    expect(existsSync(path)).toBe(false);
  });
  it('says so when a Gmail being disconnected as the account is deleted keeps its access', async () => {
    const headers = await signIn();
    for (const first of ['/api/gmail/a@example.com', '/api/account']) {
      const mine = first === '/api/account' ? await signIn() : headers;
      newUser();
      const answers: ((ok: boolean) => void)[] = [];
      const slow = await buildApp({ config, store, syncer, revokeToken: () => new Promise((done) => answers.push(done)) });
      const stop = vi.spyOn(syncer, 'stop');
      const urls = ['/api/gmail/a@example.com', '/api/account'];
      if (first === '/api/account') urls.reverse();
      const calls = [];
      for (const url of urls) {
        calls.push(slow.inject({ method: 'DELETE', url, headers: mine }).then((r) => [url, r.json()] as const));
        await vi.waitFor(() => expect(answers.length + stop.mock.calls.length).toBeGreaterThanOrEqual(calls.length));
      }
      const refuse = setInterval(() => answers.forEach((done) => done(false)), 5);
      const results = Object.fromEntries(await Promise.all(calls));
      clearInterval(refuse);
      expect(results['/api/account']).toEqual({ revoked: false });
      stop.mockRestore();
      await slow.close();
    }
  });
  it('writes no tokens, email text or search text to the logs', async () => {
    const headers = await signIn();
    failGmail(new Error(`failed with ${TOKEN} for BOOKNOOK`));
    await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK')]);
    failGmail(null);
    await receive([]);
    await app.inject({ url: '/api/transactions?currency=INR&search=BOOKNOOK', headers });
    await app.inject({ url: '/auth/callback?code=CODE-SECRET&state=x' });
    const text = logs.join('\n');
    expect(text).toContain('mailbox_sync_failed');
    expect(text).toContain('/api/transactions');
    expect(text).not.toMatch(/SECRET|BOOKNOOK|example\.com|1,?645|CODE/);
    expect(text).not.toContain(headers.authorization!.split(' ')[1]);
  });
  it('gives the app nothing without the secret it started with', async () => {
    const code = await appCode();
    const attempt = (payload: object) => app.inject({ method: 'POST', url: '/auth/app/token', payload });
    expect((await attempt({ code, verifier: 'b'.repeat(50) })).statusCode).toBe(400);
    expect((await attempt({ code: `${code}x`.slice(2), verifier: VERIFIER })).statusCode).toBe(400);
    const headers = await signIn();
    expect((await app.inject({ method: 'POST', url: '/api/gmail', headers, payload: { code, verifier: VERIFIER } })).statusCode).toBe(400);
  });
  it('answers the app API only to the app, never to a browser cookie', async () => {
    const web = await browser();
    expect((await app.inject({ url: '/api/state', headers: web })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/state', headers: { authorization: `Bearer ${web.cookie!.split('=')[1]}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: '/api/account' })).statusCode).toBe(401);
    const headers = await signIn();
    expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(200);
    await app.inject({ method: 'POST', url: '/api/logout', headers });
    expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(401);
  });
  it('saves a category\'s name and limits, as often as it is asked', async () => {
    const headers = await signIn();
    const state = async () => (await app.inject({ url: '/api/state', headers })).json();
    const { id } = (await state()).categories.find((c: { name: string }) => c.name === 'Fuel');
    for (const name of ['Petrol', 'Petrol', 'Fuel']) {
      expect((await app.inject({ method: 'PUT', url: `/api/categories/${id}`, headers, payload: { name } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'PUT', url: `/api/categories/${id}/limit`, headers, payload: { currency: 'AED', amount: 50 } })).statusCode).toBe(200);
      const after = await state();
      expect(after.categories.find((c: { id: number }) => c.id === id).name).toBe(name);
      expect(after.limits).toEqual([{ categoryId: id, category: name, currency: 'AED', amount: 50 }]);
    }
  });
  it('sends a browser only to its own consent page', async () => {
    expect((await app.inject('/auth/login?next=https%3A%2F%2Fevil.example')).headers.location).toBe('/');
  });
});

describe('signing in through Google', () => {
  it('signs in, then connects a Gmail only to the account that asked', async () => {
    const real = await buildApp({ config: { ...config, allowedEmails: new Set(['a@example.com']) }, store, syncer, revokeToken: async (t) => (revoked.push(t), t !== 'late-keep') });
    let nonce = '';
    let before = async (_answer: 'token' | 'address'): Promise<unknown> => undefined;
    let email = 'a@example.com';
    let refresh: string | undefined = TOKEN;
    const scope = 'https://www.googleapis.com/auth/gmail.readonly';
    vi.stubGlobal('fetch', async (url: string | URL) => {
      const answer = String(url).includes('/token') ? 'token' : 'address';
      await before(answer);
      if (answer === 'address') return Response.json({ emailAddress: 'alerts@example.com' });
      const claims = { iss: 'https://accounts.google.com', aud: 'id', nonce, exp: Date.now() / 1000 + 60, sub: email, email, email_verified: true };
      return Response.json({ access_token: 'at', refresh_token: refresh, scope, id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` });
    });
    try {
      const trip = async (purpose: string, answer = 'code=g') => {
        const start = await real.inject(`/auth/app?purpose=${purpose}&challenge=${hash(VERIFIER)}`);
        const google = new URL(start.headers.location as string);
        nonce = google.searchParams.get('nonce') ?? '';
        const c = start.cookies[0]!;
        const { body } = await real.inject({ url: `/auth/callback?state=${google.searchParams.get('state')}&${answer}`, cookies: { [c.name]: c.value } });
        return { scope: google.searchParams.get('scope'), link: new URL(body.match(/href="(hisab:[^"]+)"/)![1]!.replaceAll('&#38;', '&')).searchParams };
      };
      const login = async () => real.inject({ method: 'POST', url: '/auth/app/token', payload: { code: (await trip('login')).link.get('code'), verifier: VERIFIER } });
      const headers = { authorization: `Bearer ${(await login()).json().token}` };
      const gmail = await trip('gmail');
      expect(gmail.scope).toBe(scope);
      const payload = { code: gmail.link.get('code'), verifier: VERIFIER };
      expect((await real.inject({ method: 'POST', url: '/api/gmail', payload })).statusCode).toBe(401);
      expect((await real.inject({ method: 'POST', url: '/api/gmail', headers, payload: { ...payload, verifier: 'c'.repeat(50) } })).statusCode).toBe(400);
      expect((await real.inject({ method: 'POST', url: '/api/gmail', headers, payload })).json()).toEqual({ email: 'alerts@example.com' });
      expect((await real.inject({ url: '/api/state', headers })).json().gmail).toMatchObject([{ email: 'alerts@example.com' }]);
      expect(gmail.link.get('for')).toBe(hash(VERIFIER));
      const refused = (await trip('gmail', 'error=access_denied')).link;
      expect(refused.get('problem')).toContain('not given permission');
      expect(refused.get('for')).toBe(hash(VERIFIER));
      email = 'stranger@example.com';
      expect((await login()).json().error).toContain('invite only');

      // The account is deleted while Google is still answering about another Gmail, whether or not that answer is any good.
      email = 'a@example.com';
      const stop = vi.spyOn(syncer, 'stop');
      for (const [token, fails, ok] of [['late-1', false, true], ['late-2', true, true], [undefined, false, true], ['late-keep', true, false]] as const) {
        const mine = { authorization: `Bearer ${(await login()).json().token}` };
        refresh = token;
        const late = { code: (await trip('gmail')).link.get('code'), verifier: VERIFIER };
        let deletion: Promise<unknown> = Promise.resolve();
        stop.mockClear();
        before = async (asked) => {
          if (asked !== (token ? 'address' : 'token')) return;
          deletion = real.inject({ method: 'DELETE', url: '/api/account', headers: mine }).then((r) => r.json());
          await vi.waitFor(() => expect(stop).toHaveBeenCalled());
          if (fails) throw new Error('no answer');
        };
        const answer = await real.inject({ method: 'POST', url: '/api/gmail', headers: mine, payload: late });
        before = async () => undefined;
        expect(answer.json().error).toContain(ok ? 'has been deleted.' : 'Remove Hisab from');
        expect(await deletion).toEqual({ revoked: ok });
        expect(revoked).toContain(token ?? 'at');
      }
      expect(store.userIds()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      await real.close();
    }
  });
});
