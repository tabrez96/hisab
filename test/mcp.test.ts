import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as ledger from '../server/ledger.ts';
import { sample } from '../server/samples.ts';
import { app, browser, signIn } from './app-harness.ts';
import { ORIGIN, newUser, receive, store } from './harness.ts';

describe('chatbots', () => {
  const redirect_uri = 'https://chat.example/callback';
  const verifier = 'v'.repeat(50);
  async function connect(headers: Record<string, string>) {
    const { client_id } = (await app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: '<b>Bot</b>', redirect_uris: [redirect_uri] } })).json();
    const params = { client_id, redirect_uri, response_type: 'code', state: 's1', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: `${ORIGIN}/mcp` };
    const page = await app.inject({ url: `/oauth/authorize?${new URLSearchParams(params)}`, headers });
    const approve = await app.inject({ method: 'POST', url: '/oauth/authorize', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...params, decision: 'allow' }).toString() });
    return { client_id, params, page, code: new URL(approve.headers.location as string).searchParams.get('code')! };
  }
  const exchange = (payload: Record<string, string>) => app.inject({ method: 'POST', url: '/oauth/token', payload });
  const call = async (token: string, method: string, params: object = {}) =>
    app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' }, payload: { jsonrpc: '2.0', id: 1, method, params } });

  it('connects after approval, reads, and cannot write', async () => {
    const db = await receive([sample.icici('2026-11-01T10:00', 'AED 85.00', 'Deliveroo'), sample.enbdRefund('2026-11-03T10:00', '30.10', 'NOON')]);
    ledger.setLimit(db, ledger.listCategories(db).find((c) => c.name === 'Dining')!.id, 'AED', 80);
    const headers = await signIn();
    const web = await browser();
    const { client_id, page, code } = await connect(web);
    expect(page.body).toContain('&#60;b&#62;Bot');
    const wrong = await exchange({ grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier: 'w'.repeat(50) });
    expect(wrong.statusCode).toBe(400);
    const { code: code2, client_id: id2 } = await connect(web);
    const body = { grant_type: 'authorization_code', code: code2, client_id: id2, redirect_uri, code_verifier: verifier };
    const tokens = (await exchange(body)).json();
    expect((await exchange(body)).statusCode).toBe(400);

    const { tools } = (await call(tokens.access_token, 'tools/list')).json().result;
    expect(tools.map((t: any) => t.name).sort()).toEqual(['get_category_totals', 'get_limits', 'get_month_totals', 'list_categories', 'list_transactions']);
    expect(tools.every((t: any) => t.annotations.readOnlyHint)).toBe(true);
    const tool = async (name: string, args: object = {}) => {
      const { result } = (await call(tokens.access_token, 'tools/call', { name, arguments: args })).json();
      return result.isError ? result : JSON.parse(result.content[0].text);
    };
    expect(await tool('get_month_totals', { month: '2026-11', currency: 'AED' })).toMatchObject({ net: 54.9 });
    expect((await tool('list_transactions', { currency: 'AED', category: 'dining' })).transactions).toMatchObject([{ merchant: 'Deliveroo', amount: 85 }]);
    expect((await tool('get_category_totals', { month: '2026-11', currency: 'AED' })).categories[0]).toMatchObject({ category: 'Dining', status: 'over limit' });
    expect((await tool('get_limits')).limits).toEqual([{ category: 'Dining', currency: 'AED', amount: 80 }]);
    expect((await tool('list_categories')).categories).toContain('Groceries');
    expect(await tool('get_month_totals', { month: 'soon', currency: 'AED' })).toMatchObject({ isError: true });

    const refreshed = (await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id2 })).json();
    expect((await call(tokens.access_token, 'tools/list')).statusCode).toBe(401);
    expect((await call(refreshed.access_token, 'tools/list')).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: `/api/chatbots/${(await app.inject({ url: '/api/state', headers })).json().chatbots[0].id}`, headers });
    expect((await call(refreshed.access_token, 'tools/list')).statusCode).toBe(401);

    const ro = store.userReadOnly(newUser().user.id);
    expect(() => ro.prepare('DELETE FROM transactions').run()).toThrow(/readonly/);
    ro.close();
  });
  it('sends no code to an address that was not registered', async () => {
    const headers = await browser();
    const { params } = await connect(headers);
    const res = await app.inject({ url: `/oauth/authorize?${new URLSearchParams({ ...params, redirect_uri: 'https://evil.example/' })}`, headers });
    expect(res.statusCode).toBe(400);
  });
  it('points an unknown caller to the sign-in details', async () => {
    const res = await call('nope', 'tools/list');
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource');
  });
});
