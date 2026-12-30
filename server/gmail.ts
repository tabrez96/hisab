import type { FetchedEmail } from './banks/types.ts';
import { htmlToLine, toLine } from './html.ts';

export interface Mailbox {
  /** Ids of emails from these senders since `after`, oldest first. */
  list(senders: string[], after: Date): Promise<string[]>;
  /** Null if the email has since been deleted. */
  get(id: string): Promise<FetchedEmail | null>;
}

/** Holds a status and nothing from Google's reply, so it is safe to log. */
export class GmailError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = 'GmailError';
    this.code = code;
  }
}

interface Part {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: Part[];
}
interface Message {
  internalDate: string;
  payload: Part;
}

function bodyOf(part: Part, type: string): string | null {
  if (part.mimeType?.toLowerCase() === type && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const child of part.parts ?? []) {
    const found = bodyOf(child, type);
    if (found) return found;
  }
  return null;
}

/**
 * Gmail's results without quoted text and comments, which can repeat words the
 * sender chose. Null if they are not written cleanly, so that nothing is guessed.
 */
function plainResults(value: string): string | null {
  let plain = '';
  let comments = 0;
  let quoted = false;
  for (const c of value) {
    if (c === '\\') return null;
    if (quoted) {
      if (c === '"') quoted = false;
      else if (comments && '();'.includes(c)) return null;
    } else if (c === '"') quoted = true;
    else if (c === '(') comments++;
    else if (c === ')') {
      if (--comments < 0) return null;
    } else if (!comments) {
      if (c === '[') return null;
      plain += c;
    }
  }
  return comments || quoted ? null : plain;
}

/**
 * A "From" line can be forged, so a fake alert could add fake spending. Gmail
 * records its own check in Authentication-Results; Gmail puts its header above any
 * the sender wrote, so only the first one is read.
 */
export function isSenderVerified(headers: { name: string; value: string }[], from: string): boolean {
  const domain = from.split('@')[1];
  if (!domain) return false;
  const header = headers.find((h) => h.name.toLowerCase() === 'authentication-results')?.value;
  const result = header && plainResults(header)?.toLowerCase().replace(/\s+/g, ' ');
  if (!result?.startsWith('mx.google.com;')) return false;
  const checks = result.split(';').map((s) => s.trim());
  const [dmarc, second] = checks.filter((c) => c.startsWith('dmarc='));
  if (second) return false;
  const covers = (d: string | undefined): boolean => d !== undefined && (d === domain || domain.endsWith(`.${d}`));
  if (dmarc) return /^dmarc=pass\b/.test(dmarc) && covers(dmarc.match(/header\.from=(\S+)/)?.[1]);
  return checks.some((c) => /^dkim=pass\b/.test(c) && covers(c.match(/header\.i=\S*@(\S+)/)?.[1]));
}

export function toEmail(message: Message): FetchedEmail {
  const headers = message.payload.headers ?? [];
  const header = (name: string): string => headers.find((h) => h.name.toLowerCase() === name)?.value ?? '';
  const fromLine = header('from');
  const from = (fromLine.match(/<([^<>]+)>\s*$/)?.[1] ?? fromLine).trim().toLowerCase();
  const html = bodyOf(message.payload, 'text/html');
  return {
    from,
    subject: toLine(header('subject')),
    text: html ? htmlToLine(html) : toLine(bodyOf(message.payload, 'text/plain') ?? ''),
    receivedAt: new Date(Number(message.internalDate)),
    senderVerified: isSenderVerified(headers, from),
  };
}

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

export class GmailMailbox implements Mailbox {
  private readonly accessToken: string;
  constructor(accessToken: string) {
    this.accessToken = accessToken;
  }

  private async call<T>(path: string): Promise<T | null> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(API + path, { headers: { authorization: `Bearer ${this.accessToken}` }, signal: AbortSignal.timeout(30_000) });
      if (res.ok) return (await res.json()) as T;
      if (res.status === 404) return null;
      const rateLimited = res.status === 403 && /rateLimitExceeded/i.test(await res.text());
      if (attempt >= 4 || !(RETRYABLE.has(res.status) || rateLimited)) throw new GmailError(`gmail_${res.status}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt * (1 + Math.random())));
    }
  }

  async address(): Promise<string> {
    const profile = await this.call<{ emailAddress: string }>('/profile');
    if (!profile) throw new GmailError('gmail_no_profile');
    return profile.emailAddress.toLowerCase();
  }

  async list(senders: string[], after: Date): Promise<string[]> {
    const q = `from:(${senders.join(' OR ')}) after:${Math.floor(after.getTime() / 1000)}`;
    const ids: string[] = [];
    let pageToken = '';
    do {
      const query = new URLSearchParams({ q, maxResults: '500', ...(pageToken && { pageToken }) });
      const page = await this.call<{ messages?: { id: string }[]; nextPageToken?: string }>(`/messages?${query}`);
      ids.push(...(page?.messages ?? []).map((m) => m.id));
      pageToken = page?.nextPageToken ?? '';
    } while (pageToken);
    return ids.reverse();
  }

  async get(id: string): Promise<FetchedEmail | null> {
    const message = await this.call<Message>(`/messages/${encodeURIComponent(id)}?format=full`);
    return message && toEmail(message);
  }
}
