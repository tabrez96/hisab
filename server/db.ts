import Database from 'better-sqlite3-multiple-ciphers';
import { mkdirSync, rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { deriveKey, seal, unseal } from './crypto.ts';
import { BUILTIN_CATEGORIES } from './merchants.ts';

export type Db = Database.Database;

function openEncrypted(path: string, key: Buffer, readonly = false): Db {
  const db = new Database(path, { readonly, fileMustExist: readonly });
  db.pragma(`cipher='sqlcipher'`);
  db.pragma(`key="x'${key.toString('hex')}'"`);
  db.prepare('SELECT count(*) FROM sqlite_master').get(); // Fails here if the key is wrong.
  if (!readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('secure_delete = ON');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('temp_store = MEMORY');
  return db;
}

const CONTROL_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
  wrapped_key BLOB NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_clients (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_codes (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES mcp_clients ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_grants (
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES mcp_clients ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  access_hash TEXT NOT NULL UNIQUE, access_expires_at INTEGER NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE, refresh_expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);`;

const USER_SCHEMA = `
CREATE TABLE IF NOT EXISTS gmail_connections (
  email TEXT PRIMARY KEY, refresh_token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','reconnect','error')),
  synced_through INTEGER, last_synced_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, builtin_key TEXT UNIQUE
);
-- digits: the most trailing digits seen so far. Some Emirates NBD emails show only two or three of them.
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, bank TEXT NOT NULL, kind TEXT NOT NULL, digits TEXT NOT NULL, UNIQUE (bank, kind, digits)
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts,
  digits TEXT NOT NULL, -- As shown in this payment's own emails.
  occurred_on TEXT NOT NULL, received_at INTEGER NOT NULL,
  merchant TEXT NOT NULL, merchant_key TEXT NOT NULL, merchant_generic INTEGER NOT NULL DEFAULT 0,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), currency TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('purchase','refund','cash','transfer','own_transfer','card_payment')),
  category_id INTEGER NOT NULL REFERENCES categories,
  fingerprint TEXT, count_override INTEGER CHECK (count_override IN (0,1))
);
CREATE INDEX IF NOT EXISTS tx_month ON transactions (currency, occurred_on);
CREATE INDEX IF NOT EXISTS tx_merchant ON transactions (merchant_key);
CREATE INDEX IF NOT EXISTS tx_match ON transactions (amount_minor, received_at);
-- Which emails have been handled: Gmail's id for each and what became of it, nothing from inside it.
CREATE TABLE IF NOT EXISTS processed (
  mailbox TEXT NOT NULL, message_id TEXT NOT NULL, received_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('recorded','skipped','unread','unverified_sender')),
  bank TEXT, source TEXT, tx_id INTEGER REFERENCES transactions, parser_version INTEGER NOT NULL,
  PRIMARY KEY (mailbox, message_id)
);
CREATE INDEX IF NOT EXISTS processed_tx ON processed (tx_id);
CREATE TABLE IF NOT EXISTS merchant_categories (
  merchant_key TEXT PRIMARY KEY, category_id INTEGER NOT NULL REFERENCES categories
);
CREATE TABLE IF NOT EXISTS limits (
  category_id INTEGER NOT NULL REFERENCES categories ON DELETE CASCADE, currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0), PRIMARY KEY (category_id, currency)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`;

export interface User {
  id: string;
  email: string;
}

/**
 * One control database (who has an account, sessions) and one encrypted
 * database per user. Each user's key is random and is stored only wrapped by a
 * key derived from MASTER_KEY, which never touches the data directory.
 */
export class Store {
  readonly control: Db;
  private readonly wrapKey: Buffer;
  private readonly usersDir: string;
  private readonly open = new Map<string, Db>();

  constructor(dataDir: string, masterKey: Buffer) {
    this.usersDir = join(dataDir, 'users');
    mkdirSync(this.usersDir, { recursive: true, mode: 0o700 });
    this.wrapKey = deriveKey(masterKey, 'wrap-user-keys');
    this.control = openEncrypted(join(dataDir, 'control.db'), deriveKey(masterKey, 'control-db'));
    this.control.exec(CONTROL_SCHEMA);
  }

  private path(userId: string): string {
    return join(this.usersDir, `${userId}.db`);
  }

  private userKey(userId: string): Buffer {
    const row = this.control.prepare('SELECT wrapped_key FROM users WHERE id = ?').get(userId) as { wrapped_key: Buffer } | undefined;
    if (!row) throw new Error('No such user');
    return unseal(this.wrapKey, row.wrapped_key, userId);
  }

  findOrCreateUser(googleSub: string, email: string): User {
    const found = this.control.prepare('SELECT id FROM users WHERE google_sub = ?').get(googleSub) as { id: string } | undefined;
    if (found) {
      this.control.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, found.id);
      return { id: found.id, email };
    }
    const id = randomUUID();
    this.control
      .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)')
      .run(id, googleSub, email, seal(this.wrapKey, randomBytes(32), id), Date.now());
    return { id, email };
  }

  userIds(): string[] {
    return this.control.prepare('SELECT id FROM users').pluck().all() as string[];
  }

  user(userId: string): Db {
    const cached = this.open.get(userId);
    if (cached) return cached;
    const db = openEncrypted(this.path(userId), this.userKey(userId));
    db.exec(USER_SCHEMA);
    if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get('seeded')) {
      db.transaction(() => {
        const insert = db.prepare('INSERT INTO categories (name, builtin_key) VALUES (?, ?)');
        for (const [key, name] of Object.entries(BUILTIN_CATEGORIES)) insert.run(name, key);
        db.prepare('INSERT INTO settings VALUES (?, ?)').run('seeded', '1');
      })();
    }
    this.open.set(userId, db);
    return db;
  }

  /** A connection that SQLite itself refuses to write through. The caller closes it. */
  userReadOnly(userId: string): Db {
    this.user(userId); // Makes sure the file and schema exist.
    return openEncrypted(this.path(userId), this.userKey(userId), true);
  }

  /** Removes the key as well as the files, so no leftover copy can be read. */
  deleteUser(userId: string): void {
    this.open.get(userId)?.close();
    this.open.delete(userId);
    this.control.prepare('DELETE FROM users WHERE id = ?').run(userId);
    this.control.pragma('wal_checkpoint(TRUNCATE)');
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(this.path(userId) + suffix, { force: true });
  }

  close(): void {
    for (const db of this.open.values()) db.close();
    this.open.clear();
    this.control.close();
  }
}
