import { describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config.ts';

const env = { MASTER_KEY: Buffer.alloc(32).toString('base64'), GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };

describe('config', () => {
  it('has defaults for everything that is not a secret', () => {
    expect(loadConfig(env)).toMatchObject({ port: 8787, syncMinutes: 10, backfillDays: 180, allowedEmails: null });
  });
  it.each(['ten', '0', '-5', '1.5'])('refuses "%s" as a number of minutes', (value) => {
    expect(() => loadConfig({ ...env, SYNC_MINUTES: value })).toThrow('SYNC_MINUTES');
  });
  it('refuses a missing or short key, and plain http in production', () => {
    expect(() => loadConfig({ ...env, MASTER_KEY: '' })).toThrow('MASTER_KEY');
    expect(() => loadConfig({ ...env, MASTER_KEY: 'c2hvcnQ=' })).toThrow('MASTER_KEY');
    expect(() => loadConfig({ ...env, NODE_ENV: 'production', PUBLIC_URL: 'http://hisab.example' })).toThrow('https://');
  });
});
