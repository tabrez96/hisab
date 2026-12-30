import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seal, unseal } from '../server/crypto.ts';
import { Store } from '../server/db.ts';

const master = randomBytes(32);
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hisab-'));
  store = new Store(dir, master);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('store', () => {
  it('finds a returning user by their Google account, with their data', () => {
    const user = store.findOrCreateUser('sub-1', 'old@example.com');
    store.user(user.id).prepare(`INSERT INTO settings VALUES ('k', 'v')`).run();
    store.close();
    store = new Store(dir, master);
    expect(store.findOrCreateUser('sub-1', 'new@example.com')).toEqual({ id: user.id, email: 'new@example.com' });
    expect(store.user(user.id).prepare(`SELECT value FROM settings WHERE key = 'k'`).pluck().get()).toBe('v');
    expect(store.user(user.id).prepare('SELECT count(*) FROM categories').pluck().get()).toBe(11);
  });
  it('writes nothing readable to disk, and opens only with the right key', () => {
    store.user(store.findOrCreateUser('sub-1', 'a@example.com').id).prepare(`INSERT INTO settings VALUES ('k', 'SOME-VALUE')`).run();
    store.close();
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) expect(readFileSync(join(f.parentPath, f.name)).toString('latin1')).not.toMatch(/SQLite format 3|SOME-VALUE|a@example\.com/);
    expect(() => new Store(dir, randomBytes(32))).toThrow();
    store = new Store(dir, master);
  });
  it('gives each user their own database, and a read-only view that cannot write', () => {
    const [a, b] = ['sub-1', 'sub-2'].map((sub) => store.findOrCreateUser(sub, `${sub}@example.com`).id) as [string, string];
    store.user(a).prepare(`INSERT INTO settings VALUES ('k', 'v')`).run();
    expect(store.user(b).prepare(`SELECT 1 FROM settings WHERE key = 'k'`).get()).toBeUndefined();
    const readOnly = store.userReadOnly(a);
    expect(() => readOnly.prepare('DELETE FROM settings').run()).toThrow(/readonly/);
    readOnly.close();
  });
  it('removes every trace of a deleted user', () => {
    const { id } = store.findOrCreateUser('sub-1', 'a@example.com');
    store.user(id);
    store.deleteUser(id);
    expect(readdirSync(join(dir, 'users'))).toEqual([]);
    expect(store.userIds()).toEqual([]);
  });
});

describe('sealing', () => {
  it('opens only with the same key and context', () => {
    const key = randomBytes(32);
    const sealed = seal(key, Buffer.from('secret'), 'user-1');
    expect(unseal(key, sealed, 'user-1').toString()).toBe('secret');
    expect(() => unseal(key, sealed, 'user-2')).toThrow();
    expect(() => unseal(randomBytes(32), sealed, 'user-1')).toThrow();
  });
});
