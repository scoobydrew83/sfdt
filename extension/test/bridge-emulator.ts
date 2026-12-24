// Test helper: the two things a bridge client can talk to, as stand-ins that
// record what reaches them.
//
//   - a localhost bridge (`sfdt ui`): POST /api/bridge/exchange behind a bearer
//     token, GET /api/bridge/ping without one
//   - a native messaging host
//
// Each stand-in has a protocol version and behaves like a bridge of that
// version in the one respect these tests are about: whether it checks, before
// a deploy or rollback, that its target org is the org the request names.
// A bridge from protocol 1.5 on checks `orgId`. An older one has never heard
// of the field: it ignores it and acts on its own target org. That second case
// is recorded as an UNCHECKED action, and a test passes only when there is
// none.
//
// The stand-ins decide by their own reading of the version (not through the
// helpers of the code under test), so a mistake there cannot hide here.

import type { BridgeOptions } from '../lib/sfdt-bridge.js';

// Placeholders in the shape of an org id, not real orgs.
export const BROWSER_ORG = '00D000000000001AAA';
export const OTHER_ORG = '00D000000000002AAA';
export const TOKEN = 'emulated-bridge-token';
export const PORT = 7654;

export interface BridgeState {
  /** Reported on ping. `undefined`: a bridge so old it reports none. */
  protocolVersion: string | undefined;
  /** The org this bridge's project points at. */
  targetOrgId: string;
}

export interface NativeHostState extends BridgeState {
  /**
   * Real native hosts answer deploy and rollback with NOT_IMPLEMENTED. `true`
   * makes this one run them (unchecked when older than 1.5): the worst case,
   * so a test that passes does not lean on what a native host happens to do.
   */
  runsMutatingKinds?: boolean;
}

export interface Action {
  by: 'localhost' | 'native';
  protocolVersion: string | undefined;
  /** Did the bridge compare the request's orgId with its target org first? */
  checkedOrg: boolean;
  request: Record<string, unknown>;
}

export interface Emulator {
  /** Options for createBridgeClient: every transport goes to the stand-ins. */
  options: Required<Pick<BridgeOptions, 'token' | 'localhostPort' | 'fetchImpl' | 'sendMessageImpl'>> &
    Pick<BridgeOptions, 'connectNativeImpl'>;
  /** What is listening on localhost; null when nothing is. Assign to "restart" it. */
  localhost: BridgeState | null;
  /** The native host; null when none is installed. */
  native: NativeHostState | null;
  /**
   * What the service worker answers to `bridgePing`: 'bridge' asks the
   * localhost stand-in, 'fails' is a failed fetch, a string is a version it
   * reports whatever is really listening (a stale or misdirected answer).
   */
  workerPing: 'bridge' | 'fails' | string;
  /** Every exchange request the localhost stand-in received, pings included. */
  localhostReceived: Array<Record<string, unknown>>;
  /** Every request the native host received. */
  nativeReceived: Array<Record<string, unknown>>;
  /** Every deploy or rollback a stand-in actually ran. */
  actions: Action[];
  /** The deploys and rollbacks that ran without the org being checked. */
  unchecked(): Action[];
  /** Deploy and rollback requests that reached the localhost stand-in. */
  localhostOrgBound(): Array<Record<string, unknown>>;
  /** Deploy and rollback requests that reached the native host. */
  nativeOrgBound(): Array<Record<string, unknown>>;
}

const MUTATING = new Set(['deploy', 'rollback']);
const ORG_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** Does a bridge of this version check orgId? 1.5 and later do. */
function checksOrg(version: string | undefined): boolean {
  const m = /^(\d+)\.(\d+)/.exec(version ?? '');
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 1 || (major === 1 && minor >= 5);
}

function pingData(state: BridgeState, transport: 'localhost' | 'native'): Record<string, unknown> {
  return {
    pong: true,
    serverVersion: '0.0.0',
    ...(state.protocolVersion !== undefined ? { protocolVersion: state.protocolVersion } : {}),
    transport,
    disabledFeatures: [],
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function emulateBridges(
  setup: {
    localhost?: BridgeState | null;
    native?: NativeHostState | null;
    workerPing?: Emulator['workerPing'];
    /** Token the client is configured with; the bridge accepts only TOKEN. */
    clientToken?: string;
    /** Port the client is configured with; the bridge listens on PORT. */
    clientPort?: number;
  } = {},
): Emulator {
  /** Run (or refuse) a deploy / rollback the way a bridge of this version does. */
  function runMutating(
    by: Action['by'],
    state: BridgeState,
    request: Record<string, unknown>,
  ): { status: number; body: unknown } {
    const requestId = request.requestId;
    if (checksOrg(state.protocolVersion)) {
      const orgId = request.orgId;
      if (typeof orgId !== 'string' || !ORG_ID.test(orgId)) {
        return {
          status: 400,
          body: { ok: false, requestId, error: 'Invalid request: orgId is required', code: 'REQUEST_INVALID' },
        };
      }
      if (orgId.slice(0, 15) !== state.targetOrgId.slice(0, 15)) {
        return {
          status: 200,
          body: {
            ok: false,
            requestId,
            error: 'The org open in the browser is not the org sfdt would act on. Nothing was changed.',
            code: 'ORG_MISMATCH',
          },
        };
      }
      emulator.actions.push({ by, protocolVersion: state.protocolVersion, checkedOrg: true, request });
    } else {
      // Never heard of orgId: acts on its own target org.
      emulator.actions.push({ by, protocolVersion: state.protocolVersion, checkedOrg: false, request });
    }
    return { status: 200, body: { ok: true, requestId, data: { status: 'Succeeded', summary: 'done' } } };
  }

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const state = emulator.localhost;
    if (!state || url.hostname !== '127.0.0.1' || Number(url.port) !== PORT) {
      throw new TypeError('fetch failed'); // nothing is listening there
    }
    if (url.pathname === '/api/bridge/ping' && (init?.method ?? 'GET') === 'GET') {
      return jsonResponse(200, { ok: true, data: pingData(state, 'localhost') });
    }
    if (url.pathname !== '/api/bridge/exchange' || init?.method !== 'POST') {
      return jsonResponse(404, { error: 'not found' });
    }
    const request = JSON.parse(String(init.body)) as Record<string, unknown>;
    const headers = new Headers(init.headers);
    if (headers.get('Authorization') !== `Bearer ${TOKEN}`) {
      return jsonResponse(401, {
        ok: false,
        requestId: request.requestId,
        error: 'Invalid bridge token',
        code: 'BRIDGE_UNAUTHORIZED',
      });
    }
    emulator.localhostReceived.push(request);
    if (request.kind === 'ping') {
      return jsonResponse(200, { ok: true, requestId: request.requestId, data: pingData(state, 'localhost') });
    }
    if (MUTATING.has(String(request.kind))) {
      const { status, body } = runMutating('localhost', state, request);
      return jsonResponse(status, body);
    }
    return jsonResponse(200, { ok: true, requestId: request.requestId, data: {} });
  }) as typeof fetch;

  const connectNativeImpl = ((_name: string) => {
    let onMessage: ((msg: unknown) => void) | undefined;
    let onDisconnect: (() => void) | undefined;
    return {
      onMessage: { addListener: (l: (msg: unknown) => void) => void (onMessage = l) },
      onDisconnect: { addListener: (l: () => void) => void (onDisconnect = l) },
      postMessage: (request: Record<string, unknown>) => {
        const state = emulator.native;
        if (!state) {
          queueMicrotask(() => onDisconnect?.()); // "Specified native messaging host not found."
          return;
        }
        emulator.nativeReceived.push(request);
        let answer: unknown;
        if (request.kind === 'ping') {
          answer = { ok: true, requestId: request.requestId, data: pingData(state, 'native') };
        } else if (MUTATING.has(String(request.kind))) {
          answer = state.runsMutatingKinds
            ? runMutating('native', state, request).body
            : {
                ok: false,
                requestId: request.requestId,
                error: `Request kind "${String(request.kind)}" is not available via the native messaging host`,
                code: 'NOT_IMPLEMENTED',
              };
        } else {
          answer = { ok: true, requestId: request.requestId, data: {} };
        }
        queueMicrotask(() => onMessage?.(answer));
      },
      disconnect: () => {},
    } as unknown as chrome.runtime.Port;
  }) as unknown as typeof chrome.runtime.connectNative;

  // The service worker's `bridgePing` handler (entrypoints/background.ts).
  const sendMessageImpl = async (message: unknown): Promise<unknown> => {
    if ((message as { action?: string }).action !== 'bridgePing') return null;
    if (emulator.workerPing === 'fails') return { ok: false, error: 'Failed to fetch' };
    if (emulator.workerPing !== 'bridge') {
      return {
        ok: true,
        body: {
          ok: true,
          data: pingData({ protocolVersion: emulator.workerPing, targetOrgId: BROWSER_ORG }, 'localhost'),
        },
      };
    }
    if (!emulator.localhost) return { ok: false, error: 'Failed to fetch' };
    return { ok: true, body: { ok: true, data: pingData(emulator.localhost, 'localhost') } };
  };

  const orgBound = (list: Array<Record<string, unknown>>): Array<Record<string, unknown>> =>
    list.filter((r) => MUTATING.has(String(r.kind)));

  const emulator: Emulator = {
    options: {
      token: setup.clientToken ?? TOKEN,
      localhostPort: setup.clientPort ?? PORT,
      fetchImpl,
      sendMessageImpl,
      // No connectNative at all when no host was asked for, as in a context
      // where chrome.runtime.connectNative is missing.
      ...(setup.native !== undefined ? { connectNativeImpl } : {}),
    },
    localhost: setup.localhost === undefined ? null : setup.localhost,
    native: setup.native ?? null,
    workerPing: setup.workerPing ?? 'bridge',
    localhostReceived: [],
    nativeReceived: [],
    actions: [],
    unchecked: () => emulator.actions.filter((a) => !a.checkedOrg),
    localhostOrgBound: () => orgBound(emulator.localhostReceived),
    nativeOrgBound: () => orgBound(emulator.nativeReceived),
  };
  return emulator;
}
