import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: any[]) => any;

function event() {
  const listeners: Listener[] = [];
  return {
    addListener: (fn: Listener) => void listeners.push(fn),
    fire: (...args: any[]) => listeners.map((fn) => fn(...args)),
  };
}

const SELF = 'abcdefghijklmnopabcdefghijklmnop';
const OWN_ORIGIN = `chrome-extension://${SELF}`;
const HOST = 'acme.my.salesforce.com';
const API = `https://${HOST}`;
const PAGE_ORIGIN = 'https://acme.lightning.force.com';
const PAGE_URL = `${PAGE_ORIGIN}/lightning/r/Account/001000000000001AAA/view`;
const REDIRECT = `https://${SELF}.chromiumapp.org/oauth2`;
const CLIENT_ID = '3MVG9TESTCONSUMERKEY.abc_DEF-123';
const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const SID = '00D000000000001!SESSION-SID-SECRET';
const TOKEN = '00D000000000001!TOKEN-ONE-SECRET';
const REFUSED = JSON.stringify([
  { message: 'This session is not valid for use with the REST API', errorCode: 'INVALID_SESSION_ID' },
]);

const OPTIONS_PAGE = { id: SELF, origin: OWN_ORIGIN, url: `${OWN_ORIGIN}/options.html`, frameId: 0 };
const CONTENT_SCRIPT = { id: SELF, origin: PAGE_ORIGIN, url: PAGE_URL, frameId: 0, tab: { id: 7, url: PAGE_URL } };
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

function area() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (key: string) => ({ [key]: data[key] }),
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
    remove: async (key: string) => void delete data[key],
  };
}

interface Env {
  onMessage: ReturnType<typeof event>;
  onConnect: ReturnType<typeof event>;
  local: ReturnType<typeof area>;
  session: ReturnType<typeof area>;
  launch: ReturnType<typeof vi.fn>;
  fetchMock: ReturnType<typeof vi.fn>;
  requests: Array<{ url: string; bearer: string; body: string }>;
  sessionAccepted: boolean;
  restore: () => void;
}

let env: Env;

function install(): Env {
  const c = (globalThis as any).chrome;
  const original = { ...c, runtime: { ...c.runtime }, storage: { ...c.storage } };
  const e = {
    onMessage: event(),
    onConnect: event(),
    local: area(),
    session: area(),
    requests: [],
    sessionAccepted: false,
  } as unknown as Env;
  e.launch = vi.fn(async (details: { url: string }) => {
    const state = new URL(details.url).searchParams.get('state');
    return `${REDIRECT}?code=CODE-1&state=${state}`;
  });
  c.storage = { ...c.storage, local: e.local, session: e.session, onChanged: { addListener: () => {} } };
  c.runtime = {
    ...c.runtime,
    id: SELF,
    onMessage: e.onMessage,
    onConnect: e.onConnect,
    onInstalled: event(),
    sendMessage: async () => {},
    getURL: (p: string) => `${OWN_ORIGIN}/${p}`,
  };
  c.identity = {
    launchWebAuthFlow: e.launch,
    getRedirectURL: (p = '') => `https://${SELF}.chromiumapp.org/${p}`,
  };
  c.contextMenus = undefined;
  c.commands = undefined;
  c.sidePanel = undefined;
  c.tabs = undefined;
  c.cookies = { get: (_: unknown, done: Listener) => done({ value: SID }), getAll: (_: unknown, done: Listener) => done([]) };

  e.fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const url = new URL(input);
    const bearer = (headers.Authorization ?? '').replace(/^Bearer /, '');
    e.requests.push({ url: input, bearer, body: String(init.body ?? '') });
    const respond = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      json: async () => body,
    });
    if (url.pathname === '/services/oauth2/token') {
      return respond(200, {
        access_token: TOKEN,
        refresh_token: '5Aep861-REFRESH-SECRET',
        instance_url: API,
        id: `https://login.salesforce.com/id/${ORG_ID}/${USER_ID}`,
      });
    }
    if (url.pathname === '/services/oauth2/revoke') return respond(200, {});
    if (url.searchParams.get('q')?.startsWith('SELECT Username FROM User')) {
      return respond(200, { records: [{ Username: 'admin@example.com' }] });
    }
    if (bearer === TOKEN || e.sessionAccepted) return respond(200, { records: [] });
    return respond(401, REFUSED);
  });
  vi.stubGlobal('fetch', e.fetchMock);
  e.restore = () => {
    for (const key of Object.keys(c)) delete c[key];
    Object.assign(c, original);
  };
  return e;
}

async function boot(): Promise<void> {
  vi.resetModules();
  const worker = (await import('../entrypoints/background.js')).default as { main: () => void };
  worker.main();
  await settle();
}

function send(message: unknown, sender: Record<string, unknown>): Promise<any> {
  return new Promise<any>((resolve) => void env.onMessage.fire(message, sender, resolve));
}

async function signedIn(): Promise<void> {
  await boot();
  expect(await send({ action: 'signInSaveApp', host: HOST, clientId: CLIENT_ID }, OPTIONS_PAGE)).toEqual({
    ok: true,
    host: HOST,
    wasSignedIn: false,
    revoked: false,
  });
  expect(await send({ action: 'signInStart', host: HOST }, OPTIONS_PAGE)).toMatchObject({ ok: true });
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  env = install();
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});

afterEach(() => {
  const printed = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  env.restore();
  expect(printed).not.toMatch(/TOKEN-|SESSION-SID|REFRESH|CODE-1/);
});

const SIGN_IN_ACTIONS = [
  { action: 'signInStatus' },
  { action: 'signInSaveApp', host: HOST, clientId: CLIENT_ID },
  { action: 'signInRemoveApp', host: HOST },
  { action: 'signInStart', host: HOST },
  { action: 'signInEnd', host: HOST },
];

describe('who may ask the worker to sign in', () => {
  const strangers: Array<[string, Record<string, unknown>]> = [
    ['a content script', CONTENT_SCRIPT],
    ['a content script that names no origin', { id: SELF, url: PAGE_URL, tab: { id: 7, url: PAGE_URL }, frameId: 0 }],
    ['a page of the extension inside a frame', { ...OPTIONS_PAGE, frameId: 4 }],
    ['a sender with the origin of the extension but the address of a web page', { ...OPTIONS_PAGE, url: PAGE_URL }],
    ['a sender without an address', { id: SELF }],
    ['a sender with the address of the extension but the origin of a web page', { ...OPTIONS_PAGE, origin: PAGE_ORIGIN }],
    ['another extension', { id: 'another-extension-id', origin: 'chrome-extension://another-extension-id', url: 'chrome-extension://another-extension-id/options.html', frameId: 0 }],
  ];

  for (const [who, sender] of strangers) {
    it.each(SIGN_IN_ACTIONS)(`U136: ${who} may not call $action`, async (message) => {
      await signedIn();
      env.launch.mockClear();
      const before = JSON.stringify([env.local.data, env.session.data]);
      const reply = await send(message, sender);
      expect(reply.ok).toBe(false);
      expect(String(reply.error)).toMatch(/Forbidden/);
      expect(env.launch).not.toHaveBeenCalled();
      expect(JSON.stringify([env.local.data, env.session.data])).toBe(before);
      expect(JSON.stringify(reply)).not.toMatch(/TOKEN-|3MVG9/);
    });
  }

  it('U136: a content script may not start a sign-in', async () => {
    await boot();
    await send({ action: 'signInSaveApp', host: HOST, clientId: CLIENT_ID }, OPTIONS_PAGE);
    const reply = await send({ action: 'signInStart', host: HOST }, CONTENT_SCRIPT);
    expect(reply).toEqual({ ok: false, error: 'Forbidden: only a page of this extension may manage the sign-in' });
    expect(env.launch).not.toHaveBeenCalled();
    expect(env.session.data).toEqual({});
  });

  it.each(['options.html', 'app.html', 'popup.html', 'sidepanel.html'])(
    'U136: the %s page of the extension may ask for the status',
    async (page) => {
      await boot();
      const reply = await send({ action: 'signInStatus' }, { ...OPTIONS_PAGE, url: `${OWN_ORIGIN}/${page}` });
      expect(reply).toEqual({ ok: true, redirectUrl: REDIRECT, apps: [] });
    },
  );
});

describe('the sign-in through the worker', () => {
  it('U136: adds an app, signs in and tells who is signed in, never the token', async () => {
    await boot();
    const replies = [
      await send({ action: 'signInSaveApp', host: `https://ACME.lightning.force.com/lightning/page/home`, clientId: CLIENT_ID }, OPTIONS_PAGE),
      await send({ action: 'signInStart', host: HOST }, OPTIONS_PAGE),
      await send({ action: 'signInStatus' }, OPTIONS_PAGE),
    ];
    expect(replies[0]).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    expect(replies[1]).toEqual({ ok: true, host: HOST, username: 'admin@example.com', userId: USER_ID });
    expect(replies[2]).toEqual({
      ok: true,
      redirectUrl: REDIRECT,
      apps: [{ host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: USER_ID } }],
    });
    expect(JSON.stringify(replies)).not.toMatch(/TOKEN-|REFRESH|CODE-1/);
    expect(JSON.stringify(env.local.data)).not.toMatch(/TOKEN-|REFRESH|CODE-1|SESSION-SID/);
    expect(JSON.stringify(env.session.data)).not.toMatch(/REFRESH|CODE-1/);
    expect(env.launch).toHaveBeenCalledWith(expect.objectContaining({ interactive: true }));
    const authorize = new URL(env.launch.mock.calls[0]![0].url);
    expect(authorize.origin).toBe(API);
    expect(authorize.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('U136: signs out, revokes at Salesforce and forgets the token', async () => {
    await signedIn();
    const reply = await send({ action: 'signInEnd', host: HOST }, OPTIONS_PAGE);
    expect(reply).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    const revoke = env.requests.find((r) => r.url === `${API}/services/oauth2/revoke`);
    expect(new URLSearchParams(revoke!.body).get('token')).toBe(TOKEN);
    expect(JSON.stringify(env.session.data)).not.toContain('TOKEN-');
  });

  it('U136: an error of the sign-in reaches the page without the token or the code', async () => {
    await boot();
    await send({ action: 'signInSaveApp', host: HOST, clientId: CLIENT_ID }, OPTIONS_PAGE);
    env.launch.mockImplementationOnce(async () => `${REDIRECT}?code=CODE-1&state=forged`);
    const reply = await send({ action: 'signInStart', host: HOST }, OPTIONS_PAGE);
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/state/i) });
    expect(JSON.stringify(reply)).not.toMatch(/CODE-1|TOKEN-/);
  });

  it('U147: a renewal asks Chrome for a flow without a window', async () => {
    await signedIn();
    env.launch.mockClear();
    let expired = true;
    env.fetchMock.mockImplementation(async (input: string, init: RequestInit = {}) => {
      const url = new URL(input);
      const respond = (status: number, body: unknown) => ({
        ok: status < 300,
        status,
        headers: { get: () => 'application/json' },
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
        json: async () => body,
      });
      if (url.pathname === '/services/oauth2/token') {
        expired = false;
        return respond(200, { access_token: TOKEN, instance_url: API, id: `https://login.salesforce.com/id/${ORG_ID}/${USER_ID}` });
      }
      if (url.searchParams.get('q')?.startsWith('SELECT Username')) return respond(200, { records: [] });
      const bearer = ((init.headers ?? {}) as Record<string, string>).Authorization;
      return bearer === `Bearer ${TOKEN}` && !expired ? respond(200, '{"ok":true}') : respond(401, REFUSED);
    });
    const reply = await send({ action: 'sfApiFetch', method: 'GET', endpoint: '/services/data/v66.0/limits' }, CONTENT_SCRIPT);
    expect(reply).toMatchObject({ ok: true, bodyText: '{"ok":true}' });
    expect(env.launch).toHaveBeenCalledTimes(1);
    expect(env.launch.mock.calls[0]![0]).toMatchObject({ interactive: false });
  });
});

describe('a call of a page after the sign-in', () => {
  const call = () =>
    send({ action: 'sfApiFetch', kind: 'json', method: 'GET', endpoint: '/services/data/v66.0/limits' }, CONTENT_SCRIPT);

  it('U147: a refused session falls back to the token, and the page gets the answer only', async () => {
    await signedIn();
    env.requests.length = 0;
    const reply = await call();
    expect(reply).toEqual({
      ok: true,
      status: 200,
      bodyText: '{"records":[]}',
      contentType: 'application/json',
      baseUrl: API,
    });
    const tokenCalls = env.requests.filter((r) => r.bearer === TOKEN);
    expect(tokenCalls.map((r) => new URL(r.url).origin)).toEqual([API]);
    expect(JSON.stringify(env.local.data)).not.toMatch(/TOKEN-|SESSION-SID/);
  });

  it('U136: without a sign-in the refused session is answered with the hint for the settings', async () => {
    await boot();
    const reply = await call();
    expect(reply).toMatchObject({ ok: false, signIn: 'not-set-up' });
    expect(JSON.stringify(reply)).not.toContain('SESSION-SID');
  });

  it('U147: the event stream opens with the token when the session is refused', async () => {
    await signedIn();
    env.requests.length = 0;
    const port = {
      name: 'sfApiStream',
      sender: CONTENT_SCRIPT,
      disconnect: vi.fn(),
      postMessage: vi.fn(),
      onMessage: event(),
      onDisconnect: event(),
    };
    env.onConnect.fire(port);
    port.onMessage.fire({ cmd: 'subscribe', channelPath: '/event/Example__e' });
    await settle(60);
    port.onDisconnect.fire();
    const cometd = env.requests.filter((r) => r.url.includes('/cometd/'));
    expect(cometd.length).toBeGreaterThan(0);
    expect(cometd.every((r) => r.bearer === TOKEN && new URL(r.url).origin === API)).toBe(true);
    expect(JSON.stringify(port.postMessage.mock.calls)).not.toMatch(/TOKEN-|SESSION-SID/);
  });
});
