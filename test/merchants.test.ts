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
    ['JIO MART', 'Reliance', 'groceries'],
    ['SWIGGY INSTA MART', 'Swiggy Instamart', 'groceries'],
    ['JIOMART', 'Reliance', 'groceries'],
    ['JIO PREPAID', 'Jio', 'bills'],
    ['GRAND MART', 'Grand Mart', 'groceries'],
    ['PAGODA RESTAURANT', 'Pagoda Restaurant', 'dining'],
    ['PARK INN HOTEL', 'Park Inn Hotel', 'travel'],
    ['NORTH OLIVE', 'North Olive', 'other'],
    ['D-Mart Ready', 'DMart', 'groceries'],
    ["DOMINO'S PIZZA", "Domino's Pizza", 'dining'],
    ['WWWSWIGGYCOM', 'Swiggy', 'dining'],
    ['MASTER TAILORS', 'Master Tailors', 'other'],
  ])('%s is %s, %s', (raw, name, category) => expect(id(raw)).toMatchObject({ name, category }));
  it('gives every spelling of a known merchant one key, and different merchants their own', () => {
    expect(id('BURGERKING').key).toBe(id('Burger King 0042').key);
    for (const spelling of ['DU TELECOM', 'DUTELECOM']) expect(id(spelling).key).toBe(id('DU').key);
    expect(id('BURGER KING').key).not.toBe(id('KFC').key);
    expect(id('FIRST INSURANCE').key).not.toBe(id('SECOND INSURANCE').key);
    expect(id('CITY PARKING').key).not.toBe(id('MALL PARKING').key);
  });
  it('does not read a payee as a shop', () => expect(identifyMerchant('Noon Pharmacy Khan', 'transfer').category).toBe('transfers'));
  it('does not read a cash withdrawal as a shop', () => expect(identifyMerchant('ATM withdrawal', 'cash').category).toBe('other'));
});
