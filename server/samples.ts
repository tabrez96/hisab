import type { FetchedEmail } from './banks/types.ts';
import { htmlToLine } from './html.ts';

/* Invented people, cards and amounts, in the banks' real wording. Used by the demo and the tests. */

export type Sample = Omit<FetchedEmail, 'text'> & { html: string };

export const base = (from: string, subject: string, html: string, at: string): Sample => ({ from, subject, html, receivedAt: new Date(at), senderVerified: true });
export const pad = (n: number): string => String(n).padStart(2, '0');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const split = (at: string) => ({ y: at.slice(0, 4), m: at.slice(5, 7), d: at.slice(8, 10), mon: MON[Number(at.slice(5, 7)) - 1]! });

/** `at` is a time in the bank's own country, YYYY-MM-DDTHH:MM. */
const ind = (at: string): string => `${at}:00+05:30`;
const uae = (at: string): string => `${at}:00+04:00`;

export const sample = {
  hdfc(at: string, amount: string, merchant: string, digits = '4321'): Sample {
    const { y, m, d } = split(at);
    return base('alerts@hdfcbank.bank.in', 'We noticed a transaction on your Credit Card', `<p>Dear Customer,</p><p>Greetings from HDFC Bank.</p>Thank you for using your HDFC Bank Credit Card ending in <b>${digits}</b>.You made a transaction of <b>Rs. ${amount}</b> at <b>${merchant}</b> on <b>${d}-${m}-${y} 19:21:53</b>.<br><b>Authorization code:</b> 000000 If you did not do this transaction, please act immediately.`, ind(at));
  },
  hdfcOlder(at: string, amount: string, merchant: string, digits = '4321'): Sample {
    const { y, d, mon } = split(at);
    return base('alerts@hdfcbank.bank.in', 'A payment was made using your Credit Card', `Dear Customer,<br>Greetings from HDFC Bank. We would like to inform you that <b>Rs. ${amount}</b> has been debited from your HDFC Bank Credit Card ending <b>${digits}</b> towards <b>${merchant}</b> on <b>${d} ${mon}, ${y} at 11:57:06</b>. To check your available balance`, ind(at));
  },
  icici(at: string, amount: string, merchant: string, digits = '5005', from = 'credit_cards@icici.bank.in'): Sample {
    const { y, d, mon } = split(at);
    return base(from, 'Transaction alert for your ICICI Bank Credit Card', `Dear Customer,<br><br>Your ICICI Bank Credit Card XX${digits} has been used for a transaction of ${amount} on ${mon} ${d}, ${y} at 01:22:21. Info: ${merchant}. The Available Credit Limit on your card is INR 1,00,000.00 and Total Credit Limit is INR 2,00,000.00.`, ind(at));
  },
  iciciReversal(at: string, amount: string, digits = '5005'): Sample {
    const { y, d, m } = split(at);
    const month = new Date(`${y}-${m}-01`).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
    return base('credit_cards@icici.bank.in', `Reversal processed on your ICICI Bank Credit Card XX${digits}`, `<td>Greetings from ICICI Bank.</td> We wish to inform you that the reversal of INR ${amount} has been done on your ICICI Bank Credit Card XX${digits} on ${month} ${d}, ${y}. For any clarification`, ind(at));
  },
  sbi(at: string, amount: string, merchant: string, digits = '6161'): Sample {
    const { y, m, d } = split(at);
    return base('onlinesbicard@sbicard.com', 'Transaction Alert from SBI Card', `<title>Untitled Document</title><p>Dear Cardholder,</p><td>Rs.${amount} spent on your SBI Credit Card ending ${digits} at ${merchant} on ${d}/${m}/${y.slice(2)}. Trxn. not done by you? Report at https://sbicard.com/Dispute .</td> Now convert your purchases of <b>Rs.200</b> and above`, ind(at));
  },
  enbdRefund(at: string, amount: string, merchant: string, available = '20,000.00'): Sample {
    return base('alert@emiratesnbd.com', 'Credit transaction alert for your Emirates NBD Credit Card ending 7007', `<strong>Dear Customer,</strong><td>Amount of AED ${amount} from ${merchant} has been credited to your card ending 7007. Available Limit is AED ${available}</td><td>عميلنا العزيز،</td>`, uae(at));
  },
  enbdAlert(at: string, sentence: string): Sample {
    return base('alert@emiratesnbd.com', 'Emirates NBD Transaction advice for account ending with 1101', `Be alert, stay safe. <strong>Dear Customer,</strong><td>${sentence}</td><strong>Be aware.</strong> In our emails, we will never ask you for confidential information`, uae(at));
  },
  enbdOnline(at: string, subject: string, details: string): Sample {
    return base('onlinebanking@emiratesnbd.com', subject, `<td>CIF: ***01***</td><strong>Dear Customer,</strong><br/>Please see details below:<br />${details}`, uae(at));
  },
  enbdCardPayment(at: string, amount: string): Sample[] {
    return [
      sample.enbdAlert(at, `AED ${amount} has been deducted from your account 021XXX47XXX01 towards payment of your Credit Card ending 7007.`),
      sample.enbdOnline(at, 'Credit card payment', `<strong>Payment from: </strong>Savings account ending with 1101<br/><strong> Credit card: </strong> 400000******7007 <strong> Amount: </strong> AED ${amount}<br/><strong> Reference number: </strong> 0000 <strong> Status: </strong> Success`),
    ];
  },
  enbdTransfer(at: string, amount: string, payee: string): Sample {
    return sample.enbdOnline(at, 'Transfer to other Emirates NBD accounts', `<strong>Type of transfer: </strong>Transfer to other Emirates NBD account<br/><strong>From account: </strong>Savings account ending with 1101<br/><strong>Beneficiary name:</strong> ${payee}<br/><strong>Beneficiary account:</strong> AE000***31***<br/><strong>Amount: </strong>AED ${amount}<br/><strong>Status:</strong> Success`);
  },
  enbdOwnTransfer(at: string, amount: string): Sample {
    return sample.enbdOnline(at, 'Transfer between own accounts', `Transfer details:<strong> From account: </strong>Savings account ending with 101<strong> To account: </strong>Current account ending with 102<strong> Amount: </strong>AED ${amount}<strong> Description: </strong><strong> Status: </strong>SUCCESS`);
  },
  enbdRemit(at: string, aed: string, inr: string, payee: string): Sample[] {
    return [
      sample.enbdAlert(at, `AED ${aed} has been deducted from your account 021XXX47XXX01 for issuance of DirectRemit. The available balance is AED 215.60.`),
      sample.enbdOnline(at, 'DirectRemit to India', `Here is a consolidated status of your DirectRemit to India with the reference number 0000.<br/><strong>From account: </strong>Savings account ending with 1101<br/><strong>Beneficiary name: </strong>${payee}<br/><strong>Beneficiary account/IBAN:</strong> 100***00***<br/><strong>Amount:</strong> INR ${inr}<br/><strong>Status:</strong> Success`),
    ];
  },
  enbdLocal(at: string, amount: string, payee: string): Sample[] {
    const { y, d, mon } = split(at);
    return [
      sample.enbdAlert(at, `AED ${amount} has been deducted from your account 021XXX47XXX01 for issuance of Telegraphic Transfer. The available balance is AED 640.35.`),
      sample.enbdOnline(at, 'Local Bank Transfer', `Here is a consolidated status of your Local Bank Transfer.<strong> Transaction Date:</strong> ${d}/${mon}/${y} 12:21 PM<strong> From Account: </strong>021***47***01<strong> Debit Amount: </strong>AED ${amount}<strong> Transaction Amount: </strong>AED ${amount}<strong> Destination Country: </strong>UNITED ARAB EMIRATES<strong> Beneficiary Name:</strong> ${payee}<strong> Beneficiary Account / IBAN: </strong>AE00***31***<strong> Status: </strong>Success`),
    ];
  },
  enbdAtm(at: string, amount: string): Sample {
    const { y, d, mon } = split(at);
    return base('atmbanking@emiratesnbd.com', 'Cash Withdrawal', `Your ATM withdrawal transaction was successfully completed on <b>${Number(d)}th ${mon} ${y}</b> at <b>21:55 PM</b>. Transaction details: <td>Amount:</td><td>AED ${amount}</td><td>Available balance:</td><td>AED 1,912.40</td><td>Card number:</td><td>400000XXXXXX8008</td><td>Account number:</td><td>021XXX47XXX01</td><td>Machine location:</td><td>City Hypermarket</td>`, uae(at));
  },
  enbdSalary(at: string, amount: string): Sample {
    return sample.enbdAlert(at, `AED ${amount} has been credited to account 021XXX47XXX01. Current balance is AED 19250.75. Credits post cut-offs will be available next day.`);
  },
};

export const toFetched = ({ html, ...rest }: Sample): FetchedEmail => ({ ...rest, text: htmlToLine(html) });
