import { createHash } from 'node:crypto';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { Config } from './config.ts';
import { deriveKey, newToken, sameString, seal, sha256, unseal } from './crypto.ts';
import type { Store, User } from './db.ts';
import { GMAIL_SCOPE, type PendingAuth, exchangeCode, readIdToken, revoke, startAuth } from './google.ts';
import { GmailMailbox } from './gmail.ts';
import * as ledger from './ledger.ts';
import { errorFields, log } from './log.ts';
import { createMcpServer } from './mcp.ts';
import { registerMcpOAuth } from './mcp-oauth.ts';
import { escapeHtml, page } from './page.ts';
import type { Syncer } from './sync.ts';

const DAY = 86_400_000;
/** The app stays signed in this long after it was last used. */
const APP_SESSION = 90 * DAY;
/** A browser is only signed in to approve a chatbot. */
const BROWSER_SESSION = DAY / 24;
/** The address that opens the Android app. */
const APP_LINK = 'hisab://auth';

const PROBLEMS = {
  expired: 'That took too long or was opened twice. Try again.',
  cancelled: 'Nothing was changed, because Google was not given permission.',
  notInvited: 'This Hisab is invite only, and that Google account is not on its list. Ask whoever runs it to add you.',
  gmailNotAllowed: 'Google did not give Hisab permission to read Gmail. Connect again and tick the box that allows reading your email.',
  deleted: 'This account has been deleted.',
  deletedNotRevoked: 'This account has been deleted, but Google could not be told. Remove Hisab from the third-party apps in your Google account.',
  google: 'Google could not finish that. Try again in a minute.',
};

export interface Deps {
  config: Config;
  store: Store;
  syncer: Syncer;
  /** Demo only: signs in without Google. */
  demoLogin?: () => User;
  revokeToken?: (token: string) => Promise<boolean>;
}

export async function buildApp({ config, store, syncer, demoLogin, revokeToken = revoke }: Deps): Promise<FastifyInstance> {
  const { control } = store;
  const secure = config.publicUrl.startsWith('https://');
  const cookieKey = deriveKey(config.masterKey, 'pending-auth-cookie');
  const SESSION = secure ? '__Host-session' : 'session';
  const PENDING = secure ? '__Host-pending' : 'pending';
  const cookieOptions = { path: '/', httpOnly: true, secure, sameSite: 'lax' } as const;

  const app = Fastify({ logger: false, trustProxy: config.trustProxy, bodyLimit: 64 * 1024 });
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: 60_000 });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    if (secure) reply.header('strict-transport-security', 'max-age=31536000');
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    }
  });
  // The route's pattern, never the URL: that can hold codes and search text.
  app.addHook('onResponse', async (req, reply) => {
    log('request', { method: req.method, route: req.routeOptions.url ?? 'unmatched', status: reply.statusCode, ms: Math.round(reply.elapsedTime) });
  });
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ledger.UserError) return reply.code(400).send({ error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'That request was not understood' });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: status === 429 ? 'Too many requests. Wait a minute and try again.' : 'That request was not understood' });
    log('request_failed', { route: req.routeOptions.url, ...errorFields(error) });
    return reply.code(500).send({ error: 'Something went wrong on our side. Try again.' });
  });

  // ---------- Sessions ----------

  /** Hashed together with what it is for, so a browser's session never works as the app's. */
  const sessionHash = (use: 'app' | 'browser', token: string) => sha256(`${use}:${token}`);
  const userOf = (use: 'app' | 'browser', token: string | null | undefined): User | null => {
    if (!token) return null;
    const row = control.prepare('SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?').get(sessionHash(use, token), Date.now());
    return (row as User | undefined) ?? null;
  };
  const newSession = (use: 'app' | 'browser', user: User): string => {
    const token = newToken();
    control.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    control.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionHash(use, token), user.id, Date.now() + (use === 'app' ? APP_SESSION : BROWSER_SESSION));
    return token;
  };
  const bearer = (req: FastifyRequest): string | null => req.headers.authorization?.match(/^Bearer ([\w-]+)$/i)?.[1] ?? null;
  const isSameOrigin = (req: FastifyRequest): boolean => req.headers.origin === new URL(config.publicUrl).origin;
  /** Only our own consent page may be returned to after signing in. */
  const safeNext = (raw: unknown): string | undefined => (typeof raw === 'string' && raw.startsWith('/oauth/authorize?') ? raw : undefined);
  const signInBrowser = (reply: FastifyReply, user: User): void => {
    reply.setCookie(SESSION, newSession('browser', user), { ...cookieOptions, maxAge: BROWSER_SESSION / 1000 });
  };

  // ---------- Going to Google and back ----------

  /*
   * The app opens /auth/app in the phone's browser. When Google sends the browser
   * back, nothing is granted yet: its answer is encrypted and handed to the app,
   * which returns it with the secret it started with. So whoever intercepts or is
   * tricked into opening one of these links cannot sign in with it, and cannot join
   * their Gmail to someone else's account.
   */
  interface AppCode {
    googleCode: string;
    pending: PendingAuth;
  }
  const openAppCode = (sealed: string, verifier: string, purpose: PendingAuth['purpose']): AppCode => {
    let code: AppCode | null = null;
    try {
      code = JSON.parse(unseal(cookieKey, Buffer.from(sealed, 'base64url'), 'app-code').toString()) as AppCode;
    } catch {
      // Answered below, like any other code that is no good.
    }
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    if (!code || code.pending.purpose !== purpose || code.pending.expiresAt < Date.now() || !sameString(code.pending.challenge ?? '', challenge)) throw new ledger.UserError(PROBLEMS.expired);
    return code;
  };
  /** Names the challenge, so that the app can tell an answer to an earlier attempt. */
  const toApp = (reply: FastifyReply, challenge: string, params: Record<string, string>): FastifyReply => {
    const link = `${APP_LINK}?${new URLSearchParams({ ...params, for: challenge })}`;
    return page(reply, 'Back to Hisab', `<p>If the app does not open by itself, use this button.</p><p><a class="button main" href="${escapeHtml(link)}">Open Hisab</a></p>`, 200, { openApp: link });
  };
  const fromGoogle = async <T>(purpose: string, ask: () => Promise<T>): Promise<T> => {
    try {
      return await ask();
    } catch (error) {
      log('google_failed', { purpose, ...errorFields(error) });
      throw new ledger.UserError(PROBLEMS.google);
    }
  };
  const signIn = async (googleCode: string, pending: PendingAuth): Promise<User> => {
    if (demoLogin) return demoLogin();
    const { sub, email } = await fromGoogle('login', async () => readIdToken(config, (await exchangeCode(config, googleCode, pending.verifier)).id_token, pending.nonce));
    if (config.allowedEmails && !config.allowedEmails.has(email)) throw new ledger.UserError(PROBLEMS.notInvited);
    return store.findOrCreateUser(sub, email);
  };
  const sealAppCode = (code: AppCode): string => seal(cookieKey, Buffer.from(JSON.stringify(code)), 'app-code').toString('base64url');

  const sendToGoogle = (reply: FastifyReply, purpose: PendingAuth['purpose'], extra: Parameters<typeof startAuth>[2]): FastifyReply => {
    const { url, pending } = startAuth(config, purpose, extra);
    reply.setCookie(PENDING, seal(cookieKey, Buffer.from(JSON.stringify(pending)), 'pending').toString('base64url'), { ...cookieOptions, maxAge: 600 });
    return reply.redirect(url);
  };
  const readPending = (req: FastifyRequest): PendingAuth | null => {
    try {
      const pending = JSON.parse(unseal(cookieKey, Buffer.from(req.cookies[PENDING]!, 'base64url'), 'pending').toString()) as PendingAuth;
      return pending.expiresAt > Date.now() ? pending : null;
    } catch {
      return null;
    }
  };

  /** For the app: signs in, or connects a Gmail. */
  app.get('/auth/app', async (req, reply) => {
    const q = z.object({ purpose: z.enum(['login', 'gmail']), challenge: z.string().regex(/^[\w-]{43}$/), email: z.string().max(200).optional() }).parse(req.query);
    if (demoLogin) {
      if (q.purpose === 'gmail') return toApp(reply, q.challenge, { problem: 'Gmail cannot be connected in the demo.' });
      return toApp(reply, q.challenge, { code: sealAppCode({ googleCode: '', pending: startAuth(config, 'login', { challenge: q.challenge }).pending }) });
    }
    return sendToGoogle(reply, q.purpose, { challenge: q.challenge, loginHint: q.email });
  });

  /** For a browser: signs in on the way to approving a chatbot. */
  app.get('/auth/login', async (req, reply) => {
    const next = safeNext((req.query as { next?: unknown }).next);
    if (!next) return reply.redirect('/');
    if (demoLogin) {
      signInBrowser(reply, demoLogin());
      return reply.redirect(next);
    }
    return sendToGoogle(reply, 'login', { next });
  });

  app.get('/auth/callback', async (req, reply) => {
    const { code, state } = req.query as { code?: string; state?: string };
    const pending = readPending(req);
    reply.clearCookie(PENDING, cookieOptions);
    const problem = !pending || !state || !sameString(state, pending.state) ? PROBLEMS.expired : !code ? PROBLEMS.cancelled : null;
    if (pending?.challenge) return toApp(reply, pending.challenge, problem ? { problem } : { code: sealAppCode({ googleCode: code!, pending }) });
    try {
      if (problem) throw new ledger.UserError(problem);
      signInBrowser(reply, await signIn(code!, pending!));
      return reply.redirect(pending!.next ?? '/');
    } catch (error) {
      if (!(error instanceof ledger.UserError)) throw error;
      return page(reply, 'Not signed in', `<p>${escapeHtml(error.message)}</p>`, 400);
    }
  });

  app.post('/auth/app/token', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { code, verifier } = z.object({ code: z.string().max(4000), verifier: z.string().max(200) }).parse(req.body);
    const { googleCode, pending } = openAppCode(code, verifier, 'login');
    return { token: newSession('app', await signIn(googleCode, pending)) };
  });

  app.get('/', async (_req, reply) => page(reply, 'Hisab', `<p>This is a Hisab server. Open the Hisab app on your Android phone and enter this address:</p><p><strong>${escapeHtml(config.publicUrl)}</strong></p>`));

  // ---------- The app's API ----------

  await app.register(async (api) => {
    const users = new WeakMap<FastifyRequest, User>();
    /** Accounts deleted, or being deleted, since the server started. */
    const leaving = new Set<string>();
    /** Gmails being connected or disconnected now, which a deletion waits for. False means Google was not told to end the access. */
    const unfinished = new Set<{ userId: string; ended: Promise<boolean> }>();
    const track = (userId: string, ended: Promise<boolean>): void => {
      const item = { userId, ended };
      unfinished.add(item);
      void ended.finally(() => unfinished.delete(item));
    };
    const connectGmail = async (userId: string, googleCode: string, pending: PendingAuth): Promise<string> => {
      const tokens = await fromGoogle('gmail', () => exchangeCode(config, googleCode, pending.verifier));
      let address = '';
      try {
        // Google lets people untick the Gmail box and carry on.
        if (!tokens.scope?.split(' ').includes(GMAIL_SCOPE) || !tokens.refresh_token) throw new ledger.UserError(PROBLEMS.gmailNotAllowed);
        address = await fromGoogle('gmail', () => new GmailMailbox(tokens.access_token).address());
      } catch (error) {
        if (!leaving.has(userId)) throw error;
      }
      if (leaving.has(userId)) {
        const givenBack = await revokeToken(tokens.refresh_token ?? tokens.access_token);
        throw new ledger.UserError(givenBack ? PROBLEMS.deleted : PROBLEMS.deletedNotRevoked);
      }
      store.user(userId).prepare(
        `INSERT INTO gmail_connections (email, refresh_token, created_at) VALUES (?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET refresh_token = excluded.refresh_token, status = 'ok'`,
      ).run(address, tokens.refresh_token, Date.now());
      void syncer.sync(userId).catch((e) => log('sync_failed', errorFields(e)));
      return address;
    };
    api.addHook('onRequest', async (req, reply) => {
      reply.header('cache-control', 'no-store');
      // Never a cookie, so no other site can make a browser call this.
      const token = bearer(req);
      const user = userOf('app', token);
      if (!user) return reply.code(401).send({ error: 'Sign in again' });
      control.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at < ?').run(Date.now() + APP_SESSION, sessionHash('app', token!), Date.now() + APP_SESSION - DAY);
      users.set(req, user);
    });
    const me = (req: FastifyRequest): User => users.get(req)!;
    const db = (req: FastifyRequest) => store.user(me(req).id);
    const id = (req: FastifyRequest): number => z.coerce.number().int().positive().parse((req.params as { id: string }).id);
    const currencySchema = z.string().regex(/^[A-Z]{3}$/);

    api.get('/state', async (req) => {
      const d = db(req);
      return {
        email: me(req).email,
        demo: config.demo,
        mcpUrl: `${config.publicUrl}/mcp`,
        gmail: d.prepare('SELECT email, status, last_synced_at AS lastSyncedAt FROM gmail_connections ORDER BY created_at').all(),
        syncing: syncer.status(me(req).id),
        months: ledger.months(d),
        currencies: ledger.currencies(d),
        categories: ledger.listCategories(d),
        limits: ledger.listLimits(d),
        countCardPayments: ledger.countsCardPayments(d),
        unread: ledger.unreadEmails(d),
        chatbots: control.prepare('SELECT g.id, c.name, g.created_at AS createdAt FROM mcp_grants g JOIN mcp_clients c ON c.id = g.client_id WHERE g.user_id = ? AND g.refresh_expires_at > ? ORDER BY g.created_at').all(me(req).id, Date.now()),
      };
    });
    api.get('/month', async (req) => {
      const q = req.query as Record<string, unknown>;
      const scope = ledger.parseScope(q.month, q.currency);
      return { totals: ledger.monthTotals(db(req), scope), categories: ledger.categoryTotals(db(req), scope) };
    });
    api.get('/transactions', async (req) => {
      const q = z.object({
        currency: currencySchema, month: z.string().optional(), search: z.string().max(100).optional(),
        categoryId: z.coerce.number().int().optional(), accountId: z.coerce.number().int().optional(), offset: z.coerce.number().int().min(0).optional(),
      }).parse(req.query);
      if (q.month) ledger.parseScope(q.month, q.currency);
      return ledger.listTransactions(db(req), q);
    });

    api.post('/transactions/:id/category', async (req) => ledger.recategorise(db(req), id(req), z.object({ categoryId: z.number().int() }).parse(req.body).categoryId));
    api.post('/transactions/:id/counted', async (req) => {
      ledger.setCounted(db(req), id(req), z.object({ counted: z.boolean() }).parse(req.body).counted);
      return {};
    });
    api.post('/categories', async (req) => ({ id: ledger.addCategory(db(req), z.object({ name: z.string() }).parse(req.body).name) }));
    api.put('/categories/:id', async (req) => {
      ledger.renameCategory(db(req), id(req), z.object({ name: z.string() }).parse(req.body).name);
      return {};
    });
    api.delete('/categories/:id', async (req) => {
      ledger.removeCategory(db(req), id(req));
      return {};
    });
    api.put('/categories/:id/limit', async (req) => {
      const body = z.object({ currency: currencySchema, amount: z.number().nullable() }).parse(req.body);
      ledger.setLimit(db(req), id(req), body.currency, body.amount);
      return {};
    });
    api.put('/settings/count-card-payments', async (req) => {
      ledger.setCountCardPayments(db(req), z.object({ on: z.boolean() }).parse(req.body).on);
      return {};
    });

    api.post('/sync', async (req) => {
      void syncer.sync(me(req).id).catch((e) => log('sync_failed', errorFields(e)));
      return {};
    });
    api.post('/gmail', async (req) => {
      const { code, verifier } = z.object({ code: z.string().max(4000), verifier: z.string().max(200) }).parse(req.body);
      const { googleCode, pending } = openAppCode(code, verifier, 'gmail');
      const userId = me(req).id;
      if (leaving.has(userId)) throw new ledger.UserError(PROBLEMS.deleted);
      const address = connectGmail(userId, googleCode, pending);
      track(userId, address.then(() => true, (error: Error) => error.message !== PROBLEMS.deletedNotRevoked));
      return { email: await address };
    });
    api.delete('/gmail/:email', async (req) => {
      const email = (req.params as { email: string }).email;
      const token = db(req).prepare('DELETE FROM gmail_connections WHERE email = ? RETURNING refresh_token').pluck().get(email) as string | undefined;
      const ended = token ? revokeToken(token) : Promise.resolve(true);
      track(me(req).id, ended);
      return { revoked: await ended };
    });
    api.delete('/chatbots/:id', async (req) => {
      control.prepare('DELETE FROM mcp_grants WHERE id = ? AND user_id = ?').run((req.params as { id: string }).id, me(req).id);
      return {};
    });
    api.post('/logout', async (req) => {
      control.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionHash('app', bearer(req)!));
      return {};
    });
    api.delete('/account', async (req) => {
      const user = me(req);
      leaving.add(user.id); // From here, a Gmail still being connected gives its access back.
      const tokens = db(req).prepare('SELECT refresh_token FROM gmail_connections').pluck().all() as string[];
      const others = [...unfinished].filter((u) => u.userId === user.id).map((u) => u.ended);
      await syncer.stop(user.id);
      const revoked = (await Promise.all([...others, ...tokens.map(revokeToken)])).every(Boolean);
      store.deleteUser(user.id);
      log('account_deleted', { gmail_revoked: revoked });
      return { revoked };
    });
  }, { prefix: '/api' });

  // ---------- Chatbots ----------

  const mcpUser = registerMcpOAuth(app, { publicUrl: config.publicUrl, control, currentUser: (req) => userOf('browser', req.cookies[SESSION]), isSameOrigin });
  app.post('/mcp', async (req, reply) => {
    const userId = mcpUser(req);
    if (!userId) {
      return reply.code(401).header('www-authenticate', `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource/mcp"`).send({ error: 'invalid_token' });
    }
    const db = store.userReadOnly(userId);
    const server = createMcpServer(db);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      log('mcp_request', { status: reply.raw.statusCode });
      void server.close();
      db.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (error) {
      log('mcp_failed', errorFields(error));
      if (!reply.raw.headersSent) reply.raw.writeHead(500);
      reply.raw.end();
    }
  });
  app.get('/mcp', async (_req, reply) => reply.code(405).header('allow', 'POST').send());

  app.get('/healthz', { config: { rateLimit: false } }, async () => ({ ok: true }));
  return app;
}
