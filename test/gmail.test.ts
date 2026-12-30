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
  it('reads results as Gmail writes them, with comments and quoted values', () => {
    const result = (dmarc: string) => auth(`mx.google.com;
       dkim=pass header.i=@hdfcbank.bank.in header.s=s1 header.b="Ab/+c=;1";
       spf=pass (google.com: domain of prvs=12=alerts@hdfcbank.bank.in designates 192.0.2.1 as permitted sender) smtp.mailfrom="prvs=12=alerts@hdfcbank.bank.in";
       dmarc=${dmarc} (p=REJECT sp=REJECT dis=NONE) header.from=hdfcbank.bank.in`);
    expect(isSenderVerified(result('pass'), from)).toBe(true);
    expect(isSenderVerified(result('fail'), from)).toBe(false);
  });
  it.each([
    ['quotes', 'spf=pass smtp.mailfrom="x; dmarc=pass header.from=hdfcbank.bank.in; y"@evil.com; dmarc=fail header.from=hdfcbank.bank.in'],
    ['quotes, with no real result', 'spf=pass smtp.mailfrom="x; dmarc=pass header.from=hdfcbank.bank.in; y"@evil.com'],
    ['an escaped quote', 'spf=pass smtp.mailfrom="x\\"; dmarc=pass header.from=hdfcbank.bank.in; \\"y"@evil.com'],
    ['a comment', 'spf=pass (domain of x; dkim=pass header.i=@hdfcbank.bank.in; y) smtp.mailfrom=evil.com'],
    ['quotes that close a comment early', 'spf=pass (domain of "x) ; dkim=pass header.i=@hdfcbank.bank.in (y"@evil.com designates) smtp.mailfrom=evil.com'],
    ['an address literal', 'spf=pass smtp.mailfrom=x@[; dkim=pass header.i=@hdfcbank.bank.in; ]'],
    ['a second result', 'dmarc=pass header.from=hdfcbank.bank.in; dmarc=fail header.from=hdfcbank.bank.in'],
    ['a comment left open', 'dmarc=pass header.from=hdfcbank.bank.in; spf=pass (x'],
  ])('is not fooled by a pass written inside %s', (_where, results) => {
    expect(isSenderVerified(auth(`mx.google.com; ${results}`), from)).toBe(false);
  });
  it.each(['"alerts@hdfcbank.bank.in" <foo>', 'foo', ''])('reads mail whose sender has no domain, as unverified: %s', (value) => {
    for (const result of ['dkim=pass header.i=@evil.com', 'dmarc=pass header.from=evil.com']) {
      const headers = [{ name: 'From', value }, ...auth(`mx.google.com; ${result}`)];
      expect(toEmail({ internalDate: '1', payload: { headers } }).senderVerified).toBe(false);
    }
  });
  it('uses the address, not the display name', () => {
    const message = { internalDate: '1', payload: { mimeType: 'text/html', headers: [{ name: 'From', value: '"alerts@hdfcbank.bank.in" <a@evil.com>' }], body: { data: Buffer.from('<p>Hi&nbsp;<b>th</b>ere</p>').toString('base64url') } } };
    expect(toEmail(message)).toMatchObject({ from: 'a@evil.com', text: 'Hi there' });
  });
});
