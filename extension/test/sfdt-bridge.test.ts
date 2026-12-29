import { describe, it, expect, vi, afterEach } from 'vitest';
import { defaultOrgBoundBridgeFactory } from '../lib/bridge-org.js';
import { createBridgeClient, getBridgeData, type BridgeClient, type BridgeFailureEvent } from '../lib/sfdt-bridge.js';
import { _clearSettingsCacheForTests } from '../lib/settings.js';
import { storageSet } from '../lib/storage.js';
import { PROTOCOL_VERSION } from '@sfdt/flow-core/bridge-contract';
import { emulateBridges } from './bridge-emulator.js';

const [MAJOR, MINOR] = PROTOCOL_VERSION.split('.');
const OTHER_MINOR_VERSION = `${MAJOR}.${Number(MINOR) + 1}`;

const ORG_ID = '00D000000000001AAA';

/**
 * Build a sendMessage stub that returns the given bridgePing response shape.
 * The background service worker wraps the raw bridge response as
 * `{ ok: true|false, body?, error? }`.
 */
function fakeSendMessage(body: unknown, ok = true) {
  return async () => ({ ok, body });
}

describe('createBridgeClient.getServerInfo', () => {
  it('returns the full ping payload including disabledFeatures and negotiation when the bridge is reachable', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '0.9.0',
          protocolVersion: PROTOCOL_VERSION,
          transport: 'localhost',
          disabledFeatures: ['canvas-search'],
        },
      }),
    });
    const info = await client.getServerInfo();
    expect(info).toEqual({
      serverVersion: '0.9.0',
      protocolVersion: PROTOCOL_VERSION,
      negotiation: { ok: true, severity: 'ok' },
      transport: 'localhost',
      disabledFeatures: ['canvas-search'],
    });
  });

  it('returns null when the background worker reports a fetch failure', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: async () => ({ ok: false, error: 'Failed to fetch' }),
    });
    expect(await client.getServerInfo()).toBeNull();
  });

  it('returns an empty disabledFeatures when the field is missing (older server)', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: { pong: true, serverVersion: '0.8.1', protocolVersion: PROTOCOL_VERSION, transport: 'localhost' },
      }),
    });
    const info = await client.getServerInfo();
    expect(info?.disabledFeatures).toEqual([]);
  });

  it('returns null when the bridge envelope is ok: true but data is missing (defensive)', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
      }),
    });
    expect(await client.getServerInfo()).toBeNull();
  });

  it('works with no token (the kill-switch fetch does NOT require pairing)', async () => {
    const sendSpy = vi.fn(
      fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '0.9.0',
          protocolVersion: PROTOCOL_VERSION,
          transport: 'localhost',
          disabledFeatures: ['canvas-search'],
        },
      }),
    );
    const client = createBridgeClient({
      token: '',
      preferredTransport: 'localhost',
      sendMessageImpl: sendSpy,
    });
    const info = await client.getServerInfo();
    expect(info).toEqual({
      serverVersion: '0.9.0',
      protocolVersion: PROTOCOL_VERSION,
      negotiation: { ok: true, severity: 'ok' },
      transport: 'localhost',
      disabledFeatures: ['canvas-search'],
    });
    expect(sendSpy).toHaveBeenCalledOnce();
    expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ action: 'bridgePing' }));
  });
});

describe('createBridgeClient — protocol negotiation', () => {
  it('flags a minor mismatch as a warn-level negotiation without blocking traffic', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '0.9.0',
          protocolVersion: OTHER_MINOR_VERSION,
          transport: 'localhost',
          disabledFeatures: [],
        },
      }),
    });
    const info = await client.getServerInfo();
    expect(info?.negotiation.severity).toBe('warn');
    expect(info?.negotiation.ok).toBe(true);
    expect(client.getNegotiation()?.severity).toBe('warn');
  });

  it('flags a major mismatch as an error and blocks subsequent non-ping sends', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '2.0.0',
          protocolVersion: '2.0',
          transport: 'localhost',
          disabledFeatures: [],
        },
      }),
    });
    const info = await client.getServerInfo();
    expect(info?.negotiation.ok).toBe(false);

    const res = await client.send({ requestId: 'r1', kind: 'quality', flowXml: '{}' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('BRIDGE_OFFLINE');
      expect(res.error).toContain('protocol negotiation failed');
    }
  });

  it('still allows ping/version through when the major version mismatches (diagnostics path)', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          requestId: 'r2',
          data: { version: '0.9.0' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '2.0.0',
          protocolVersion: '2.0',
          transport: 'localhost',
          disabledFeatures: [],
        },
      }),
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    await client.getServerInfo();
    expect(client.getNegotiation()?.ok).toBe(false);

    const res = await client.send({ requestId: 'r2', kind: 'version' });
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('treats a server missing protocolVersion entirely as a major mismatch (legacy server)', async () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: fakeSendMessage({
        ok: true,
        data: {
          pong: true,
          serverVersion: '0.7.0',
          transport: 'localhost',
        },
      }),
    });
    const info = await client.getServerInfo();
    expect(info?.protocolVersion).toBeUndefined();
    expect(info?.negotiation.ok).toBe(false);
  });

  it('getNegotiation returns null before any ping has been made', () => {
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: async () => ({ ok: false }),
    });
    expect(client.getNegotiation()).toBeNull();
  });
});

describe('createBridgeClient — retries and per-call timeout', () => {
  function okResponse(requestId: string, data: unknown = { version: '0.9.0' }) {
    return new Response(JSON.stringify({ ok: true, requestId, data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('retries an idempotent kind once after a transport failure', async () => {
    const fetchSpy = vi.fn(async () => {
      if (fetchSpy.mock.calls.length === 1) throw new Error('network down');
      return okResponse('r1');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'r1', kind: 'version' });
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('retries the read-only manifest kinds once after a transport failure', async () => {
    for (const kind of ['manifest.discover', 'manifest.render'] as const) {
      const fetchSpy = vi.fn(async () => {
        if (fetchSpy.mock.calls.length === 1) throw new Error('network down');
        return okResponse('r1');
      });
      const client = createBridgeClient({
        token: 'token-x',
        preferredTransport: 'localhost',
        fetchImpl: fetchSpy as unknown as typeof fetch,
      });
      const res = await client.send({ requestId: 'r1', kind } as never);
      expect(res.ok).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    }
  });

  it('gives up after the single retry when the transport keeps failing', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'r1', kind: 'ping' });
    expect(res.ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry a mutating kind on transport failure', async () => {
    const kinds: string[] = [];
    const fetchSpy = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { kind: string; requestId: string };
      kinds.push(body.kind);
      if (body.kind === 'ping') {
        return okResponse(body.requestId, { pong: true, serverVersion: '0.9.0', protocolVersion: PROTOCOL_VERSION, transport: 'localhost' });
      }
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({
      requestId: 'r2',
      kind: 'deploy',
      flowApiName: 'My_Flow',
      orgId: ORG_ID,
    });
    expect(res.ok).toBe(false);
    expect(kinds).toEqual(['ping', 'deploy']);
  });

  it('does NOT retry a cost-incurring kind on transport failure', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'r2b', kind: 'ai', prompt: 'hello' });
    expect(res.ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('does NOT retry non-transport errors (missing token short-circuits once)', async () => {
    const fetchSpy = vi.fn(async () => okResponse('r3'));
    const client = createBridgeClient({
      token: '',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'r3', kind: 'ping' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_UNAUTHORIZED');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('honours a per-call timeoutMs override over the 8s default', async () => {
    const fetchSpy = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const started = Date.now();
    const res = await client.send({ requestId: 'r4', kind: 'ai', prompt: 'hello' }, { timeoutMs: 50 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_OFFLINE');
    expect(Date.now() - started).toBeLessThan(4000);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('a per-call timeoutMs also bounds the ping that precedes a deploy', async () => {
    const fetchSpy = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const started = Date.now();
    const res = await client.send(
      { requestId: 'r4b', kind: 'deploy', flowApiName: 'My_Flow', orgId: ORG_ID },
      { timeoutMs: 50 },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('BRIDGE_OFFLINE');
      expect(res.requestId).toBe('r4b');
    }
    expect(Date.now() - started).toBeLessThan(4000);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1].body)).kind).toBe('ping');
  });
});

describe('createBridgeClient — bridge failure telemetry hook', () => {
  it('emits ONE offline event per logical call even when the idempotent retry also fails', async () => {
    const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
    const fetchSpy = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      onBridgeFailure,
    });
    const res = await client.send({ requestId: 'r1', kind: 'version' });
    expect(res.ok).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(onBridgeFailure).toHaveBeenCalledOnce();
    expect(onBridgeFailure).toHaveBeenCalledWith({ kind: 'version', category: 'offline' });
  });

  it('emits unauthorized when the bearer token is missing', async () => {
    const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
    const client = createBridgeClient({
      token: '',
      preferredTransport: 'localhost',
      fetchImpl: vi.fn() as unknown as typeof fetch,
      onBridgeFailure,
    });
    const res = await client.send({ requestId: 'r2', kind: 'ping' });
    expect(res.ok).toBe(false);
    expect(onBridgeFailure).toHaveBeenCalledOnce();
    expect(onBridgeFailure).toHaveBeenCalledWith({ kind: 'ping', category: 'unauthorized' });
  });

  it('emits protocol when a major version mismatch blocks the call locally', async () => {
    const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      sendMessageImpl: async () => ({
        ok: true,
        body: {
          ok: true,
          data: {
            pong: true,
            serverVersion: '2.0.0',
            protocolVersion: '2.0',
            transport: 'localhost',
            disabledFeatures: [],
          },
        },
      }),
      onBridgeFailure,
    });
    await client.getServerInfo();
    onBridgeFailure.mockClear();
    const res = await client.send({ requestId: 'r3', kind: 'quality', flowXml: '{}' });
    expect(res.ok).toBe(false);
    expect(onBridgeFailure).toHaveBeenCalledOnce();
    expect(onBridgeFailure).toHaveBeenCalledWith({ kind: 'quality', category: 'protocol' });
  });

  it('emits ONE event for a deploy that was not sent, with the reason as its category', async () => {
    const cases: Array<[string | undefined | null, string, string]> = [
      ['2.0', 'protocol', 'BRIDGE_OFFLINE'],
      ['1.4', 'other', 'ORG_UNVERIFIED'],
      [null, 'offline', 'BRIDGE_OFFLINE'],
    ];
    for (const [protocolVersion, category, code] of cases) {
      const emulator = emulateBridges({
        localhost: protocolVersion === null ? null : { protocolVersion, targetOrgId: ORG_ID },
      });
      const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
      const client = createBridgeClient({ ...emulator.options, preferredTransport: 'auto', onBridgeFailure });
      const res = await client.send({ requestId: 'd1', kind: 'deploy', flowApiName: 'F', orgId: ORG_ID });
      expect(res).toMatchObject({ ok: false, requestId: 'd1', code });
      expect(onBridgeFailure.mock.calls).toEqual([[{ kind: 'deploy', category }]]);
      expect(emulator.localhostOrgBound()).toEqual([]);
    }
  });

  it('never emits for telemetry.* kinds (no recursion when telemetry ships over the bridge)', async () => {
    const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
    const fetchSpy = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      onBridgeFailure,
    });
    const res = await client.send({
      requestId: 'r4',
      kind: 'telemetry.snapshot',
      monthKey: '2026-06',
      counters: {},
    });
    expect(res.ok).toBe(false);
    expect(onBridgeFailure).not.toHaveBeenCalled();
  });

  it('does not emit on a successful call', async () => {
    const onBridgeFailure = vi.fn((_f: BridgeFailureEvent) => {});
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, requestId: 'r5', data: { version: '0.9.0' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      onBridgeFailure,
    });
    const res = await client.send({ requestId: 'r5', kind: 'version' });
    expect(res.ok).toBe(true);
    expect(onBridgeFailure).not.toHaveBeenCalled();
  });

  it('a throwing hook never affects the bridge call result', async () => {
    const onBridgeFailure = vi.fn(() => {
      throw new Error('hook exploded');
    });
    const fetchSpy = vi.fn(async () => {
      throw new Error('network down');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      onBridgeFailure,
    });
    const res = await client.send({ requestId: 'r6', kind: 'ping' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_OFFLINE');
  });
});

describe('createBridgeClient — auto transport', () => {
  it('surfaces a non-offline localhost error', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: false, requestId: 'a2', error: 'boom', code: 'BRIDGE_INTERNAL' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'auto',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'a2', kind: 'version' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_INTERNAL');
  });

  it('V18: a missing token and a token the bridge refuses are reported as such', async () => {
    const missing = await createBridgeClient({ token: '', preferredTransport: 'auto' }).call({ kind: 'drift' });
    expect(missing).toMatchObject({ ok: false, code: 'BRIDGE_UNAUTHORIZED' });
    expect((missing as { error: string }).error).toMatch(/pair with sfdt/);
    for (const code of ['BRIDGE_UNAUTHORIZED', 'BRIDGE_FORBIDDEN']) {
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: false, requestId: 'x', error: 'no', code }), { status: 401 }));
      const client = createBridgeClient({ token: 'old', preferredTransport: 'auto', fetchImpl: fetchImpl as unknown as typeof fetch });
      expect(await client.call({ kind: 'drift' })).toMatchObject({ ok: false, code, error: 'no' });
      expect(fetchImpl).toHaveBeenCalledOnce();
    }
  });

  it.each(['auto', 'localhost', 'native'])(
    "V18: (stored setting '%s') without sfdt ui a request is offline, also in a build that may open a native messaging host",
    async (stored) => {
      const runtime = chrome.runtime as unknown as Record<string, unknown>;
      const connectNative = vi.fn(() => {
        throw new Error('host not found');
      });
      const { sendMessage } = runtime;
      runtime.connectNative = connectNative;
      runtime.sendMessage = (_message: unknown, answer: (response: unknown) => void) => answer({ ok: false });
      const fetchSpy = vi.fn(async () => {
        throw new Error('connection refused');
      });
      vi.stubGlobal('fetch', fetchSpy);
      try {
        await storageSet('sfdt.settings', { bridge: { token: 'token-x', preferredTransport: stored } });
        _clearSettingsCacheForTests();
        const client = (await defaultOrgBoundBridgeFactory()) as BridgeClient;
        const response = await client.call({ kind: 'quality.results' });
        expect(response).toMatchObject({ ok: false, code: 'BRIDGE_OFFLINE' });
        expect((response as { error: string }).error).toMatch(/Localhost transport failed/);
        expect(await client.discover()).toBe('unknown');
        expect(await client.getServerInfo()).toBeNull();
        expect(fetchSpy).toHaveBeenCalled();
        expect(connectNative).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
        delete runtime.connectNative;
        runtime.sendMessage = sendMessage;
        await storageSet('sfdt.settings', {});
        _clearSettingsCacheForTests();
      }
    },
  );

  it('returns the localhost offline result', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('connection refused');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'auto',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'a3', kind: 'ai', prompt: 'hello' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_OFFLINE');
  });

  it('categorizes an unknown error code as "other" in the failure hook', async () => {
    const onBridgeFailure = vi.fn();
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: false, requestId: 'a4', error: 'weird', code: 'BRIDGE_INTERNAL' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
      onBridgeFailure,
    });
    await client.send({ requestId: 'a4', kind: 'ai', prompt: 'hello' });
    expect(onBridgeFailure).toHaveBeenCalledWith({ kind: 'ai', category: 'other' });
  });
});

describe('createBridgeClient — localhost unrecognisable response', () => {
  it('returns BRIDGE_OFFLINE when the body is JSON but has no `ok` field', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ unexpected: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.send({ requestId: 'u1', kind: 'version' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('BRIDGE_OFFLINE');
      expect(res.error).toContain('unrecognisable response');
    }
  });
});

describe('createBridgeClient — discover', () => {
  it('localhost: returns "localhost" when the probe succeeds', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, requestId: 'discover', data: { version: '0.9.0' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(await client.discover()).toBe('localhost');
  });

  it('localhost: returns "unknown" when the probe fails', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('refused');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(await client.discover()).toBe('unknown');
  });

  it('auto: returns "localhost" when the probe succeeds', async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, requestId: 'discover-local', data: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'auto',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(await client.discover()).toBe('localhost');
  });

  it('auto: returns "unknown" when the probe fails', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('refused');
    });
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'auto',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(await client.discover()).toBe('unknown');
  });
});

describe('createBridgeClient — default chrome.runtime transport (no sendMessageImpl)', () => {
  const realSendMessage = chrome.runtime.sendMessage;
  afterEach(() => {
    (chrome.runtime as { sendMessage: unknown }).sendMessage = realSendMessage;
    (chrome.runtime as { lastError?: unknown }).lastError = undefined;
  });

  it('routes getServerInfo through chrome.runtime.sendMessage and parses the ping', async () => {
    (chrome.runtime as { sendMessage: unknown }).sendMessage = (
      _msg: unknown,
      cb: (resp: unknown) => void,
    ) => {
      cb({
        ok: true,
        body: {
          ok: true,
          data: {
            pong: true,
            serverVersion: '0.9.0',
            protocolVersion: PROTOCOL_VERSION,
            transport: 'localhost',
            disabledFeatures: [],
          },
        },
      });
    };
    const client = createBridgeClient({ token: 'token-x', preferredTransport: 'localhost' });
    const info = await client.getServerInfo();
    expect(info?.serverVersion).toBe('0.9.0');
    expect(info?.transport).toBe('localhost');
  });

  it('returns null when chrome.runtime.lastError is set', async () => {
    (chrome.runtime as { sendMessage: unknown }).sendMessage = (
      _msg: unknown,
      cb: (resp: unknown) => void,
    ) => {
      (chrome.runtime as { lastError?: unknown }).lastError = { message: 'no receiver' };
      cb(undefined);
    };
    const client = createBridgeClient({ token: 'token-x', preferredTransport: 'localhost' });
    expect(await client.getServerInfo()).toBeNull();
  });

  it('returns null when chrome.runtime.sendMessage throws synchronously', async () => {
    (chrome.runtime as { sendMessage: unknown }).sendMessage = () => {
      throw new Error('context invalidated');
    };
    const client = createBridgeClient({ token: 'token-x', preferredTransport: 'localhost' });
    expect(await client.getServerInfo()).toBeNull();
  });
});

describe('createBridgeClient — call()', () => {
  it('call() stamps a requestId before sending', async () => {
    const fetchSpy = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true, requestId: 'x', data: { version: '0.9.0' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const client = createBridgeClient({
      token: 'token-x',
      preferredTransport: 'localhost',
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    const res = await client.call({ kind: 'version' });
    expect(res.ok).toBe(true);
    const sent = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body)) as { requestId: string };
    expect(sent.requestId).toBeTruthy();
  });
});

describe('getBridgeData', () => {
  it('returns the payload when ok and data is an object', () => {
    const data = getBridgeData<{ serverVersion: string }>({
      ok: true,
      requestId: 'r1',
      data: { serverVersion: '0.9.0' },
    });
    expect(data.serverVersion).toBe('0.9.0');
  });

  it('returns {} when the response is ok but data is missing (contract violation)', () => {
    const response = { ok: true, requestId: 'r2' } as never;
    expect(getBridgeData<{ serverVersion: string }>(response)).toEqual({});
  });

  it('returns {} when data is not an object', () => {
    const response = { ok: true, requestId: 'r3', data: 'oops' } as never;
    expect(getBridgeData<{ serverVersion: string }>(response)).toEqual({});
  });

  it('returns {} for error responses', () => {
    expect(
      getBridgeData<{ serverVersion: string }>({
        ok: false,
        requestId: 'r4',
        error: 'down',
        code: 'BRIDGE_OFFLINE',
      }),
    ).toEqual({});
  });
});
