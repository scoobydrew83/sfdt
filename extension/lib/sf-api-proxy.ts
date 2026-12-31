import { mySalesforceHostname } from './hostname.js';
import { isSalesforceErrorBody, looksLikeSoapFault, parseRestErrorDetails } from './sf-error-body.js';
import type { Oauth, OauthToken } from './sf-oauth.js';

// GUARD(test: extension/test/api-guards.test.ts::puts the session into a header with the prefix of the Metadata API): the session id could be put into the body of the call
export const SOAP_SID_SENTINEL = '__SFDT_SID_SENTINEL__';

// GUARD(test: extension/test/sf-api-proxy.test.ts::injects the Authorization header itself and strips any client-supplied one): the page could send its own session id
const ALLOWED_HEADERS = new Set(['accept', 'content-type', 'soapaction', 'calloptions']);

export interface SfApiFetchRequest {
  kind?: 'json' | 'text' | 'soap';
  method: string;
  endpoint: string;
  query?: Record<string, string>;
  body?: string | null;
  headers?: Record<string, string>;
  soap?: { sentinel: string };
  targetOrigin?: string;
}

export interface SfApiFetchSuccess {
  ok: true;
  status: number;
  bodyText: string;
  contentType: string;
  baseUrl: string;
}

export type SignInHint = 'not-set-up' | 'signed-out' | 'ended';

export interface SfApiFetchFailure {
  ok: false;
  errors: { baseUrl: string; status: number; errorText: string }[];
  signIn?: SignInHint;
}

export type SfApiFetchResponse = SfApiFetchSuccess | SfApiFetchFailure;

export interface SessionCacheEntry {
  baseUrl: string;
  orgId: string;
}

export interface SessionCache {
  get(host: string): Promise<SessionCacheEntry | null>;
  set(host: string, entry: SessionCacheEntry): Promise<void>;
  delete(host: string): Promise<void>;
}

export interface SfApiProxyDeps {
  fetchImpl: typeof fetch;
  cookieGet: (url: string) => Promise<string | null>;
  senderOrigin?: string | null;
  cache?: SessionCache;
  signIn?: SignInAccess;
}

export type SignInAccess = Pick<
  Oauth,
  'tokenFor' | 'renew' | 'hasApp' | 'isSessionRefused' | 'rememberRefusedSession'
>;

export interface SfApiFetchTrace {
  response: SfApiFetchResponse;
  token: OauthToken | null;
}

// GUARD(test: extension/test/sf-session-resolution.test.ts::drops a candidate whose sid is for a DIFFERENT org): the session of another org would be used
export function orgIdFromSid(sid: string): string | null {
  const bang = sid.indexOf('!');
  return bang > 0 ? sid.slice(0, bang) : null;
}

// GUARD(test: extension/test/api-guards.test.ts::keeps a host whose session names no org): an opaque session would exclude a working host
export function crossMatchByOrgId(
  baseUrls: string[],
  sids: Map<string, string>,
  referenceBaseUrl: string,
): string[] {
  const withSid = baseUrls.filter((u) => sids.has(u));
  const refSid = sids.get(referenceBaseUrl);
  const refOrg = refSid ? orgIdFromSid(refSid) : null;
  if (!refOrg) return withSid;
  return withSid.filter((u) => {
    const org = orgIdFromSid(sids.get(u)!);
    return org === null || org === refOrg;
  });
}

function maybeDecodeSid(sid: string): string {
  try {
    return sid.includes('%') ? decodeURIComponent(sid) : sid;
  } catch {
    return sid;
  }
}

function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [key, value] of Object.entries(headers)) {
    if (ALLOWED_HEADERS.has(key.toLowerCase())) out[key] = value;
  }
  return out;
}

function escapeForRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function injectSoapSid(body: string, sentinel: string, sid: string): string {
  const esc = escapeForRegex(sentinel);
  const pattern = new RegExp(`(<(?:\\w+:)?sessionId>)${esc}(</(?:\\w+:)?sessionId>)`, 'g');
  return body.replace(pattern, `$1${sid}$2`);
}

export function deriveBaseUrls(originStr: string): string[] {
  const url = new URL(originStr);
  const mySf = mySalesforceHostname(url.hostname);
  const mySfOrigin = mySf ? `https://${mySf}` : null;
  // GUARD(test: extension/test/sf-api-proxy.test.ts::prefers my.salesforce.com over): lightning.force.com often answers 401
  return Array.from(new Set([mySfOrigin, url.origin].filter((v): v is string => !!v)));
}

async function fetchSids(
  baseUrls: string[],
  cookieGet: SfApiProxyDeps['cookieGet'],
): Promise<Map<string, string>> {
  const sids = new Map<string, string>();
  for (const baseUrl of baseUrls) {
    const raw = await cookieGet(baseUrl);
    if (raw) sids.set(baseUrl, maybeDecodeSid(raw));
  }
  return sids;
}

async function runOnce(
  baseUrls: string[],
  sids: Map<string, string>,
  req: SfApiFetchRequest,
  fetchImpl: typeof fetch,
): Promise<SfApiFetchResponse> {
  const errors: SfApiFetchFailure['errors'] = [];
  const query =
    req.query && Object.keys(req.query).length > 0
      ? `?${new URLSearchParams(req.query).toString()}`
      : '';

  for (const baseUrl of baseUrls) {
    const sid = sids.get(baseUrl);
    if (!sid) continue;
    const headers = sanitizeHeaders(req.headers);
    headers.Authorization = `Bearer ${sid}`;
    let body = req.body ?? undefined;
    if (req.soap && typeof body === 'string') {
      body = injectSoapSid(body, req.soap.sentinel, sid);
    }
    try {
      const res = await fetchImpl(`${baseUrl}${req.endpoint}${query}`, {
        method: req.method,
        headers,
        body: body ?? undefined,
      });
      if (res.ok) {
        return {
          ok: true,
          status: res.status,
          bodyText: await res.text(),
          contentType: res.headers?.get?.('content-type') ?? '',
          baseUrl,
        };
      }
      errors.push({ baseUrl, status: res.status, errorText: await res.text().catch(() => '') });
    } catch (err) {
      errors.push({
        baseUrl,
        status: 0,
        errorText: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { ok: false, errors };
}

function isPure401(errors: SfApiFetchFailure['errors']): boolean {
  return errors.length > 0 && errors.every((e) => e.status === 401);
}

// GUARD(test: extension/test/sf-session-resolution.test.ts::falls through on an opaque WAF 403): a block page of a proxy would end the request
function isDefinitiveOrgFailure(errors: SfApiFetchFailure['errors']): boolean {
  return (
    errors.length > 0 &&
    errors.every(
      (e) =>
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 401 &&
        isSalesforceErrorBody(e.errorText),
    )
  );
}

// GUARD(test: extension/test/sf-session-resolution.test.ts::keeps the fast-path failure alongside the fallback failure when it does fall): the first failure would be lost
function mergeFailures(
  result: SfApiFetchResponse,
  fastPathFailure: SfApiFetchFailure | null,
): SfApiFetchResponse {
  if (result.ok || !fastPathFailure) return result;
  return { ok: false, errors: [...fastPathFailure.errors, ...result.errors] };
}

const REFUSED_SESSION_CODE = 'INVALID_SESSION_ID';
const SOAP_FAULT_CODE_PATTERN = /<(?:\w+:)?faultcode\b[^>]*>\s*(?:\w+:)?([A-Z_]+)\s*</i;

function namesRefusedSession(error: SfApiFetchFailure['errors'][number]): boolean {
  if (error.status === 401) {
    return parseRestErrorDetails(error.errorText).some((d) => d.errorCode === REFUSED_SESSION_CODE);
  }
  if (!looksLikeSoapFault(error.errorText)) return false;
  return SOAP_FAULT_CODE_PATTERN.exec(error.errorText)?.[1]?.toUpperCase() === REFUSED_SESSION_CODE;
}

function isRefusedSession(errors: SfApiFetchFailure['errors']): boolean {
  return (
    errors.some(namesRefusedSession) && errors.every((e) => e.status === 401 || namesRefusedSession(e))
  );
}

function isRefusedToken(errors: SfApiFetchFailure['errors']): boolean {
  return errors.length > 0 && errors.every((e) => e.status === 401 || namesRefusedSession(e));
}

function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

export async function tokenInPlaceOf(token: OauthToken, signIn: SignInAccess): Promise<OauthToken | null> {
  const current = await signIn.tokenFor(token.host);
  return current && sameOrg(current.orgId, token.orgId) ? current : null;
}

async function tokenFetch(
  req: SfApiFetchRequest,
  token: OauthToken,
  deps: SfApiProxyDeps,
  signIn: SignInAccess,
): Promise<SfApiFetchTrace> {
  const send = (current: OauthToken): Promise<SfApiFetchResponse> => {
    const baseUrl = `https://${current.host}`;
    return runOnce([baseUrl], new Map([[baseUrl, current.accessToken]]), req, deps.fetchImpl);
  };
  const first = await send(token);
  if (first.ok || !isRefusedToken(first.errors)) return { response: first, token };
  const renewed = await signIn.renew(token);
  if (!renewed) return { response: { ...first, signIn: 'ended' }, token: null };
  const second = await send(renewed);
  if (second.ok || !isRefusedToken(second.errors)) return { response: second, token: renewed };
  return { response: { ...second, signIn: 'ended' }, token: null };
}

export async function sfApiFetchTraced(
  req: SfApiFetchRequest,
  deps: SfApiProxyDeps,
): Promise<SfApiFetchTrace> {
  const signIn = deps.signIn;
  let host: string | null = null;
  let baseUrls: string[] = [];
  try {
    const originStr = req.targetOrigin ?? deps.senderOrigin ?? '';
    host = mySalesforceHostname(new URL(originStr).hostname);
    baseUrls = deriveBaseUrls(originStr);
  } catch {
    host = null;
  }
  const usable = typeof req.endpoint === 'string' && req.endpoint.startsWith('/');
  if (!signIn || !host || !usable) return { response: await sessionFetch(req, deps), token: null };

  const token = await signIn.tokenFor(host);
  if (!token) {
    const response = await sessionFetch(req, deps);
    if (response.ok) return { response, token: null };
    const refused = isRefusedSession(response.errors);
    if (!refused && response.errors.length > 0) return { response, token: null };
    const hasApp = await signIn.hasApp(host);
    if (hasApp) return { response: { ...response, signIn: 'signed-out' }, token: null };
    return { response: refused ? { ...response, signIn: 'not-set-up' } : response, token: null };
  }

  const sessionIds = [...(await fetchSids(baseUrls, deps.cookieGet)).values()];
  const otherOrg = sessionIds.some((sid) => {
    const org = orgIdFromSid(sid);
    return org !== null && !sameOrg(org, token.orgId);
  });
  if (otherOrg) return { response: await sessionFetch(req, deps), token: null };

  let refused: SfApiFetchFailure = { ok: false, errors: [] };
  if (sessionIds.length > 0 && !(await signIn.isSessionRefused(host, sessionIds))) {
    const response = await sessionFetch(req, deps);
    if (response.ok || !isRefusedSession(response.errors)) return { response, token: null };
    await signIn.rememberRefusedSession(host, sessionIds);
    refused = response;
  }
  // GUARD(test: extension/test/sf-sign-in-fallback.test.ts::U147: Sign out while the session is tried: the token that was read before it is not sent): an await between this read and the request lets a sign-out end the token that is then sent
  const current = await tokenInPlaceOf(token, signIn);
  if (!current) return { response: { ...refused, signIn: 'signed-out' }, token: null };
  return tokenFetch(req, current, deps, signIn);
}

export async function sfApiFetch(
  req: SfApiFetchRequest,
  deps: SfApiProxyDeps,
): Promise<SfApiFetchResponse> {
  return (await sfApiFetchTraced(req, deps)).response;
}

async function sessionFetch(
  req: SfApiFetchRequest,
  deps: SfApiProxyDeps,
): Promise<SfApiFetchResponse> {
  if (typeof req.endpoint !== 'string' || !req.endpoint.startsWith('/')) {
    return { ok: false, errors: [] };
  }

  const originStr = req.targetOrigin ?? deps.senderOrigin ?? '';
  let pageOrigin: string;
  let pageHost: string;
  try {
    const url = new URL(originStr);
    pageOrigin = url.origin;
    pageHost = url.hostname;
  } catch {
    return { ok: false, errors: [] };
  }

  // GUARD(test: extension/test/api-guards.test.ts::forgets the cached host when every host answers 401): a stale host would be used again
  let excludeBaseUrl: string | null = null;
  let fastPathFailure: SfApiFetchFailure | null = null;
  if (deps.cache) {
    const cached = await deps.cache.get(pageHost);
    if (cached) {
      const sids = await fetchSids([cached.baseUrl], deps.cookieGet);
      const sid = sids.get(cached.baseUrl);
      if (sid && orgIdFromSid(sid) === cached.orgId) {
        const result = await runOnce([cached.baseUrl], sids, req, deps.fetchImpl);
        if (result.ok) return result;
        // GUARD(test: extension/test/sf-session-resolution.test.ts::surfaces the org MALFORMED_QUERY): a session error would replace the answer of the org
        if (isDefinitiveOrgFailure(result.errors)) return result;
        excludeBaseUrl = cached.baseUrl;
        fastPathFailure = result;
        if (isPure401(result.errors)) await deps.cache.delete(pageHost);
      } else {
        // GUARD(test: extension/test/sf-session-resolution.test.ts::org switch on the host invalidates the fast path and re-resolves): the user may have switched the org on this host
        await deps.cache.delete(pageHost);
      }
    }
  }

  // GUARD(test: extension/test/sf-session-resolution.test.ts::re-resolves WITHOUT re-fetching): the failing host would be called twice
  let baseUrls: string[];
  try {
    baseUrls = deriveBaseUrls(originStr);
  } catch {
    return fastPathFailure ?? { ok: false, errors: [] };
  }
  if (excludeBaseUrl) baseUrls = baseUrls.filter((u) => u !== excludeBaseUrl);
  // GUARD(test: extension/test/sf-session-resolution.test.ts::single-candidate .mcas.ms family: cached host 401 → one fetch, returns the): a family with one host would lose its error
  if (baseUrls.length === 0) return fastPathFailure ?? { ok: false, errors: [] };

  let sids = await fetchSids(baseUrls, deps.cookieGet);
  if (sids.size === 0) return fastPathFailure ?? { ok: false, errors: [] };

  const candidates = crossMatchByOrgId(baseUrls, sids, pageOrigin);
  if (candidates.length === 0) return fastPathFailure ?? { ok: false, errors: [] };

  let result = await runOnce(candidates, sids, req, deps.fetchImpl);
  if (!result.ok) {
    const has401 = result.errors.some((e) => e.status === 401);
    const hasNon401 = result.errors.some((e) => e.status >= 400 && e.status !== 401);
    if (has401 && !hasNon401) {
      sids = await fetchSids(candidates, deps.cookieGet);
      if (sids.size === 0) {
        if (deps.cache) await deps.cache.delete(pageHost);
        return mergeFailures(result, fastPathFailure);
      }
      result = await runOnce(candidates, sids, req, deps.fetchImpl);
    }
  }

  if (deps.cache && result.ok) {
    const sid = sids.get(result.baseUrl);
    const orgId = sid ? orgIdFromSid(sid) : null;
    if (orgId) await deps.cache.set(pageHost, { baseUrl: result.baseUrl, orgId });
  }
  return mergeFailures(result, fastPathFailure);
}
