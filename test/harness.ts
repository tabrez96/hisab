import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import type { FetchedEmail } from '../server/banks/types.ts';
import type { Config } from '../server/config.ts';
import { type Db, Store } from '../server/db.ts';
import type { Mailbox } from '../server/gmail.ts';
import * as ledger from '../server/ledger.ts';
import { setLogSink } from '../server/log.ts';
import { type Sample, toFetched } from '../server/samples.ts';
import { Syncer } from '../server/sync.ts';

/* A server's data and sync, with an inbox the test fills. Importing this file sets it up around each test. */

export const ORIGIN = 'http://localhost:8787';
export const TOKEN = 'refresh-token-SECRET';
export let dir: string;
export let config: Config;
export let store: Store;
export let syncer: Syncer;
export let logs: string[];
let inbox: FetchedEmail[];
let openError: Error | null;

/** Makes Gmail refuse to open, or open again. */
export const failGmail = (error: Error | null): void => void (openError = error);
export const reopenStore = (): void => void (store = new Store(dir, config.masterKey));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hisab-'));
  config = { publicUrl: ORIGIN, port: 0, dataDir: dir, masterKey: randomBytes(32), googleClientId: 'id', googleClientSecret: 'secret', allowedEmails: null, syncMinutes: 10, backfillDays: 100, trustProxy: false, demo: false };
  inbox = [];
  logs = [];
  openError = null;
  setLogSink((line) => logs.push(line));
  store = new Store(dir, config.masterKey);
  const mailbox: Mailbox = { list: async () => inbox.map((_, i) => `m${i}`), get: async (id) => inbox[Number(id.slice(1))]! };
  syncer = new Syncer(config, store, async () => {
    if (openError) throw openError;
    return mailbox;
  });
});
afterEach(async () => {
  await syncer.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

export function newUser(sub = 'sub-1', email = 'a@example.com') {
  const user = store.findOrCreateUser(sub, email);
  const db = store.user(user.id);
  db.prepare('INSERT OR IGNORE INTO gmail_connections (email, refresh_token, created_at) VALUES (?, ?, 0)').run(email, TOKEN);
  return { user, db };
}
export async function receive(samples: Sample[], sub?: string): Promise<Db> {
  inbox.push(...samples.map(toFetched));
  const { user, db } = newUser(sub);
  await syncer.sync(user.id);
  return db;
}
export const all = (db: Db, currency: string) => ledger.listTransactions(db, { currency }).transactions;
