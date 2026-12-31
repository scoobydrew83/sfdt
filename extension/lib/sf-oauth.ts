import { mySalesforceHostname } from './hostname.js';
import { SF_API_VERSION } from './api-version.js';
import type { StorageAreaLike } from './sf-session-cache.js';

export const SIGN_IN_APPS_KEY = 'sfdt.signInApps';
const TOKEN_KEY_PREFIX = 'sfdtSignIn_';
const REFUSED_KEY_PREFIX = 'sfdtRefusedSession_';
const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const REVOKE_OF_AN_ENDED_TOKEN = 'unsupported_token_type';
const CLIENT_ID_PATTERN = /^[\x21-\x7e]{8,512}$/;
const IDENTITY_PATTERN =
  /^https:\/\/[^/]+\/id\/(00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)\/(005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)$/;

export interface OauthApp {
  host: string;
  clientId: string;
}

export interface OauthToken {
  host: string;
  accessToken: string;
  orgId: string;
  userId: string;
  username: string;
}

export interface OauthStatusEntry {
  host: string;
  clientId: string;
  signedIn: { username: string; userId: string } | null;
}

export interface OauthFailure {
  ok: false;
  error: string;
}

export type SaveAppResult = { ok: true; host: string } | OauthFailure;
export type SignInResult = { ok: true; host: string; username: string; userId: string } | OauthFailure;
export type SignOutResult = { ok: true; host: string; wasSignedIn: boolean; revoked: boolean } | OauthFailure;

export interface OauthDeps {
  local: StorageAreaLike;
  session: StorageAreaLike;
  fetchImpl: typeof fetch;
  launchWebAuthFlow: (details: { url: string; interactive: boolean }) => Promise<string | undefined>;
  redirectUrl: () => string;
  randomBytes: (length: number) => Uint8Array;
  sha256: (text: string) => Promise<ArrayBuffer>;
}

export interface Oauth {
  redirectUrl(): string;
  status(): Promise<OauthStatusEntry[]>;
  hasApp(host: string): Promise<boolean>;
  saveApp(host: unknown, clientId: unknown): Promise<SaveAppResult>;
  removeApp(host: unknown): Promise<SignOutResult>;
  signIn(host: unknown): Promise<SignInResult>;
  signOut(host: unknown): Promise<SignOutResult>;
  tokenFor(host: string): Promise<OauthToken | null>;
  renew(expired: OauthToken): Promise<OauthToken | null>;
  isSessionRefused(host: string, sessionIds: string[]): Promise<boolean>;
  rememberRefusedSession(host: string, sessionIds: string[]): Promise<void>;
}

export function normalizeMyDomainHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:[/]{2}/i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const hostname = url.hostname.toLowerCase();
  if (!HOST_PATTERN.test(hostname)) return null;
  const host = mySalesforceHostname(hostname);
  return host && host.split('.')[0] ? host : null;
}

function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function shortId(id: string): string {
  return id.slice(0, 15);
}

function orgOfToken(accessToken: string): string | null {
  const bang = accessToken.indexOf('!');
  return bang > 0 ? accessToken.slice(0, bang) : null;
}

function isToken(value: unknown, host: string): value is OauthToken {
  const token = value as Partial<OauthToken> | null;
  return (
    !!token &&
    typeof token === 'object' &&
    token.host === host &&
    typeof token.accessToken === 'string' &&
    token.accessToken !== '' &&
    typeof token.orgId === 'string' &&
    typeof token.userId === 'string' &&
    typeof token.username === 'string'
  );
}

function sameUser(a: OauthToken, b: { orgId: string; userId: string }): boolean {
  return shortId(a.orgId) === shortId(b.orgId) && shortId(a.userId) === shortId(b.userId);
}

class FlowError extends Error {}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface Flow {
  interactive: boolean;
  done: Promise<OauthToken>;
}

interface Ending {
  times: number;
  what: string;
}

type EndedCheck = () => FlowError | null;

interface Ended {
  token: OauthToken | null;
  dropped: boolean;
}

export function createOauth(deps: OauthDeps): Oauth {
  const flows = new Map<string, Flow>();
  const endings = new Map<string, Ending>();

  function watchForEnd(host: string): EndedCheck {
    const seen = endings.get(host)?.times ?? 0;
    return () => {
      const ending = endings.get(host);
      if (!ending || ending.times === seen) return null;
      return new FlowError(
        `The sign-in to ${host} was cancelled: ${ending.what} while it was running. Nothing was signed in.`,
      );
    };
  }

  function countEnding(host: string, what: string): void {
    endings.set(host, { times: (endings.get(host)?.times ?? 0) + 1, what });
    flows.delete(host);
  }

  async function readApps(): Promise<Record<string, { clientId: string }>> {
    try {
      return await storedApps();
    } catch {
      return {};
    }
  }

  async function storedApps(): Promise<Record<string, { clientId: string }>> {
    const stored: unknown = (await deps.local.get(SIGN_IN_APPS_KEY))?.[SIGN_IN_APPS_KEY];
    const apps: Record<string, { clientId: string }> = {};
    if (!stored || typeof stored !== 'object') return apps;
    for (const [host, value] of Object.entries(stored as Record<string, unknown>)) {
      const clientId = (value as { clientId?: unknown } | null)?.clientId;
      if (normalizeMyDomainHost(host) !== host) continue;
      if (typeof clientId !== 'string' || !CLIENT_ID_PATTERN.test(clientId)) continue;
      apps[host] = { clientId };
    }
    return apps;
  }

  async function readToken(host: string): Promise<OauthToken | null> {
    const key = `${TOKEN_KEY_PREFIX}${host}`;
    try {
      const value = (await deps.session.get(key))?.[key];
      return isToken(value, host) ? value : null;
    } catch {
      return null;
    }
  }

  async function tokenFor(host: string): Promise<OauthToken | null> {
    const ended = watchForEnd(host);
    const token = await readToken(host);
    return ended() ? null : token;
  }

  async function drop(host: string): Promise<boolean> {
    try {
      await deps.session.remove(`${TOKEN_KEY_PREFIX}${host}`);
      return true;
    } catch {
      return false;
    }
  }

  async function revoke(host: string, accessToken: string): Promise<boolean> {
    try {
      const res = await deps.fetchImpl(`https://${host}/services/oauth2/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: accessToken }).toString(),
        redirect: 'error',
      });
      if (res.ok) return true;
      return res.status === 400 && new URLSearchParams(await res.text()).get('error') === REVOKE_OF_AN_ENDED_TOKEN;
    } catch {
      return false;
    }
  }

  async function readUsername(host: string, accessToken: string, userId: string): Promise<string> {
    try {
      const query = new URLSearchParams({ q: `SELECT Username FROM User WHERE Id = '${userId}'` });
      const res = await deps.fetchImpl(`https://${host}/services/data/${SF_API_VERSION}/query?${query.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
      });
      if (!res.ok) return '';
      const body = (await res.json()) as { records?: Array<{ Username?: unknown }> };
      const username = body.records?.[0]?.Username;
      return typeof username === 'string' ? username : '';
    } catch {
      return '';
    }
  }

  async function askForCode(app: OauthApp, interactive: boolean): Promise<{ code: string; verifier: string }> {
    const redirectUrl = deps.redirectUrl();
    const verifier = base64Url(deps.randomBytes(32));
    const state = base64Url(deps.randomBytes(24));
    const challenge = base64Url(await deps.sha256(verifier));
    const authorize = new URL(`https://${app.host}/services/oauth2/authorize`);
    authorize.search = new URLSearchParams({
      response_type: 'code',
      client_id: app.clientId,
      redirect_uri: redirectUrl,
      scope: 'api',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();

    let answer: string | undefined;
    try {
      answer = await deps.launchWebAuthFlow({ url: authorize.toString(), interactive });
    } catch (err) {
      throw new FlowError(`The sign-in was not completed: ${messageOf(err)}`);
    }
    let returned: URL;
    let expected: URL;
    try {
      returned = new URL(answer ?? '');
      expected = new URL(redirectUrl);
    } catch {
      throw new FlowError('The sign-in was not completed: Salesforce gave no answer.');
    }
    if (returned.origin !== expected.origin || returned.pathname !== expected.pathname) {
      throw new FlowError('The sign-in answer did not come back on the callback URL of this extension.');
    }
    if (returned.searchParams.get('state') !== state) {
      throw new FlowError('The sign-in answer carries another state than the one that was sent. Nothing was signed in.');
    }
    const refused = returned.searchParams.get('error');
    if (refused) {
      const why = returned.searchParams.get('error_description') ?? refused;
      throw new FlowError(`Salesforce refused the sign-in: ${why}`);
    }
    const code = returned.searchParams.get('code');
    if (!code) throw new FlowError('The sign-in answer carries no authorization code.');
    return { code, verifier };
  }

  async function exchange(app: OauthApp, code: string, verifier: string): Promise<OauthToken> {
    let res: Response;
    try {
      res = await deps.fetchImpl(`https://${app.host}/services/oauth2/token`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: app.clientId,
          redirect_uri: deps.redirectUrl(),
          code_verifier: verifier,
        }).toString(),
        redirect: 'error',
      });
    } catch (err) {
      throw new FlowError(`The token request to ${app.host} failed: ${messageOf(err)}`);
    }
    let body: Record<string, unknown>;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new FlowError(`The token endpoint of ${app.host} gave no JSON (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      const why = typeof body?.error_description === 'string' ? body.error_description : body?.error;
      throw new FlowError(`Salesforce refused the token request: ${typeof why === 'string' ? why : `HTTP ${res.status}`}`);
    }
    const accessToken = body?.access_token;
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new FlowError('The token endpoint returned no access token.');
    }
    let instanceHost = '';
    try {
      const instance = new URL(String(body.instance_url ?? ''));
      if (instance.protocol === 'https:') instanceHost = instance.hostname.toLowerCase();
    } catch {
      instanceHost = '';
    }
    if (instanceHost !== app.host) {
      throw new FlowError(`Salesforce answered for another host than ${app.host}. Nothing was signed in.`);
    }
    const identity = IDENTITY_PATTERN.exec(typeof body.id === 'string' ? body.id : '');
    if (!identity) throw new FlowError('The token endpoint did not say which user signed in.');
    const [, orgId, userId] = identity as unknown as [string, string, string];
    const tokenOrg = orgOfToken(accessToken);
    if (tokenOrg && shortId(tokenOrg) !== shortId(orgId)) {
      throw new FlowError('The token and the user that Salesforce returned belong to different orgs.');
    }
    return { host: app.host, accessToken, orgId, userId, username: '' };
  }

  async function runFlow(
    app: OauthApp,
    interactive: boolean,
    expected: OauthToken | null,
    ended: EndedCheck,
  ): Promise<OauthToken> {
    const { code, verifier } = await askForCode(app, interactive);
    const endedBeforeToken = ended();
    if (endedBeforeToken) throw endedBeforeToken;
    const token = await exchange(app, code, verifier);
    if (expected && !sameUser(expected, token)) {
      await revoke(app.host, token.accessToken);
      throw new FlowError('The renewal came back for another user or org.');
    }
    token.username = await readUsername(app.host, token.accessToken, token.userId);
    const replaced = await readToken(app.host);
    // GUARD(test: extension/test/sf-oauth.test.ts::U136: a token that came back before the sign-out is revoked and not stored): an await between this check and the store lets a sign-out slip in, and its token stays
    let cancelled = ended();
    if (!cancelled) {
      try {
        await deps.session.set({ [`${TOKEN_KEY_PREFIX}${app.host}`]: token });
      } catch (err) {
        await revoke(app.host, token.accessToken);
        throw err;
      }
      if (replaced && replaced.accessToken !== token.accessToken) void revoke(app.host, replaced.accessToken);
      cancelled = ended();
    }
    if (cancelled) {
      await revoke(app.host, token.accessToken);
      throw cancelled;
    }
    return token;
  }

  function startFlow(app: OauthApp, interactive: boolean, expected: OauthToken | null, ended: EndedCheck): Flow {
    const flow: Flow = {
      interactive,
      done: runFlow(app, interactive, expected, ended).finally(() => {
        if (flows.get(app.host) === flow) flows.delete(app.host);
      }),
    };
    flows.set(app.host, flow);
    return flow;
  }

  async function settled(flow: Flow): Promise<void> {
    try {
      await flow.done;
    } catch {
      return;
    }
  }

  // GUARD(test: extension/test/sf-sign-in-fallback.test.ts::the token is not sent after the step that ends the sign-in): an await between the count and the removal lets a request read the token after the ending and send it
  // GUARD(test: extension/test/sf-oauth.test.ts::U147: a request that comes while Sign out waits for Salesforce finds no sign-in to renew): an await before the removal is sent lets a renewal read the token and start a flow that no sign-out cancels
  async function endSignIn(host: string, what: string): Promise<Ended> {
    countEnding(host, what);
    const reading = readToken(host);
    const dropping = drop(host);
    return { token: await reading, dropped: await dropping };
  }

  async function revokeEnded(host: string, ended: Ended): Promise<SignOutResult> {
    const revoked = ended.token ? await revoke(host, ended.token.accessToken) : false;
    if (!ended.dropped) {
      return {
        ok: false,
        error: `The sign-in for ${host} could not be removed from the store of the extension, so a token that is stored there stays. Try again, or close the browser: the store is emptied then.`,
      };
    }
    return { ok: true, host, wasSignedIn: !!ended.token, revoked };
  }

  async function forgetApp(host: string): Promise<boolean> {
    try {
      const apps = await storedApps();
      delete apps[host];
      await deps.local.set({ [SIGN_IN_APPS_KEY]: apps });
      return true;
    } catch {
      return false;
    }
  }

  async function fingerprint(sessionIds: string[]): Promise<string> {
    const digest = new Uint8Array(await deps.sha256([...sessionIds].sort().join('\n')));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  const appsNotRead: OauthFailure = {
    ok: false,
    error: 'The list of apps could not be read from the store of the extension, so nothing was changed. Try again.',
  };

  const noSuchHost: OauthFailure = {
    ok: false,
    error: 'Enter the My Domain host of the org, for example mycompany.my.salesforce.com.',
  };

  return {
    redirectUrl: () => deps.redirectUrl(),
    tokenFor,

    async isSessionRefused(host, sessionIds) {
      if (sessionIds.length === 0) return false;
      const key = `${REFUSED_KEY_PREFIX}${host}`;
      try {
        return (await deps.session.get(key))?.[key] === (await fingerprint(sessionIds));
      } catch {
        return false;
      }
    },

    async rememberRefusedSession(host, sessionIds) {
      if (sessionIds.length === 0) return;
      try {
        await deps.session.set({ [`${REFUSED_KEY_PREFIX}${host}`]: await fingerprint(sessionIds) });
      } catch {
        return;
      }
    },

    async status() {
      const apps = await readApps();
      const entries: OauthStatusEntry[] = [];
      for (const host of Object.keys(apps).sort()) {
        const token = await tokenFor(host);
        entries.push({
          host,
          clientId: apps[host]!.clientId,
          signedIn: token ? { username: token.username, userId: token.userId } : null,
        });
      }
      return entries;
    },

    async hasApp(host) {
      return host in (await readApps());
    },

    async saveApp(hostInput, clientIdInput) {
      const host = normalizeMyDomainHost(hostInput);
      if (!host) return noSuchHost;
      const clientId = typeof clientIdInput === 'string' ? clientIdInput.trim() : '';
      if (!CLIENT_ID_PATTERN.test(clientId)) {
        return { ok: false, error: 'Enter the consumer key of the External Client App, without spaces.' };
      }
      // GUARD(test: extension/test/sf-oauth.test.ts::U147: Save of another consumer key gives the waiting request nothing and leaves no token): the stored key is not known before the read, and a renewal that finishes during it would hand out a token of the old app
      countEnding(host, 'its app was saved');
      let apps: Record<string, { clientId: string }>;
      try {
        apps = await storedApps();
      } catch {
        return appsNotRead;
      }
      const replaced = !!apps[host] && apps[host]!.clientId !== clientId;
      apps[host] = { clientId };
      // GUARD(test: extension/test/sf-oauth.test.ts::U136: a sign-in that comes while another consumer key is saved uses the new key): an await between the end of the old sign-in and the save lets a sign-in start with the old key
      const ending = replaced ? endSignIn(host, 'another consumer key was saved') : null;
      await deps.local.set({ [SIGN_IN_APPS_KEY]: apps });
      const ended = ending ? await revokeEnded(host, await ending) : null;
      return ended && !ended.ok ? ended : { ok: true, host };
    },

    async removeApp(hostInput) {
      const host = normalizeMyDomainHost(hostInput);
      if (!host) return noSuchHost;
      const ended = await endSignIn(host, 'its app was removed');
      const forgotten = ended.dropped && (await forgetApp(host));
      // GUARD(test: extension/test/sf-oauth.test.ts::U136: a sign-in that comes while Remove waits for Salesforce finds no app): a revoke before the list is written lets a sign-in start for an app that is going away
      const result = await revokeEnded(host, ended);
      if (forgotten || !result.ok) return result;
      const unrevoked =
        result.wasSignedIn && !result.revoked
          ? ' The revoke call to Salesforce failed too, so Salesforce may accept the token until its session ends.'
          : '';
      return {
        ok: false,
        error: `The sign-in for ${host} is ended, but its app is still in the list: the list of apps could not be changed in the store of the extension. Click Remove again.${unrevoked}`,
      };
    },

    async signIn(hostInput) {
      const host = normalizeMyDomainHost(hostInput);
      if (!host) return noSuchHost;
      const ended = watchForEnd(host);
      const clientId = (await readApps())[host]?.clientId;
      if (!clientId) return { ok: false, error: `There is no app for ${host}. Add one first.` };
      let flow = flows.get(host);
      while (flow && !flow.interactive) {
        await settled(flow);
        flow = flows.get(host);
      }
      const overtaken = ended();
      if (overtaken) return { ok: false, error: overtaken.message };
      flow ??= startFlow({ host, clientId }, true, null, ended);
      try {
        const token = await flow.done;
        return { ok: true, host, username: token.username, userId: token.userId };
      } catch (err) {
        return { ok: false, error: err instanceof FlowError ? err.message : `The sign-in failed: ${messageOf(err)}` };
      }
    },

    async signOut(hostInput) {
      const host = normalizeMyDomainHost(hostInput);
      if (!host) return noSuchHost;
      return revokeEnded(host, await endSignIn(host, 'the org was signed out'));
    },

    async renew(expired) {
      const host = expired.host;
      const ended = watchForEnd(host);
      const stored = await readToken(host);
      if (ended()) return null;
      if (!stored || stored.accessToken !== expired.accessToken) return stored;
      const clientId = (await readApps())[host]?.clientId;
      if (ended()) return null;
      const running = flows.get(host);
      if (running) {
        await settled(running);
        if (ended()) return null;
        const now = await readToken(host);
        if (ended()) return null;
        return now && now.accessToken !== expired.accessToken ? now : null;
      }
      if (!clientId) {
        await drop(host);
        return null;
      }
      try {
        return await startFlow({ host, clientId }, false, stored, ended).done;
      } catch {
        // GUARD(test: extension/test/sf-oauth.test.ts::U147: a renewal that a sign-out cancelled does not end the sign-in that came after it): dropping here after a sign-out removes the token of a sign-in that came later
        if (!ended()) await drop(host);
        return null;
      }
    },
  };
}
