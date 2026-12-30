export interface Email {
  /** Bare address, lower case. */
  from: string;
  subject: string;
  /** Body as one line of plain text. */
  text: string;
  receivedAt: Date;
}

export interface FetchedEmail extends Email {
  /** Gmail confirmed that the bank's domain really sent it. */
  senderVerified: boolean;
}

export type AccountKind = 'savings' | 'credit_card';
export type TxKind = 'purchase' | 'refund' | 'cash' | 'transfer' | 'own_transfer' | 'card_payment';

export interface ParsedTransaction {
  accountKind: AccountKind;
  /** Trailing digits of the account or card, as many as the email shows. May be empty. */
  digits: string;
  /** YYYY-MM-DD in the bank's own time zone. */
  date: string;
  merchant: string;
  /** True when the email names no merchant or payee and `merchant` is a stand-in. */
  merchantGeneric?: boolean;
  amountMinor: number;
  currency: string;
  kind: TxKind;
  /** The same on every copy of one alert. A repeat within a day is a resent copy; later ones are new events. */
  fingerprint?: string;
}

export type ParseResult =
  | { type: 'transaction'; tx: ParsedTransaction }
  /** Adds the payee to a transfer that another email reported. */
  | { type: 'payee'; accountKind: AccountKind; digits: string; payee: string }
  /** Money in, codes, statements, payments received: understood, and not spending. */
  | { type: 'skip' }
  /** Looks like spending, but the wording is new. Shown to the user, never guessed. */
  | { type: 'unread' };

export interface Bank {
  id: string;
  name: string;
  timeZone: string;
  senders: string[];
  parse(email: Email): ParseResult;
}
