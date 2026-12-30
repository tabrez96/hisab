import type { TxKind } from './banks/types.ts';

/** Built-in categories. The keys are fixed; the names are only where each user starts. */
export const BUILTIN_CATEGORIES = {
  groceries: 'Groceries',
  dining: 'Dining',
  transport: 'Transport',
  fuel: 'Fuel',
  shopping: 'Shopping',
  bills: 'Bills and utilities',
  entertainment: 'Entertainment',
  travel: 'Travel',
  health: 'Health',
  transfers: 'Transfers',
  other: 'Other',
} as const;
export type CategoryKey = keyof typeof BUILTIN_CATEGORIES;

/*
 * [text to look for, category, shared name].
 * Card alerts cut names short and SBI Card also drops the spaces, so a space
 * here is optional in the alert. Text of four letters or fewer, or ending in a
 * space, must be a whole word ("ola" must not match "chocolate"). Named
 * merchants must also start a word ("d mart" must not match "grand mart").
 * First match wins, so specific names come before general ones.
 */
type Rule = [string | string[], CategoryKey, string?];

const NAMED: Rule[] = [
  // Food delivery and groceries
  [['swiggy insta mart', 'insta mart', 'swiggy grocery'], 'groceries', 'Swiggy Instamart'],
  ['swiggy dineout', 'dining', 'Swiggy Dineout'],
  ['swiggy', 'dining', 'Swiggy'],
  [['zomato', 'eternal limited'], 'dining', 'Zomato'],
  [['blinkit', 'grofers'], 'groceries', 'Blinkit'],
  ['zepto', 'groceries', 'Zepto'],
  ['big basket', 'groceries', 'BigBasket'],
  [['avenue supermarts', 'd mart'], 'groceries', 'DMart'],
  [['jio mart', 'reliance fresh', 'reliance smart'], 'groceries', 'Reliance'],
  [['max hypermarket', 'spar hyper'], 'groceries', 'SPAR'],
  ['amazon pay in grocery', 'groceries', 'Amazon Grocery'],
  [['amazon grocery', 'amazon fresh', 'amazon now'], 'groceries', 'Amazon Grocery'],
  [['lulu hyper', 'lulu international', 'lulu super', 'lulu'], 'groceries', 'Lulu'],
  ['carrefour', 'groceries', 'Carrefour'],
  ['spinneys', 'groceries', 'Spinneys'],
  ['waitrose', 'groceries', 'Waitrose'],
  ['union coop', 'groceries', 'Union Coop'],
  ['viva supermarket', 'groceries', 'Viva'],
  ['nesto', 'groceries', 'Nesto'],
  [['al madina hyper', 'al maya', 'choithrams', 'west zone'], 'groceries'],
  ['kibsons', 'groceries', 'Kibsons'],
  [['noon minutes'], 'groceries', 'Noon Minutes'],
  [['noon food'], 'dining', 'Noon Food'],
  [['talabat mart'], 'groceries', 'Talabat Mart'],
  ['talabat', 'dining', 'Talabat'],
  ['deliveroo', 'dining', 'Deliveroo'],
  ['careem food', 'dining', 'Careem Food'],
  ['careem quik', 'groceries', 'Careem Quik'],
  ['starbucks', 'dining', 'Starbucks'],
  ['mc donald', 'dining', "McDonald's"],
  [['kfc', 'burger king', 'domino', 'pizza hut', 'subway', 'tim hortons', 'costa coffee', 'cafe coffee day', 'haldiram', 'barbeque nation'], 'dining'],

  // Transport, fuel and travel
  ['uber eats', 'dining', 'Uber Eats'],
  ['uber', 'transport', 'Uber'],
  ['careem', 'transport', 'Careem'],
  [['ola', 'ola cabs', 'ani technologies'], 'transport', 'Ola'],
  ['rapido', 'transport', 'Rapido'],
  [['rta', 'roads and transport authority', 'nol card'], 'transport', 'RTA'],
  [['salik'], 'transport', 'Salik'],
  [['parkin ', 'mawaqif', 'fastag', 'namma yatri', 'metro rail', 'dubai taxi'], 'transport'],
  ['enoc', 'fuel', 'ENOC'],
  ['eppco', 'fuel', 'EPPCO'],
  ['adnoc', 'fuel', 'ADNOC'],
  ['emarat', 'fuel', 'Emarat'],
  [['indian oil', 'iocl'], 'fuel', 'IndianOil'],
  [['bharat petroleum', 'bpcl'], 'fuel', 'Bharat Petroleum'],
  [['hindustan petroleum', 'hpcl'], 'fuel', 'Hindustan Petroleum'],
  ['nayara energy', 'fuel', 'Nayara'],
  ['make my trip', 'travel', 'MakeMyTrip'],
  ['irctc', 'travel', 'IRCTC'],
  ['red bus', 'travel', 'redBus'],
  [['clear trip', 'goibibo', 'ixigo', 'ease my trip', 'yatra online', 'musafir'], 'travel'],
  [['booking com', 'agoda', 'airbnb', 'oyo rooms', 'expedia'], 'travel'],
  [['indigo airlines', 'interglobe', 'go indigo'], 'travel', 'IndiGo'],
  [['emirates airline', 'etihad air', 'fly dubai', 'air arabia', 'air india', 'akasa air', 'spice jet', 'vistara'], 'travel'],

  // Bills
  [['airtel', 'bharti a'], 'bills', 'Airtel'],
  [['reliance jio', 'jio prepaid', 'jio postpaid', 'jio recharge', 'jio'], 'bills', 'Jio'],
  [['vodafone', 'vi postpaid', 'vi prepaid'], 'bills', 'Vi'],
  [['bsnl', 'bescom', 'tata power', 'adani electricity', 'bses'], 'bills'],
  [['amazon pay in utility', 'amazon pay in recharge', 'amazon pay in bill'], 'bills', 'Amazon Pay bills'],
  [['e&', 'etisalat'], 'bills', 'e&'],
  ['dewa', 'bills', 'DEWA'],
  [['du telecom', 'du'], 'bills', 'du'],
  [['tangedco', 'tneb'], 'bills', 'TNEB'],
  [['msedcl', 'mahavitaran'], 'bills', 'Mahavitaran'],
  [['sewa', 'addc', 'tabreed', 'empower', 'virgin mobile'], 'bills'],
  [['sbi life', 'lic of india', 'hdfc life', 'icici prudential'], 'bills'],

  // Shopping and entertainment
  [['prime video', 'amazon prime'], 'entertainment', 'Amazon Prime'],
  [['amazon', 'amzn'], 'shopping', 'Amazon'],
  ['noon', 'shopping', 'Noon'],
  ['flip kart', 'shopping', 'Flipkart'],
  ['myntra', 'shopping', 'Myntra'],
  [['ajio', 'nykaa', 'meesho', 'tata cliq', 'croma', 'reliance digital', 'vijay sales', 'reliance trends', 'pantaloons', 'aditya birla', 'shoppers stop', 'westside', 'lifestyle international', 'decathlon', 'ikea', 'zara', 'sharaf dg', 'jumbo electronics', 'home centre', 'baby shop', 'first cry', 'namshi', 'shein', 'tamara', 'tabby', 'miniso', 'h&m', 'apple store'], 'shopping'],
  ['netflix', 'entertainment', 'Netflix'],
  ['spotify', 'entertainment', 'Spotify'],
  [['book my show', 'bigtree entertainment'], 'entertainment', 'BookMyShow'],
  [['pvr', 'inox', 'vox cinemas', 'reel cinemas', 'novo cinemas'], 'entertainment'],
  [['hotstar', 'you tube', 'osn', 'shahid', 'play station', 'nintendo', 'codashop', 'apple com bill', 'google play'], 'entertainment'],
  [['steam games', 'steam powered'], 'entertainment', 'Steam'],

  // Health
  [['apollo pharmacy', 'apollo hospital'], 'health', 'Apollo'],
  [['optival health', 'med plus'], 'health', 'MedPlus'],
  [['cult fit', 'cure fit'], 'health', 'Cult.fit'],
  [['netmeds', 'pharm easy', '1mg', 'aster pharmac', 'aster clinic', 'aster hospital', 'practo', 'fitness first', 'gymnation'], 'health'],
];

const GENERAL: Rule[] = [
  ['insurance', 'bills'],
  [['pharmac', 'hospital', 'clinic', 'medical', 'diagnostic', 'dental', 'laborator', 'microbiolog', 'health', 'ortho', 'optical', 'gym'], 'health'],
  [['super mark', 'hyper', 'grocer', 'provision', 'vegetable', 'fruits', 'mart'], 'groceries'],
  [['restaurant', 'restauran', 'cafe', 'cafeter', 'bakery', 'bakers', 'coffee', 'biryani', 'kitchen', 'sweets', 'pizza', 'grill', 'food'], 'dining'],
  [['petrol', 'petro', 'fuel', 'filling station', 'service station'], 'fuel'],
  [['taxi', 'cabs', 'parking', 'metro', 'toll'], 'transport'],
  [['airline', 'airways', 'hotel', 'resort', 'travels', 'tours'], 'travel'],
  [['electricity', 'telecom', 'broadband', 'water board', 'recharge', 'postpaid'], 'bills'],
  [['cinema', 'theatre', 'gaming'], 'entertainment'],
  [['fashion', 'textile', 'garment', 'foot wear', 'jewel', 'electronics', 'furniture', 'kids wear', 'silks', 'boutique'], 'shopping'],
];

const words = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}&]+/gu, ' ').trim();

type Matcher = { pattern: RegExp; needle: string; category: CategoryKey; shared?: string };

function compile(rules: Rule[], named: boolean): Matcher[] {
  const start = named ? String.raw`(?<!\p{L})(?:www)?` : '';
  return rules.flatMap(([needles, category, shared]) =>
    [needles].flat().map((needle) => {
      const whole = needle.length <= 4 || needle.endsWith(' ');
      const text = needle.trim().replaceAll(' ', ' ?');
      return { pattern: new RegExp(whole ? `(?<!\\S)${text}(?!\\S)` : start + text, 'u'), needle, category, shared };
    }),
  );
}
const NAMED_MATCHERS = compile(NAMED, true);
const GENERAL_MATCHERS = compile(GENERAL, false);
const find = (matchers: Matcher[], name: string) => matchers.find(({ pattern }) => pattern.test(words(name)));

/** Drops what payment gateways and UPI add around a merchant's name. */
function clean(raw: string): string {
  const name = raw
    .replace(/^UPI-\d+-/i, '')
    .replace(/^(RSP|PAY|RAZ|PYU|CAS|POS|PTM|BIL|IND|CCA|MAMO|SUMUP|SQ|TST|PAYPAL) ?\* ?/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const label = name || raw.trim();
  // ALL CAPS is how banks print it, not how anyone writes it. Short ones may be initials.
  return label.length > 4 && label === label.toUpperCase()
    ? label.toLowerCase().replace(/(^|[\s(/-])\p{L}/gu, (c) => c.toUpperCase())
    : label;
}

export interface Merchant {
  name: string;
  /** Same for every spelling we know belongs to one merchant. Corrections are remembered against it. */
  key: string;
  category: CategoryKey;
}

export function identifyMerchant(raw: string, kind: TxKind): Merchant {
  const label = clean(raw);
  // Payees are people, and a person's name must not be read as a shop's.
  if (kind === 'transfer' || kind === 'own_transfer' || kind === 'card_payment') {
    return { name: label, key: words(label), category: 'transfers' };
  }
  if (kind === 'cash') return { name: label, key: words(label), category: 'other' };
  const named = find(NAMED_MATCHERS, label);
  return {
    name: named?.shared ?? label,
    key: words(named?.shared ?? named?.needle ?? label) || 'unknown',
    category: (named ?? find(GENERAL_MATCHERS, label))?.category ?? 'other',
  };
}
