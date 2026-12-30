import type { Bank } from './types.ts';
import { emiratesNbd } from './emirates-nbd.ts';
import { hdfc, icici, sbiCard } from './indian-cards.ts';

/** Raise this when a parser learns new wording: emails left unread by an older version are tried again. */
export const PARSER_VERSION = 1;

export const BANKS: Bank[] = [emiratesNbd, hdfc, icici, sbiCard];

export const bankForSender = (address: string): Bank | undefined => BANKS.find((b) => b.senders.includes(address.toLowerCase()));
export const bankName = (id: string): string => BANKS.find((b) => b.id === id)?.name ?? id;
