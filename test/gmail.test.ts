import { describe, expect, it } from 'vitest';
import { isSenderVerified, toEmail } from '../server/gmail.ts';

describe('sender checks', () => {
  const auth = (value: string) => [{ name: 'Authentication-Results', value }];
  const from = 'alerts@hdfcbank.bank.in';
  it('accepts only mail that passed for the bank', () => {
    expect(isSenderVerified(auth('mx.google.com;\r\n dkim=pass header.i=@x.com;\r\n dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=hdfcbank.bank.in'), from)).toBe(true);
    expect(isSenderVerified(auth('mx.google.com; dkim=pass header.i=@hdfcbank.bank.in; dmarc=fail (p=NONE) header.from=hdfcbank.bank.in'), from)).toBe(false);
    expect(isSenderVerified(auth('mx.google.com; dkim=pass header.i=@evil.com; spf=pass'), from)).toBe(false);
    expect(isSenderVerified([], from)).toBe(false);
  });
  it('ignores a result the sender wrote below the real one', () => {
    const headers = [...auth('mx.google.com; dmarc=fail header.from=hdfcbank.bank.in'), ...auth('mx.google.com; dmarc=pass header.from=hdfcbank.bank.in')];
    expect(isSenderVerified(headers, from)).toBe(false);
  });
  it('uses the address, not the display name', () => {
    const message = { internalDate: '1', payload: { mimeType: 'text/html', headers: [{ name: 'From', value: '"alerts@hdfcbank.bank.in" <a@evil.com>' }], body: { data: Buffer.from('<p>Hi&nbsp;<b>th</b>ere</p>').toString('base64url') } } };
    expect(toEmail(message)).toMatchObject({ from: 'a@evil.com', text: 'Hi there' });
  });
});
