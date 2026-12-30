import type { ParseResult } from './types.ts';

/** Matches `AED 1,234.50`, `Rs.950.00`, `INR 1,23,456.70`. Two groups: currency, number. */
export const MONEY = String.raw`(Rs\.?|₹|[A-Z]{3})\s*([\d,]+(?:\.\d+)?)`;

export function currencyCode(raw: string): string {
  return /^(Rs\.?|₹)$/.test(raw) ? 'INR' : raw;
}

export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function toMinor(amount: string, currency: string): number {
  const minor = Math.round(Number(amount.replaceAll(',', '')) * 10 ** minorDigits(currency));
  return Number.isSafeInteger(minor) ? minor : NaN;
}

export function money(currency: string, amount: string): { currency: string; amountMinor: number } {
  const code = currencyCode(currency);
  return { currency: code, amountMinor: toMinor(amount, code) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Day, month (number or name) and year (2 or 4 digits) to YYYY-MM-DD, or null if not a real date. */
export function isoDate(day: string, month: string, year: string): string | null {
  const m = /^\d+$/.test(month) ? Number(month) : MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  const y = year.length === 2 ? 2000 + Number(year) : Number(year);
  const date = new Date(Date.UTC(y, m - 1, Number(day)));
  if (m < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== Number(day)) return null;
  return date.toISOString().slice(0, 10);
}

export function dateIn(timeZone: string, at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

const LOOKS_LIKE_SPENDING =
  /\b(spent|purchase|debited|deducted|withdrawn|withdrawal|refund(ed)?|revers(al|ed)|used for a transaction|made a transaction|cheque\b.*\bcleared)\b/i;
const HAS_MONEY = new RegExp(MONEY);

/* A code being given, or a payment that failed. Not the "never share your OTP" printed under real alerts. */
const OTP = '(?:OTP|one[- ]time password)';
const NOT_A_PAYMENT = new RegExp(
  String.raw`\b(?:\d{4,8} (?:is|as) (?:your |the )?${OTP}|${OTP}(?: (?:for|to)\b(?:[^.]|Rs\.|\.\d){0,80}?)?(?: is:?|:) ?\d{4,8}|(?<!\bif\b[^.]{0,80})(?:is|was|been) (?:declined|unsuccessful))\b`,
  'i',
);

/* Statements and reminders mention purchases in general. Footers mention statements under real alerts, so what the email says happened decides. */
const NOTICE = /\b(is due on|e-?statement)\b/i;
const MONEY_MOVED = new RegExp(String.raw`\b(?:spent|debited|deducted|withdrawn|used for a transaction|made a transaction|cheque\b.*\bcleared|(?:purchase|withdrawal|refund|reversal) of ${MONEY})`, 'i');

/** For anything no pattern matched. */
export function skipOrUnread(text: string, about: RegExp): ParseResult {
  if (NOT_A_PAYMENT.test(text) || (NOTICE.test(text) && !MONEY_MOVED.test(text))) return { type: 'skip' };
  return LOOKS_LIKE_SPENDING.test(text) && HAS_MONEY.test(text) && about.test(text) ? { type: 'unread' } : { type: 'skip' };
}
