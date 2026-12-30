import type { Db } from './db.ts';
import type { AccountKind, ParseResult, ParsedTransaction } from './banks/types.ts';
import { PARSER_VERSION, bankName } from './banks/index.ts';
import { minorDigits } from './banks/util.ts';
import { type CategoryKey, identifyMerchant } from './merchants.ts';

/** A mistake in what the user asked for. Its message is safe to show and holds nothing private. */
export class UserError extends Error {}

const MINUTES = 60_000;
/** Two emails about one payment arrive seconds apart; ten minutes allows for slow mail. */
const PAIR_WINDOW = 10 * MINUTES;

// ---------- Recording ----------

export interface MessageRef {
  mailbox: string;
  id: string;
  receivedAt: number;
  bank: string;
  /** Sender address: tells a bank's two emails about one payment from two payments. */
  source: string;
}

type Outcome = 'recorded' | 'skipped' | 'unread' | 'unverified_sender';

export function markProcessed(db: Db, ref: MessageRef, outcome: Outcome, txId: number | null = null): void {
  db.prepare('INSERT OR REPLACE INTO processed VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ref.mailbox, ref.id, ref.receivedAt, outcome, ref.bank, ref.source, txId, PARSER_VERSION);
}

interface Account {
  id: number;
  digits: string;
}

/**
 * Finds the account an email means, though it may show only the last two or three
 * digits. If those fit several accounts it is not guessed: the spending is kept
 * under the digits shown, and `accountName` says the account is not clear.
 */
function accountFor(db: Db, bank: string, kind: AccountKind, digits: string): number {
  const all = db.prepare('SELECT id, digits FROM accounts WHERE bank = ? AND kind = ?').all(bank, kind) as Account[];
  const complete = all.filter((a) => !all.some((o) => o !== a && o.digits.endsWith(a.digits)));
  const fits = complete.filter((a) => a.digits.endsWith(digits));
  if (fits.length === 1) return fits[0]!.id;
  const shorter = fits.length === 0 ? complete.find((a) => digits.endsWith(a.digits)) : undefined;
  if (shorter) {
    db.prepare('UPDATE accounts SET digits = ? WHERE id = ?').run(digits, shorter.id);
    return shorter.id;
  }
  const unclear = all.find((a) => a.digits === digits);
  if (unclear) return unclear.id;
  const id = Number(db.prepare('INSERT INTO accounts (bank, kind, digits) VALUES (?, ?, ?)').run(bank, kind, digits).lastInsertRowid);
  if (fits.length === 0) reconsider(db, bank, kind, digits);
  return id;
}

/** A new account can make earlier short digits unclear, so those are looked at again. */
function reconsider(db: Db, bank: string, kind: AccountKind, added: string): void {
  const shown = db.prepare('SELECT DISTINCT t.digits FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE a.bank = ? AND a.kind = ?').pluck().all(bank, kind) as string[];
  for (const digits of shown.filter((d) => d !== added && added.endsWith(d))) {
    db.prepare('UPDATE transactions SET account_id = ? WHERE digits = ? AND account_id IN (SELECT id FROM accounts WHERE bank = ? AND kind = ?)')
      .run(accountFor(db, bank, kind, digits), digits, bank, kind);
  }
}

/** Two emails about one payment can show different amounts of the account number. */
const SAME_ACCOUNT = `t.account_id IN (SELECT id FROM accounts WHERE bank = @bank AND kind = @accountKind)
  AND (t.digits LIKE '%' || @digits OR @digits LIKE '%' || t.digits)`;

/** Once a second email shows more of the number, the transaction moves to that account. */
function learnDigits(db: Db, txId: number, bank: string, kind: AccountKind, digits: string): void {
  const shown = db.prepare('SELECT digits FROM transactions WHERE id = ?').pluck().get(txId) as string;
  if (digits.length > shown.length) db.prepare('UPDATE transactions SET digits = ?, account_id = ? WHERE id = ?').run(digits, accountFor(db, bank, kind, digits), txId);
}

function categoryId(db: Db, key: string, builtin: CategoryKey): number {
  const remembered = db.prepare('SELECT category_id FROM merchant_categories WHERE merchant_key = ?').pluck().get(key) as number | undefined;
  return remembered ?? (db.prepare(`SELECT id FROM categories WHERE builtin_key IN (?, 'other') ORDER BY builtin_key = 'other'`).pluck().get(builtin) as number);
}

function setMerchant(db: Db, txId: number, raw: string, kind: ParsedTransaction['kind']): void {
  const m = identifyMerchant(raw, kind);
  db.prepare('UPDATE transactions SET merchant = ?, merchant_key = ?, merchant_generic = 0, category_id = ? WHERE id = ?')
    .run(m.name, m.key, categoryId(db, m.key, m.category), txId);
}

function recordTransaction(db: Db, ref: MessageRef, tx: ParsedTransaction): number {
  if (tx.fingerprint) {
    const copy = db.prepare('SELECT id FROM transactions WHERE fingerprint = ? AND abs(received_at - ?) < ?').pluck().get(tx.fingerprint, ref.receivedAt, 1440 * MINUTES) as number | undefined;
    if (copy) return copy;
  }
  const m = identifyMerchant(tx.merchant, tx.kind);
  // The same payment reported by the bank's other sender. A second payment of the
  // same amount brings its own pair, so each transaction takes one email per sender.
  // Different refunds, or different named payees, are never the same payment.
  const twin = db
    .prepare(
      `SELECT id, merchant_generic FROM transactions t
       WHERE ${SAME_ACCOUNT} AND amount_minor = @amount AND currency = @currency AND kind = @kind AND abs(received_at - @at) <= @window
         AND (fingerprint IS NULL OR @fingerprint IS NULL OR fingerprint = @fingerprint)
         AND (merchant_generic = 1 OR @generic = 1 OR merchant_key = @key)
         AND NOT EXISTS (SELECT 1 FROM processed p WHERE p.tx_id = t.id AND p.source = @source AND p.mailbox = @mailbox)
         AND EXISTS (SELECT 1 FROM processed p WHERE p.tx_id = t.id)
       ORDER BY abs(received_at - @at) LIMIT 1`,
    )
    .get({
      bank: ref.bank, accountKind: tx.accountKind, digits: tx.digits, amount: tx.amountMinor, currency: tx.currency, kind: tx.kind,
      at: ref.receivedAt, window: PAIR_WINDOW, source: ref.source, mailbox: ref.mailbox,
      fingerprint: tx.fingerprint ?? null, generic: tx.merchantGeneric ? 1 : 0, key: m.key,
    }) as { id: number; merchant_generic: number } | undefined;
  if (twin) {
    learnDigits(db, twin.id, ref.bank, tx.accountKind, tx.digits);
    if (tx.fingerprint) db.prepare('UPDATE transactions SET fingerprint = ? WHERE id = ?').run(tx.fingerprint, twin.id);
    if (twin.merchant_generic && !tx.merchantGeneric) setMerchant(db, twin.id, tx.merchant, tx.kind);
    return twin.id;
  }

  return Number(
    db.prepare(
      `INSERT INTO transactions (account_id, digits, occurred_on, received_at, merchant, merchant_key, merchant_generic, amount_minor, currency, kind, category_id, fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(accountFor(db, ref.bank, tx.accountKind, tx.digits), tx.digits, tx.date, ref.receivedAt, m.name, m.key, tx.merchantGeneric ? 1 : 0, tx.amountMinor, tx.currency, tx.kind, categoryId(db, m.key, m.category), tx.fingerprint ?? null).lastInsertRowid,
  );
}

/**
 * Applies one email's result. Returns false if a payee has no transfer to attach to yet.
 * An email already recorded changes nothing, so it is safe to apply one again. One that
 * was not read before is applied, since a newer parser may understand it.
 */
export function apply(db: Db, ref: MessageRef, result: ParseResult): boolean {
  return db.transaction((): boolean => {
    if (db.prepare(`SELECT 1 FROM processed WHERE mailbox = ? AND message_id = ? AND outcome = 'recorded'`).get(ref.mailbox, ref.id)) return true;
    if (result.type === 'transaction') {
      markProcessed(db, ref, 'recorded', recordTransaction(db, ref, result.tx));
    } else if (result.type === 'payee') {
      // A second mailbox's copy belongs to the transfer the first copy named, so that is looked for first.
      const id = db.prepare(
        `SELECT id FROM transactions t WHERE ${SAME_ACCOUNT} AND kind = 'transfer' AND abs(received_at - @at) <= @window
         AND (merchant_generic = 1 AND merchant = 'DirectRemit'
           OR merchant_key = @key AND EXISTS (SELECT 1 FROM processed p WHERE p.tx_id = t.id AND p.source = @source AND p.mailbox <> @mailbox))
         AND NOT EXISTS (SELECT 1 FROM processed p WHERE p.tx_id = t.id AND p.source = @source AND p.mailbox = @mailbox)
         ORDER BY merchant_generic, abs(received_at - @at) LIMIT 1`,
      ).pluck().get({ key: identifyMerchant(result.payee, 'transfer').key, source: ref.source, mailbox: ref.mailbox, bank: ref.bank, accountKind: result.accountKind, digits: result.digits, at: ref.receivedAt, window: PAIR_WINDOW }) as number | undefined;
      if (!id) return false;
      learnDigits(db, id, ref.bank, result.accountKind, result.digits);
      setMerchant(db, id, result.payee, 'transfer');
      markProcessed(db, ref, 'recorded', id);
    } else {
      markProcessed(db, ref, result.type === 'unread' ? 'unread' : 'skipped');
    }
    return true;
  })();
}

// ---------- Reading ----------

/*
 * What counts as spending. Money moved to your own account never does. A card
 * bill payment pays for purchases already listed, so it does not either, unless
 * the user turns that on. The user's choice on a single transaction wins.
 */
const COUNTED = `COALESCE(t.count_override, CASE t.kind WHEN 'own_transfer' THEN 0
  WHEN 'card_payment' THEN EXISTS (SELECT 1 FROM settings WHERE key = 'count_card_payments' AND value = '1') ELSE 1 END)`;
const SIGNED = `CASE t.kind WHEN 'refund' THEN -t.amount_minor ELSE t.amount_minor END`;
const IN_MONTH = `t.currency = @currency AND t.occurred_on >= @month || '-01' AND t.occurred_on <= @month || '-31'`;

export interface Scope {
  month: string;
  currency: string;
}

export function parseScope(month: unknown, currency: unknown): Scope {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new UserError('Month must look like 2026-01');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new UserError('Currency must be a three-letter code such as AED or INR');
  return { month, currency };
}

export const major = (minor: number, currency: string): number => minor / 10 ** minorDigits(currency);

const accountName = (bank: string, kind: string, digits: string, unclear: number): string =>
  // "SBI Card" already says it.
  `${bankName(bank)}${kind === 'savings' ? ' savings' : bank === 'sbi-card' ? '' : ' credit card'}${digits ? ` ••${digits}` : ''}${unclear ? ', account not clear' : ''}`;
/** True when the digits known for account `a` also fit a fuller one. */
const UNCLEAR = `EXISTS (SELECT 1 FROM accounts o WHERE o.bank = a.bank AND o.kind = a.kind AND o.id <> a.id AND o.digits LIKE '%' || a.digits)`;

export interface Transaction {
  id: number;
  date: string;
  merchant: string;
  /** Major units, e.g. 12.50. Negative for a refund. */
  amount: number;
  currency: string;
  kind: string;
  account: string;
  categoryId: number;
  category: string;
  counted: boolean;
  possibleDuplicate: boolean;
}

export interface TransactionFilter {
  currency: string;
  month?: string;
  search?: string;
  categoryId?: number;
  accountId?: number;
  limit?: number;
  offset?: number;
}

export function listTransactions(db: Db, f: TransactionFilter): { total: number; transactions: Transaction[] } {
  const where = ['t.currency = @currency'];
  const params: Record<string, unknown> = { currency: f.currency };
  if (f.month) {
    where[0] = IN_MONTH;
    params.month = f.month;
  }
  if (f.categoryId) {
    where.push('t.category_id = @categoryId');
    params.categoryId = f.categoryId;
  }
  if (f.accountId) {
    where.push('t.account_id = @accountId');
    params.accountId = f.accountId;
  }
  const search = f.search?.trim();
  if (search) {
    where.push(`(t.merchant LIKE @search ESCAPE '\\' OR c.name LIKE @search ESCAPE '\\' OR a.digits LIKE @search ESCAPE '\\')`);
    params.search = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
  }
  const from = `FROM transactions t JOIN accounts a ON a.id = t.account_id JOIN categories c ON c.id = t.category_id WHERE ${where.join(' AND ')}`;
  const total = db.prepare(`SELECT count(*) ${from}`).pluck().get(params) as number;
  const rows = db
    .prepare(
      `SELECT t.id, t.occurred_on, t.merchant, ${SIGNED} AS signed, t.currency, t.kind, a.bank, a.kind AS account_kind, a.digits, ${UNCLEAR} AS unclear, c.id AS category_id, c.name AS category, ${COUNTED} AS counted,
        EXISTS (SELECT 1 FROM transactions o WHERE o.account_id = t.account_id AND o.amount_minor = t.amount_minor AND o.currency = t.currency
          AND o.kind = t.kind AND o.merchant_key = t.merchant_key AND o.occurred_on = t.occurred_on AND o.id < t.id AND abs(t.received_at - o.received_at) <= ${5 * MINUTES}) AS duplicate
       ${from} ORDER BY t.occurred_on DESC, t.received_at DESC, t.id DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: Math.min(f.limit ?? 50, 200), offset: f.offset ?? 0 }) as Record<string, any>[];
  return {
    total,
    transactions: rows.map((r) => ({
      id: r.id, date: r.occurred_on, merchant: r.merchant, amount: major(r.signed, r.currency), currency: r.currency, kind: r.kind,
      account: accountName(r.bank, r.account_kind, r.digits, r.unclear), categoryId: r.category_id, category: r.category,
      counted: !!r.counted, possibleDuplicate: !!r.duplicate && !!r.counted,
    })),
  };
}

export interface MonthTotals {
  spent: number;
  refunded: number;
  net: number;
  count: number;
  byAccount: { id: number; account: string; net: number }[];
  topMerchants: { merchant: string; net: number; count: number }[];
}

export function monthTotals(db: Db, scope: Scope, topCount = 8): MonthTotals {
  const { currency } = scope;
  const t = db.prepare(
    `SELECT COALESCE(sum(CASE WHEN t.kind <> 'refund' THEN t.amount_minor END), 0) AS spent, COALESCE(sum(CASE WHEN t.kind = 'refund' THEN t.amount_minor END), 0) AS refunded, count(*) AS n
     FROM transactions t WHERE ${IN_MONTH} AND ${COUNTED}`,
  ).get(scope) as { spent: number; refunded: number; n: number };
  const accounts = db.prepare(
    `SELECT a.id, a.bank, a.kind, a.digits, ${UNCLEAR} AS unclear, sum(${SIGNED}) AS net FROM transactions t JOIN accounts a ON a.id = t.account_id
     WHERE ${IN_MONTH} AND ${COUNTED} GROUP BY a.id ORDER BY net DESC`,
  ).all(scope) as { id: number; bank: string; kind: string; digits: string; unclear: number; net: number }[];
  const merchants = db.prepare(
    `SELECT max(t.merchant) AS merchant, sum(${SIGNED}) AS net, count(*) AS count FROM transactions t
     WHERE ${IN_MONTH} AND ${COUNTED} GROUP BY t.merchant_key HAVING net > 0 ORDER BY net DESC LIMIT @topCount`,
  ).all({ ...scope, topCount }) as { merchant: string; net: number; count: number }[];
  return {
    spent: major(t.spent, currency),
    refunded: major(t.refunded, currency),
    net: major(t.spent - t.refunded, currency),
    count: t.n,
    byAccount: accounts.map((a) => ({ id: a.id, account: accountName(a.bank, a.kind, a.digits, a.unclear), net: major(a.net, currency) })),
    topMerchants: merchants.map((m) => ({ ...m, net: major(m.net, currency) })),
  };
}

export type LimitStatus = 'within limit' | 'near limit' | 'over limit';

export function limitStatus(net: number, limit: number): LimitStatus {
  if (net > limit) return 'over limit';
  return net >= limit * 0.8 ? 'near limit' : 'within limit';
}

export interface CategoryTotal {
  categoryId: number;
  category: string;
  net: number;
  limit: number | null;
  status: LimitStatus | null;
}

/** Every category, so a limit shows before anything is spent against it. */
export function categoryTotals(db: Db, scope: Scope): CategoryTotal[] {
  const rows = db.prepare(
    `SELECT c.id, c.name, l.amount_minor AS lim,
       COALESCE((SELECT sum(${SIGNED}) FROM transactions t WHERE t.category_id = c.id AND ${IN_MONTH} AND ${COUNTED}), 0) AS net
     FROM categories c LEFT JOIN limits l ON l.category_id = c.id AND l.currency = @currency ORDER BY net DESC, c.name COLLATE NOCASE`,
  ).all(scope) as { id: number; name: string; lim: number | null; net: number }[];
  return rows.map((r) => ({
    categoryId: r.id, category: r.name, net: major(r.net, scope.currency),
    limit: r.lim === null ? null : major(r.lim, scope.currency),
    status: r.lim === null ? null : limitStatus(r.net, r.lim),
  }));
}

export interface Category {
  id: number;
  name: string;
  removable: boolean;
}

export function listCategories(db: Db): Category[] {
  const rows = db.prepare(`SELECT id, name, builtin_key FROM categories ORDER BY builtin_key IS 'other', name COLLATE NOCASE`).all() as { id: number; name: string; builtin_key: string | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, removable: r.builtin_key !== 'other' }));
}

export function listLimits(db: Db): { categoryId: number; category: string; currency: string; amount: number }[] {
  const rows = db.prepare('SELECT c.id, c.name, l.currency, l.amount_minor FROM limits l JOIN categories c ON c.id = l.category_id ORDER BY l.currency, c.name COLLATE NOCASE').all() as { id: number; name: string; currency: string; amount_minor: number }[];
  return rows.map((r) => ({ categoryId: r.id, category: r.name, currency: r.currency, amount: major(r.amount_minor, r.currency) }));
}

/** AED and INR always; any other currency once a card has been used in it. */
export function currencies(db: Db): string[] {
  const used = db.prepare('SELECT DISTINCT currency FROM transactions ORDER BY currency').pluck().all() as string[];
  return [...new Set(['AED', 'INR', ...used])];
}

export function months(db: Db): string[] {
  return db.prepare('SELECT DISTINCT substr(occurred_on, 1, 7) FROM transactions ORDER BY 1 DESC').pluck().all() as string[];
}

export function unreadEmails(db: Db): { bank: string; mailbox: string; messageId: string; receivedAt: number; unverified: boolean }[] {
  const rows = db.prepare(`SELECT * FROM processed WHERE outcome IN ('unread', 'unverified_sender') ORDER BY received_at DESC LIMIT 50`).all() as Record<string, any>[];
  return rows.map((r) => ({ bank: bankName(r.bank), mailbox: r.mailbox, messageId: r.message_id, receivedAt: r.received_at, unverified: r.outcome === 'unverified_sender' }));
}

// ---------- Changing ----------

function requireCategory(db: Db, id: number): { id: number; builtin_key: string | null } {
  const row = db.prepare('SELECT id, builtin_key FROM categories WHERE id = ?').get(id) as { id: number; builtin_key: string | null } | undefined;
  if (!row) throw new UserError('That category no longer exists');
  return row;
}

function validName(db: Db, raw: string, exceptId = 0): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 40) throw new UserError('Category names need 1 to 40 characters');
  if (db.prepare('SELECT 1 FROM categories WHERE name = ? AND id <> ?').get(name, exceptId)) throw new UserError(`You already have a category called ${name}`);
  return name;
}

export function addCategory(db: Db, name: string): number {
  return Number(db.prepare('INSERT INTO categories (name) VALUES (?)').run(validName(db, name)).lastInsertRowid);
}

export function renameCategory(db: Db, id: number, name: string): void {
  requireCategory(db, id);
  db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(validName(db, name, id), id);
}

export function removeCategory(db: Db, id: number): void {
  if (requireCategory(db, id).builtin_key === 'other') throw new UserError('Other cannot be removed: it holds everything without a category');
  db.transaction(() => {
    const other = db.prepare(`SELECT id FROM categories WHERE builtin_key = 'other'`).pluck().get();
    db.prepare('UPDATE transactions SET category_id = ? WHERE category_id = ?').run(other, id);
    db.prepare('UPDATE merchant_categories SET category_id = ? WHERE category_id = ?').run(other, id);
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  })();
}

/** Corrects a transaction's category, and every other one from that merchant. Returns how many changed. */
export function recategorise(db: Db, txId: number, categoryIdValue: number): { merchant: string; changed: number } {
  requireCategory(db, categoryIdValue);
  const tx = db.prepare('SELECT merchant, merchant_key FROM transactions WHERE id = ?').get(txId) as { merchant: string; merchant_key: string } | undefined;
  if (!tx) throw new UserError('That transaction no longer exists');
  return db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO merchant_categories VALUES (?, ?)').run(tx.merchant_key, categoryIdValue);
    const { changes } = db.prepare('UPDATE transactions SET category_id = ? WHERE merchant_key = ? AND category_id <> ?').run(categoryIdValue, tx.merchant_key, categoryIdValue);
    return { merchant: tx.merchant, changed: changes };
  })();
}

export function setCounted(db: Db, txId: number, counted: boolean): void {
  if (!db.prepare('UPDATE transactions SET count_override = ? WHERE id = ?').run(counted ? 1 : 0, txId).changes) throw new UserError('That transaction no longer exists');
}

export function setLimit(db: Db, id: number, currency: string, amount: number | null): void {
  requireCategory(db, id);
  if (amount === null) {
    db.prepare('DELETE FROM limits WHERE category_id = ? AND currency = ?').run(id, currency);
    return;
  }
  const minor = Math.round(amount * 10 ** minorDigits(currency));
  if (!(minor > 0) || !Number.isSafeInteger(minor)) throw new UserError('A limit must be more than zero');
  db.prepare('INSERT OR REPLACE INTO limits VALUES (?, ?, ?)').run(id, currency, minor);
}

export const countsCardPayments = (db: Db): boolean => db.prepare(`SELECT value FROM settings WHERE key = 'count_card_payments'`).pluck().get() === '1';
export function setCountCardPayments(db: Db, on: boolean): void {
  db.prepare(`INSERT OR REPLACE INTO settings VALUES ('count_card_payments', ?)`).run(on ? '1' : '0');
}
