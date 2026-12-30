import type { Bank, Email, ParseResult, TxKind } from './types.ts';
import { MONEY, dateIn, isoDate, money, skipOrUnread } from './util.ts';

/*
 * One payment often brings two emails: a short one from alert@ and a fuller one
 * from OnlineBanking@. Both are parsed here; the ledger joins them.
 *
 * Account numbers are masked, e.g. 021XXX47XXX01: the first three digits are the
 * account type and the last two its ending. Only savings accounts are in scope.
 */
const TZ = 'Asia/Dubai';
const MASK = String.raw`(\d{3}[-X*]+\d+[-X*]+\d+)`;
const OTHER_ACCOUNT_TYPES = new Set(['101', '076']); // Current, investment cash.

const ending = (mask: string): string => mask.match(/\d+$/)![0];
const isSavings = (type: string): boolean => type.toLowerCase() === 'savings';
const isOtherAccount = (mask: string): boolean => OTHER_ACCOUNT_TYPES.has(mask.slice(0, 3));
/**
 * The middle digits come from the customer number, so a match means both accounts
 * are almost certainly theirs. Only two digits show, so about one stranger in a
 * hundred matches too; the app lets the user count such a transfer after all.
 */
const sameCustomer = (a: string, b: string): boolean => a.match(/[-X*](\d+)[-X*]/)?.[1] === b.match(/[-X*](\d+)[-X*]/)?.[1];

function build(
  email: Email,
  kind: TxKind,
  cur: string,
  amount: string,
  digits: string,
  merchant: string,
  extra: { merchantGeneric?: boolean; date?: string | null; fingerprint?: string; card?: boolean } = {},
): ParseResult {
  const value = money(cur, amount);
  if (!(value.amountMinor > 0) || extra.date === null) return { type: 'unread' };
  return {
    type: 'transaction',
    tx: {
      accountKind: extra.card ? 'credit_card' : 'savings',
      digits,
      date: extra.date ?? dateIn(TZ, email.receivedAt),
      merchant,
      merchantGeneric: extra.merchantGeneric,
      kind,
      fingerprint: extra.fingerprint,
      ...value,
    },
  };
}

function parseAlert(email: Email): ParseResult {
  const { text } = email;
  const subjectDigits = email.subject.match(/account ending with (\d{4})/)?.[1];
  let m: RegExpMatchArray | null;

  if ((m = text.match(new RegExp(`Amount of ${MONEY} from (.+?) has been credited to your card ending (\\d{4})\\.?(?: Available Limit is [A-Z]{3} ([\\d,.]+))?`)))) {
    // The bank sometimes sends the same refund twice. The limit left on the card ties the copies together.
    const fingerprint = m[5] ? ['refund', m[4], m[1], m[2], m[3], m[5].replace(/\D/g, '')].join('|') : undefined;
    return build(email, 'refund', m[1]!, m[2]!, m[4]!, m[3]!, { card: true, fingerprint });
  }
  if ((m = text.match(new RegExp(`${MONEY} has been deducted from your account ${MASK} (towards payment of your Credit Card ending \\d{4}|for issuance of (.+?))\\.(?: |$)`)))) {
    if (isOtherAccount(m[3]!)) return { type: 'skip' };
    const digits = subjectDigits ?? ending(m[3]!);
    return m[5]
      ? build(email, 'transfer', m[1]!, m[2]!, digits, m[5], { merchantGeneric: true })
      : build(email, 'card_payment', m[1]!, m[2]!, digits, 'Credit card payment');
  }
  if ((m = text.match(new RegExp(`${MONEY} has been debited from your account no\\. ${MASK} (.+?)\\. The available balance`)))) {
    if (isOtherAccount(m[3]!)) return { type: 'skip' };
    const digits = subjectDigits ?? ending(m[3]!);
    const to = m[4]!.match(new RegExp(`TO ACC ${MASK}`));
    if (to) {
      return sameCustomer(m[3]!, to[1]!)
        ? build(email, 'own_transfer', m[1]!, m[2]!, digits, 'Transfer to own account')
        : build(email, 'transfer', m[1]!, m[2]!, digits, 'Bank transfer', { merchantGeneric: true });
    }
    return build(email, 'purchase', m[1]!, m[2]!, digits, m[4]!);
  }
  if ((m = text.match(new RegExp(`cheque number \\d+ for ${MONEY} has been cleared from account ${MASK} on (\\d\\d)-(\\d\\d)-(\\d{4})`)))) {
    if (isOtherAccount(m[3]!)) return { type: 'skip' };
    return build(email, 'transfer', m[1]!, m[2]!, subjectDigits ?? ending(m[3]!), 'Cheque', { date: isoDate(m[4]!, m[5]!, m[6]!) });
  }
  // The bank's published card wording, known from its text messages. Not yet seen in an email.
  if ((m = text.match(new RegExp(`Purchase of ${MONEY} with (?:your )?(Debit|Credit) Card ending (?:with )?(\\d{4}) at (.+?)\\. Av`, 'i')))) {
    const card = m[3]!.toLowerCase() === 'credit';
    // A debit card's digits are not the account's, so the account is left open.
    return build(email, 'purchase', m[1]!, m[2]!, card ? m[4]! : '', m[5]!, { card });
  }
  if (/has been (credited|transferred) to (your )?account/.test(text)) return { type: 'skip' };
  return skipOrUnread(text, /\b(account|card)\b/i);
}

function parseOnlineBanking(email: Email): ParseResult {
  const { text } = email;
  const status = text.match(/\bStatus: ?(\w+)/i)?.[1];
  if (status && !/^success/i.test(status)) return { type: 'skip' };
  let m: RegExpMatchArray | null;

  if ((m = text.match(new RegExp(`Payment from: ?(\\w+) account ending with (\\d+) Credit card: ?\\S+ Amount: ?${MONEY}`)))) {
    if (!isSavings(m[1]!)) return { type: 'skip' };
    return build(email, 'card_payment', m[3]!, m[4]!, m[2]!, 'Credit card payment');
  }
  if ((m = text.match(new RegExp(`Transfer details: ?From account: ?(\\w+) account ending with (\\d+) To account: .+? Amount: ?${MONEY}`)))) {
    if (!isSavings(m[1]!)) return { type: 'skip' };
    return build(email, 'own_transfer', m[3]!, m[4]!, m[2]!, 'Transfer to own account');
  }
  if ((m = text.match(/status of your DirectRemit .+? From account: ?(\w+) account ending with (\d+) Beneficiary name: ?(.+?) Beneficiary account/i))) {
    // The amount here is what arrives in rupees. What left the account is in the alert@ email.
    return isSavings(m[1]!) ? { type: 'payee', accountKind: 'savings', digits: m[2]!, payee: m[3]! } : { type: 'skip' };
  }
  if ((m = text.match(new RegExp(`From account: ?(\\w+) account ending with (\\d+) Beneficiary name: ?(.+?) Beneficiary account.*? Amount: ?${MONEY}`, 'i')))) {
    if (!isSavings(m[1]!)) return { type: 'skip' };
    return build(email, 'transfer', m[4]!, m[5]!, m[2]!, m[3]!);
  }
  if ((m = text.match(new RegExp(`Transaction Date: ?(\\d\\d)/(\\w{3})/(\\d{4}).*? From Account: ?${MASK} Debit Amount: ?${MONEY}.*? Beneficiary Name: ?(.+?) Beneficiary Account`)))) {
    if (isOtherAccount(m[4]!)) return { type: 'skip' };
    return build(email, 'transfer', m[5]!, m[6]!, ending(m[4]!), m[7]!, { date: isoDate(m[1]!, m[2]!, m[3]!) });
  }
  return /\bAmount:/i.test(text) ? { type: 'unread' } : skipOrUnread(text, /\baccount\b/i);
}

function parseAtm(email: Email): ParseResult {
  const m = email.text.match(new RegExp(`withdrawal transaction was successfully completed on (\\d+)\\w\\w (\\w{3})\\w* (\\d{4}).*? Amount: ?${MONEY}.*? Account number: ?${MASK}`));
  if (!m) return skipOrUnread(email.text, /\baccount\b/i);
  if (isOtherAccount(m[6]!)) return { type: 'skip' };
  return build(email, 'cash', m[4]!, m[5]!, ending(m[6]!), 'ATM withdrawal', { date: isoDate(m[1]!, m[2]!, m[3]!) });
}

export const emiratesNbd: Bank = {
  id: 'emirates-nbd',
  name: 'Emirates NBD',
  timeZone: TZ,
  senders: ['alert@emiratesnbd.com', 'onlinebanking@emiratesnbd.com', 'atmbanking@emiratesnbd.com'],
  parse(email) {
    if (email.from.startsWith('alert@')) return parseAlert(email);
    if (email.from.startsWith('onlinebanking@')) return parseOnlineBanking(email);
    return parseAtm(email);
  },
};
