import { createHash } from 'node:crypto';
import type { Config } from './config.ts';
import { newToken } from './crypto.ts';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

export class GoogleError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'GoogleError';
    this.code = code;
  }
}

/** What is kept, encrypted in a cookie, between sending someone to Google and their return. */
export interface PendingAuth {
  purpose: 'login' | 'gmail';
  state: string;
  verifier: string;
  nonce: string;
  /** Hash of a secret the Android app keeps. Set when the app started this. */
  challenge?: string;
  /** Where a browser goes after signing in, when no app is involved. */
  next?: string;
  expiresAt: number;
}

export function startAuth(config: Config, purpose: PendingAuth['purpose'], extra: { challenge?: string; next?: string; loginHint?: string }): { url: string; pending: PendingAuth } {
  const pending: PendingAuth = { purpose, state: newToken(), verifier: newToken(), nonce: newToken(), challenge: extra.challenge, next: extra.next, expiresAt: Date.now() + 10 * 60_000 };
  const query = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: `${config.publicUrl}/auth/callback`,
    response_type: 'code',
    scope: purpose === 'login' ? 'openid email' : GMAIL_SCOPE,
    state: pending.state,
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(purpose === 'login' ? { nonce: pending.nonce, prompt: 'select_account' } : { access_type: 'offline', prompt: 'consent select_account' }),
    ...(extra.loginHint && { login_hint: extra.loginHint }),
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${query}`, pending };
}

interface TokenReply {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

async function tokenRequest(config: Config, params: Record<string, string>): Promise<TokenReply> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.googleClientId, client_secret: config.googleClientSecret, ...params }),
    signal: AbortSignal.timeout(20_000),
  });
  const reply = (await res.json().catch(() => ({}))) as TokenReply & { error?: string };
  if (!res.ok) throw new GoogleError(/^\w+$/.test(reply.error ?? '') ? reply.error! : `http_${res.status}`);
  return reply;
}

export const exchangeCode = (config: Config, code: string, verifier: string): Promise<TokenReply> =>
  tokenRequest(config, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: `${config.publicUrl}/auth/callback` });

export const refreshAccess = async (config: Config, refreshToken: string): Promise<string> =>
  (await tokenRequest(config, { grant_type: 'refresh_token', refresh_token: refreshToken })).access_token;

/** True if Google confirms the connection is gone, including when it already was. */
export async function revoke(refreshToken: string): Promise<boolean> {
  try {
    const res = await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(15_000) });
    return res.ok || res.status === 400;
  } catch {
    return false;
  }
}

/**
 * Reads the ID token. It came straight from Google over TLS in reply to our own
 * request, so OpenID Connect allows checking its claims without its signature.
 */
export function readIdToken(config: Config, idToken: string | undefined, nonce: string): { sub: string; email: string } {
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString());
  } catch {
    throw new GoogleError('bad_id_token');
  }
  const issuerOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  const ok = issuerOk && claims.aud === config.googleClientId && claims.nonce === nonce && Number(claims.exp) * 1000 > Date.now();
  if (!ok || typeof claims.sub !== 'string' || typeof claims.email !== 'string' || claims.email_verified !== true) throw new GoogleError('bad_id_token');
  return { sub: claims.sub, email: claims.email.toLowerCase() };
}
