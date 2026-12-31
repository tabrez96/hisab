import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { newToken, sameString, sha256 } from './crypto.ts';
import type { Db, User } from './db.ts';
import { escapeHtml, page } from './page.ts';

/*
 * The small part of OAuth 2.1 that chatbots need to connect: they register
 * themselves, the user approves on our own page, and they get short-lived tokens.
 * Tokens are stored only as hashes. PKCE is required, since these clients hold no secret.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Client {
  id: string;
  name: string;
  redirect_uris: string;
}
interface Deps {
  publicUrl: string;
  control: Db;
  currentUser(req: FastifyRequest): User | null;
  isSameOrigin(req: FastifyRequest): boolean;
}

function isLoopback(url: URL): boolean {
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function allowedRedirect(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 500) return false;
  try {
    const url = new URL(raw);
    return !url.hash && (url.protocol === 'https:' || isLoopback(url));
  } catch {
    return false;
  }
}

/** What a page's form may lead to. Browsers ignore an IPv6 address in this rule, so there the scheme has to do. */
function formTarget(url: URL): string {
  return url.hostname.startsWith('[') ? url.protocol : url.origin;
}

/** Exact match, except that apps on the user's own machine may pick any port. */
function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  if (!allowedRedirect(given)) return false;
  const url = new URL(given);
  return isLoopback(url) && registered.some((r) => {
    const reg = new URL(r);
    return isLoopback(reg) && reg.hostname === url.hostname && reg.pathname === url.pathname && reg.search === url.search;
  });
}

export function registerMcpOAuth(app: FastifyInstance, deps: Deps): (req: FastifyRequest) => string | null {
  const { control, publicUrl } = deps;
  const resource = `${publicUrl}/mcp`;
  const clientById = (id: unknown): Client | undefined => (typeof id === 'string' ? (control.prepare('SELECT * FROM mcp_clients WHERE id = ?').get(id) as Client | undefined) : undefined);

  const resourceInfo = { resource, authorization_servers: [publicUrl], scopes_supported: ['read'], bearer_methods_supported: ['header'], resource_name: 'Hisab' };
  app.get('/.well-known/oauth-protected-resource', async () => resourceInfo);
  app.get('/.well-known/oauth-protected-resource/mcp', async () => resourceInfo);
  app.get('/.well-known/oauth-authorization-server', async () => ({
    issuer: publicUrl,
    authorization_endpoint: `${publicUrl}/oauth/authorize`,
    token_endpoint: `${publicUrl}/oauth/token`,
    registration_endpoint: `${publicUrl}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['read'],
  }));

  app.post('/oauth/register', { config: { rateLimit: { max: 20, timeWindow: HOUR } } }, async (req, reply) => {
    const body = (req.body ?? {}) as { client_name?: unknown; redirect_uris?: unknown };
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every(allowedRedirect)) {
      return reply.code(400).send({ error: 'invalid_redirect_uri' });
    }
    control.prepare('DELETE FROM mcp_codes WHERE expires_at < ?').run(Date.now());
    control.prepare('DELETE FROM mcp_grants WHERE refresh_expires_at < ?').run(Date.now());
    // Anyone may register, so clear out those that nobody went on to approve.
    control.prepare('DELETE FROM mcp_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM mcp_grants UNION SELECT client_id FROM mcp_codes)').run(Date.now() - DAY);
    const id = randomUUID();
    const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'Unnamed chatbot';
    control.prepare('INSERT INTO mcp_clients VALUES (?, ?, ?, ?)').run(id, name, JSON.stringify(uris), Date.now());
    return reply.code(201).send({ client_id: id, client_name: name, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  });

  /** Checks a request to connect. A problem comes with a way back once the return address is known to be good. */
  function readRequest(q: Record<string, unknown>): { client: Client; redirectUri: string; challenge: string; state: string } | { problem: string; back?: string } {
    const client = clientById(q.client_id);
    if (!client) return { problem: 'This chatbot is not registered here. Try connecting again from the chatbot.' };
    if (typeof q.redirect_uri !== 'string' || !redirectMatches(JSON.parse(client.redirect_uris), q.redirect_uri)) return { problem: 'The chatbot asked to return to an address it did not register.' };
    const redirectUri = q.redirect_uri;
    const state = typeof q.state === 'string' ? q.state : '';
    const back = (error: string): string => returnTo(redirectUri, { error }, state);
    if (q.response_type !== 'code') return { problem: 'The chatbot asked for a kind of access this server does not give.', back: back('unsupported_response_type') };
    if (q.code_challenge_method !== 'S256' || typeof q.code_challenge !== 'string' || !/^[\w-]{43}$/.test(q.code_challenge)) return { problem: 'The chatbot sent a connection request this server does not support.', back: back('invalid_request') };
    if (q.resource !== undefined && String(q.resource).replace(/\/$/, '') !== resource) return { problem: 'The chatbot asked for a different service.', back: back('invalid_target') };
    return { client, redirectUri, challenge: q.code_challenge, state };
  }

  function returnTo(redirectUri: string, answer: Record<string, string>, state: string): string {
    const target = new URL(redirectUri);
    for (const [name, value] of Object.entries(answer)) target.searchParams.set(name, value);
    if (state) target.searchParams.set('state', state);
    return target.toString();
  }

  // Anyone may register a chatbot, so going back by itself would let a link to this server lead anywhere.
  const refuse = (reply: FastifyReply, { problem, back }: { problem: string; back?: string }): FastifyReply =>
    page(reply, 'Cannot connect', `<p>${problem}</p>${back ? `<p><a class="button" href="${escapeHtml(back)}">Return to ${escapeHtml(new URL(back).host)}</a></p>` : ''}`, 400);

  app.get('/oauth/authorize', async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    const request = readRequest(query);
    if ('problem' in request) return refuse(reply, request);
    const user = deps.currentUser(req);
    if (!user) return reply.redirect(`/auth/login?next=${encodeURIComponent(req.url)}`);
    const target = new URL(request.redirectUri);
    const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'resource']
      .filter((k) => typeof query[k] === 'string')
      .map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(query[k] as string)}">`)
      .join('');
    return page(
      reply,
      `Let ${escapeHtml(request.client.name)} read your spending?`,
      `<p>It will be able to see your transactions, totals, categories and limits. It cannot change anything, and it cannot see your Gmail.</p>
<p>What it reads goes to that chatbot's provider. You would return to <strong>${escapeHtml(target.host)}</strong>. Only continue if you started this.</p>
<p>Signed in as ${escapeHtml(user.email)}.</p>
<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="account" value="${escapeHtml(user.id)}"><button class="main" name="decision" value="allow">Allow reading</button><button name="decision" value="deny">Cancel</button></form>`,
      200,
      { formTarget: formTarget(target) },
    );
  });

  app.post('/oauth/authorize', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const request = readRequest(body);
    const user = deps.currentUser(req);
    // Someone else may have signed in since the page was shown. The access is only for the account it named.
    if (!user || body.account !== user.id || !deps.isSameOrigin(req)) return refuse(reply, { problem: 'Start again from the chatbot.' });
    if ('problem' in request) return refuse(reply, request);
    let answer: Record<string, string> = { error: 'access_denied' };
    if (body.decision === 'allow') {
      const code = newToken();
      control.prepare('INSERT INTO mcp_codes VALUES (?, ?, ?, ?, ?, ?)').run(sha256(code), request.client.id, user.id, request.redirectUri, request.challenge, Date.now() + 5 * 60_000);
      answer = { code };
    }
    return reply.redirect(returnTo(request.redirectUri, answer, request.state), 303);
  });

  app.post('/oauth/token', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fail = (error: string): FastifyReply => reply.code(400).send({ error });
    const now = Date.now();
    const access = newToken();
    const refresh = newToken();
    const tokens = { access_token: access, token_type: 'Bearer', expires_in: HOUR / 1000, refresh_token: refresh, scope: 'read' };

    if (body.grant_type === 'authorization_code') {
      if (typeof body.code !== 'string' || typeof body.code_verifier !== 'string') return fail('invalid_request');
      // Deleted as it is read, so a code works once.
      const code = control.prepare('DELETE FROM mcp_codes WHERE code_hash = ? RETURNING *').get(sha256(body.code)) as
        | { client_id: string; user_id: string; redirect_uri: string; challenge: string; expires_at: number }
        | undefined;
      const challenge = createHash('sha256').update(body.code_verifier).digest('base64url');
      if (!code || code.expires_at < now || code.client_id !== body.client_id || code.redirect_uri !== body.redirect_uri || !sameString(code.challenge, challenge)) return fail('invalid_grant');
      control.prepare('INSERT INTO mcp_grants VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), code.client_id, code.user_id, sha256(access), now + HOUR, sha256(refresh), now + 60 * DAY, now);
      return tokens;
    }
    if (body.grant_type === 'refresh_token') {
      if (typeof body.refresh_token !== 'string' || typeof body.client_id !== 'string') return fail('invalid_request');
      const { changes } = control
        .prepare('UPDATE mcp_grants SET access_hash = ?, access_expires_at = ?, refresh_hash = ?, refresh_expires_at = ? WHERE refresh_hash = ? AND client_id = ? AND refresh_expires_at > ?')
        .run(sha256(access), now + HOUR, sha256(refresh), now + 60 * DAY, sha256(body.refresh_token), body.client_id, now);
      return changes ? tokens : fail('invalid_grant');
    }
    return fail('unsupported_grant_type');
  });

  return (req) => {
    const token = req.headers.authorization?.match(/^Bearer ([\w-]+)$/i)?.[1];
    if (!token) return null;
    return (control.prepare('SELECT user_id FROM mcp_grants WHERE access_hash = ? AND access_expires_at > ?').pluck().get(sha256(token), Date.now()) as string | undefined) ?? null;
  };
}
