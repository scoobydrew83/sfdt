import { describe, expect, it, vi } from 'vitest';
import { sfApiFetch, SOAP_SID_SENTINEL, type SfApiFetchRequest } from '../lib/sf-api-proxy.js';
import { createOauth, SIGN_IN_APPS_KEY, type Oauth, type OauthToken } from '../lib/sf-oauth.js';
import { handleStreamPort, resolveStreamSession, type StreamPort } from '../lib/sf-stream-worker.js';
import { SF_API_VERSION } from '../lib/api-version.js';

const HOST = 'x.my.salesforce.com';
const API = `https://${HOST}`;
const LIGHTNING = 'https://x.lightning.force.com';
const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const SID = '00D000000000001!SESSION-SID-SECRET';
const NEW_SID = '00D000000000001!SESSION-SID-NEWER';
const TOKEN = '00D000000000001!TOKEN-ONE-SECRET';
const RENEWED = '00D000000000001!TOKEN-TWO-SECRET';
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth2';

const REFUSED_REST = JSON.stringify([
  { message: 'This session is not valid for use with the REST API', errorCode: 'INVALID_SESSION_ID' },
]);
const EXPIRED_REST = JSON.stringify([{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }]);
const REFUSED_SOAP =
  '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sf="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><soapenv:Fault><faultcode>sf:INVALID_SESSION_ID</faultcode><faultstring>INVALID_SESSION_ID: This session is not valid for use with the API</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function area(initial: Record<string, unknown> = {}, delay = 0) {
  const data: Record<string, unknown> = { ...initial };
  const wait = async (): Promise<void> => {
    if (delay > 0) await sleep(delay);
  };
  return {
    data,
    get: async (key: string) => {
      await wait();
      return { [key]: data[key] };
    },
    set: async (items: Record<string, unknown>) => {
      await wait();
      Object.assign(data, items);
    },
    remove: async (key: string) => {
      await wait();
      delete data[key];
    },
  };
}

interface Call {
  url: string;
  method: string;
  bearer: string;
  body: string;
}

type Answer = { status: number; body: string } | Error;

interface World {
  calls: Call[];
  answer: (call: Call) => Answer;
  cookies: Record<string, string | null>;
  session: ReturnType<typeof area>;
  local: ReturnType<typeof area>;
  oauth: Oauth;
  launch: ReturnType<typeof vi.fn>;
  run: (req?: Partial<SfApiFetchRequest>) => ReturnType<typeof sfApiFetch>;
  fetchImpl: typeof fetch;
  cookieGet: (url: string) => Promise<string | null>;
}

const storedToken = (accessToken = TOKEN): OauthToken => ({
  host: HOST,
  accessToken,
  orgId: ORG_ID,
  userId: USER_ID,
  username: 'admin@example.com',
});

interface StoreDelays {
  local: number;
  session: number;
}

function world(options: { app?: boolean; token?: boolean; delays?: StoreDelays } = {}): World {
  const { app = true, token = true, delays = { local: 0, session: 0 } } = options;
  const w = {
    calls: [],
    cookies: { [API]: SID, [LIGHTNING]: SID },
    local: area(app ? { [SIGN_IN_APPS_KEY]: { [HOST]: { clientId: '3MVG9TESTCONSUMERKEY' } } } : {}, delays.local),
    session: area(token ? { [`sfdtSignIn_${HOST}`]: storedToken() } : {}, delays.session),
    answer: (call: Call): Answer =>
      call.bearer === SID ? { status: 401, body: REFUSED_REST } : { status: 200, body: '{"records":[]}' },
  } as unknown as World;

  w.fetchImpl = (async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const url = new URL(input);
    const respond = (status: number, body: string) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      text: async () => body,
      json: async () => JSON.parse(body),
    });
    if (url.pathname === '/services/oauth2/token') {
      return respond(
        200,
        JSON.stringify({
          access_token: RENEWED,
          instance_url: API,
          id: `https://login.salesforce.com/id/${ORG_ID}/${USER_ID}`,
        }),
      );
    }
    if (url.pathname === '/services/oauth2/revoke') return respond(200, '{}');
    if (url.pathname.endsWith('/query') && url.searchParams.get('q')?.startsWith('SELECT Username FROM User')) {
      return respond(200, JSON.stringify({ records: [{ Username: 'admin@example.com' }] }));
    }
    const call: Call = {
      url: input,
      method: init.method ?? 'GET',
      bearer: (headers.Authorization ?? '').replace(/^Bearer /, ''),
      body: String(init.body ?? ''),
    };
    w.calls.push(call);
    const answer = w.answer(call);
    if (answer instanceof Error) throw answer;
    return respond(answer.status, answer.body);
  }) as unknown as typeof fetch;

  w.launch = vi.fn(async (details: { url: string }) => {
    const state = new URL(details.url).searchParams.get('state');
    return `${REDIRECT}?code=CODE-1&state=${state}`;
  });
  w.cookieGet = async (url: string) => w.cookies[url] ?? null;
  w.oauth = createOauth({
    local: w.local,
    session: w.session,
    fetchImpl: w.fetchImpl,
    launchWebAuthFlow: w.launch as never,
    redirectUrl: () => REDIRECT,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    sha256: (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  });
  w.run = (req = {}) =>
    sfApiFetch(
      {
        kind: 'json',
        method: 'GET',
        endpoint: `/services/data/${SF_API_VERSION}/limits`,
        targetOrigin: LIGHTNING,
        ...req,
      },
      { fetchImpl: w.fetchImpl, cookieGet: w.cookieGet, signIn: w.oauth },
    );
  return w;
}

function before(w: World, bearer: string, act: () => Promise<unknown>): void {
  const answer = w.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
  let acted = false;
  w.fetchImpl = (async (input: string, init: RequestInit = {}) => {
    if (!acted && ((init.headers ?? {}) as Record<string, string>).Authorization === `Bearer ${bearer}`) {
      acted = true;
      await act();
    }
    return answer(input, init);
  }) as unknown as typeof fetch;
}

const withToken = (w: World) => w.calls.filter((c) => c.bearer === TOKEN || c.bearer === RENEWED);
const withSession = (w: World) => w.calls.filter((c) => c.bearer === SID || c.bearer === NEW_SID);

describe('the browser session stays first', () => {
  it('U147: a session that Salesforce accepts is used, and the token is not sent', async () => {
    const w = world();
    w.answer = () => ({ status: 200, body: '{"records":[]}' });
    const resp = await w.run();
    expect(resp).toMatchObject({ ok: true, baseUrl: API });
    expect(w.calls.map((c) => c.bearer)).toEqual([SID]);
  });

  it('U147: without an app nothing changes for a working session, and no storage is written', async () => {
    const w = world({ app: false, token: false });
    w.answer = () => ({ status: 200, body: '{"records":[]}' });
    expect(await w.run()).toMatchObject({ ok: true });
    expect(w.session.data).toEqual({});
    expect(w.local.data).toEqual({});
  });
});

describe('a session that Salesforce refuses', () => {
  it('U147: the token takes over, on the My Domain host of the sign-in only', async () => {
    const w = world();
    const resp = await w.run();
    expect(resp).toEqual({
      ok: true,
      status: 200,
      bodyText: '{"records":[]}',
      contentType: 'application/json',
      baseUrl: API,
    });
    expect(withToken(w)).toHaveLength(1);
    expect(withToken(w)[0]!.url).toBe(`${API}/services/data/${SF_API_VERSION}/limits`);
    expect(JSON.stringify(resp)).not.toMatch(/TOKEN-|SESSION-SID/);
  });

  it('U147: the refusal is remembered, so the next call goes to the token at once', async () => {
    const w = world();
    await w.run();
    w.calls.length = 0;
    expect(await w.run()).toMatchObject({ ok: true });
    expect(w.calls.map((c) => c.bearer)).toEqual([TOKEN]);
    expect(JSON.stringify(w.session.data)).not.toContain('SESSION-SID');
    expect(JSON.stringify(w.local.data)).not.toMatch(/SESSION-SID|TOKEN-/);
  });

  it('U147: a worker that starts again still knows the refused session', async () => {
    const w = world();
    await w.run();
    const next = world();
    Object.assign(next.session.data, w.session.data);
    await next.run();
    expect(next.calls.map((c) => c.bearer)).toEqual([TOKEN]);
  });

  it('U147: a new session id is tried again', async () => {
    const w = world();
    await w.run();
    w.calls.length = 0;
    w.cookies = { [API]: NEW_SID, [LIGHTNING]: NEW_SID };
    w.answer = () => ({ status: 200, body: '{"records":[]}' });
    expect(await w.run()).toMatchObject({ ok: true });
    expect(w.calls.map((c) => c.bearer)).toEqual([NEW_SID]);
  });

  it('U147: without a session cookie the token is used', async () => {
    const w = world();
    w.cookies = {};
    expect(await w.run()).toMatchObject({ ok: true, baseUrl: API });
    expect(w.calls.map((c) => c.bearer)).toEqual([TOKEN]);
  });

  it('U147: a refused SOAP call takes the same path, and the token goes where the session id went', async () => {
    const w = world();
    w.answer = (call) =>
      call.body.includes(SID) ? { status: 500, body: REFUSED_SOAP } : { status: 200, body: '<ok/>' };
    const resp = await w.run({
      kind: 'soap',
      method: 'POST',
      endpoint: `/services/Soap/m/${SF_API_VERSION.slice(1)}`,
      body: `<Envelope><Header><met:SessionHeader><met:sessionId>${SOAP_SID_SENTINEL}</met:sessionId></met:SessionHeader></Header></Envelope>`,
      soap: { sentinel: SOAP_SID_SENTINEL },
    });
    expect(resp).toMatchObject({ ok: true, bodyText: '<ok/>' });
    const sent = w.calls.filter((c) => c.body.includes(TOKEN));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url.startsWith(`${API}/services/Soap/m/`)).toBe(true);
    expect(sent[0]!.body).toContain(`<met:sessionId>${TOKEN}</met:sessionId>`);
  });

  it('U147: a session of another org never falls back to the token', async () => {
    const w = world();
    const other = '00D000000000002!SESSION-SID-OTHER';
    w.cookies = { [API]: other, [LIGHTNING]: other };
    w.answer = () => ({ status: 401, body: REFUSED_REST });
    const resp = await w.run();
    expect(resp.ok).toBe(false);
    expect(withToken(w)).toEqual([]);
  });

  it('U147: a session that names no org may fall back', async () => {
    const w = world();
    w.cookies = { [API]: 'OPAQUE-SESSION', [LIGHTNING]: 'OPAQUE-SESSION' };
    w.answer = (call) =>
      call.bearer === TOKEN ? { status: 200, body: '{}' } : { status: 401, body: REFUSED_REST };
    expect(await w.run()).toMatchObject({ ok: true });
  });

  it('U147: a page of an org without a sign-in never gets the token of another org', async () => {
    const w = world();
    const origin = 'https://other.lightning.force.com';
    w.cookies = {};
    const resp = await w.run({ targetOrigin: origin });
    expect(resp.ok).toBe(false);
    expect(w.calls).toEqual([]);
  });
});

describe('a request is never sent twice', () => {
  const answers: Array<[string, Answer]> = [
    ['a 400 of the org', { status: 400, body: JSON.stringify([{ message: 'bad', errorCode: 'MALFORMED_QUERY' }]) }],
    ['a 403', { status: 403, body: JSON.stringify([{ message: 'no', errorCode: 'INSUFFICIENT_ACCESS' }]) }],
    ['a 500', { status: 500, body: 'Internal Server Error' }],
    ['a 401 that names no refused session', { status: 401, body: 'unauthorized' }],
    ['a SOAP fault of another kind', { status: 500, body: '<soapenv:Fault><faultcode>sf:UNKNOWN_EXCEPTION</faultcode><faultstring>boom</faultstring></soapenv:Fault>' }],
    ['no answer at all', new Error('Failed to fetch')],
  ];

  it.each(answers)('U147: after %s to the session, the token does not send it again', async (_what, answer) => {
    const w = world();
    w.answer = () => answer;
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(resp.ok).toBe(false);
    expect(withToken(w)).toEqual([]);
    expect(resp).not.toHaveProperty('signIn');
  });

  it.each(answers.filter(([what]) => what !== 'a 401 that names no refused session'))(
    'U147: after %s to the token, nothing is sent again and nothing is renewed',
    async (_what, answer) => {
      const w = world();
      w.cookies = {};
      w.answer = () => answer;
      const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
      expect(resp.ok).toBe(false);
      expect(w.calls).toHaveLength(1);
      expect(w.launch).not.toHaveBeenCalled();
      expect(w.session.data[`sfdtSignIn_${HOST}`]).toBeDefined();
    },
  );

  it.each(
    answers.filter(([what]) => ['a 400 of the org', 'a 500', 'no answer at all'].includes(what)),
  )('U147: one host refuses the session and the other gives %s: the token does not send the call', async (_what, other) => {
    const w = world();
    w.answer = (call) => (call.url.startsWith(API) ? { status: 401, body: REFUSED_REST } : other);
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(resp.ok).toBe(false);
    expect(new Set(withSession(w).map((c) => new URL(c.url).origin))).toEqual(new Set([API, LIGHTNING]));
    expect(withToken(w)).toEqual([]);
    expect(w.launch).not.toHaveBeenCalled();
    expect(w.session.data).not.toHaveProperty(`sfdtRefusedSession_${HOST}`);
  });

  it('U147: a mutating call that the refused session never ran is sent once with the token', async () => {
    const w = world();
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(resp).toMatchObject({ ok: true });
    expect(withToken(w)).toHaveLength(1);
    expect(withSession(w).every((c) => c.bearer === SID)).toBe(true);
  });
});

describe('an expired token', () => {
  it('U147: is renewed once without interaction, and the call is sent once more', async () => {
    const w = world();
    w.cookies = {};
    w.answer = (call) =>
      call.bearer === TOKEN ? { status: 401, body: EXPIRED_REST } : { status: 200, body: '{"ok":true}' };
    const resp = await w.run();
    expect(resp).toMatchObject({ ok: true, bodyText: '{"ok":true}' });
    expect(w.calls.map((c) => c.bearer)).toEqual([TOKEN, RENEWED]);
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(w.launch.mock.calls[0]![0]).toMatchObject({ interactive: false });
    expect(JSON.stringify(resp)).not.toContain('TOKEN-');
  });

  it('U147: a 401 to the token that names no code is renewed once as well', async () => {
    const w = world();
    w.cookies = {};
    w.answer = (call) =>
      call.bearer === TOKEN ? { status: 401, body: '' } : { status: 200, body: '{"ok":true}' };
    expect(await w.run({ method: 'POST', body: '{"Name":"x"}' })).toMatchObject({ ok: true });
    expect(w.calls.map((c) => c.bearer)).toEqual([TOKEN, RENEWED]);
    expect(w.launch).toHaveBeenCalledTimes(1);
  });

  it('U147: calls that arrive together cause one renewal', async () => {
    const w = world();
    w.cookies = {};
    w.answer = (call) =>
      call.bearer === TOKEN ? { status: 401, body: EXPIRED_REST } : { status: 200, body: '{"ok":true}' };
    const results = await Promise.all([w.run(), w.run(), w.run()]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(w.launch).toHaveBeenCalledTimes(1);
  });

  it('U147: when the renewal fails the token is dropped and the answer says to sign in again', async () => {
    const w = world();
    w.cookies = {};
    w.answer = () => ({ status: 401, body: EXPIRED_REST });
    w.launch.mockRejectedValueOnce(new Error('User interaction required.'));
    const resp = await w.run();
    expect(resp).toMatchObject({ ok: false, signIn: 'ended' });
    expect(w.calls).toHaveLength(1);
    expect(w.session.data[`sfdtSignIn_${HOST}`]).toBeUndefined();
  });

  it('U147: a renewed token that is refused as well is not tried a third time', async () => {
    const w = world();
    w.cookies = {};
    w.answer = () => ({ status: 401, body: EXPIRED_REST });
    const resp = await w.run();
    expect(resp).toMatchObject({ ok: false, signIn: 'ended' });
    expect(w.calls.map((c) => c.bearer)).toEqual([TOKEN, RENEWED]);
    expect(w.launch).toHaveBeenCalledTimes(1);
  });
});

describe('a sign-in that ends while a request is on its way', () => {
  it('U147: Sign out while the session is tried: the token that was read before it is not sent', async () => {
    const w = world();
    let reply: unknown = null;
    before(w, SID, async () => {
      reply = await w.oauth.signOut(HOST);
    });
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(reply).toMatchObject({ ok: true, wasSignedIn: true });
    expect(resp).toMatchObject({ ok: false, signIn: 'signed-out' });
    expect(withSession(w).length).toBeGreaterThan(0);
    expect(withToken(w)).toEqual([]);
  });

  const OTHER_KEY = '3MVG9TESTCONSUMERKEY.new';
  const endings: Array<[string, (oauth: Oauth) => Promise<unknown>, 'with the click' | 'after the app list is read']> = [
    ['Sign out', (oauth) => oauth.signOut(HOST), 'with the click'],
    ['Remove', (oauth) => oauth.removeApp(HOST), 'with the click'],
    ['Save of another consumer key', (oauth) => oauth.saveApp(HOST, OTHER_KEY), 'after the app list is read'],
  ];
  const speeds: Array<[string, StoreDelays]> = [
    ['a slower settings store', { local: 25, session: 1 }],
    ['a slower session store', { local: 1, session: 25 }],
    ['stores of equal speed', { local: 5, session: 5 }],
  ];

  it.each(
    endings.flatMap(([name, end, step]) => speeds.map(([speed, delays]) => [name, speed, end, delays, step] as const)),
  )(
    'U147: %s while the session is tried, with %s: the token is not sent after the step that ends the sign-in',
    async (_name, _speed, end, delays, step) => {
      const w = world({ delays });
      let removalSent = false;
      const remove = w.session.remove;
      w.session.remove = (key: string) => {
        removalSent = true;
        return remove(key);
      };
      const sentAfterTheStep: string[] = [];
      const answer = w.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
      let ending: Promise<unknown> | null = null;
      let removalSentWithTheCall = false;
      w.fetchImpl = (async (input: string, init: RequestInit = {}) => {
        const bearer = ((init.headers ?? {}) as Record<string, string>).Authorization;
        if (bearer === `Bearer ${TOKEN}` && removalSent) sentAfterTheStep.push(new URL(input).pathname);
        if (bearer === `Bearer ${SID}` && !ending) {
          ending = end(w.oauth);
          removalSentWithTheCall = removalSent;
          await sleep(3);
        }
        return answer(input, init);
      }) as unknown as typeof fetch;
      const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
      expect(await ending).toMatchObject({ ok: true });
      if (step === 'with the click') {
        expect(withToken(w)).toEqual([]);
        expect(removalSentWithTheCall).toBe(true);
      }
      expect(sentAfterTheStep).toEqual([]);
      expect(resp).toMatchObject(withToken(w).length > 0 ? { ok: true } : { ok: false, signIn: 'signed-out' });
      expect(w.session.data[`sfdtSignIn_${HOST}`]).toBeUndefined();
    },
  );

  it('U147: Save of another consumer key while the token is read for sending: the request left before the step and goes out', async () => {
    const w = world({ delays: { local: 25, session: 1 } });
    w.cookies = {};
    const read = w.session.get;
    let reads = 0;
    let saving: Promise<unknown> | null = null;
    w.session.get = async (key: string) => {
      const value = await read(key);
      if (key === `sfdtSignIn_${HOST}` && (reads += 1) === 2) saving = w.oauth.saveApp(HOST, OTHER_KEY);
      return value;
    };
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(saving).not.toBeNull();
    expect(resp).toMatchObject({ ok: true });
    expect(withToken(w).map((c) => c.bearer)).toEqual([TOKEN]);
    expect(await saving).toMatchObject({ ok: true });
    expect(w.session.data[`sfdtSignIn_${HOST}`]).toBeUndefined();
    expect(await w.run()).toMatchObject({ ok: false, signIn: 'signed-out' });
    expect(withToken(w)).toHaveLength(1);
  });

  it('U147: a renewal while the session is tried: the call goes out with the new token', async () => {
    const w = world();
    before(w, SID, () => w.oauth.renew(storedToken()));
    expect(await w.run({ method: 'POST', body: '{"Name":"x"}' })).toMatchObject({ ok: true });
    expect(withToken(w).map((c) => c.bearer)).toEqual([RENEWED]);
  });

  it('U147: a token of another org stored while the session is tried is not sent', async () => {
    const w = world();
    const other = '00D000000000002!TOKEN-OTHER-ORG';
    before(w, SID, async () => {
      w.session.data[`sfdtSignIn_${HOST}`] = { ...storedToken(other), orgId: '00D000000000002AAA' };
    });
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(resp).toMatchObject({ ok: false, signIn: 'signed-out' });
    expect(w.calls.map((c) => c.bearer).filter((bearer) => bearer !== SID)).toEqual([]);
  });

  it('U147: a token of another org stored while the expired token is tried is not sent', async () => {
    const w = world();
    const other = '00D000000000002!TOKEN-OTHER-ORG';
    w.answer = (call) => (call.bearer === other ? { status: 200, body: '{}' } : { status: 401, body: EXPIRED_REST });
    before(w, TOKEN, async () => {
      w.session.data[`sfdtSignIn_${HOST}`] = { ...storedToken(other), orgId: '00D000000000002AAA' };
    });
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(resp).toMatchObject({ ok: false, signIn: 'ended' });
    expect(w.calls.map((c) => c.bearer).filter((bearer) => bearer === other)).toEqual([]);
    expect(w.launch).not.toHaveBeenCalled();
    expect((w.session.data[`sfdtSignIn_${HOST}`] as OauthToken).accessToken).toBe(other);
  });

  it('U147: Sign out while the token is read for sending: nothing is sent with it', async () => {
    const w = world();
    w.cookies = {};
    const read = w.session.get;
    let reads = 0;
    let signOut: Promise<unknown> | null = null;
    w.session.get = async (key: string) => {
      const value = await read(key);
      if (key === `sfdtSignIn_${HOST}` && (reads += 1) === 2) signOut = w.oauth.signOut(HOST);
      return value;
    };
    const resp = await w.run({ method: 'POST', body: '{"Name":"x"}' });
    expect(signOut).not.toBeNull();
    await signOut;
    expect(resp).toEqual({ ok: false, errors: [], signIn: 'signed-out' });
    expect(w.calls).toEqual([]);
  });
});

describe('what the page is told when the session is refused', () => {
  it('U136: without an app the answer says that no sign-in is set up', async () => {
    const w = world({ app: false, token: false });
    const resp = await w.run();
    expect(resp).toMatchObject({ ok: false, signIn: 'not-set-up' });
    expect(withSession(w).length).toBeGreaterThan(0);
  });

  it('U136: with an app but no sign-in the answer says to sign in', async () => {
    const w = world({ app: true, token: false });
    expect(await w.run()).toMatchObject({ ok: false, signIn: 'signed-out' });
  });

  it('U136: with an app, no sign-in and no session cookie the answer says to sign in', async () => {
    const w = world({ app: true, token: false });
    w.cookies = {};
    expect(await w.run()).toEqual({ ok: false, errors: [], signIn: 'signed-out' });
  });

  it.each([
    ['a 404 of the org', { status: 404, body: JSON.stringify([{ message: 'no', errorCode: 'NOT_FOUND' }]) }],
    ['a 400 of the org', { status: 400, body: JSON.stringify([{ message: 'bad', errorCode: 'MALFORMED_QUERY' }]) }],
    ['a 500', { status: 500, body: 'Internal Server Error' }],
    ['a 401 that names no refused session', { status: 401, body: 'unauthorized' }],
    ['no answer at all', new Error('Failed to fetch')],
  ] as Array<[string, Answer]>)(
    'U136: with an app but no sign-in, %s carries no hint to sign in',
    async (_what, answer) => {
      const w = world({ app: true, token: false });
      w.answer = () => answer;
      const resp = await w.run();
      expect(resp.ok).toBe(false);
      expect(withSession(w).length).toBeGreaterThan(0);
      expect(resp).not.toHaveProperty('signIn');
    },
  );

  it('U136: an error of another kind carries no hint', async () => {
    const w = world({ app: false, token: false });
    w.answer = () => ({ status: 404, body: JSON.stringify([{ message: 'no', errorCode: 'NOT_FOUND' }]) });
    expect(await w.run()).not.toHaveProperty('signIn');
  });
});

describe('U047: deploy and retrieve in the browser', () => {
  const envelope = (method: string) =>
    `<soapenv:Envelope><soapenv:Header><met:SessionHeader><met:sessionId>${SOAP_SID_SENTINEL}</met:sessionId></met:SessionHeader></soapenv:Header><soapenv:Body><met:${method}/></soapenv:Body></soapenv:Envelope>`;

  it.each(['deploy', 'checkDeployStatus', 'retrieve', 'checkRetrieveStatus'])(
    'U047: %s goes through the token when the session is refused, and is sent once',
    async (method) => {
      const w = world();
      await w.run();
      w.calls.length = 0;
      w.answer = (call) =>
        call.body.includes(`<met:sessionId>${TOKEN}</met:sessionId>`)
          ? { status: 200, body: `<${method}Response/>` }
          : { status: 500, body: REFUSED_SOAP };
      const resp = await w.run({
        kind: 'soap',
        method: 'POST',
        endpoint: `/services/Soap/m/${SF_API_VERSION.slice(1)}`,
        body: envelope(method),
        soap: { sentinel: SOAP_SID_SENTINEL },
      });
      expect(resp).toMatchObject({ ok: true, bodyText: `<${method}Response/>` });
      expect(w.calls).toHaveLength(1);
      expect(w.calls[0]!.url.startsWith(API)).toBe(true);
    },
  );

  it('U047: a deploy that the org answered with a fault is not sent a second time', async () => {
    const w = world();
    await w.run();
    w.calls.length = 0;
    w.answer = () => ({
      status: 500,
      body: '<soapenv:Fault><faultcode>sf:INVALID_OPERATION</faultcode><faultstring>no</faultstring></soapenv:Fault>',
    });
    const resp = await w.run({
      kind: 'soap',
      method: 'POST',
      endpoint: `/services/Soap/m/${SF_API_VERSION.slice(1)}`,
      body: envelope('deploy'),
      soap: { sentinel: SOAP_SID_SENTINEL },
    });
    expect(resp.ok).toBe(false);
    expect(w.calls).toHaveLength(1);
  });
});

describe('event streaming', () => {
  const streamDeps = (w: World) => ({
    fetchImpl: w.fetchImpl,
    cookieGet: w.cookieGet,
    isAllowedOrigin: () => true,
    signIn: w.oauth,
  });

  it('U147: opens with the token when the session is refused', async () => {
    const w = world();
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toEqual({ baseUrl: API, sid: TOKEN });
  });

  it('U147: opens with the session when Salesforce accepts it', async () => {
    const w = world();
    w.answer = () => ({ status: 200, body: '{}' });
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toEqual({ baseUrl: API, sid: SID });
  });

  it('U147: opens with the token when there is no session cookie', async () => {
    const w = world();
    w.cookies = {};
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toEqual({ baseUrl: API, sid: TOKEN });
  });

  it('U147: without a sign-in for the org the session is taken as before, with no request', async () => {
    const w = world({ app: false, token: false });
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toEqual({ baseUrl: API, sid: SID });
    expect(w.calls).toEqual([]);
  });

  it('U147: Sign out while the stream asks with the token: no stream opens with it', async () => {
    const w = world();
    w.cookies = {};
    before(w, TOKEN, () => w.oauth.signOut(HOST));
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toBeNull();
    expect(withToken(w)).toHaveLength(1);
  });

  it('U147: a renewal while the stream asks with the token: the stream opens with the new token', async () => {
    const w = world();
    w.cookies = {};
    before(w, TOKEN, () => w.oauth.renew(storedToken()));
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toEqual({ baseUrl: API, sid: RENEWED });
  });

  it('U147: a token of another org stored while the stream asks: no stream opens with it', async () => {
    const w = world();
    w.cookies = {};
    before(w, TOKEN, async () => {
      w.session.data[`sfdtSignIn_${HOST}`] = { ...storedToken('00D000000000002!TOKEN-OTHER-ORG'), orgId: '00D000000000002AAA' };
    });
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toBeNull();
  });

  async function openStream(w: World): Promise<{
    sent: Array<{ channel: string; bearer: string }>;
    statuses: Array<{ status: string; isError: boolean }>;
    answerConnect: () => Promise<void>;
    unsubscribe: () => Promise<void>;
  }> {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const sent: Array<{ channel: string; bearer: string }> = [];
    const statuses: Array<{ status: string; isError: boolean }> = [];
    let release = (): void => {};
    w.cookies = {};
    w.answer = (call) =>
      call.url.includes('/cometd/')
        ? { status: 200, body: JSON.stringify([{ channel: JSON.parse(call.body)[0].channel, clientId: 'client-1', successful: true }]) }
        : { status: 200, body: '{}' };
    const answer = w.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
    w.fetchImpl = (async (input: string, init: RequestInit = {}) => {
      if (input.includes('/cometd/')) {
        const channel = JSON.parse(String(init.body))[0].channel as string;
        const bearer = (((init.headers ?? {}) as Record<string, string>).Authorization ?? '').replace(/^Bearer /, '');
        sent.push({ channel, bearer });
        if (channel === '/meta/connect') await new Promise<void>((resolve) => (release = resolve));
      }
      return answer(input, init);
    }) as unknown as typeof fetch;
    let onMessage = (_message: unknown): void => {};
    const port: StreamPort = {
      postMessage: (message) => {
        const { type, status, isError } = message as { type: string; status: string; isError: boolean };
        if (type === 'status') statuses.push({ status, isError });
      },
      onMessage: { addListener: (cb) => void (onMessage = cb) },
      onDisconnect: { addListener: () => {} },
    };
    handleStreamPort(port, streamDeps(w));
    onMessage({ cmd: 'subscribe', channelPath: '/event/Order__e', targetOrigin: LIGHTNING });
    await tick();
    expect(sent).toEqual([
      { channel: '/meta/handshake', bearer: TOKEN },
      { channel: '/meta/subscribe', bearer: TOKEN },
      { channel: '/meta/connect', bearer: TOKEN },
    ]);
    sent.length = 0;
    return {
      sent,
      statuses,
      answerConnect: async () => {
        release();
        await tick();
      },
      unsubscribe: async () => {
        onMessage({ cmd: 'unsubscribe' });
        release();
        await tick();
      },
    };
  }

  it('U147: a stream that was opened with the token goes on while the sign-in stands', async () => {
    const w = world();
    const stream = await openStream(w);
    await stream.answerConnect();
    expect(stream.sent).toEqual([{ channel: '/meta/connect', bearer: TOKEN }]);
    await stream.unsubscribe();
    expect(stream.statuses.filter((s) => s.isError)).toEqual([]);
  });

  it('U147: a stream that was opened with the token sends nothing more after Sign out', async () => {
    const w = world();
    const stream = await openStream(w);
    expect(await w.oauth.signOut(HOST)).toMatchObject({ ok: true, wasSignedIn: true });
    await stream.answerConnect();
    await stream.unsubscribe();
    expect(stream.sent).toEqual([]);
    expect(stream.statuses.filter((s) => s.isError)).toEqual([
      { status: expect.stringMatching(/sign-in that this stream was opened with has ended/), isError: true },
    ]);
    expect(JSON.stringify(stream.statuses)).not.toContain('TOKEN-');
  });

  it('U147: a stream that was opened with a token sends nothing more after the token was renewed', async () => {
    const w = world();
    const stream = await openStream(w);
    expect((await w.oauth.renew(storedToken()))?.accessToken).toBe(RENEWED);
    await stream.answerConnect();
    await stream.unsubscribe();
    expect(stream.sent).toEqual([]);
  });

  it('U147: opens nothing when neither the session nor the token is accepted', async () => {
    const w = world();
    w.answer = () => ({ status: 401, body: EXPIRED_REST });
    w.launch.mockRejectedValueOnce(new Error('User interaction required.'));
    expect(await resolveStreamSession(LIGHTNING, streamDeps(w))).toBeNull();
  });
});
