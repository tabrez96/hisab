import type { Bank, ParseResult, TxKind } from './types.ts';
import { MONEY, isoDate, money, skipOrUnread } from './util.ts';

const TZ = 'Asia/Kolkata';

function card(kind: TxKind, cur: string, amount: string, digits: string, merchant: string, date: string | null, merchantGeneric = false): ParseResult {
  const value = money(cur, amount);
  if (!date || !(value.amountMinor > 0)) return { type: 'unread' };
  return { type: 'transaction', tx: { accountKind: 'credit_card', digits, date, merchant, merchantGeneric, kind, ...value } };
}

const HDFC_USED = new RegExp(`HDFC Bank (?:\\w+ )?Credit Card ending in (\\d{4}) ?\\. ?You made a transaction of ${MONEY} at (.+?) on (\\d\\d)-(\\d\\d)-(\\d{4})`);
const HDFC_DEBITED = new RegExp(`${MONEY} (?:has been|is) debited from your HDFC Bank (?:\\w+ )?Credit Card ending (?:in )?(\\d{4}) towards (.+?) on (\\d\\d) (\\w{3}),? (\\d{4})`);

export const hdfc: Bank = {
  id: 'hdfc',
  name: 'HDFC Bank',
  timeZone: TZ,
  // Indian banks moved to .bank.in addresses in 2026. The older ones matter for past alerts.
  senders: ['alerts@hdfcbank.bank.in', 'alerts@hdfcbank.net'],
  parse(email) {
    const { text } = email;
    let m = text.match(HDFC_USED);
    if (m) return card('purchase', m[2]!, m[3]!, m[1]!, m[4]!, isoDate(m[5]!, m[6]!, m[7]!));
    m = text.match(HDFC_DEBITED);
    if (m) return card('purchase', m[1]!, m[2]!, m[3]!, m[4]!, isoDate(m[5]!, m[6]!, m[7]!));
    // The same sender reports savings account payments, which are not covered yet.
    if (/(debited from|credited to) your (HDFC Bank )?(account|a\/c)/i.test(text)) return { type: 'skip' };
    return skipOrUnread(email, /credit card/i);
  },
};

const ICICI_USED = new RegExp(`ICICI Bank Credit Card XX(\\d{4}) has been used for a transaction of ${MONEY} on (\\w{3}) (\\d\\d), (\\d{4}) at [\\d:]+\\. Info: (.+?)\\. The Available Credit Limit`);
const ICICI_REVERSAL = new RegExp(`reversal of ${MONEY} has been done on your ICICI Bank Credit Card XX(\\d{4}) on (\\w+) (\\d\\d), (\\d{4})`);

export const icici: Bank = {
  id: 'icici',
  name: 'ICICI Bank',
  timeZone: TZ,
  senders: ['credit_cards@icici.bank.in', 'credit_cards@icicibank.com'],
  parse(email) {
    const { text } = email;
    // The time in these alerts is on a 12-hour clock with no AM or PM, so only the date is used.
    let m = text.match(ICICI_USED);
    if (m) return card('purchase', m[2]!, m[3]!, m[1]!, m[7]!, isoDate(m[5]!, m[4]!, m[6]!));
    m = text.match(ICICI_REVERSAL);
    if (m) return card('refund', m[1]!, m[2]!, m[3]!, 'Card reversal', isoDate(m[5]!, m[4]!, m[6]!), true);
    if (/We have received payment of|converted the purchase/.test(text)) return { type: 'skip' };
    return skipOrUnread(email, /credit card/i);
  },
};

const SBI_SPENT = new RegExp(`${MONEY} spent on your SBI Credit Card ending (?:with )?(\\d{4}) at (.+?) on (\\d\\d)/(\\d\\d)/(\\d{2,4})`);

export const sbiCard: Bank = {
  id: 'sbi-card',
  name: 'SBI Card',
  timeZone: TZ,
  senders: ['onlinesbicard@sbicard.com'],
  parse(email) {
    const { text } = email;
    const m = text.match(SBI_SPENT);
    if (m) return card('purchase', m[1]!, m[2]!, m[3]!, m[4]!, isoDate(m[5]!, m[6]!, m[7]!));
    return skipOrUnread(email, /credit card/i);
  },
};
