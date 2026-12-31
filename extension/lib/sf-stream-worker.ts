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

export async function resolveStreamSession(
  originStr: string,
  deps: StreamProxyDeps,
): Promise<{ baseUrl: string; sid: string } | null> {
  let baseUrls: string[];
  try {
    baseUrls = deriveBaseUrls(originStr);
  } catch {
    return null;
  }
  const host = mySalesforceHostname(new URL(originStr).hostname);
  if (deps.signIn && host && (await deps.signIn.tokenFor(host))) {
    const { response, token } = await sfApiFetchTraced(
      { kind: 'json', method: 'GET', endpoint: `/services/data/${SF_API_VERSION}/`, targetOrigin: originStr },
      { fetchImpl: deps.fetchImpl, cookieGet: deps.cookieGet, cache: deps.cache, signIn: deps.signIn },
    );
    if (!response.ok) return null;
    if (token) {
      const current = await tokenInPlaceOf(token, deps.signIn);
      return current ? { baseUrl: response.baseUrl, sid: current.accessToken } : null;
    }
    const raw = await deps.cookieGet(response.baseUrl);
    return raw ? { baseUrl: response.baseUrl, sid: maybeDecodeSid(raw) } : null;
  }
  for (const baseUrl of baseUrls) {
    const raw = await deps.cookieGet(baseUrl);
    if (raw) return { baseUrl, sid: maybeDecodeSid(raw) };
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

      const session = await resolveStreamSession(originStr, deps);
      if (aborted) return;
      if (!session) {
        sendStatus('No active Salesforce session found.', true);
        return;
      }

      client = new SalesforceBayeuxClient(
        session.baseUrl,
        session.sid,
        isApiVersion(cmd.apiVersion) ? cmd.apiVersion : SF_API_VERSION,
        deps.fetchImpl,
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
