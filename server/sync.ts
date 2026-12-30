import type { Config } from './config.ts';
import type { Store } from './db.ts';
import type { Bank, FetchedEmail, ParseResult } from './banks/types.ts';
import { BANKS, PARSER_VERSION, bankForSender } from './banks/index.ts';
import { type MessageRef, apply, markProcessed } from './ledger.ts';
import { GmailMailbox, type Mailbox } from './gmail.ts';
import { GoogleError, refreshAccess } from './google.ts';
import { errorFields, log } from './log.ts';

const DAY = 86_400_000;
const BATCH = 40;
const PARALLEL = 5;

export interface Progress {
  done: number;
  total: number;
}

/** One email that breaks its parser must not hold up the rest, now and at every later sync. */
function parseSafely(bank: Bank, email: FetchedEmail): ParseResult {
  try {
    return bank.parse(email);
  } catch (error) {
    log('parser_failed', { bank: bank.id, ...errorFields(error) });
    return { type: 'unread' };
  }
}

export class Syncer {
  private readonly config: Config;
  private readonly store: Store;
  private readonly openMailbox: (refreshToken: string) => Promise<Mailbox>;
  private readonly running = new Map<string, Promise<void>>();
  private readonly progress = new Map<string, Progress>();
  private readonly stopped = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(config: Config, store: Store, openMailbox?: (refreshToken: string) => Promise<Mailbox>) {
    this.config = config;
    this.store = store;
    this.openMailbox = openMailbox ?? (async (token) => new GmailMailbox(await refreshAccess(config, token)));
  }

  start(): void {
    const round = async (): Promise<void> => {
      for (const id of this.store.userIds()) {
        if (this.closed) return;
        await this.sync(id).catch((e) => log('sync_failed', errorFields(e)));
      }
      if (this.closed) return;
      this.timer = setTimeout(round, this.config.syncMinutes * 60_000);
    };
    void round();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    for (const id of this.running.keys()) this.stopped.add(id);
    await Promise.allSettled(this.running.values());
  }

  status(userId: string): Progress | null {
    return this.running.has(userId) ? (this.progress.get(userId) ?? { done: 0, total: 0 }) : null;
  }

  /** One sync per user at a time: a second request joins the first. */
  sync(userId: string): Promise<void> {
    if (this.closed || this.stopped.has(userId)) return Promise.resolve();
    const current = this.running.get(userId);
    if (current) return current;
    const run = this.syncAll(userId).finally(() => {
      this.running.delete(userId);
      this.progress.delete(userId);
    });
    this.running.set(userId, run);
    return run;
  }

  /** Stops a user's sync for good and waits for it to end, ahead of deleting their data. */
  async stop(userId: string): Promise<void> {
    this.stopped.add(userId);
    await this.running.get(userId)?.catch(() => {});
  }

  private async syncAll(userId: string): Promise<void> {
    const db = this.store.user(userId);
    const connections = db.prepare(`SELECT email FROM gmail_connections WHERE status <> 'reconnect'`).pluck();
    const done = new Set<string>();
    // Asked again after each one, since a Gmail can be connected or removed meanwhile.
    for (;;) {
      const email = (connections.all() as string[]).find((e) => !done.has(e));
      if (!email) return;
      done.add(email);
      let status = 'ok';
      try {
        await this.syncMailbox(userId, email);
      } catch (error) {
        // Google says invalid_grant when access has been removed or has run out.
        status = (error instanceof GoogleError && error.code === 'invalid_grant') || (error as { code?: string }).code === 'gmail_401' ? 'reconnect' : 'error';
        log('mailbox_sync_failed', { status, ...errorFields(error) });
      }
      if (this.stopped.has(userId)) return;
      db.prepare('UPDATE gmail_connections SET status = ?, last_synced_at = CASE ? WHEN \'ok\' THEN ? ELSE last_synced_at END WHERE email = ?').run(status, status, Date.now(), email);
    }
  }

  private async syncMailbox(userId: string, email: string): Promise<void> {
    const db = this.store.user(userId);
    const conn = db.prepare('SELECT refresh_token, synced_through FROM gmail_connections WHERE email = ?').get(email) as { refresh_token: string; synced_through: number | null } | undefined;
    if (!conn) return;
    const mailbox = await this.openMailbox(conn.refresh_token);
    const startedAt = Date.now();
    // Looks back three days past the last sync, since mail can arrive late.
    const after = new Date(conn.synced_through ? conn.synced_through - 3 * DAY : startedAt - this.config.backfillDays * DAY);

    const seen = new Set(db.prepare('SELECT message_id FROM processed WHERE mailbox = ?').pluck().all(email) as string[]);
    const retry = db.prepare(`SELECT message_id FROM processed WHERE mailbox = ? AND outcome = 'unread' AND parser_version < ? ORDER BY received_at`).pluck().all(email, PARSER_VERSION) as string[];
    const listed = await mailbox.list(BANKS.flatMap((b) => b.senders), after);
    const ids = [...retry, ...listed.filter((id) => !seen.has(id))];

    const progress: Progress = { done: 0, total: ids.length };
    this.progress.set(userId, progress);
    let waiting: { ref: MessageRef; result: ParseResult }[] = [];

    for (let i = 0; i < ids.length; i += BATCH) {
      const batch: { id: string; email: FetchedEmail }[] = [];
      for (let j = i; j < Math.min(i + BATCH, ids.length); j += PARALLEL) {
        if (this.stopped.has(userId)) return;
        const group = await Promise.all(ids.slice(j, Math.min(j + PARALLEL, i + BATCH)).map(async (id) => ({ id, email: await mailbox.get(id) })));
        for (const item of group) if (item.email) batch.push({ id: item.id, email: item.email });
        progress.done = Math.min(j + PARALLEL, ids.length);
      }
      if (this.stopped.has(userId)) return;
      batch.sort((a, b) => a.email.receivedAt.getTime() - b.email.receivedAt.getTime());
      for (const item of batch) {
        const bank = bankForSender(item.email.from);
        if (!bank) continue; // Gmail's search is broader than an exact address.
        const ref: MessageRef = { mailbox: email, id: item.id, receivedAt: item.email.receivedAt.getTime(), bank: bank.id, source: item.email.from };
        if (!item.email.senderVerified) {
          markProcessed(db, ref, 'unverified_sender');
          continue;
        }
        const result = parseSafely(bank, item.email);
        if (!apply(db, ref, result)) waiting.push({ ref, result });
      }
      waiting = waiting.filter((w) => !apply(db, w.ref, w.result));
    }
    // A payee whose transfer never came is worth telling the user about, but give a late email an hour.
    for (const w of waiting) if (startedAt - w.ref.receivedAt > 3_600_000) markProcessed(db, w.ref, 'unread');

    db.prepare('UPDATE gmail_connections SET synced_through = ? WHERE email = ?').run(startedAt, email);
    log('mailbox_synced', { emails: ids.length, ms: Date.now() - startedAt });
  }
}
