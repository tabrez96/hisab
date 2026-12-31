import type { Store, User } from './db.ts';
import type { FetchedEmail } from './banks/types.ts';
import type { Mailbox } from './gmail.ts';
import { listCategories, setLimit } from './ledger.ts';
import { type Sample, base, pad, sample, toFetched } from './samples.ts';
import type { Syncer } from './sync.ts';

/** In the order they arrive, so that a later day only adds to the end. */
function monthOfSamples(y: number, m: number, lastDay: number): Sample[] {
  const at = (day: number, time = '13:05'): string => `${y}-${pad(m)}-${pad(day)}T${time}`;
  const all: [number, Sample | Sample[]][] = [
    [1, sample.enbdSalary(at(1), '18000.00')],
    [1, sample.enbdOwnTransfer(at(1, '14:00'), '4,000.00')],
    [2, sample.enbdRemit(at(2), '1620.45', '45,120.00', 'MEERA NAIR')],
    [2, sample.sbi(at(2), '4,270.73', 'AVENUESUPERMARTSLIMI')],
    [3, sample.hdfc(at(3), '356.50', 'PAY*SWIGGY FOOD')],
    [3, sample.icici(at(3), 'AED 117.25', 'Noon E-Commerce')],
    [4, sample.icici(at(4), 'INR 884.60', 'UPI-600000000000-AIRTEL P')],
    [4, sample.enbdCardPayment(at(4), '500.00').flat()],
    [5, sample.icici(at(5), 'AED 263.85', 'GREEN VALLEY HYPER')],
    [6, sample.hdfcOlder(at(6), '746.00', 'RAZ*Swiggy Instamart')],
    [7, sample.icici(at(7), 'AED 18.75', 'METRO TAXI')],
    [8, sample.icici(at(8), 'INR 9,240.00', 'STAR INSURANCE CYBS SI')],
    [8, sample.enbdRefund(at(8), '54.60', 'NOON')],
    [9, sample.icici(at(9), 'AED 127.40', 'Deliveroo')],
    [9, sample.sbi(at(9), '1,645.82', 'OPTIVALHEALTHSOLUTION')],
    [9, sample.sbi(at(9, '13:06'), '1,645.82', 'OPTIVALHEALTHSOLUTION')],
    [10, sample.enbdLocal(at(10), '335.00', 'Omar Haddad')],
    [11, sample.icici(at(11), 'INR 3,684.00', 'AMAZON PAY IN E COMMERCE')],
    [12, sample.hdfc(at(12), '1,476.00', 'Swiggy')],
    [13, sample.enbdAtm(at(13), '300.00')],
    [14, sample.icici(at(14), 'AED 92.00', 'ENOC SITE 1042')],
    [15, sample.sbi(at(15), '1,874.00', 'SPICEGARDENRESTAURAN')],
    [16, sample.icici(at(16), 'INR 300.00', 'UPI-600000000001-CITYCABS')],
    [17, sample.iciciReversal(at(17), '1092.64')],
    [18, sample.icici(at(18), 'AED 17.90', 'Amazon Prime Subscript')],
    [19, sample.sbi(at(19), '2,980.00', 'SUNRISEMART')],
    [20, sample.enbdTransfer(at(20), '164.00', 'Lina Aziz')],
    [22, sample.hdfc(at(22), '817.00', 'RSP*SWIGGY PVT LTD FOO')],
    [24, sample.icici(at(24), 'AED 214.30', 'CARREFOUR MOE')],
  ];
  return all.filter(([day]) => day <= lastDay).flatMap(([, s]) => s);
}

export class DemoMailbox implements Mailbox {
  private readonly emails = new Map<string, FetchedEmail>();
  constructor(now = new Date()) {
    for (let back = 2; back >= 0; back--) {
      const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
      const [y, m] = [first.getUTCFullYear(), first.getUTCMonth() + 1];
      monthOfSamples(y, m, back ? 31 : now.getUTCDate()).forEach((s, i) => this.emails.set(`demo-${y}-${pad(m)}-${i}`, toFetched(s)));
    }
    this.emails.set('demo-unread', toFetched(base('credit_cards@icici.bank.in', 'Alert', 'INR 450.00 was spent on your ICICI Bank Credit Card XX5005 in a wording this version has not met.', now.toISOString())));
  }
  async list(): Promise<string[]> {
    return [...this.emails.keys()];
  }
  async get(id: string): Promise<FetchedEmail | null> {
    return this.emails.get(id) ?? null;
  }
}

export function demoUser(store: Store, syncer: Syncer): User {
  const user = store.findOrCreateUser('demo', 'demo@example.com');
  const { changes } = store.user(user.id).prepare('INSERT OR IGNORE INTO gmail_connections (email, refresh_token, created_at) VALUES (?, ?, ?)').run('demo@example.com', 'demo', Date.now());
  if (changes) {
    const db = store.user(user.id);
    const limits: [string, string, number][] = [['Groceries', 'AED', 800], ['Dining', 'AED', 150], ['Shopping', 'AED', 50], ['Groceries', 'INR', 10_000], ['Dining', 'INR', 5_000], ['Health', 'INR', 3_000]];
    for (const [name, currency, amount] of limits) setLimit(db, listCategories(db).find((c) => c.name === name)!.id, currency, amount);
    void syncer.sync(user.id);
  }
  return user;
}
