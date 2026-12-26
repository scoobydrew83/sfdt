import { expandFeatureAliases } from './feature-aliases.js';
import type {
  SfdtRequest,
  SfdtResponse,
  SfdtErrorResponse,
  PingResponseData,
  ProtocolNegotiation,
} from '@sfdt/flow-core/bridge-contract';
import {
  ORG_CHECK_MIN_PROTOCOL,
  bridgeChecksOrg,
  isOrgBoundKind,
  isValidOrgId,
  negotiateProtocolVersion,
} from '@sfdt/flow-core/bridge-contract';
import type { BridgeFailureCategory } from './telemetry.js';

const DEFAULT_TIMEOUT_MS = 8000;
const DISCOVERY_TIMEOUT_MS = 1000;
const RETRY_DELAY_MS = 300;

/** Per-call timeout for bridge operations that run real sf CLI work. */
export const LONG_RUNNING_TIMEOUT_MS = 60000;

// GUARD(test: extension/test/sfdt-bridge.test.ts::does NOT retry a cost-incurring kind on transport failure): a repeated deploy or AI request runs twice
const IDEMPOTENT_KINDS: ReadonlySet<string> = new Set([
  'ping',
  'version',
  'quality',
  'quality.results',
  'drift',
  'scan',
  'compare',
  'org-health',
  'manifest.discover',
  'manifest.render',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Emitted once per failed logical bridge call (after any retry), never per attempt. */
export interface BridgeFailureEvent {
  kind: string;
  category: BridgeFailureCategory;
}

export interface BridgeOptions {
  token: string;
  /** `native` is deprecated; settings no longer produce it. */
  preferredTransport?: 'auto' | 'localhost' | 'native';
  localhostPort?: number;
  nativeHostName?: string;
  fetchImpl?: typeof fetch;
  connectNativeImpl?: typeof chrome.runtime.connectNative;
  sendMessageImpl?: (message: unknown) => Promise<unknown>;
  timeoutMs?: number;
  /**
   * Fire-and-forget transport-health hook (typically telemetry). Invoked
   * synchronously but never awaited; exceptions are swallowed so it can
   * never alter a bridge call's result. NOT invoked for `telemetry.*`
   * request kinds — telemetry ships through this same bridge, and counting
   * its own failures would feed back on itself.
   */
  onBridgeFailure?: (failure: BridgeFailureEvent) => void;
}

type Transport = 'localhost' | 'native' | 'unknown';

function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `r-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function offlineResponse(requestId: string, message: string): SfdtErrorResponse {
  return { ok: false, requestId, error: message, code: 'BRIDGE_OFFLINE' };
}

interface BridgePingResponse {
  ok: boolean;
  body?: unknown;
  error?: string;
}

async function chromeRuntimeSendMessage<T>(message: unknown): Promise<T | null> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return null;
  return new Promise<T | null>((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response: T) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}

export interface BridgeCallOptions {
  /** Overrides the client-level timeout for this call only. */
  timeoutMs?: number;
}

export interface BridgeClient {
  discover(): Promise<Transport>;

  /** Returns null when no transport answered. */
  getServerInfo(): Promise<{
    serverVersion: string;
    protocolVersion: string | undefined;
    negotiation: ProtocolNegotiation;
    transport: 'localhost' | 'native';
    disabledFeatures: readonly string[];
  } | null>;

  /** Most recent negotiation result, or null if getServerInfo hasn't run. */
  getNegotiation(): ProtocolNegotiation | null;

  /**
   * Returns BRIDGE_OFFLINE with the negotiation message when a prior
   * getServerInfo detected a major protocol mismatch — ping/version are
   * exempt so diagnostics still flow. Idempotent (read-only) kinds are
   * retried once after a short delay on a transport failure; mutating
   * kinds are never retried.
   *
   * A deploy or rollback goes to the localhost bridge only, and only after
   * that bridge has answered a ping on the same endpoint with a protocol
   * version that checks `orgId`. Otherwise nothing is sent and an error
   * response comes back (ORG_UNVERIFIED, BRIDGE_OFFLINE, …).
   */
  send<R extends SfdtRequest>(request: R, options?: BridgeCallOptions): Promise<SfdtResponse>;

  /** Stamps the requestId for the caller. */
  call<R extends Omit<SfdtRequest, 'requestId'>>(
    request: R,
    options?: BridgeCallOptions,
  ): Promise<SfdtResponse>;
}

/**
 * Narrow runtime guard for success-response payloads. The contract types
 * `data` as required on `ok: true`, but the wire gives no such guarantee —
 * older or buggy servers can answer `{ ok: true }` with no data. Returns the
 * payload as a Partial so every property access stays optional, or {} when
 * the response failed or `data` is not an object.
 */
export function getBridgeData<T extends object>(response: SfdtResponse): Partial<T> {
  if (!response.ok) return {};
  const data: unknown = (response as { data?: unknown }).data;
  if (data === null || typeof data !== 'object') return {};
  return data as Partial<T>;
}

export function createBridgeClient(options: BridgeOptions): BridgeClient {
  const token = options.token;
  const preferredTransport = options.preferredTransport ?? 'auto';
  const port = options.localhostPort ?? 7654;
  const nativeHostName = options.nativeHostName ?? 'com.sfdt.host';
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const connectNativeImpl = options.connectNativeImpl;
  const sendMessageImpl =
    options.sendMessageImpl ?? ((message: unknown) => chromeRuntimeSendMessage<unknown>(message));

  // GUARD(test: extension/test/lib-guards.test.ts::still answers a ping when the versions do not match): diagnosis must work when the versions do not match
  let cachedNegotiation: ProtocolNegotiation | null = null;

  function categorizeFailure(response: SfdtErrorResponse): BridgeFailureCategory {
    switch (response.code) {
      case 'BRIDGE_OFFLINE':
        return /timed out|abort/i.test(response.error) ? 'timeout' : 'offline';
      case 'BRIDGE_UNAUTHORIZED':
      case 'BRIDGE_FORBIDDEN':
        return 'unauthorized';
      default:
        return 'other';
    }
  }

  // GUARD(test: extension/test/sfdt-bridge.test.ts::never emits for telemetry.* kinds): sending telemetry would create telemetry
  function emitFailure(kind: string, category: BridgeFailureCategory): void {
    if (!options.onBridgeFailure) return;
    if (kind.startsWith('telemetry')) return;
    try {
      options.onBridgeFailure({ kind, category });
    } catch {
      // GUARD(test: extension/test/sfdt-bridge.test.ts::a throwing hook never affects the bridge call result): the hook must not change the result
    }
  }

  async function sendOverLocalhost(
    request: SfdtRequest,
    requestTimeoutMs: number = timeoutMs,
  ): Promise<SfdtResponse> {
    if (!token) {
      return {
        ok: false,
        requestId: request.requestId,
        error: 'Bridge token not configured. Open the extension options page to pair with sfdt.',
        code: 'BRIDGE_UNAUTHORIZED',
      };
    }
    const url = `http://127.0.0.1:${port}/api/bridge/exchange`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
      });
      const body = (await res.json().catch(() => null)) as SfdtResponse | null;
      if (body && typeof body === 'object' && 'ok' in body) return body;
      return offlineResponse(
        request.requestId,
        `Localhost bridge returned an unrecognisable response (HTTP ${res.status}).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return offlineResponse(request.requestId, `Localhost transport failed: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendOverNative(
    request: SfdtRequest,
    requestTimeoutMs: number = timeoutMs,
  ): Promise<SfdtResponse> {
    if (!connectNativeImpl) {
      return offlineResponse(request.requestId, 'Native messaging host is not available in this context.');
    }
    return new Promise<SfdtResponse>((resolve) => {
      let port: chrome.runtime.Port;
      try {
        port = connectNativeImpl(nativeHostName);
      } catch (err) {
        resolve(
          offlineResponse(
            request.requestId,
            `Could not connect to native host: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        return;
      }
      const timer = setTimeout(() => {
        try {
          port.disconnect();
        } catch {
        }
        resolve(
          offlineResponse(request.requestId, `Native host timed out after ${requestTimeoutMs}ms.`),
        );
      }, requestTimeoutMs);

      port.onMessage.addListener((msg: SfdtResponse) => {
        clearTimeout(timer);
        try {
          port.disconnect();
        } catch {
        }
        resolve(msg);
      });
      port.onDisconnect.addListener(() => {
        clearTimeout(timer);
        const err = chrome.runtime.lastError?.message ?? 'native host disconnected';
        resolve(offlineResponse(request.requestId, err));
      });
      try {
        port.postMessage(request);
      } catch (err) {
        clearTimeout(timer);
        resolve(
          offlineResponse(
            request.requestId,
            `Native host postMessage failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
    });
  }

  async function discover(): Promise<Transport> {
    if (preferredTransport === 'localhost') {
      const probe = await Promise.race([
        sendOverLocalhost({ requestId: 'discover', kind: 'ping' } as SfdtRequest),
        new Promise<SfdtErrorResponse>((resolve) =>
          setTimeout(
            () => resolve(offlineResponse('discover', 'localhost discovery timed out')),
            DISCOVERY_TIMEOUT_MS,
          ),
        ),
      ]);
      return probe.ok ? 'localhost' : 'unknown';
    }
    if (preferredTransport === 'native') {
      const probe = await sendOverNative({ requestId: 'discover', kind: 'ping' } as SfdtRequest);
      return probe.ok ? 'native' : 'unknown';
    }
    // GUARD(test: extension/test/sfdt-bridge.test.ts::the first SUCCESSFUL transport): a fast failure would hide a working transport
    const localProbe: Promise<Transport> = sendOverLocalhost({
      requestId: 'discover-local',
      kind: 'ping',
    } as SfdtRequest).then((r) => {
      if (r.ok) return 'localhost' as Transport;
      throw new Error('localhost probe failed');
    });
    const nativeProbe: Promise<Transport> = connectNativeImpl
      ? sendOverNative({ requestId: 'discover-native', kind: 'ping' } as SfdtRequest).then((r) => {
          if (r.ok) return 'native' as Transport;
          throw new Error('native probe failed');
        })
      : Promise.reject(new Error('no native messaging'));
    const timeout = new Promise<Transport>((_resolve, reject) =>
      setTimeout(() => reject(new Error('discovery timed out')), DISCOVERY_TIMEOUT_MS),
    );
    try {
      return await Promise.any<Transport>([localProbe, nativeProbe, timeout]);
    } catch {
      return 'unknown';
    }
  }

  async function sendOnce(request: SfdtRequest, requestTimeoutMs: number): Promise<SfdtResponse> {
    if (preferredTransport === 'localhost') return sendOverLocalhost(request, requestTimeoutMs);
    if (preferredTransport === 'native') return sendOverNative(request, requestTimeoutMs);

    const local = await sendOverLocalhost(request, requestTimeoutMs);
    if (local.ok) return local;
    if (!connectNativeImpl) return local;
    // GUARD(test: extension/test/sfdt-bridge.test.ts::surfaces a non-offline localhost error instead of shadowing it with native): an error of a running bridge would be hidden
    const { code } = local as SfdtErrorResponse;
    const refused = code === 'BRIDGE_UNAUTHORIZED' || code === 'BRIDGE_FORBIDDEN';
    if (!refused && code && code !== 'BRIDGE_OFFLINE') return local;
    const native = await sendOverNative(request, requestTimeoutMs);
    if (refused && !native.ok) {
      // GUARD(test: extension/test/sfdt-bridge.test.ts::V18: with no native host answering, a missing token is still reported as such): the user has to pair, not to install a host
      const nativeCode = (native as SfdtErrorResponse).code;
      if (nativeCode === 'BRIDGE_OFFLINE' || nativeCode === 'NOT_IMPLEMENTED') return local;
    }
    return native;
  }

  // GUARD(test: extension/test/bridge-org-transport.test.ts::a deploy sent for the browser org never): an old bridge would change another org unchecked
  async function sendOrgBound(
    request: SfdtRequest,
    requestTimeoutMs: number,
  ): Promise<{ response: SfdtResponse; category?: BridgeFailureCategory }> {
    const refuse = (error: string, code: NonNullable<SfdtErrorResponse['code']>): SfdtErrorResponse => ({
      ok: false,
      requestId: request.requestId,
      error,
      code,
    });

    if (!isValidOrgId((request as { orgId?: unknown }).orgId)) {
      return {
        response: refuse(
          `A ${request.kind} request needs the id of the org open in the browser, so that sfdt can check it would ` +
            'change the same org. Nothing was sent.',
          'ORG_UNVERIFIED',
        ),
      };
    }
    if (preferredTransport === 'native') {
      return {
        response: refuse(
          `The bridge transport is set to the native host, which does not run ${request.kind} requests. ` +
            'They go only to `sfdt ui` on localhost, where sfdt checks which org it would change. Nothing was sent. ' +
            'Set "Preferred transport" to Auto or Localhost in the extension options and start `sfdt ui` in your Salesforce project.',
          'ORG_UNVERIFIED',
        ),
      };
    }

    // GUARD(test: extension/test/lib-guards.test.ts::does not wait the long time of a deploy for the ping before it): a dead bridge would block for the time of a deploy
    const ping = await sendOverLocalhost(
      { requestId: makeRequestId(), kind: 'ping' } as SfdtRequest,
      Math.min(timeoutMs, requestTimeoutMs),
    );
    if (!ping.ok) {
      // GUARD(test: extension/test/sfdt-bridge.test.ts::a per-call timeoutMs also bounds the ping that precedes a deploy): the caller could not match the answer
      return { response: { ...(ping as SfdtErrorResponse), requestId: request.requestId } };
    }
    const { protocolVersion } = getBridgeData<PingResponseData>(ping);
    const negotiation = negotiateProtocolVersion(protocolVersion);
    if (!negotiation.ok) {
      return {
        response: refuse(`Bridge protocol negotiation failed: ${negotiation.message}`, 'BRIDGE_OFFLINE'),
        category: 'protocol',
      };
    }
    if (!bridgeChecksOrg(protocolVersion)) {
      return {
        response: refuse(
          `This sfdt CLI (bridge protocol ${protocolVersion ?? 'unknown'}) does not check which org it changes; ` +
            `that needs protocol ${ORG_CHECK_MIN_PROTOCOL} or later. Nothing was sent. ` +
            'Update the sfdt CLI, restart `sfdt ui` and try again.',
          'ORG_UNVERIFIED',
        ),
      };
    }

    return { response: await sendOverLocalhost(request, requestTimeoutMs) };
  }

  async function send(
    request: SfdtRequest,
    callOptions?: BridgeCallOptions,
  ): Promise<SfdtResponse> {
    if (
      cachedNegotiation &&
      !cachedNegotiation.ok &&
      request.kind !== 'ping' &&
      request.kind !== 'version'
    ) {
      emitFailure(request.kind, 'protocol');
      return {
        ok: false,
        requestId: request.requestId,
        error: `Bridge protocol negotiation failed: ${cachedNegotiation.message}`,
        code: 'BRIDGE_OFFLINE',
      };
    }

    const requestTimeoutMs = callOptions?.timeoutMs ?? timeoutMs;
    if (isOrgBoundKind(request.kind)) {
      const { response, category } = await sendOrgBound(request, requestTimeoutMs);
      if (!response.ok) emitFailure(request.kind, category ?? categorizeFailure(response as SfdtErrorResponse));
      return response;
    }
    const final = await sendWithRetry(request, requestTimeoutMs);
    // GUARD(test: extension/test/sfdt-bridge.test.ts::emits ONE offline event per logical call even when the idempotent retry also): one failed call would count twice
    if (!final.ok) emitFailure(request.kind, categorizeFailure(final as SfdtErrorResponse));
    return final;
  }

  async function sendWithRetry(
    request: SfdtRequest,
    requestTimeoutMs: number,
  ): Promise<SfdtResponse> {
    const first = await sendOnce(request, requestTimeoutMs);
    if (first.ok) return first;
    // GUARD(test: extension/test/lib-guards.test.ts::sends a refused request only once): a retry does not fix a wrong token
    if (!IDEMPOTENT_KINDS.has(request.kind)) return first;
    if ((first as SfdtErrorResponse).code !== 'BRIDGE_OFFLINE') return first;
    await sleep(RETRY_DELAY_MS);
    return sendOnce(request, requestTimeoutMs);
  }

  async function call<R extends Omit<SfdtRequest, 'requestId'>>(
    req: R,
    callOptions?: BridgeCallOptions,
  ): Promise<SfdtResponse> {
    return send({ ...(req as object), requestId: makeRequestId() } as SfdtRequest, callOptions);
  }

  async function getServerInfo(): Promise<{
    serverVersion: string;
    protocolVersion: string | undefined;
    negotiation: ProtocolNegotiation;
    transport: 'localhost' | 'native';
    disabledFeatures: readonly string[];
  } | null> {
    // GUARD(test: extension/test/sfdt-bridge.test.ts::returns the full ping payload): Chrome blocks this request from a Salesforce page
    try {
      const response = (await sendMessageImpl({
        action: 'bridgePing',
        port,
      })) as BridgePingResponse | null;
      if (response?.ok && response.body && typeof response.body === 'object') {
        const envelope = response.body as { ok?: boolean; data?: PingResponseData };
        if (envelope.ok && envelope.data) {
          const negotiation = negotiateProtocolVersion(envelope.data.protocolVersion);
          cachedNegotiation = negotiation;
          return {
            serverVersion: envelope.data.serverVersion,
            protocolVersion: envelope.data.protocolVersion,
            negotiation,
            transport: envelope.data.transport === 'native' ? 'native' : 'localhost',
            disabledFeatures: expandFeatureAliases(envelope.data.disabledFeatures ?? []),
          };
        }
      }
    } catch {
    }
    if (!connectNativeImpl) {
      emitFailure('ping', 'offline');
      return null;
    }
    const native = await sendOverNative({ requestId: makeRequestId(), kind: 'ping' } as SfdtRequest);
    if (native.ok) {
      const data = (native as { data?: PingResponseData }).data;
      if (data) {
        const negotiation = negotiateProtocolVersion(data.protocolVersion);
        cachedNegotiation = negotiation;
        return {
          serverVersion: data.serverVersion,
          protocolVersion: data.protocolVersion,
          negotiation,
          transport: 'native',
          disabledFeatures: expandFeatureAliases(data.disabledFeatures ?? []),
        };
      }
    }
    emitFailure('ping', 'offline');
    return null;
  }

  function getNegotiation(): ProtocolNegotiation | null {
    return cachedNegotiation;
  }

  return { discover, getServerInfo, getNegotiation, send, call };
}
