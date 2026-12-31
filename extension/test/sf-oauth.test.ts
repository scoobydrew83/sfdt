import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOauth, normalizeMyDomainHost, type OauthDeps, type OauthToken } from '../lib/sf-oauth.js';
import { sfApiFetch } from '../lib/sf-api-proxy.js';

const HOST = 'acme.my.salesforce.com';
const ORIGIN = `https://${HOST}`;
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/oauth2';
const CLIENT_ID = '3MVG9TESTCONSUMERKEY.abc_DEF-123';
const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const TOKEN_ONE = '00D000000000001!TOKEN-ONE-SECRET';
const TOKEN_TWO = '00D000000000001!TOKEN-TWO-SECRET';
const REVOKE_OF_AN_ENDED_TOKEN =
  'error=unsupported_token_type&error_description=this%20token%20type%20is%20not%20supported';

function area(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    get: async (key: string) => ({ [key]: data[key] }),
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
    remove: async (key: string) => void delete data[key],
  };
}

interface TokenAnswer {
  status?: number;
  body: Record<string, unknown>;
}

function tokenBody(accessToken: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    access_token: accessToken,
    instance_url: ORIGIN,
    id: `https://login.salesforce.com/id/${ORG_ID}/${USER_ID}`,
    token_type: 'Bearer',
    issued_at: '1767139200000',
    signature: 'c2lnbmF0dXJl',
    scope: 'api',
    ...overrides,
  };
}

interface World {
  deps: OauthDeps;
  local: ReturnType<typeof area>;
  session: ReturnType<typeof area>;
  launches: Array<{ url: URL; interactive: boolean }>;
  requests: Array<{ url: string; method: string; headers: Record<string, string>; body: string; redirect?: string }>;
  tokenAnswers: TokenAnswer[];
  launch: ReturnType<typeof vi.fn>;
  revokeStatus: number;
  revokeBody: string;
  username: string | Error;
}

function world(overrides: { local?: ReturnType<typeof area>; session?: ReturnType<typeof area> } = {}): World {
  const w = {
    local: overrides.local ?? area(),
    session: overrides.session ?? area(),
    launches: [],
    requests: [],
    tokenAnswers: [{ body: tokenBody(TOKEN_ONE) }, { body: tokenBody(TOKEN_TWO) }],
    revokeStatus: 200,
    revokeBody: '',
    username: 'admin@example.com',
  } as unknown as World;
  w.launch = vi.fn(async (details: { url: string; interactive: boolean }) => {
    const url = new URL(details.url);
    w.launches.push({ url, interactive: details.interactive });
    return `${REDIRECT}?code=CODE-${w.launches.length}&state=${encodeURIComponent(url.searchParams.get('state') ?? '')}`;
  });
  const fetchImpl = vi.fn(async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    w.requests.push({
      url: input,
      method: init.method ?? 'GET',
      headers,
      body: String(init.body ?? ''),
      redirect: init.redirect,
    });
    const url = new URL(input);
    const respond = (status: number, body: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
      json: async () => body,
    });
    if (url.pathname === '/services/oauth2/token') {
      const answer = w.tokenAnswers.shift() ?? { status: 400, body: { error: 'invalid_grant' } };
      return respond(answer.status ?? 200, answer.body);
    }
    if (url.pathname === '/services/oauth2/revoke') return respond(w.revokeStatus, w.revokeBody);
    if (url.pathname.endsWith('/query')) {
      if (w.username instanceof Error) throw w.username;
      return respond(200, { records: [{ Username: w.username }] });
    }
    return respond(404, {});
  });
  w.deps = {
    local: w.local,
    session: w.session,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    launchWebAuthFlow: w.launch as unknown as OauthDeps['launchWebAuthFlow'],
    redirectUrl: () => REDIRECT,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    sha256: (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  };
  return w;
}

function base64Url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

const tokenRequests = (w: World) => w.requests.filter((r) => r.url.endsWith('/services/oauth2/token'));
const everythingStored = (w: World): string => JSON.stringify([w.local.data, w.session.data]);

async function signedIn(w: World = world()): Promise<{ w: World; oauth: ReturnType<typeof createOauth> }> {
  const oauth = createOauth(w.deps);
  expect(await oauth.saveApp(HOST, CLIENT_ID)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
  expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
  return { w, oauth };
}

interface Gate {
  release: () => void;
  reached: Promise<void>;
}

function gate(): { waiting: Promise<void>; arrive: () => void; handle: Gate } {
  let release = (): void => {};
  let arrive = (): void => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { waiting, arrive, handle: { release, reached } };
}

function held(w: World): Gate {
  const { waiting, arrive, handle } = gate();
  const original = w.launch.getMockImplementation() as (details: { url: string; interactive: boolean }) => Promise<string>;
  w.launch.mockImplementationOnce(async (details: { url: string; interactive: boolean }) => {
    arrive();
    await waiting;
    return original(details);
  });
  return handle;
}

function heldRequest(w: World, path: string): Gate {
  const { waiting, arrive, handle } = gate();
  const original = w.deps.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
  w.deps.fetchImpl = (async (input: string, init?: RequestInit) => {
    if (new URL(input).pathname.endsWith(path)) {
      arrive();
      await waiting;
    }
    return original(input, init);
  }) as unknown as typeof fetch;
  return handle;
}

function heldStore(w: World): Gate {
  const { waiting, arrive, handle } = gate();
  const write = w.session.set;
  w.session.set = async (items: Record<string, unknown>) => {
    await write(items);
    arrive();
    await waiting;
  };
  return handle;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function onTokenRead(w: World, when: (stored: OauthToken | undefined) => boolean, act: () => void): void {
  const read = w.session.get;
  let acted = false;
  w.session.get = async (key: string) => {
    const value = await read(key);
    if (!acted && key === `sfdtSignIn_${HOST}` && when(value[key] as OauthToken | undefined)) {
      acted = true;
      act();
    }
    return value;
  };
}
const revoked = (w: World): Array<string | null> =>
  w.requests.filter((r) => r.url === `${ORIGIN}/services/oauth2/revoke`).map((r) => new URLSearchParams(r.body).get('token'));

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});
afterEach(() => {
  const printed = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
  vi.restoreAllMocks();
  expect(printed).not.toContain('TOKEN-');
  expect(printed).not.toContain('CODE-');
});

describe('the host of an org', () => {
  it.each([
    ['acme.my.salesforce.com', HOST],
    ['  ACME.My.Salesforce.com  ', HOST],
    ['https://acme.my.salesforce.com', HOST],
    ['https://Acme.my.salesforce.com/lightning/setup/SetupOneHome/home?x=1#top', HOST],
    ['acme.my.salesforce.com/services/oauth2/authorize', HOST],
    ['acme.lightning.force.com', HOST],
    ['https://acme.lightning.force.com/lightning/page/home', HOST],
    ['acme.my.salesforce-setup.com', HOST],
    ['acme--dev.sandbox.lightning.force.com', 'acme--dev.sandbox.my.salesforce.com'],
    ['acme.demo.lightning.force.com', 'acme.demo.my.salesforce.com'],
    ['acme.patch.lightning.force.com', 'acme.patch.my.salesforce.com'],
    ['https://acme.free.lightning.force.com/lightning/page/home', 'acme.free.my.salesforce.com'],
    ['acme--dev.sandbox.my.salesforce.com:443', 'acme--dev.sandbox.my.salesforce.com'],
    ['agency.my.salesforce.mil', 'agency.my.salesforce.mil'],
  ])('U136: reads %s as %s', (input, host) => {
    expect(normalizeMyDomainHost(input)).toBe(host);
  });

  it.each([
    '',
    '   ',
    'login.salesforce.com',
    'test.salesforce.com',
    'my.salesforce.com',
    'example.com',
    'acme.my.salesforce.com.example.com',
    'https://acme.my.salesforce.com@example.com/',
    'http://acme.my.salesforce.com',
    'ftp://acme.my.salesforce.com',
    'acme my.salesforce.com',
    '192.168.0.1',
    null,
    42,
  ])('U136: refuses %s as the host of an org', (input) => {
    expect(normalizeMyDomainHost(input)).toBeNull();
  });
});

describe('an app for an org', () => {
  it('U136: is off until the user adds an app, and keeps host and consumer key only', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    expect(await oauth.status()).toEqual([]);
    expect(await oauth.hasApp(HOST)).toBe(false);

    expect(await oauth.saveApp('https://ACME.lightning.force.com/lightning/page/home', ` ${CLIENT_ID} `)).toEqual({
      ok: true,
      host: HOST,
      wasSignedIn: false,
      revoked: false,
    });
    expect(w.local.data).toEqual({ 'sfdt.signInApps': { [HOST]: { clientId: CLIENT_ID } } });
    expect(w.session.data).toEqual({});
    expect(await oauth.status()).toEqual([{ host: HOST, clientId: CLIENT_ID, signedIn: null }]);
    expect(await oauth.hasApp(HOST)).toBe(true);
    expect(w.launch).not.toHaveBeenCalled();
  });

  it.each([
    ['example.com', CLIENT_ID, /My Domain/],
    [HOST, '', /consumer key/i],
    [HOST, 'has a space', /consumer key/i],
    [HOST, 'x'.repeat(600), /consumer key/i],
    [HOST, 42, /consumer key/i],
  ])('U136: refuses the app %s / %s', async (host, clientId, why) => {
    const w = world();
    const reply = await createOauth(w.deps).saveApp(host, clientId);
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(why) });
    expect(w.local.data).toEqual({});
  });

  it('U136: ignores stored apps that are not a host and a consumer key', async () => {
    const w = world({
      local: area({
        'sfdt.signInApps': {
          'example.com': { clientId: CLIENT_ID },
          [HOST]: { clientId: CLIENT_ID, clientSecret: 'never-read' },
          'other.my.salesforce.com': { clientId: 7 },
        },
      }),
    });
    expect(await createOauth(w.deps).status()).toEqual([{ host: HOST, clientId: CLIENT_ID, signedIn: null }]);
  });
});

describe('signing in', () => {
  it('U136: runs the web server flow with PKCE S256 and a state, against the My Domain host', async () => {
    const { w, oauth } = await signedIn();

    expect(w.launches).toHaveLength(1);
    const { url, interactive } = w.launches[0]!;
    expect(interactive).toBe(true);
    expect(`${url.origin}${url.pathname}`).toBe(`${ORIGIN}/services/oauth2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: 'api',
      state: expect.stringMatching(/^[A-Za-z0-9_-]{20,}$/),
      code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      code_challenge_method: 'S256',
    });

    const [exchange] = tokenRequests(w);
    expect(exchange!.url).toBe(`${ORIGIN}/services/oauth2/token`);
    expect(exchange!.method).toBe('POST');
    const form = new URLSearchParams(exchange!.body);
    expect(Object.fromEntries(form)).toEqual({
      grant_type: 'authorization_code',
      code: 'CODE-1',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code_verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43,128}$/),
    });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(form.get('code_verifier')!));
    expect(url.searchParams.get('code_challenge')).toBe(base64Url(digest));

    expect(await oauth.tokenFor(HOST)).toEqual({
      host: HOST,
      accessToken: TOKEN_ONE,
      orgId: ORG_ID,
      userId: USER_ID,
      username: 'admin@example.com',
    });
  });

  it('U136: never asks for, stores or sends a consumer secret', async () => {
    const { w } = await signedIn();
    expect(JSON.stringify(w.requests)).not.toMatch(/client_secret/);
    expect(JSON.stringify(w.launches.map((l) => l.url.href))).not.toMatch(/client_secret/);
    expect(everythingStored(w)).not.toMatch(/client_?secret|consumer_?secret/i);
  });

  it('U136: uses a new state and a new verifier for every flow', async () => {
    const { w, oauth } = await signedIn();
    await oauth.signIn(HOST);
    const states = w.launches.map((l) => l.url.searchParams.get('state'));
    const challenges = w.launches.map((l) => l.url.searchParams.get('code_challenge'));
    expect(new Set(states).size).toBe(2);
    expect(new Set(challenges).size).toBe(2);
  });

  it('U147: keeps the token in session storage only, and answers without it', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const reply = await oauth.signIn(HOST);

    expect(reply).toEqual({ ok: true, host: HOST, username: 'admin@example.com', userId: USER_ID });
    expect(JSON.stringify(w.local.data)).not.toContain('TOKEN-ONE');
    expect(JSON.stringify(w.session.data)).toContain(TOKEN_ONE);
    expect(Object.keys(w.session.data)).toEqual([`sfdtSignIn_${HOST}`]);
    const status = await oauth.status();
    expect(status).toEqual([
      { host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: USER_ID } },
    ]);
    expect(JSON.stringify([reply, status])).not.toContain('TOKEN');
  });

  it('U147: throws a refresh token away that comes without being asked for', async () => {
    const w = world();
    w.tokenAnswers = [{ body: tokenBody(TOKEN_ONE, { refresh_token: '5Aep861-REFRESH-SECRET' }) }];
    await signedIn(w);
    expect(w.launches[0]!.url.searchParams.get('scope')).toBe('api');
    expect(everythingStored(w)).not.toContain('REFRESH');
    expect(everythingStored(w)).not.toMatch(/refresh/i);
  });

  it('U147: a worker that starts again finds the sign-in, because nothing lives in memory only', async () => {
    const { w } = await signedIn();
    const again = createOauth(world({ local: w.local, session: w.session }).deps);
    expect((await again.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
    expect(await again.hasApp(HOST)).toBe(true);
  });

  it('U136: shows the user id when the user name cannot be read', async () => {
    const w = world();
    w.username = new Error('offline');
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    expect(await oauth.signIn(HOST)).toEqual({ ok: true, host: HOST, username: '', userId: USER_ID });
  });

  it('U136: accepts a token that names no org itself and takes the org from the identity URL', async () => {
    const w = world();
    w.tokenAnswers = [{ body: tokenBody('eyJhbGciOiJSUzI1NiJ9.TOKEN-JWT.sig') }];
    const { oauth } = await signedIn(w);
    expect((await oauth.tokenFor(HOST))?.orgId).toBe(ORG_ID);
  });

  it('U136: refuses to sign in for an org without an app', async () => {
    const w = world();
    expect(await createOauth(w.deps).signIn(HOST)).toEqual({ ok: false, error: expect.stringMatching(/no app/i) });
    expect(w.launch).not.toHaveBeenCalled();
  });
});

describe('a sign-in that must not succeed', () => {
  async function attempt(prepare: (w: World) => void): Promise<{ w: World; reply: unknown }> {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    prepare(w);
    const reply = await oauth.signIn(HOST);
    expect(reply).toMatchObject({ ok: false });
    expect(w.session.data).toEqual({});
    expect(JSON.stringify(reply)).not.toMatch(/TOKEN-|CODE-/);
    return { w, reply };
  }

  it('U136: a state that does not match ends the flow before any code is exchanged', async () => {
    const { w, reply } = await attempt((w) => {
      w.launch.mockImplementation(async () => `${REDIRECT}?code=CODE-X&state=forged`);
    });
    expect(tokenRequests(w)).toEqual([]);
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/state/i) });
  });

  it('U136: an answer without a state is refused', async () => {
    const { w } = await attempt((w) => {
      w.launch.mockImplementation(async () => `${REDIRECT}?code=CODE-X`);
    });
    expect(tokenRequests(w)).toEqual([]);
  });

  it.each([
    'https://example.com/oauth2',
    'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org.example.com/oauth2',
    'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/other',
    'not a url',
  ])('U136: an answer on another address than the callback (%s) is refused', async (address) => {
    const { w } = await attempt((w) => {
      w.launch.mockImplementation(async (details: { url: string }) => {
        const state = new URL(details.url).searchParams.get('state');
        return address.startsWith('https') ? `${address}?code=CODE-X&state=${state}` : address;
      });
    });
    expect(tokenRequests(w)).toEqual([]);
  });

  it('U136: the user closing the sign-in window is an error, and the sign-in before it stays', async () => {
    const { w, oauth } = await signedIn();
    w.launch.mockRejectedValueOnce(new Error('The user did not approve access.'));
    expect(await oauth.signIn(HOST)).toEqual({ ok: false, error: expect.stringMatching(/not completed/i) });
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
  });

  it('U136: no answer at all from the window is an error', async () => {
    await attempt((w) => {
      w.launch.mockResolvedValueOnce(undefined);
    });
  });

  it('U136: says what Salesforce said when it refuses the app', async () => {
    const { w, reply } = await attempt((w) => {
      w.launch.mockImplementation(async (details: { url: string }) => {
        const state = new URL(details.url).searchParams.get('state');
        return `${REDIRECT}?error=access_denied&error_description=end-user+denied+authorization&state=${state}`;
      });
    });
    expect(reply).toEqual({ ok: false, error: expect.stringContaining('end-user denied authorization') });
    expect(tokenRequests(w)).toEqual([]);
  });

  it('U136: says what Salesforce said when the token endpoint refuses', async () => {
    const { reply } = await attempt((w) => {
      w.tokenAnswers = [
        { status: 400, body: { error: 'invalid_client_id', error_description: 'client identifier invalid' } },
      ];
    });
    expect(reply).toEqual({ ok: false, error: expect.stringContaining('client identifier invalid') });
  });

  it.each([
    ['another host', { instance_url: 'https://other.my.salesforce.com' }],
    ['a host that only starts like it', { instance_url: `${ORIGIN}.example.com` }],
    ['no host', { instance_url: undefined }],
    ['plain http', { instance_url: `http://${HOST}` }],
  ])('U136: a token for %s than the one that was asked is refused', async (_what, change) => {
    const { reply } = await attempt((w) => {
      w.tokenAnswers = [{ body: tokenBody(TOKEN_ONE, change) }];
    });
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/another host|host/i) });
  });

  it.each([
    ['no token', { access_token: '' }],
    ['no identity', { id: undefined }],
    ['an identity that is not one', { id: 'https://login.salesforce.com/id/nobody' }],
    ['an identity of another org than the token', { id: `https://login.salesforce.com/id/00D999999999999AAA/${USER_ID}` }],
  ])('U136: an answer with %s is refused', async (_what, change) => {
    await attempt((w) => {
      w.tokenAnswers = [{ body: tokenBody(TOKEN_ONE, change) }];
    });
  });

  it('U136: a network failure at the token endpoint is an error without the code in it', async () => {
    const { reply } = await attempt((w) => {
      (w.deps.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Failed to fetch'));
    });
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/Failed to fetch/) });
  });
});

describe('two flows at once', () => {
  it('U136: two windows that sign in to one org share one flow', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const first = oauth.signIn(HOST);
    const second = oauth.signIn(HOST);
    await tick();
    gate.release();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(tokenRequests(w)).toHaveLength(1);
  });

  it('U147: a renewal that starts during a sign-in waits for it and starts no flow of its own', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await tick();
    const renewal = oauth.renew(old);
    await tick();
    gate.release();
    expect(await signIn).toMatchObject({ ok: true });
    expect((await renewal)?.accessToken).toBe(TOKEN_TWO);
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('U147: a sign-in that starts during a renewal runs after it, with a window', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    w.tokenAnswers = [{ body: tokenBody(TOKEN_TWO) }, { body: tokenBody('00D000000000001!TOKEN-THREE') }];
    const gate = held(w);
    const renewal = oauth.renew(old);
    await tick();
    const signIn = oauth.signIn(HOST);
    await tick();
    gate.release();
    await renewal;
    expect(await signIn).toMatchObject({ ok: true });
    expect(w.launches.map((l) => l.interactive)).toEqual([true, false, true]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe('00D000000000001!TOKEN-THREE');
  });

  it('U147: many calls with an expired token start one renewal', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const gate = held(w);
    const renewals = [oauth.renew(old), oauth.renew(old), oauth.renew(old)];
    await tick();
    gate.release();
    const tokens = await Promise.all(renewals);
    expect(tokens.map((t) => t?.accessToken)).toEqual([TOKEN_TWO, TOKEN_TWO, TOKEN_TWO]);
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('U147: a call that still holds the old token after a renewal gets the new one without a flow', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    await oauth.renew(old);
    expect((await oauth.renew(old))?.accessToken).toBe(TOKEN_TWO);
    expect(w.launch).toHaveBeenCalledTimes(2);
  });
});

describe('a sign-out while a flow runs', () => {
  const TOKEN_THREE = '00D000000000001!TOKEN-THREE-SECRET';
  const OTHER_KEY = `${CLIENT_ID}.new`;
  const cancelled = { ok: false, error: expect.stringMatching(/cancelled/i) };

  async function renewing(): Promise<{
    w: World;
    oauth: ReturnType<typeof createOauth>;
    renewal: Promise<unknown>;
    gate: Gate;
  }> {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const gate = held(w);
    const renewal = oauth.renew(old);
    await gate.reached;
    return { w, oauth, renewal, gate };
  }

  it('U147: Sign out while a renewal runs leaves no sign-in and gives the waiting request nothing', async () => {
    const { w, oauth, renewal, gate } = await renewing();
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(await oauth.tokenFor(HOST)).toBeNull();
    gate.release();
    expect(await renewal).toBeNull();
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(w.session.data).toEqual({});
    expect(tokenRequests(w)).toHaveLength(1);
  });

  it('U147: Remove while a renewal runs leaves no token that the options page cannot show', async () => {
    const { w, oauth, renewal, gate } = await renewing();
    await oauth.removeApp(HOST);
    gate.release();
    expect(await renewal).toBeNull();
    expect(await oauth.status()).toEqual([]);
    const bearers: string[] = [];
    await sfApiFetch(
      { kind: 'json', method: 'GET', endpoint: '/services/data/v66.0/limits', targetOrigin: ORIGIN },
      {
        fetchImpl: (async (_input: string, init: RequestInit = {}) => {
          bearers.push(((init.headers ?? {}) as Record<string, string>).Authorization ?? '');
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
        }) as unknown as typeof fetch,
        cookieGet: async () => null,
        signIn: oauth,
      },
    );
    expect(bearers).toEqual([]);
    expect(w.session.data).toEqual({});
  });

  it('U136: Remove from a second page while the sign-in window is open leaves no sign-in and says why', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await gate.reached;
    await oauth.removeApp(HOST);
    gate.release();
    expect(await signIn).toEqual({
      ok: false,
      error: `The sign-in to ${HOST} was cancelled: its app was removed while it was running. Nothing was signed in.`,
    });
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(w.session.data).toEqual({});
    expect(tokenRequests(w)).toEqual([]);
  });

  it('U147: another consumer key saved while a renewal runs ends the sign-in of the old app', async () => {
    const { w, oauth, renewal, gate } = await renewing();
    await oauth.saveApp(HOST, OTHER_KEY);
    gate.release();
    expect(await renewal).toBeNull();
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(w.session.data).toEqual({});
  });

  it.each([
    ['Sign out', (oauth: ReturnType<typeof createOauth>) => oauth.signOut(HOST), /the org was signed out/],
    ['another consumer key', (oauth: ReturnType<typeof createOauth>) => oauth.saveApp(HOST, OTHER_KEY), /another consumer key was saved/],
  ])('U136: %s while the sign-in window is open cancels the sign-in and says why', async (_what, end, why) => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await gate.reached;
    await end(oauth);
    gate.release();
    expect(await signIn).toEqual({ ok: false, error: expect.stringMatching(why) });
    expect(w.session.data).toEqual({});
  });

  it('U136: a token that came back before the sign-out is revoked and not stored', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const query = heldRequest(w, '/query');
    const signIn = oauth.signIn(HOST);
    await query.reached;
    expect(tokenRequests(w)).toHaveLength(1);
    expect(await oauth.removeApp(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    query.release();
    expect(await signIn).toEqual(cancelled);
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(w.session.data).toEqual({});
    expect(JSON.stringify(await signIn)).not.toContain('TOKEN-');
  });

  it('U147: a sign-out while the renewed token is being stored gives the waiting request nothing', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const store = heldStore(w);
    const renewal = oauth.renew(old);
    await store.reached;
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    store.release();
    expect(await renewal).toBeNull();
    expect(w.session.data).toEqual({});
    expect(revoked(w)).toContain(TOKEN_TWO);
  });

  it('U136: a sign-in started after the Remove works, and the one before it does not cancel it', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const before = oauth.signIn(HOST);
    await gate.reached;
    await oauth.removeApp(HOST);
    await oauth.saveApp(HOST, CLIENT_ID);
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true, username: 'admin@example.com' });
    gate.release();
    expect(await before).toEqual(cancelled);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
    expect(tokenRequests(w)).toHaveLength(1);
    expect(revoked(w)).toEqual([]);
  });

  it('U147: a renewal that a sign-out cancelled does not end the sign-in that came after it', async () => {
    const { w, oauth, renewal, gate } = await renewing();
    await oauth.signOut(HOST);
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    gate.release();
    expect(await renewal).toBeNull();
    await tick();
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
    expect(w.launch).toHaveBeenCalledTimes(3);
  });

  it('U136: a second window that joined the sign-in gets the same answer when it is cancelled', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const first = oauth.signIn(HOST);
    const second = oauth.signIn(HOST);
    await gate.reached;
    await tick();
    await oauth.removeApp(HOST);
    gate.release();
    expect(await first).toEqual(cancelled);
    expect(await second).toEqual(await first);
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(w.session.data).toEqual({});
  });

  it('U136: a cancelled sign-in whose window closes later leaves the sign-in that came after it to be joined', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const firstWindow = held(w);
    const first = oauth.signIn(HOST);
    await firstWindow.reached;
    await oauth.signOut(HOST);
    const secondWindow = held(w);
    const second = oauth.signIn(HOST);
    await secondWindow.reached;
    firstWindow.release();
    expect(await first).toEqual(cancelled);
    await tick();
    const third = oauth.signIn(HOST);
    await tick();
    expect(w.launch).toHaveBeenCalledTimes(2);
    secondWindow.release();
    expect(await second).toMatchObject({ ok: true });
    expect(await third).toEqual(await second);
    expect(tokenRequests(w)).toHaveLength(1);
  });

  it('U147: every request that waits for a cancelled renewal gets nothing', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    w.tokenAnswers = [{ body: tokenBody(TOKEN_TWO) }, { body: tokenBody(TOKEN_THREE) }];
    const gate = held(w);
    const renewals = [oauth.renew(old), oauth.renew(old), oauth.renew(old)];
    await gate.reached;
    await tick();
    await oauth.signOut(HOST);
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    gate.release();
    expect(await Promise.all(renewals)).toEqual([null, null, null]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
  });

  it('U136: a sign-in that a sign-out overtakes opens no window', async () => {
    const { w, oauth } = await signedIn();
    const signIn = oauth.signIn(HOST);
    const signOut = oauth.signOut(HOST);
    expect(await signIn).toEqual(cancelled);
    expect(await signOut).toMatchObject({ ok: true, wasSignedIn: true, revoked: true });
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(w.session.data).toEqual({});
  });

  it('U147: a renewal that a sign-out overtakes starts no flow', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const renewal = oauth.renew(old);
    const signOut = oauth.signOut(HOST);
    expect(await renewal).toBeNull();
    await signOut;
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(w.session.data).toEqual({});
  });

  it('U147: a renewal that a sign-out overtakes while it reads the app list starts no silent flow', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const read = w.local.get;
    let signOut: Promise<unknown> | null = null;
    w.local.get = async (key: string) => {
      const value = await read(key);
      signOut ??= oauth.signOut(HOST);
      return value;
    };
    expect(await oauth.renew(old)).toBeNull();
    expect(await signOut).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(tokenRequests(w)).toHaveLength(1);
    expect(w.session.data).toEqual({});
  });

  it('U147: a request that comes while Sign out waits for Salesforce finds no sign-in to renew', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const revoke = heldRequest(w, '/services/oauth2/revoke');
    const signOut = oauth.signOut(HOST);
    expect(await oauth.renew(old)).toBeNull();
    expect(await oauth.tokenFor(HOST)).toBeNull();
    revoke.release();
    await signOut;
    expect(w.launch).toHaveBeenCalledTimes(1);
  });

  it('U136: a sign-in that comes while Remove waits for Salesforce finds no app', async () => {
    const { w, oauth } = await signedIn();
    const revoke = heldRequest(w, '/services/oauth2/revoke');
    const removal = oauth.removeApp(HOST);
    await revoke.reached;
    expect(await oauth.signIn(HOST)).toEqual({ ok: false, error: expect.stringMatching(/no app/i) });
    revoke.release();
    expect(await removal).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(w.launch).toHaveBeenCalledTimes(1);
    expect(w.session.data).toEqual({});
  });

  it('U136: a sign-in that comes while another consumer key is saved uses the new key', async () => {
    const { w, oauth } = await signedIn();
    const revoke = heldRequest(w, '/services/oauth2/revoke');
    const saving = oauth.saveApp(HOST, OTHER_KEY);
    await revoke.reached;
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    revoke.release();
    expect(await saving).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(w.launches.map((l) => l.url.searchParams.get('client_id'))).toEqual([CLIENT_ID, OTHER_KEY]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
  });
});

describe('a sign-out while the store is read', () => {
  it('U147: a request that joined a renewal gets nothing when Sign out comes while it reads the store', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const gate = held(w);
    const first = oauth.renew(old);
    await gate.reached;
    const joined = oauth.renew(old);
    await tick();
    let signOut: Promise<unknown> | null = null;
    onTokenRead(
      w,
      (stored) => stored?.accessToken === TOKEN_TWO,
      () => {
        signOut = oauth.signOut(HOST);
      },
    );
    gate.release();
    await first;
    expect(await joined).toBeNull();
    expect(signOut).not.toBeNull();
    await signOut;
    expect(w.session.data).toEqual({});
  });

  it('U147: a request that finds a newer token gets nothing when Sign out comes while it reads the store', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    expect((await oauth.renew(old))?.accessToken).toBe(TOKEN_TWO);
    let signOut: Promise<unknown> | null = null;
    onTokenRead(
      w,
      () => true,
      () => {
        signOut = oauth.signOut(HOST);
      },
    );
    expect(await oauth.renew(old)).toBeNull();
    expect(signOut).not.toBeNull();
    await signOut;
    expect(w.session.data).toEqual({});
  });

  it('U147: a read of the token that a sign-out overtakes gives nothing', async () => {
    const { w, oauth } = await signedIn();
    let signOut: Promise<unknown> | null = null;
    onTokenRead(
      w,
      () => true,
      () => {
        signOut = oauth.signOut(HOST);
      },
    );
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(await signOut).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(w.session.data).toEqual({});
  });
});

describe('a renewal that finishes while Remove or Save reads the app list', () => {
  const OTHER_KEY = `${CLIENT_ID}.new`;

  async function finishingDuringTheRead(change: (oauth: ReturnType<typeof createOauth>) => Promise<unknown>): Promise<{
    w: World;
    oauth: ReturnType<typeof createOauth>;
    renewed: unknown;
  }> {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const gate = heldRequest(w, '/query');
    const renewal = oauth.renew(old);
    await gate.reached;
    expect(tokenRequests(w)).toHaveLength(2);
    const read = w.local.get;
    let renewed: unknown = 'not finished';
    w.local.get = async (key: string) => {
      w.local.get = read;
      gate.release();
      renewed = await renewal;
      return read(key);
    };
    await change(oauth);
    expect(renewed).not.toBe('not finished');
    return { w, oauth, renewed };
  }

  it('U147: Remove gives the waiting request nothing and leaves no token', async () => {
    const { w, oauth, renewed } = await finishingDuringTheRead((oauth) => oauth.removeApp(HOST));
    expect(renewed).toBeNull();
    expect(w.session.data).toEqual({});
    expect(await oauth.status()).toEqual([]);
    expect(revoked(w)).toEqual(expect.arrayContaining([TOKEN_ONE, TOKEN_TWO]));
  });

  it('U147: a renewal that finishes while Save of another consumer key reads the app list is in flight, and the Save ends it', async () => {
    const { w, oauth, renewed } = await finishingDuringTheRead((oauth) => oauth.saveApp(HOST, OTHER_KEY));
    expect((renewed as OauthToken).accessToken).toBe(TOKEN_TWO);
    expect(w.session.data).toEqual({});
    expect(await oauth.status()).toEqual([{ host: HOST, clientId: OTHER_KEY, signedIn: null }]);
    expect(revoked(w)).toEqual(expect.arrayContaining([TOKEN_ONE, TOKEN_TWO]));
  });

  it('U147: Save of the same consumer key leaves a renewal alone', async () => {
    const { w, oauth, renewed } = await finishingDuringTheRead((oauth) => oauth.saveApp(HOST, CLIENT_ID));
    expect((renewed as OauthToken).accessToken).toBe(TOKEN_TWO);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(await oauth.status()).toEqual([
      { host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: USER_ID } },
    ]);
  });

  it('U136: a sign-in window that is open while the same app is saved again is not cancelled', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await gate.reached;
    expect(await oauth.saveApp(HOST, CLIENT_ID)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    gate.release();
    expect(await signIn).toMatchObject({ ok: true, username: 'admin@example.com' });
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
  });
});

describe('a redirect of an OAuth call', () => {
  it.each([
    ['the token exchange', '/services/oauth2/token'],
    ['the user name query', '/query'],
    ['the revoke', '/services/oauth2/revoke'],
  ])('U147: %s refuses a redirect, so the code and the token go to the My Domain host only', async (_what, path) => {
    const { w, oauth } = await signedIn();
    await oauth.signOut(HOST);
    const calls = w.requests.filter((r) => new URL(r.url).pathname.endsWith(path));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.redirect).toBe('error');
  });

  it('U147: every call of the sign-in refuses a redirect', async () => {
    const { w, oauth } = await signedIn();
    await oauth.renew((await oauth.tokenFor(HOST))!);
    await oauth.signOut(HOST);
    expect(w.requests.length).toBeGreaterThanOrEqual(6);
    expect(w.requests.filter((r) => r.redirect !== 'error')).toEqual([]);
  });

  it('U136: a token endpoint that redirects ends the sign-in', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const answer = w.deps.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
    w.deps.fetchImpl = (async (input: string, init: RequestInit = {}) => {
      if (init.redirect === 'error' && input.endsWith('/services/oauth2/token')) throw new TypeError('Failed to fetch');
      return answer(input, init);
    }) as unknown as typeof fetch;
    expect(await oauth.signIn(HOST)).toEqual({ ok: false, error: expect.stringMatching(/token request .* failed/i) });
    expect(w.session.data).toEqual({});
  });
});

describe('a token that is replaced or cannot be kept', () => {
  it('U136: a new sign-in over an existing one revokes the token it replaces', async () => {
    const { w, oauth } = await signedIn();
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
    expect(revoked(w)).toEqual([TOKEN_ONE]);
  });

  it('U147: a renewal revokes the token it replaces, which a 401 does not prove to be dead', async () => {
    const { w, oauth } = await signedIn();
    expect((await oauth.renew((await oauth.tokenFor(HOST))!))?.accessToken).toBe(TOKEN_TWO);
    expect(revoked(w)).toEqual([TOKEN_ONE]);
  });

  it.each([
    ['Salesforce answers 400', (w: World) => void (w.revokeStatus = 400)],
    [
      'the network fails',
      (w: World) => {
        const original = w.deps.fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>;
        w.deps.fetchImpl = (async (input: string, init?: RequestInit) => {
          if (input.endsWith('/services/oauth2/revoke')) throw new Error('offline');
          return original(input, init);
        }) as unknown as typeof fetch;
      },
    ],
  ])('U136: the new sign-in stands when the revoke of the replaced token fails because %s', async (_why, breakIt) => {
    const { w, oauth } = await signedIn();
    breakIt(w);
    expect(await oauth.signIn(HOST)).toEqual({ ok: true, host: HOST, username: 'admin@example.com', userId: USER_ID });
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
  });

  it('U147: a renewal hands out the new token while the revoke of the replaced one has no answer yet', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const revoke = heldRequest(w, '/services/oauth2/revoke');
    const renewal = oauth.renew(old);
    await revoke.reached;
    const renewed = await Promise.race([renewal, tick().then(() => 'no answer')]);
    revoke.release();
    await tick();
    expect(renewed).toMatchObject({ accessToken: TOKEN_TWO });
    expect(revoked(w)).toEqual([TOKEN_ONE]);
  });

  it('U136: a new sign-in answers while the revoke of the replaced token has no answer yet', async () => {
    const { w, oauth } = await signedIn();
    const revoke = heldRequest(w, '/services/oauth2/revoke');
    const signIn = oauth.signIn(HOST);
    await revoke.reached;
    const reply = await Promise.race([signIn, tick().then(() => 'no answer')]);
    revoke.release();
    await tick();
    expect(reply).toMatchObject({ ok: true });
    expect(revoked(w)).toEqual([TOKEN_ONE]);
  });

  it('U136: a sign-in that gets the token it already holds does not revoke it', async () => {
    const w = world();
    w.tokenAnswers = [{ body: tokenBody(TOKEN_ONE) }, { body: tokenBody(TOKEN_ONE) }];
    const { oauth } = await signedIn(w);
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    expect(revoked(w)).toEqual([]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
  });

  it('U136: the first sign-in for an org revokes nothing', async () => {
    const { w } = await signedIn();
    expect(revoked(w)).toEqual([]);
  });

  it('U147: a token that cannot be stored is revoked, and the sign-in says that it failed', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    w.session.set = async () => {
      throw new Error('QUOTA_BYTES quota exceeded');
    };
    const reply = await oauth.signIn(HOST);
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/QUOTA_BYTES/) });
    expect(JSON.stringify(reply)).not.toContain('TOKEN-');
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(w.session.data).toEqual({});
  });

  it('U147: a renewed token that cannot be stored is revoked', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    w.session.set = async () => {
      throw new Error('QUOTA_BYTES quota exceeded');
    };
    expect(await oauth.renew(old)).toBeNull();
    expect(revoked(w)).toEqual([TOKEN_TWO]);
    expect(w.session.data).toEqual({});
  });

  it('U147: a sign-out while the renewed token is being stored still revokes the token that the renewal replaced', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    const store = heldStore(w);
    const renewal = oauth.renew(old);
    await store.reached;
    await oauth.signOut(HOST);
    store.release();
    expect(await renewal).toBeNull();
    expect(revoked(w)).toEqual(expect.arrayContaining([TOKEN_ONE, TOKEN_TWO]));
    expect(w.session.data).toEqual({});
  });
});

describe('renewing an expired token', () => {
  it('U147: renews with a flow without interaction and keeps the same user', async () => {
    const { w, oauth } = await signedIn();
    const renewed = await oauth.renew((await oauth.tokenFor(HOST))!);
    expect(renewed?.accessToken).toBe(TOKEN_TWO);
    expect(w.launches.map((l) => l.interactive)).toEqual([true, false]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_TWO);
    expect(JSON.stringify(w.session.data)).not.toContain('TOKEN-ONE');
  });

  it.each([
    ['another user', { id: `https://login.salesforce.com/id/${ORG_ID}/005000000000002AAA` }, TOKEN_TWO],
    [
      'another org',
      { id: `https://login.salesforce.com/id/00D000000000002AAA/${USER_ID}` },
      '00D000000000002!TOKEN-TWO-SECRET',
    ],
  ])('U147: drops the sign-in when the renewal comes back for %s, and revokes what came', async (_who, change, token) => {
    const { w, oauth } = await signedIn();
    w.tokenAnswers = [{ body: tokenBody(token, change) }];
    expect(await oauth.renew((await oauth.tokenFor(HOST))!)).toBeNull();
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(w.session.data).toEqual({});
    const revoke = w.requests.find((r) => r.url === `${ORIGIN}/services/oauth2/revoke`);
    expect(new URLSearchParams(revoke!.body).get('token')).toBe(token);
  });

  const OTHER_ORG_TOKEN = '00D000000000002!TOKEN-TWO-SECRET';
  const signInToAnotherOrg = (w: World): void => {
    w.tokenAnswers = [
      { body: tokenBody(OTHER_ORG_TOKEN, { id: `https://login.salesforce.com/id/00D000000000002AAA/${USER_ID}` }) },
    ];
  };

  it('U147: a newer stored token of another org is not handed to the request that holds the expired one', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    signInToAnotherOrg(w);
    expect(await oauth.signIn(HOST)).toMatchObject({ ok: true });
    expect(await oauth.renew(old)).toBeNull();
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(OTHER_ORG_TOKEN);
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('U147: a renewal that waited for a sign-in gets nothing when that sign-in was to another org', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    signInToAnotherOrg(w);
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await gate.reached;
    const renewal = oauth.renew(old);
    await tick();
    gate.release();
    expect(await signIn).toMatchObject({ ok: true });
    expect(await renewal).toBeNull();
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(OTHER_ORG_TOKEN);
    expect(w.launch).toHaveBeenCalledTimes(2);
  });

  it('U147: drops the sign-in when the renewal needs the user', async () => {
    const { w, oauth } = await signedIn();
    w.launch.mockRejectedValueOnce(new Error('User interaction required.'));
    expect(await oauth.renew((await oauth.tokenFor(HOST))!)).toBeNull();
    expect(w.session.data).toEqual({});
    expect(await oauth.status()).toEqual([{ host: HOST, clientId: CLIENT_ID, signedIn: null }]);
  });

  it('U147: drops the sign-in when its app is gone', async () => {
    const { w, oauth } = await signedIn();
    const old = (await oauth.tokenFor(HOST))!;
    delete w.local.data['sfdt.signInApps'];
    expect(await oauth.renew(old)).toBeNull();
    expect(w.session.data).toEqual({});
    expect(w.launch).toHaveBeenCalledTimes(1);
  });
});

describe('signing out', () => {
  it('U136: revokes the token at Salesforce and removes it here', async () => {
    const { w, oauth } = await signedIn();
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });

    const revoke = w.requests.find((r) => r.url.includes('/revoke'))!;
    expect(revoke.url).toBe(`${ORIGIN}/services/oauth2/revoke`);
    expect(revoke.method).toBe('POST');
    expect(new URLSearchParams(revoke.body).get('token')).toBe(TOKEN_ONE);
    expect(w.session.data).toEqual({});
    expect(await oauth.tokenFor(HOST)).toBeNull();
  });

  it.each([
    ['Salesforce answers 400', (w: World) => void (w.revokeStatus = 400)],
    [
      'the network fails',
      (w: World) =>
        void (w.deps.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline')),
    ],
  ])('U136: removes the token here also when %s, and says that the revoke failed', async (_why, breakIt) => {
    const { w, oauth } = await signedIn();
    breakIt(w);
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: false });
    expect(w.session.data).toEqual({});
  });

  it('U136: a revoke that Salesforce answers as it does for a token that had already ended is no failure', async () => {
    const { w, oauth } = await signedIn();
    w.revokeStatus = 400;
    w.revokeBody = REVOKE_OF_AN_ENDED_TOKEN;
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(w.session.data).toEqual({});
  });

  it.each([
    ['a 400 with another error', 400, 'error=invalid_request&error_description=unsupported_token_type'],
    ['a 400 without a body', 400, ''],
    ['the same body under a 500', 500, REVOKE_OF_AN_ENDED_TOKEN],
    ['the same error as JSON', 400, '{"error":"unsupported_token_type"}'],
  ])('U136: %s is still a revoke that failed', async (_what, status, body) => {
    const { w, oauth } = await signedIn();
    w.revokeStatus = status;
    w.revokeBody = body;
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: false });
  });

  it('U136: signing out without a sign-in calls nobody', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    expect(await oauth.signOut(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    expect(w.requests).toEqual([]);
  });

  it('U136: removing an app signs out first', async () => {
    const { w, oauth } = await signedIn();
    expect(await oauth.removeApp(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(w.session.data).toEqual({});
    expect(w.local.data).toEqual({ 'sfdt.signInApps': {} });
    expect(await oauth.status()).toEqual([]);
  });

  it('U136: another consumer key for the org ends the sign-in of the old app', async () => {
    const { w, oauth } = await signedIn();
    expect(await oauth.saveApp(HOST, `${CLIENT_ID}.new`)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: true });
    expect(w.session.data).toEqual({});
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(await oauth.status()).toEqual([{ host: HOST, clientId: `${CLIENT_ID}.new`, signedIn: null }]);
  });

  it('U136: another consumer key says so when Salesforce did not confirm the revoke of the old token', async () => {
    const { w, oauth } = await signedIn();
    w.revokeStatus = 400;
    expect(await oauth.saveApp(HOST, `${CLIENT_ID}.new`)).toEqual({ ok: true, host: HOST, wasSignedIn: true, revoked: false });
    expect(w.session.data).toEqual({});
  });

  it('U136: another consumer key for an org that was not signed in has no revoke to report', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    expect(await oauth.saveApp(HOST, `${CLIENT_ID}.new`)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    expect(w.requests).toEqual([]);
  });

  it('U136: saving the same app again keeps the sign-in and writes nothing to a store', async () => {
    const { w, oauth } = await signedIn();
    const written: string[] = [];
    w.local.set = async () => void written.push('settings');
    w.session.set = async () => void written.push('session');
    w.session.remove = async () => void written.push('session');
    expect(await oauth.saveApp(HOST, CLIENT_ID)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    expect(written).toEqual([]);
    expect(revoked(w)).toEqual([]);
    expect((await oauth.tokenFor(HOST))?.accessToken).toBe(TOKEN_ONE);
  });
});

describe('a store that fails while the sign-in is changed', () => {
  const OTHER_KEY = `${CLIENT_ID}.new`;
  const notRemoved = { ok: false, error: expect.stringMatching(/could not be removed from the store/) };
  const notRead = { ok: false, error: expect.stringMatching(/could not be read.*nothing was changed/) };
  const signedInStatus = [
    { host: HOST, clientId: CLIENT_ID, signedIn: { username: 'admin@example.com', userId: USER_ID } },
  ];

  function removalFails(w: World): void {
    w.session.remove = async () => {
      throw new Error(`remove failed for ${TOKEN_ONE}`);
    };
  }

  function readFailsOnce(w: World): void {
    const read = w.local.get;
    w.local.get = async () => {
      w.local.get = read;
      throw new Error('get failed');
    };
  }

  function writeFailsOnce(w: World): void {
    const write = w.local.set;
    w.local.set = async () => {
      w.local.set = write;
      throw new Error('set failed');
    };
  }

  it('U136: Sign out that cannot remove the token does not say that it worked', async () => {
    const { w, oauth } = await signedIn();
    removalFails(w);
    const reply = await oauth.signOut(HOST);
    expect(reply).toEqual(notRemoved);
    expect(JSON.stringify(reply)).not.toContain('TOKEN-');
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(await oauth.status()).toEqual(signedInStatus);
  });

  it('U136: Remove that cannot remove the token does not say that it worked, and keeps the app to try again', async () => {
    const { w, oauth } = await signedIn();
    const remove = w.session.remove;
    removalFails(w);
    const reply = await oauth.removeApp(HOST);
    expect(reply).toEqual(notRemoved);
    expect(JSON.stringify(reply)).not.toContain('TOKEN-');
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(await oauth.status()).toEqual(signedInStatus);
    w.session.remove = remove;
    expect(await oauth.removeApp(HOST)).toMatchObject({ ok: true, wasSignedIn: true });
    expect(await oauth.status()).toEqual([]);
    expect(w.session.data).toEqual({});
  });

  it('U136: another consumer key whose old token cannot be removed does not say that it worked', async () => {
    const { w, oauth } = await signedIn();
    removalFails(w);
    expect(await oauth.saveApp(HOST, OTHER_KEY)).toEqual(notRemoved);
    expect(revoked(w)).toEqual([TOKEN_ONE]);
  });

  it('U136: Save of another consumer key while the app list cannot be read cancels nothing', async () => {
    const w = world();
    const oauth = createOauth(w.deps);
    await oauth.saveApp(HOST, CLIENT_ID);
    const gate = held(w);
    const signIn = oauth.signIn(HOST);
    await gate.reached;
    readFailsOnce(w);
    expect(await oauth.saveApp(HOST, OTHER_KEY)).toEqual(notRead);
    gate.release();
    expect(await signIn).toMatchObject({ ok: true });
    expect(await oauth.status()).toEqual(signedInStatus);
  });

  it('U136: Save for one org while the app list cannot be read keeps the apps of the other orgs', async () => {
    const { w, oauth } = await signedIn();
    readFailsOnce(w);
    expect(await oauth.saveApp('beta.my.salesforce.com', CLIENT_ID)).toEqual(notRead);
    expect(w.local.data).toEqual({ 'sfdt.signInApps': { [HOST]: { clientId: CLIENT_ID } } });
    expect(await oauth.status()).toEqual(signedInStatus);
  });

  it.each([
    ['read', readFailsOnce],
    ['written', writeFailsOnce],
  ])('U136: Remove while the app list cannot be %s still ends the sign-in, and says that the app is left', async (_how, breakIt) => {
    const { w, oauth } = await signedIn();
    await oauth.saveApp('beta.my.salesforce.com', CLIENT_ID);
    breakIt(w);
    const reply = await oauth.removeApp(HOST);
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/sign-in .* is ended, but its app is still in the list/) });
    expect(JSON.stringify(reply)).not.toContain('TOKEN-');
    expect(w.session.data).toEqual({});
    expect(revoked(w)).toEqual([TOKEN_ONE]);
    expect(await oauth.status()).toEqual([
      { host: HOST, clientId: CLIENT_ID, signedIn: null },
      { host: 'beta.my.salesforce.com', clientId: CLIENT_ID, signedIn: null },
    ]);
    expect(await oauth.removeApp(HOST)).toEqual({ ok: true, host: HOST, wasSignedIn: false, revoked: false });
    expect((await oauth.status()).map((app) => app.host)).toEqual(['beta.my.salesforce.com']);
  });

  it('U136: Remove while the app list cannot be read says so when Salesforce did not confirm the revoke either', async () => {
    const { w, oauth } = await signedIn();
    w.revokeStatus = 400;
    readFailsOnce(w);
    expect(await oauth.removeApp(HOST)).toEqual({
      ok: false,
      error: expect.stringMatching(/still in the list.*revoke call to Salesforce failed/),
    });
    expect(w.session.data).toEqual({});
  });
});

describe('what is in storage', () => {
  it('U147: a stored sign-in under the name of another host is not used', async () => {
    const w = world({
      session: area({
        [`sfdtSignIn_${HOST}`]: {
          host: 'other.my.salesforce.com',
          accessToken: TOKEN_ONE,
          orgId: ORG_ID,
          userId: USER_ID,
          username: '',
        },
      }),
    });
    expect(await createOauth(w.deps).tokenFor(HOST)).toBeNull();
  });

  it('U147: a storage that fails means no sign-in, not an error', async () => {
    const w = world();
    w.session.get = async () => {
      throw new Error('storage is gone');
    };
    w.local.get = async () => {
      throw new Error('storage is gone');
    };
    const oauth = createOauth(w.deps);
    expect(await oauth.tokenFor(HOST)).toBeNull();
    expect(await oauth.status()).toEqual([]);
  });
});
