import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as ledger from '../server/ledger.ts';
import { sample } from '../server/samples.ts';
import { app, browser, signIn } from './app-harness.ts';
import { ORIGIN, newUser, receive, store } from './harness.ts';
import { DemoMailbox } from '../server/demo.ts';

describe('chatbots', () => {
  const redirect_uri = 'https://chat.example/callback';
  const verifier = 'v'.repeat(50);
  const register = async (uri = redirect_uri): Promise<string> =>
    (await app.inject({ method: 'POST', url: '/oauth/register', payload: { client_name: '<b>Bot</b>', redirect_uris: [uri] } })).json().client_id;
  const accountOn = (body: string): string => body.match(/name="account" value="([^"]+)"/)?.[1] ?? '';
  const submit = (headers: Record<string, string>, form: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/oauth/authorize', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() });
  async function connect(headers: Record<string, string>) {
    const client_id = await register();
    const params = { client_id, redirect_uri, response_type: 'code', state: 's1', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: `${ORIGIN}/mcp` };
    const page = await app.inject({ url: `/oauth/authorize?${new URLSearchParams(params)}`, headers });
    const approve = await submit(headers, { ...params, account: accountOn(page.body), decision: 'allow' });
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
  it('approves only for the account that the page named', async () => {
    const headers = await browser();
    const { params } = await connect(headers);
    // The page was opened while someone else was signed in.
    const res = await submit(headers, { ...params, account: 'someone-else', decision: 'allow' });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });
  it('offers the way back with the reason when it cannot connect, but never goes there by itself', async () => {
    const headers = await browser();
    const { params } = await connect(headers);
    for (const [change, error] of [
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
    ] as const) {
      const res = await app.inject({ url: `/oauth/authorize?${new URLSearchParams({ ...params, ...change })}`, headers });
      expect(res.statusCode).toBe(400);
      expect(res.headers.location).toBeUndefined();
      expect(res.body).toContain(`href="${redirect_uri}?error=${error}&#38;state=s1"`);
    }
    const unknown = await app.inject({ url: `/oauth/authorize?${new URLSearchParams({ ...params, redirect_uri: 'https://evil.example/' })}`, headers });
    expect(unknown.body).not.toContain('href=');
  });
  it('lets the browser return to an app on an IPv6 address of this machine', async () => {
    const headers = await browser();
    const { params } = await connect(headers);
    const uri = 'http://[::1]:5000/cb';
    const page = await app.inject({ url: `/oauth/authorize?${new URLSearchParams({ ...params, client_id: await register(uri), redirect_uri: uri })}`, headers });
    expect(page.statusCode).toBe(200);
    // Browsers ignore an IPv6 address here, and would then block the way back.
    expect(page.headers['content-security-policy']).toContain("form-action 'self' http:;");
  });
  it('keeps a chatbot that was just approved, however long ago it registered', async () => {
    const { client_id, code } = await connect(await browser());
    store.control.prepare('UPDATE mcp_clients SET created_at = 0').run();
    await register();
    expect((await exchange({ grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier: verifier })).statusCode).toBe(200);
  });
  it('refuses a malformed token request as the caller\'s mistake', async () => {
    const whole = { grant_type: 'authorization_code', code: 'x', client_id: 'x', redirect_uri, code_verifier: verifier };
    const renewal = { grant_type: 'refresh_token', refresh_token: 'x', client_id: 'x' };
    for (const body of [whole, renewal]) {
      for (const field of Object.keys(body)) {
        for (const value of [undefined, {}, ['x'], 5, null]) {
          const res = await app.inject({ method: 'POST', url: '/oauth/token', payload: { ...body, [field]: value } });
          expect([field, value, res.statusCode]).toEqual([field, value, 400]);
        }
      }
    }
  });
  it('points an unknown caller to the sign-in details', async () => {
    const res = await call('nope', 'tools/list');
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource');
  });
});

describe('demo mailbox', () => {
  it('gives an alert the same id every day, and new alerts new ids', async () => {
    const read = async (day: string) => {
      const mailbox = new DemoMailbox(new Date(`${day}T12:00:00Z`));
      return new Map(await Promise.all((await mailbox.list()).map(async (id) => [id, (await mailbox.get(id))!.text] as const)));
    };
    let before = await read('2026-12-14');
    for (const day of ['2026-12-15', '2026-12-31', '2027-01-01', '2027-03-01']) {
      const now = await read(day);
      expect([...now.keys()].some((id) => !before.has(id))).toBe(true);
      // The mailbox holds this month and the two before it.
      const oldest = `demo-${new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 3, 1)).toISOString().slice(0, 7)}`;
      for (const [id, text] of before) if (id >= oldest) expect([id, now.get(id)]).toEqual([id, text]);
      before = now;
    }
  });
});
