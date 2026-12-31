import { describe, expect, it, vi } from 'vitest';
import { sbiCard } from '../server/banks/indian-cards.ts';
import { GoogleError } from '../server/google.ts';
import * as ledger from '../server/ledger.ts';
import { sample } from '../server/samples.ts';
import { TOKEN, all, config, failGmail, logs, newUser, receive, store } from './harness.ts';
import { Syncer } from '../server/sync.ts';

describe('recording', () => {
  it('joins the two emails about one payment, and keeps two equal payments apart', async () => {
    const db = await receive([...sample.enbdCardPayment('2026-11-12T10:00', '100.00'), ...sample.enbdCardPayment('2026-11-12T10:03', '100.00')]);
    expect(all(db, 'AED')).toHaveLength(2);
  });
  it('fills in who a transfer went to, whichever email comes first', async () => {
    const db = await receive([...sample.enbdLocal('2026-08-15T12:21', '50.00', 'Omar Haddad'), ...sample.enbdRemit('2026-08-16T12:21', '106.28', '2,417.00', 'MEERA NAIR').reverse()]);
    expect(all(db, 'AED').map((t) => [t.merchant, t.amount])).toEqual([['Meera Nair', 106.28], ['Omar Haddad', 50]]);
    expect(all(db, 'INR')).toEqual([]);
  });
  it('sees one savings account however much of its number an email shows', async () => {
    const db = await receive([sample.enbdAtm('2026-11-02T21:55', '300.00'), sample.enbdOwnTransfer('2026-11-03T10:00', '10.00'), sample.enbdTransfer('2026-11-04T10:00', '20.00', 'Lina Aziz')]);
    expect(all(db, 'AED').map((t) => t.account)).toEqual(Array(3).fill('Emirates NBD savings ••1101'));
  });
  it('drops a resent refund, and marks but keeps a repeat it cannot be sure of', async () => {
    const db = await receive([sample.enbdRefund('2026-05-02T10:16', '684.17', 'Namshi'), sample.enbdRefund('2026-05-02T10:20', '684.17', 'Namshi'), sample.sbi('2026-05-02T10:00', '1,645.82', 'BOOKNOOK'), sample.sbi('2026-05-02T10:01', '1,645.82', 'BOOKNOOK')]);
    expect(all(db, 'AED')).toHaveLength(1);
    expect(all(db, 'INR').map((t) => t.possibleDuplicate)).toEqual([true, false]);
  });
  it('syncs again without repeating anything', async () => {
    await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK')]);
    expect(all(await receive([]), 'INR')).toHaveLength(1);
  });
  it('ignores a forged alert and says so', async () => {
    const db = await receive([{ ...sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK'), senderVerified: false }]);
    expect(all(db, 'INR')).toEqual([]);
    expect(ledger.unreadEmails(db)).toMatchObject([{ bank: 'SBI Card', unverified: true }]);
  });
  it('goes on past an email that breaks its parser, and lists it as unread', async () => {
    const parse = vi.spyOn(sbiCard, 'parse').mockImplementationOnce(() => {
      throw new Error('UNIQUE-BODY-TEXT');
    });
    const db = await receive([sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK'), sample.sbi('2026-05-03T10:00', '20.00', 'BOOKNOOK')]);
    parse.mockRestore();
    expect(all(db, 'INR').map((t) => t.amount)).toEqual([20]);
    expect(ledger.unreadEmails(db)).toMatchObject([{ bank: 'SBI Card', unverified: false }]);
    expect(db.prepare('SELECT status FROM gmail_connections').pluck().get()).toBe('ok');
    expect(logs.join()).toContain('parser_failed');
    expect(logs.join()).not.toContain('UNIQUE');
  });
  it('asks for Gmail to be reconnected once access has run out', async () => {
    failGmail(new GoogleError('invalid_grant'));
    const db = await receive([]);
    expect(db.prepare('SELECT status FROM gmail_connections').pluck().get()).toBe('reconnect');
  });
  it('stores nothing from an email beyond the parsed fields', async () => {
    const s = sample.sbi('2026-05-02T10:00', '10.00', 'BOOKNOOK');
    const db = await receive([{ ...s, html: `${s.html} UNIQUE-BODY-TEXT`, subject: 'UNIQUE-SUBJECT' }]);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).pluck().all() as string[];
    const dump = JSON.stringify(tables.map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
    expect(dump).toContain('Booknook');
    expect(dump).not.toMatch(/UNIQUE|Dispute|Trxn/);
  });
});

describe('shutting down', () => {
  it('takes in a Gmail connected while another is syncing', async () => {
    const { user, db } = newUser();
    const extra = new Syncer(config, store, async () => ({
      list: async () => {
        newUser('sub-1', 'second@example.com');
        return [];
      },
      get: async () => null,
    }));
    await extra.sync(user.id);
    expect(db.prepare('SELECT count(*) FROM gmail_connections WHERE last_synced_at > 0').pluck().get()).toBe(2);
  });
  it('takes in a Gmail connected at the very moment a sync ends', async () => {
    for (let ticks = 0; ticks < 12; ticks++) {
      const { user, db } = newUser(`sub-${ticks}`);
      const opened: string[] = [];
      let late = Promise.resolve();
      const extra = new Syncer(config, store, async (token) => {
        opened.push(token);
        return {
          list: async () => {
            if (opened.length > 1) return [];
            for (let i = 0; i < ticks; i++) late = late.then(() => {});
            late = late.then(() => {
              db.prepare(`INSERT INTO gmail_connections (email, refresh_token, created_at) VALUES ('late@example.com', 'late', 0)`).run();
              return extra.sync(user.id);
            });
            return [];
          },
          get: async () => null,
        };
      });
      await extra.sync(user.id);
      await late;
      expect(opened, `${ticks} ticks`).toContain('late');
      expect(extra.status(user.id)).toBe(null);
    }
  });
  it('leaves a Gmail reconnected during a sync alone when the old access fails', async () => {
    const { user, db } = newUser();
    const opened: string[] = [];
    const extra = new Syncer(config, store, async (token) => {
      opened.push(token);
      if (token === 'new') return { list: async () => [], get: async () => null };
      db.prepare(`UPDATE gmail_connections SET refresh_token = 'new'`).run();
      throw new GoogleError('invalid_grant');
    });
    await extra.sync(user.id);
    expect(opened).toEqual([TOKEN, 'new']);
    expect(db.prepare('SELECT status FROM gmail_connections').pluck().get()).toBe('ok');
  });
  it('starts nothing more once closed, even in the middle of a round', async () => {
    newUser('sub-1', 'a@example.com');
    newUser('sub-2', 'b@example.com');
    let release = (): void => {};
    const open = vi.fn(() => new Promise<never>((_, reject) => (release = () => reject(new Error('closed')))));
    const syncer = new Syncer(config, store, open);
    const timer = vi.spyOn(globalThis, 'setTimeout');
    syncer.start();
    await Promise.resolve();
    const closing = syncer.close();
    release();
    await closing;
    await new Promise((r) => setImmediate(r));
    expect(open).toHaveBeenCalledTimes(1);
    expect(timer).not.toHaveBeenCalled();
    timer.mockRestore();
  });
});

describe('totals', () => {
  const month = '2026-11';
  it('takes refunds off, keeps currencies apart, and leaves out moved money', async () => {
    const db = await receive([
      sample.icici('2026-11-01T10:00', 'AED 100.00', 'Deliveroo'), sample.icici('2026-11-02T10:00', 'INR 500.00', 'Swiggy'), sample.enbdRefund('2026-11-03T10:00', '30.10', 'Deliveroo'),
      sample.enbdOwnTransfer('2026-11-04T10:00', '4,000.00'), ...sample.enbdCardPayment('2026-11-05T10:00', '70.00'), sample.icici('2026-10-31T10:00', 'AED 9.00', 'Deliveroo'),
    ]);
    const aed = ledger.monthTotals(db, { month, currency: 'AED' });
    expect(aed).toMatchObject({ spent: 100, refunded: 30.1, net: 69.9, count: 2, topMerchants: [{ merchant: 'Deliveroo', net: 69.9 }] });
    expect(ledger.monthTotals(db, { month, currency: 'INR' }).net).toBe(500);
    expect(all(db, 'AED').find((t) => t.kind === 'refund')!.amount).toBe(-30.1);
    ledger.setCountCardPayments(db, true);
    expect(ledger.monthTotals(db, { month, currency: 'AED' }).net).toBe(139.9);
    ledger.setCounted(db, all(db, 'AED').find((t) => t.kind === 'card_payment')!.id, false);
    expect(ledger.monthTotals(db, { month, currency: 'AED' }).net).toBe(69.9);
  });
  it('marks limits near at 80% and over only past 100%, per currency', async () => {
    expect([79.99, 80, 100, 100.01].map((n) => ledger.limitStatus(n * 100, 10000))).toEqual(['within limit', 'near limit', 'near limit', 'over limit']);
    const db = await receive([sample.icici('2026-11-01T10:00', 'AED 85.00', 'Deliveroo'), sample.icici('2026-11-01T10:00', 'INR 85.00', 'Swiggy')]);
    const dining = ledger.listCategories(db).find((c) => c.name === 'Dining')!.id;
    ledger.setLimit(db, dining, 'AED', 100);
    const row = (currency: string) => ledger.categoryTotals(db, { month, currency }).find((c) => c.categoryId === dining);
    expect(row('AED')).toMatchObject({ net: 85, limit: 100, status: 'near limit' });
    expect(row('INR')).toMatchObject({ net: 85, limit: null, status: null });
  });
});

describe('categories', () => {
  it('remembers a correction for past and future, and moves a removed category to Other', async () => {
    const db = await receive([sample.hdfc('2026-11-01T10:00', '10.00', 'RSP*SWIGGY PVT LTD FOO'), sample.hdfc('2026-11-02T10:00', '20.00', 'SWIGGY FOOD')]);
    const treats = ledger.addCategory(db, 'Treats');
    expect(ledger.recategorise(db, all(db, 'INR')[0]!.id, treats)).toEqual({ merchant: 'Swiggy', changed: 2 });
    await receive([sample.hdfc('2026-11-03T10:00', '30.00', 'PAY*SWIGGY FOOD')]);
    expect(all(db, 'INR').map((t) => t.category)).toEqual(['Treats', 'Treats', 'Treats']);
    ledger.removeCategory(db, treats);
    await receive([sample.hdfc('2026-11-04T10:00', '40.00', 'SWIGGY FOOD')]);
    expect(all(db, 'INR').map((t) => [t.amount, t.category])).toEqual([[40, 'Other'], [30, 'Other'], [20, 'Other'], [10, 'Other']]);
  });
  it('sends new spending to Other once a built-in category is removed', async () => {
    const db = await receive([]);
    ledger.removeCategory(db, ledger.listCategories(db).find((c) => c.name === 'Dining')!.id);
    await receive([sample.hdfc('2026-11-04T10:00', '40.00', 'SWIGGY FOOD')]);
    expect(all(db, 'INR')[0]!.category).toBe('Other');
  });
  it('refuses to remove Other or to repeat a name', async () => {
    const db = await receive([]);
    expect(() => ledger.removeCategory(db, ledger.listCategories(db).find((c) => c.name === 'Other')!.id)).toThrow(ledger.UserError);
    expect(() => ledger.addCategory(db, ' dining ')).toThrow(ledger.UserError);
  });
});
