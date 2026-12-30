import { describe, expect, it } from 'vitest';
import { bankForSender } from '../server/banks/index.ts';
import { sample, toFetched, type Sample } from '../server/samples.ts';

const parse = (s: Sample) => bankForSender(s.from)!.parse(toFetched(s));
const tx = (s: Sample) => {
  const r = parse(s);
  if (r.type !== 'transaction') throw new Error(`got ${r.type}`);
  return r.tx;
};
const alert = (sentence: string) => parse(sample.enbdAlert('2026-05-01T10:00', sentence));

describe('Indian credit cards', () => {
  it('reads both HDFC Bank wordings', () => {
    expect(tx(sample.hdfc('2026-12-29T19:21', '1,291.50', 'Swiggy'))).toMatchObject({ digits: '4321', amountMinor: 129150, currency: 'INR', date: '2026-12-29', merchant: 'Swiggy', kind: 'purchase', accountKind: 'credit_card' });
    expect(tx(sample.hdfcOlder('2026-12-06T11:57', '356.50', 'PAY*SWIGGY FOOD'))).toMatchObject({ digits: '4321', amountMinor: 35650, date: '2026-12-06', merchant: 'PAY*SWIGGY FOOD' });
  });
  it('reads ICICI Bank from its old and new addresses, in rupees and dirhams', () => {
    expect(tx(sample.icici('2026-04-08T13:22', 'INR 9,240.00', 'STAR INSURANCE CYBS SI', '2222', 'credit_cards@icicibank.com'))).toMatchObject({ digits: '2222', amountMinor: 924000, currency: 'INR', date: '2026-04-08', merchant: 'STAR INSURANCE CYBS SI' });
    expect(tx(sample.icici('2026-03-06T11:27', 'AED 7.00', 'e&amp; Digital App'))).toMatchObject({ currency: 'AED', amountMinor: 700, merchant: 'e& Digital App' });
  });
  it('reads an ICICI Bank reversal as a refund', () => {
    expect(tx(sample.iciciReversal('2026-10-03T14:00', '1092.64'))).toMatchObject({ kind: 'refund', amountMinor: 109264, date: '2026-10-03', digits: '5005' });
  });
  it('reads SBI Card and is not confused by its adverts', () => {
    expect(tx(sample.sbi('2026-12-20T20:57', '4,310.00', 'BOOKNOOK'))).toMatchObject({ digits: '6161', amountMinor: 431000, date: '2026-12-20', merchant: 'BOOKNOOK' });
  });
  it('skips declined payments, codes, bill payments and savings account mail', () => {
    const html = (from: string, body: string): Sample => ({ from, subject: '', html: body, receivedAt: new Date(), senderVerified: true });
    for (const s of [
      html('onlinesbicard@sbicard.com', 'Transaction of Rs.8,150.00 on SBI Credit Card ending with 6161 at A SHOP has been declined.'),
      html('alerts@hdfcbank.bank.in', '000000 is your OTP to verify a purchase of Rs. 10 on your credit card.'),
      html('credit_cards@icici.bank.in', 'We have received payment of INR 6420.00 on your ICICI Bank Credit Card account 4000 XXXX XXXX 5005 on 08-Apr-2026.'),
      html('alerts@hdfcbank.bank.in', 'Rs.233.00 is debited from your account ending 9999 towards VPA a@b on 13-12-26. Apply for a credit card.'),
    ]) expect(parse(s).type).toBe('skip');
  });
  it('reports spending in new wording instead of guessing', () => {
    expect(parse({ from: 'alerts@hdfcbank.bank.in', subject: '', html: 'You spent Rs. 100 using HDFC Bank Credit Card 4321', receivedAt: new Date(), senderVerified: true }).type).toBe('unread');
  });
  it('is not put off by safety advice printed under an alert', () => {
    const advice = 'Never share your OTP with anyone. We never ask for a one-time password. If a payment is not yours, it may be declined. Never share your OTP, even if the caller says your card number is 4321. Do not give an OTP to callers asking about card 4321. Call us if a payment was declined.';
    for (const from of ['alerts@hdfcbank.bank.in', 'credit_cards@icici.bank.in', 'onlinesbicard@sbicard.com']) {
      expect(parse({ from, subject: '', html: `You spent Rs. 100 using Credit Card 4321. ${advice}`, receivedAt: new Date(), senderVerified: true }).type).toBe('unread');
    }
  });
  it.each(['Purchase at Coffee Shop for Rs. 100 on Credit Card 4321.', 'You spent Rs. 100 using Credit Card 4321.', 'Purchase of Rs. 100 on Credit Card 4321.'])('is not put off by a footer under "%s"', (html) => {
    for (const footer of ['Register for e-statement today.', 'Your bill is due on 05-06-2026.']) {
      expect(parse({ from: 'alerts@hdfcbank.bank.in', subject: '', html: `${html} ${footer}`, receivedAt: new Date(), senderVerified: true }).type).toBe('unread');
    }
  });
  it.each(['Your Credit Card e-statement', 'Payment due on your Credit Card'])('skips an email with the subject "%s"', (subject) => {
    const html = 'Rs. 900 for every purchase on Credit Card 4321 is due on 05-06-2026.';
    expect(parse({ from: 'alerts@hdfcbank.bank.in', subject, html, receivedAt: new Date(), senderVerified: true }).type).toBe('skip');
  });
  it('does not take "due to" in a subject for a reminder', () => {
    const html = 'Rs. 100 has been debited to Credit Card 4321.';
    expect(parse({ from: 'alerts@hdfcbank.bank.in', subject: 'Credit Card debited due to annual fee', html, receivedAt: new Date(), senderVerified: true }).type).toBe('unread');
  });
  it.each(['OTP: 123456 for a purchase of Rs. 100 on your credit card 4321.', 'OTP for your purchase of Rs. 10 on Credit Card 4321 is 123456.', 'Use 123456 as OTP for a purchase of Rs. 10 on Credit Card 4321.', 'Your purchase of Rs. 10 on Credit Card 4321 was declined.'])('skips "%s"', (html) => {
    expect(parse({ from: 'alerts@hdfcbank.bank.in', subject: '', html, receivedAt: new Date(), senderVerified: true }).type).toBe('skip');
  });
});

describe('Emirates NBD', () => {
  it('reads a card refund, and gives a resent copy the same fingerprint', () => {
    const first = tx(sample.enbdRefund('2026-05-02T10:16', '684.17', 'Namshi'));
    expect(first).toMatchObject({ kind: 'refund', accountKind: 'credit_card', digits: '7007', amountMinor: 68417, currency: 'AED', merchant: 'Namshi' });
    expect(tx(sample.enbdRefund('2026-05-02T10:20', '684.17', 'Namshi')).fingerprint).toBe(first.fingerprint);
    expect(tx(sample.enbdRefund('2026-05-02T10:20', '684.17', 'Namshi', '20,684.17')).fingerprint).not.toBe(first.fingerprint);
  });
  it('skips money coming in', () => {
    expect(parse(sample.enbdSalary('2026-10-28T06:40', '18000.00')).type).toBe('skip');
    expect(alert('AED 305.64 has been transferred to your account 021XXX47XXX01. The available balance is AED 612.80.').type).toBe('skip');
    expect(alert('AED 0.75 has been credited to your account no. 021XXX47XXX01 - charge reversal credit. The available balance is AED 5120.40.').type).toBe('skip');
  });
  it('reads both emails about a card bill payment', () => {
    for (const s of sample.enbdCardPayment('2026-11-12T23:58', '100.00')) expect(tx(s)).toMatchObject({ kind: 'card_payment', digits: '1101', amountMinor: 10000 });
  });
  it('reads transfers out', () => {
    expect(tx(sample.enbdTransfer('2026-11-12T09:43', '164.00', 'Lina Aziz'))).toMatchObject({ kind: 'transfer', merchant: 'Lina Aziz', amountMinor: 16400 });
    const [short, full] = sample.enbdLocal('2026-08-15T12:21', '1,050.00', 'Omar Haddad');
    expect(tx(short!)).toMatchObject({ kind: 'transfer', merchantGeneric: true, amountMinor: 105000 });
    expect(tx(full!)).toMatchObject({ kind: 'transfer', merchant: 'Omar Haddad', digits: '01', date: '2026-08-15' });
  });
  it('takes the dirham amount of a remittance and only the name from the rupee email', () => {
    const [aed, inr] = sample.enbdRemit('2026-07-25T19:31', '106.28', '2,417.00', 'MEERA NAIR');
    expect(tx(aed!)).toMatchObject({ currency: 'AED', amountMinor: 10628, merchant: 'DirectRemit' });
    expect(parse(inr!)).toEqual({ type: 'payee', accountKind: 'savings', digits: '1101', payee: 'MEERA NAIR' });
  });
  it('tells own accounts from other people', () => {
    expect(tx(sample.enbdOwnTransfer('2026-08-18T14:05', '250.00'))).toMatchObject({ kind: 'own_transfer', digits: '101' });
    const own = alert('AED 2750.00 has been debited from your account no. 021XXX47XXX01 RMA TR REF ABC TO ACC 101XXX47XXX-02. The available balance is AED 1.');
    const other = alert('AED 2750.00 has been debited from your account no. 021XXX47XXX01 RMA TR REF ABC TO ACC 101XXX55XXX-02. The available balance is AED 1.');
    expect(own).toMatchObject({ tx: { kind: 'own_transfer' } });
    expect(other).toMatchObject({ tx: { kind: 'transfer' } });
  });
  it('reads a cash withdrawal without mistaking its location for a shop', () => {
    const cash = tx(sample.enbdAtm('2026-11-02T21:55', '1,300.00'));
    expect(cash).toMatchObject({ kind: 'cash', amountMinor: 130000, date: '2026-11-02', digits: '01', merchant: 'ATM withdrawal' });
  });
  it('leaves out accounts other than savings', () => {
    expect(alert('The cheque number 000123 for AED 5350.00 has been cleared from account 101-XXX47XXX-02 on 01-10-2026 02:50:55 PM.').type).toBe('skip');
  });
  it('reports what it only partly understands', () => {
    expect(alert('The cheque number 000123 for AED 50.00 has been cleared from account 021-XXX47XXX-01 on 01-02-0099 02:50:55 PM.').type).toBe('unread');
    expect(alert('The cheque number 000123 for AED 50.00 has been cleared from account 021-XXX47XXX-01 on 31-02-2026 02:50:55 PM.').type).toBe('unread');
    expect(alert('The cheque number 000123 for AED 50.00 has been cleared from your account 021XXX47XXX01.').type).toBe('unread');
    expect(parse(sample.enbdOnline('2026-05-01T10:00', 'Payment', 'AED 100.00 has been debited from your Savings account 1101. Amount: AED 100.00')).type).toBe('unread');
  });
  it('reads the account type in any capitals', () => {
    const s = sample.enbdTransfer('2026-11-12T09:43', '164.00', 'Lina Aziz');
    expect(tx({ ...s, html: s.html.replace('Savings', 'SAVINGS') })).toMatchObject({ kind: 'transfer' });
  });
  it('dates an email by the clock in Dubai', () => {
    expect(tx({ ...sample.enbdTransfer('2026-11-12T09:43', '1.00', 'A'), receivedAt: new Date('2026-10-31T21:00:00Z') }).date).toBe('2026-11-01');
  });
  it('skips a transfer that failed', () => {
    const s = sample.enbdTransfer('2026-11-12T09:43', '164.00', 'Lina Aziz');
    expect(parse({ ...s, html: s.html.replace('Success', 'Failed') }).type).toBe('skip');
  });
});
