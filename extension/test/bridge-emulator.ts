import type { BridgeOptions } from '../lib/sfdt-bridge.js';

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

export interface Action {
  protocolVersion: string | undefined;
  /** Did the bridge compare the request's orgId with its target org first? */
  checkedOrg: boolean;
  request: Record<string, unknown>;
}

export interface Emulator {
  /** Options for createBridgeClient: every request goes to the stand-in. */
  options: Required<Pick<BridgeOptions, 'token' | 'localhostPort' | 'fetchImpl' | 'sendMessageImpl'>>;
  /** What is listening on localhost; null when nothing is. Assign to "restart" it. */
  localhost: BridgeState | null;
  /**
   * What the service worker answers to `bridgePing`: 'bridge' asks the
   * localhost stand-in, 'fails' is a failed fetch, a string is a version it
   * reports whatever is really listening (a stale or misdirected answer).
   */
  workerPing: 'bridge' | 'fails' | string;
  /** Every exchange request the localhost stand-in received, pings included. */
  localhostReceived: Array<Record<string, unknown>>;
  /** Every deploy or rollback the stand-in actually ran. */
  actions: Action[];
  /** The deploys and rollbacks that ran without the org being checked. */
  unchecked(): Action[];
  /** Deploy and rollback requests that reached the localhost stand-in. */
  localhostOrgBound(): Array<Record<string, unknown>>;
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

function pingData(state: BridgeState): Record<string, unknown> {
  return {
    pong: true,
    serverVersion: '0.0.0',
    ...(state.protocolVersion !== undefined ? { protocolVersion: state.protocolVersion } : {}),
    transport: 'localhost',
    disabledFeatures: [],
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function emulateBridges(
  setup: {
    localhost?: BridgeState | null;
    workerPing?: Emulator['workerPing'];
    /** Token the client is configured with; the bridge accepts only TOKEN. */
    clientToken?: string;
    /** Port the client is configured with; the bridge listens on PORT. */
    clientPort?: number;
  } = {},
): Emulator {
  /** Run (or refuse) a deploy / rollback the way a bridge of this version does. */
  function runMutating(state: BridgeState, request: Record<string, unknown>): { status: number; body: unknown } {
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
      emulator.actions.push({ protocolVersion: state.protocolVersion, checkedOrg: true, request });
    } else {
      emulator.actions.push({ protocolVersion: state.protocolVersion, checkedOrg: false, request });
    }
    return { status: 200, body: { ok: true, requestId, data: { status: 'Succeeded', summary: 'done' } } };
  }

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const state = emulator.localhost;
    if (!state || url.hostname !== '127.0.0.1' || Number(url.port) !== PORT) {
      throw new TypeError('fetch failed');
    }
    if (url.pathname === '/api/bridge/ping' && (init?.method ?? 'GET') === 'GET') {
      return jsonResponse(200, { ok: true, data: pingData(state) });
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
      return jsonResponse(200, { ok: true, requestId: request.requestId, data: pingData(state) });
    }
    if (MUTATING.has(String(request.kind))) {
      const { status, body } = runMutating(state, request);
      return jsonResponse(status, body);
    }
    return jsonResponse(200, { ok: true, requestId: request.requestId, data: {} });
  }) as typeof fetch;

  const sendMessageImpl = async (message: unknown): Promise<unknown> => {
    if ((message as { action?: string }).action !== 'bridgePing') return null;
    if (emulator.workerPing === 'fails') return { ok: false, error: 'Failed to fetch' };
    if (emulator.workerPing !== 'bridge') {
      return {
        ok: true,
        body: {
          ok: true,
          data: pingData({ protocolVersion: emulator.workerPing, targetOrgId: BROWSER_ORG }),
        },
      };
    }
    if (!emulator.localhost) return { ok: false, error: 'Failed to fetch' };
    return { ok: true, body: { ok: true, data: pingData(emulator.localhost) } };
  };

  const emulator: Emulator = {
    options: {
      token: setup.clientToken ?? TOKEN,
      localhostPort: setup.clientPort ?? PORT,
      fetchImpl,
      sendMessageImpl,
    },
    localhost: setup.localhost === undefined ? null : setup.localhost,
    workerPing: setup.workerPing ?? 'bridge',
    localhostReceived: [],
    actions: [],
    unchecked: () => emulator.actions.filter((a) => !a.checkedOrg),
    localhostOrgBound: () => emulator.localhostReceived.filter((r) => MUTATING.has(String(r.kind))),
  };
  return emulator;
}
