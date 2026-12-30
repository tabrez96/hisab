import { describe, expect, it } from 'vitest';
import { identifyMerchant } from '../server/merchants.ts';

describe('merchants', () => {
  const id = (raw: string) => identifyMerchant(raw, 'purchase');
  it.each([
    ['RSP*SWIGGY PVT LTD FOO', 'Swiggy', 'dining'],
    ['SWIGGY FOOD', 'Swiggy', 'dining'],
    ['PYU*Instamart Grocery', 'Swiggy Instamart', 'groceries'],
    ['CAS*SWIGGY INSTAMART P', 'Swiggy Instamart', 'groceries'],
    ['AVENUESUPERMARTSLIMI', 'DMart', 'groceries'],
    ['1234DMARTSOMETOWN', 'DMart', 'groceries'],
    ['LULUINTERNATIONALSHOPPI', 'Lulu', 'groceries'],
    ['UPI-600000000002-Bharti A', 'Airtel', 'bills'],
    ['OPTIVALHEALTHSOLUTION', 'MedPlus', 'health'],
    ['AMAZON PAY IN GROCERY', 'Amazon Grocery', 'groceries'],
    ['AMAZON PAY IN E COMMERCE', 'Amazon', 'shopping'],
    ['noon ONE subscription', 'Noon', 'shopping'],
    ['Amazon Prime Subscript', 'Amazon Prime', 'entertainment'],
    ['e& Digital App', 'e&', 'bills'],
    ['METRO TAXI', 'Metro Taxi', 'transport'],
    ['POS*BLUE PALM SUPERMARK', 'Blue Palm Supermark', 'groceries'],
    ['CHOCOLATE HOUSE', 'Chocolate House', 'other'],
    ['MASTER TAILORS', 'Master Tailors', 'other'],
  ])('%s is %s, %s', (raw, name, category) => expect(id(raw)).toMatchObject({ name, category }));
  it('does not read a payee as a shop', () => expect(identifyMerchant('Noon Pharmacy Khan', 'transfer').category).toBe('transfers'));
  it('does not read a cash withdrawal as a shop', () => expect(identifyMerchant('ATM withdrawal', 'cash').category).toBe('other'));
});
