import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ParsedTransaction } from '../server/banks/types.ts';
import { type Db, Store } from '../server/db.ts';
import * as ledger from '../server/ledger.ts';

const HOUR = 3_600_000;
let dir: string;
let store: Store;
let db: Db;
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hisab-'));
  store = new Store(dir, randomBytes(32));
  db = store.user(store.findOrCreateUser('sub-1', 'a@example.com').id);
  clock = Date.parse('2026-12-01T08:00:00Z');
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

let next = 0;
const email = (source: string) => ({ mailbox: 'a@example.com', id: `m${next++}`, receivedAt: clock, bank: 'emirates-nbd', source });
function pay(digits: string, tx: Partial<ParsedTransaction> = {}, source = 'alert') {
  ledger.apply(db, email(source), {
    type: 'transaction',
    tx: { accountKind: 'savings', digits, date: '2026-12-01', merchant: 'Booknook', amountMinor: 5000, currency: 'AED', kind: 'purchase', ...tx },
  });
}
/** An unrelated payment, well after the last one. */
const later = (digits: string, tx?: Partial<ParsedTransaction>) => {
  clock += HOUR;
  pay(digits, tx);
};
const accounts = () => ledger.listTransactions(db, { currency: 'AED' }).transactions.reverse().map((t) => t.account.replace('Emirates NBD ', ''));
const UNCLEAR_01 = 'savings ••01, account not clear';

describe('several accounts at one bank', () => {
  it('keeps savings accounts and credit cards apart', () => {
    for (const digits of ['1101', '2202', '1101']) later(digits);
    for (const digits of ['7007', '8008']) later(digits, { accountKind: 'credit_card' });
    expect(accounts()).toEqual(['savings ••1101', 'savings ••2202', 'savings ••1101', 'credit card ••7007', 'credit card ••8008']);
  });
  it('knows an account from two or three digits while only one fits', () => {
    for (const digits of ['01', '1101', '2202', '101', '02']) later(digits);
    expect(accounts()).toEqual(['savings ••1101', 'savings ••1101', 'savings ••2202', 'savings ••1101', 'savings ••2202']);
  });
  it('says so instead of guessing when digits fit two accounts', () => {
    for (const digits of ['1101', '3301', '01', '']) later(digits);
    expect(accounts()).toEqual(['savings ••1101', 'savings ••3301', UNCLEAR_01, 'savings, account not clear']);
    expect(ledger.monthTotals(db, { month: '2026-12', currency: 'AED' }).byAccount).toHaveLength(4);
  });
  it('takes back an earlier match once a second account makes it unclear', () => {
    for (const digits of ['1101', '01', '3301']) later(digits);
    expect(accounts()).toEqual(['savings ••1101', UNCLEAR_01, 'savings ••3301']);
  });
  it.each([['3301', '01'], ['01', '3301']])('counts a payment once when its emails show %s and %s', (first, second) => {
    for (const digits of ['1101', '3301']) later(digits, { amountMinor: 100 });
    later(first);
    pay(second, {}, 'onlinebanking');
    expect(accounts()).toEqual(['savings ••1101', 'savings ••3301', 'savings ••3301']);
  });
  it('counts a new account\'s first payment once when the short email comes first', () => {
    later('1101', { amountMinor: 100 });
    later('01');
    pay('3301', {}, 'onlinebanking');
    expect(accounts()).toEqual(['savings ••1101', 'savings ••3301']);
  });
  it('keeps equal payments from two accounts apart', () => {
    later('1101');
    pay('3302', {}, 'onlinebanking');
    expect(accounts()).toHaveLength(2);
  });
  it('names the payee of a transfer from the right account', () => {
    for (const digits of ['1101', '3301']) later(digits, { amountMinor: 100 });
    later('01', { kind: 'transfer', merchant: 'DirectRemit', merchantGeneric: true });
    expect(ledger.apply(db, email('onlinebanking'), { type: 'payee', accountKind: 'savings', digits: '3301', payee: 'MEERA NAIR' })).toBe(true);
    expect(ledger.listTransactions(db, { currency: 'AED' }).transactions[0]).toMatchObject({ merchant: 'Meera Nair', account: 'Emirates NBD savings ••3301' });
  });
});

describe('repeats', () => {
  const result = (amountMinor: number) => ({
    type: 'transaction' as const,
    tx: { accountKind: 'savings' as const, digits: '1101', date: '2026-12-01', merchant: 'Booknook', amountMinor, currency: 'AED', kind: 'purchase' as const },
  });
  const spent = () => ledger.monthTotals(db, { month: '2026-12', currency: 'AED' }).net;

  it('counts an email once however often it is applied', () => {
    const ref = email('alert');
    for (let i = 0; i < 3; i++) expect(ledger.apply(db, ref, result(5000))).toBe(true);
    expect(spent()).toBe(50);
  });
  it('records an email that could not be read before', () => {
    const ref = email('alert');
    ledger.apply(db, ref, { type: 'unread' });
    ledger.apply(db, ref, result(5000));
    expect(spent()).toBe(50);
    expect(ledger.unreadEmails(db)).toEqual([]);
  });
  it('warns of a possible repeat within five minutes, whichever email is applied first', () => {
    const warnings = (minutes: number) => {
      const amount = 1000 + next;
      const ref = email('alert');
      ledger.apply(db, ref, result(amount));
      ledger.apply(db, { ...email('alert'), receivedAt: ref.receivedAt + minutes * 60_000 }, result(amount));
      return ledger.listTransactions(db, { currency: 'AED' }).transactions.filter((t) => t.amount === amount / 100 && t.possibleDuplicate).length;
    };
    expect([3, -3, 120, -120].map(warnings)).toEqual([1, 1, 0, 0]);
  });
});

describe('two payments that look alike', () => {
  const card = { accountKind: 'credit_card' as const, kind: 'refund' as const };
  const other = { mailbox: 'b@example.com' };
  const apply = (digits: string, tx: Partial<ParsedTransaction>, ref = {}, minutes = 1) => {
    clock += minutes * 60_000;
    ledger.apply(db, { ...email('alert'), ...ref }, {
      type: 'transaction',
      tx: { accountKind: 'savings', digits, date: '2026-12-01', merchant: 'Booknook', amountMinor: 5000, currency: 'AED', kind: 'purchase', ...tx },
    });
  };
  const merchants = () => ledger.listTransactions(db, { currency: 'AED' }).transactions.reverse().map((t) => t.merchant);

  it('keeps refunds apart when the limit left on the card differs', () => {
    apply('7007', { ...card, fingerprint: 'limit-1' });
    apply('7007', { ...card, fingerprint: 'limit-2' }, other);
    expect(merchants()).toHaveLength(2);
  });
  it('knows a resent refund by a limit only the second copy showed', () => {
    apply('7007', card);
    apply('7007', { ...card, fingerprint: 'limit-1' }, other);
    apply('7007', { ...card, fingerprint: 'limit-1' }, other, 20);
    expect(merchants()).toHaveLength(1);
  });
  it('keeps equal transfers to different payees apart, and still joins one that names nobody', () => {
    apply('1101', { kind: 'transfer', merchant: 'Cheque' });
    apply('1101', { kind: 'transfer', merchant: 'Lina Aziz' }, { source: 'onlinebanking' });
    apply('1101', { kind: 'transfer', merchant: 'Telegraphic Transfer', merchantGeneric: true });
    expect(merchants()).toEqual(['Cheque', 'Lina Aziz']);
  });
  it('names each transfer once when two mailboxes get the same payee emails', () => {
    for (const amountMinor of [5000, 7000]) apply('1101', { kind: 'transfer', merchant: 'DirectRemit', merchantGeneric: true, amountMinor });
    const payee = (name: string, ref = {}) => ledger.apply(db, { ...email('onlinebanking'), ...ref }, { type: 'payee', accountKind: 'savings', digits: '1101', payee: name });
    for (const name of ['MEERA NAIR', 'OMAR HADDAD']) expect([payee(name), payee(name, other)]).toEqual([true, true]);
    expect(merchants().sort()).toEqual(['Meera Nair', 'Omar Haddad']);
  });
  it('names two transfers to the same person', () => {
    for (const amountMinor of [5000, 7000]) apply('1101', { kind: 'transfer', merchant: 'DirectRemit', merchantGeneric: true, amountMinor });
    for (const ref of [{}, other, {}, other]) ledger.apply(db, { ...email('onlinebanking'), ...ref }, { type: 'payee', accountKind: 'savings', digits: '1101', payee: 'MEERA NAIR' });
    expect(merchants()).toEqual(['Meera Nair', 'Meera Nair']);
  });
});
