import { SalesforceBayeuxClient } from '@sfdt/flow-core';
import type { BayeuxMessage } from '@sfdt/flow-core';
import { mySalesforceHostname } from './hostname.js';
import { SF_API_VERSION, isApiVersion } from './api-version.js';
import { sfApiFetchTraced, tokenInPlaceOf, type SessionCache, type SignInAccess } from './sf-api-proxy.js';

export { SalesforceBayeuxClient };
export type { BayeuxMessage };

export interface StreamProxyDeps {
  fetchImpl: typeof fetch;
  cookieGet: (url: string) => Promise<string | null>;
  senderOrigin?: string | null;
  isAllowedOrigin: (url: string) => boolean;
  cache?: SessionCache;
  signIn?: SignInAccess;
}

export interface StreamPort {
  postMessage(message: unknown): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

function maybeDecodeSid(sid: string): string {
  try {
    return sid.includes('%') ? decodeURIComponent(sid) : sid;
  } catch {
    return sid;
  }
}

// GUARD(test: extension/test/api-guards.test.ts::uses my.salesforce.com when both hosts have a session): lightning.force.com often answers 401
function deriveBaseUrls(originStr: string): string[] {
  const url = new URL(originStr);
  const mySf = mySalesforceHostname(url.hostname);
  const mySfOrigin = mySf ? `https://${mySf}` : null;
  return Array.from(new Set([mySfOrigin, url.origin].filter((v): v is string => !!v)));
}

const STREAM_SIGN_IN_ENDED =
  'The sign-in that this stream was opened with has ended or was renewed. Subscribe again.';

interface StreamSession {
  baseUrl: string;
  sid: string;
  fetchImpl: typeof fetch;
}

// GUARD(test: extension/test/sf-sign-in-fallback.test.ts::U147: a stream that was opened with the token sends nothing more after Sign out): a stream keeps the token it was opened with and would send it after the sign-in ended
function fetchWhileSignedIn(host: string, sid: string, signIn: SignInAccess, fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((await signIn.tokenFor(host))?.accessToken !== sid) throw new Error(STREAM_SIGN_IN_ENDED);
    return fetchImpl(input, init);
  }) as typeof fetch;
}

export async function resolveStreamSession(
  originStr: string,
  deps: StreamProxyDeps,
): Promise<{ baseUrl: string; sid: string } | null> {
  const session = await openStreamSession(originStr, deps);
  return session && { baseUrl: session.baseUrl, sid: session.sid };
}

async function openStreamSession(originStr: string, deps: StreamProxyDeps): Promise<StreamSession | null> {
  const { fetchImpl, signIn } = deps;
  let baseUrls: string[];
  try {
    baseUrls = deriveBaseUrls(originStr);
  } catch {
    return null;
  }
  const host = mySalesforceHostname(new URL(originStr).hostname);
  if (signIn && host && (await signIn.tokenFor(host))) {
    const { response, token } = await sfApiFetchTraced(
      { kind: 'json', method: 'GET', endpoint: `/services/data/${SF_API_VERSION}/`, targetOrigin: originStr },
      { fetchImpl, cookieGet: deps.cookieGet, cache: deps.cache, signIn },
    );
    if (!response.ok) return null;
    if (token) {
      const sid = (await tokenInPlaceOf(token, signIn))?.accessToken;
      return sid ? { baseUrl: response.baseUrl, sid, fetchImpl: fetchWhileSignedIn(host, sid, signIn, fetchImpl) } : null;
    }
    const raw = await deps.cookieGet(response.baseUrl);
    return raw ? { baseUrl: response.baseUrl, sid: maybeDecodeSid(raw), fetchImpl } : null;
  }
  for (const baseUrl of baseUrls) {
    const raw = await deps.cookieGet(baseUrl);
    if (raw) return { baseUrl, sid: maybeDecodeSid(raw), fetchImpl };
  }
  return null;
}

interface SubscribeCommand {
  cmd: 'subscribe';
  channelPath: string;
  replayId?: number;
  targetOrigin?: string;
  // GUARD(test: extension/test/api-guards.test.ts::uses the baseline when the page sends a malformed version): the version comes from the page and goes into a URL
  apiVersion?: string;
}

export function handleStreamPort(port: StreamPort, deps: StreamProxyDeps): void {
  let client: SalesforceBayeuxClient | null = null;
  // GUARD(test: extension/test/sf-stream-worker.test.ts::unsubscribe during the session lookup starts NO client): a stream without an owner would run forever
  let aborted = false;

  const sendStatus = (status: string, isError = false): void => {
    try {
      port.postMessage({ type: 'status', status, isError });
    } catch {
      // GUARD(test: extension/test/api-guards.test.ts::opens the stream although the port refuses a status message): the port can be closed at any time
    }
  };

  const stop = (): void => {
    aborted = true;
    if (client) {
      void client.stop();
      client = null;
    }
  };

  port.onMessage.addListener((raw) => {
    void (async () => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as { cmd?: unknown };

      if (msg.cmd === 'unsubscribe') {
        stop();
        return;
      }

      if (msg.cmd !== 'subscribe') return;
      const cmd = raw as SubscribeCommand;
      // GUARD(test: extension/test/api-guards.test.ts::opens one stream for two subscribe commands): a second subscribe would start a second stream
      if (client) return;
      // GUARD(test: extension/test/api-guards.test.ts::can subscribe again after an unsubscribe): the port could not be used again after an unsubscribe
      aborted = false;

      if (typeof cmd.channelPath !== 'string' || !cmd.channelPath) {
        sendStatus('No streaming channel specified.', true);
        return;
      }

      const originStr =
        typeof cmd.targetOrigin === 'string' && deps.isAllowedOrigin(cmd.targetOrigin)
          ? cmd.targetOrigin
          : deps.senderOrigin ?? '';
      if (!originStr) {
        sendStatus('No Salesforce session available.', true);
        return;
      }

      const session = await openStreamSession(originStr, deps);
      if (aborted) return;
      if (!session) {
        sendStatus('No active Salesforce session found.', true);
        return;
      }

      client = new SalesforceBayeuxClient(
        session.baseUrl,
        session.sid,
        isApiVersion(cmd.apiVersion) ? cmd.apiVersion : SF_API_VERSION,
        session.fetchImpl,
      );
      client.onStatus((status, isError) => sendStatus(status, isError));
      client.onMessage((data) => {
        try {
          port.postMessage({ type: 'event', data });
        } catch {
          // GUARD(test: extension/test/api-guards.test.ts::goes on listening when the port refuses an event): one refused event would interrupt the stream
        }
      });

      void client.start(cmd.channelPath, typeof cmd.replayId === 'number' ? cmd.replayId : -1);
    })();
  });

  // GUARD(test: extension/test/sf-stream-worker.test.ts::Port disconnect stops the worker-side client): the stream would run on after the tab closed
  port.onDisconnect.addListener(stop);
}
