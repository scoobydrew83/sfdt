import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesforceApiClient, type MessageBus } from '../lib/salesforce-api.js';
import { isRecordId } from '../lib/salesforce-id.js';
import {
  crossMatchByOrgId,
  sfApiFetch,
  SOAP_SID_SENTINEL,
  type SessionCache,
  type SfApiFetchResponse,
} from '../lib/sf-api-proxy.js';
import { isSalesforceErrorBody } from '../lib/sf-error-body.js';
import { SF_API_VERSION } from '../lib/api-version.js';
import { handleStreamPort, resolveStreamSession, type StreamPort } from '../lib/sf-stream-worker.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const MY = 'https://acme.my.salesforce.com';
const LIGHTNING = 'https://acme.lightning.force.com';
const restBody = (errorCode: string, message = errorCode) => JSON.stringify([{ errorCode, message }]);
const ok = (bodyText: string): SfApiFetchResponse => ({ ok: true, status: 200, bodyText, contentType: '', baseUrl: MY });
const failed = (...errors: Array<[number, string]>): SfApiFetchResponse => ({
  ok: false,
  errors: errors.map(([status, errorText]) => ({ baseUrl: MY, status, errorText })),
});

function client(answer: (message: { query?: { q?: string } }) => SfApiFetchResponse | null) {
  const messageBus = { sendMessage: async (m: never) => answer(m) } as unknown as MessageBus;
  return new SalesforceApiClient({ messageBus, apiVersion: 'v68.0', win: { location: { search: '' } } as Window });
}

describe('which failure the user reads first', () => {
  it('prefers the error that the org explained over a failure of the host', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = client(() => failed([503, 'unavailable'], [400, restBody('MALFORMED_QUERY')]));
    await expect(api.query('SELECT')).rejects.toMatchObject({ status: 400 });
  });

  it('never puts a session error before an error about the request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = client(() => failed([401, restBody('INVALID_SESSION_ID')], [400, restBody('MALFORMED_QUERY')]));
    await expect(api.query('SELECT')).rejects.toMatchObject({ status: 400 });
  });

  it('never uses an endpoint as the format string of the console', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(client(() => failed([404, ''])).apiGet('/x%sy')).rejects.toThrow();
    expect(log.mock.calls[0]![0]).toBe('[SFDT] Salesforce request failed:');
  });

  it('asks to reload the tab when even the runtime handle throws', async () => {
    const real = chrome.runtime;
    Object.defineProperty(chrome, 'runtime', {
      configurable: true,
      value: new Proxy({}, { get: () => { throw new Error('Extension context invalidated.'); } }),
    });
    try {
      await expect(client(() => null).query('SELECT')).rejects.toThrow(/Reload the tab/);
    } finally {
      Object.defineProperty(chrome, 'runtime', { configurable: true, writable: true, value: real });
    }
  });
});

describe('SOAP answers', () => {
  const fault = (code: string, text: string) =>
    `<soapenv:Envelope xmlns:soapenv="e" xmlns:sf="s"><soapenv:Body><soapenv:Fault><faultcode>${code}</faultcode>` +
    `<faultstring>${text}</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;

  it('reads a response whose elements have a namespace prefix', async () => {
    const api = client(() =>
      ok('<e:Envelope xmlns:e="e" xmlns:n="n"><e:Body><n:queryResponse><n:result>1</n:result></n:queryResponse></e:Body></e:Envelope>'),
    );
    await expect(api.apiSoap('Partner', 'query', {}, { mutating: false })).resolves.toBeDefined();
  });

  it('gives the advice for a fault code that has a namespace prefix', async () => {
    const api = client(() => failed([500, fault('sf:INVALID_FIELD', 'No such column')]));
    await expect(api.apiSoap('Partner', 'query', {})).rejects.toThrow(/No such column\n.*Check the API name/);
  });

  it('gives the advice for the status when the fault code is unknown', async () => {
    const api = client(() => failed([500, fault('sf:SOMETHING_NEW', 'Odd')]));
    await expect(api.apiSoap('Partner', 'query', {})).rejects.toThrow(/Odd\n.*internal error/);
  });

  it('prefers the fault of the org over a failure of the host', async () => {
    const api = client(() => failed([503, 'unavailable'], [500, fault('sf:INVALID_FIELD', 'No such column')]));
    await expect(api.apiSoap('Partner', 'query', {})).rejects.toThrow(/No such column/);
  });

  it('recognises a fault when only its code has a prefix', () => {
    expect(isSalesforceErrorBody('<sf:faultcode>sf:INVALID_FIELD</sf:faultcode>')).toBe(true);
  });
});

describe('getFlowMetadata lookups', () => {
  function lookups(found: (q: string) => boolean = () => true) {
    const queries: string[] = [];
    const api = client((m) => {
      const q = m.query?.q ?? '';
      queries.push(q);
      return ok(JSON.stringify({ size: 1, done: true, records: found(q) ? [{ FullName: 'F' }] : [] }));
    });
    return { api, queries };
  }

  it('treats an API name of 16 letters as a name, not as an Id', async () => {
    const { api, queries } = lookups();
    await api.getFlowMetadata('UpdateAccountNow');
    expect(queries[0]).toContain("DeveloperName = 'UpdateAccountNow'");
  });

  it('does not filter on the status, so a draft is found', async () => {
    const { api, queries } = lookups();
    await api.getFlowMetadata('300000000000001AAA');
    expect(queries[0]).not.toMatch(/Status\s*=/);
  });

  it('ignores the version at the end of a managed flow name', async () => {
    const { api, queries } = lookups();
    await api.getFlowMetadata('runtime_x__AddAttnd-1');
    expect(queries[0]).toContain("DeveloperName = 'AddAttnd'");
    expect(queries[0]).toContain("NamespacePrefix = 'runtime_x'");
  });

  it('looks again without the namespace when the first lookup finds nothing', async () => {
    const { api } = lookups((q) => !q.includes("NamespacePrefix = 'my'"));
    await expect(api.getFlowMetadata('my__Flow')).resolves.toEqual({ FullName: 'F' });
  });
});

describe('isRecordId', () => {
  it('rejects a word that only has the length of an Id', () => {
    expect(isRecordId('DescriptionField')).toBe(false);
    expect(isRecordId('001000000000001AAA')).toBe(true);
  });
});

describe('the request proxy', () => {
  function proxy(answers: Record<string, [number, string]>, cached = true) {
    const store = new Map(cached ? [['acme.lightning.force.com', { baseUrl: MY, orgId: '00D1' }]] : []);
    const cache: SessionCache = {
      get: async (h) => store.get(h) ?? null,
      set: async (h, e) => void store.set(h, e),
      delete: async (h) => void store.delete(h),
    };
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: { body?: string }) => {
      bodies.push(init.body ?? '');
      const [status, text] = answers[new URL(url).origin]!;
      return { ok: status < 400, status, text: async () => text } as Response;
    });
    const run = (req: object = {}) =>
      sfApiFetch({ kind: 'json', method: 'GET', endpoint: '/x', targetOrigin: LIGHTNING, ...req }, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        cookieGet: async () => '00D1!key',
        cache,
      });
    return { run, store, bodies };
  }

  it.each([500, 401])('tries the other host after a %i, even when the body is an org error', async (status) => {
    const { run } = proxy({ [MY]: [status, restBody('SERVER_ERROR')], [LIGHTNING]: [200, 'fine'] });
    await expect(run()).resolves.toMatchObject({ ok: true, bodyText: 'fine' });
  });

  it('forgets the cached host when every host answers 401', async () => {
    const { run, store } = proxy({ [MY]: [401, ''], [LIGHTNING]: [401, ''] });
    await run();
    expect(store.size).toBe(0);
  });

  it('puts the session into a header with the prefix of the Metadata API', async () => {
    const { run, bodies } = proxy({ [MY]: [200, ''] });
    await run({ body: `<met:sessionId>${SOAP_SID_SENTINEL}</met:sessionId>`, soap: { sentinel: SOAP_SID_SENTINEL } });
    expect(bodies[0]).toBe('<met:sessionId>00D1!key</met:sessionId>');
  });

  it('keeps a host whose session names no org', () => {
    const sids = new Map([[LIGHTNING, '00D1!key'], [MY, 'opaque']]);
    expect(crossMatchByOrgId([MY, LIGHTNING], sids, LIGHTNING)).toEqual([MY, LIGHTNING]);
  });
});

describe('the streaming port', () => {
  function open(postMessage: (m: never) => void = () => {}) {
    const urls: string[] = [];
    let emit: (m: unknown) => void = () => {};
    const port: StreamPort = {
      postMessage: postMessage as (m: unknown) => void,
      onMessage: { addListener: (cb) => { emit = cb; } },
      onDisconnect: { addListener: () => {} },
    };
    handleStreamPort(port, {
      fetchImpl: ((url: string) => {
        urls.push(String(url));
        return new Promise(() => {});
      }) as unknown as typeof fetch,
      cookieGet: async () => 'SID',
      senderOrigin: MY,
      isAllowedOrigin: () => true,
    });
    const send = async (m: object) => {
      emit(m);
      await new Promise((r) => setTimeout(r, 5));
    };
    return { urls, send, subscribe: (extra = {}) => send({ cmd: 'subscribe', channelPath: '/event/E__e', ...extra }) };
  }

  it('uses my.salesforce.com when both hosts have a session', async () => {
    const deps = { fetchImpl: fetch, cookieGet: async () => 'SID', isAllowedOrigin: () => true };
    await expect(resolveStreamSession(LIGHTNING, deps)).resolves.toMatchObject({ baseUrl: MY });
  });

  it('uses the baseline when the page sends a malformed version', async () => {
    const { urls, subscribe } = open();
    await subscribe({ apiVersion: '../../evil' });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain(SF_API_VERSION.replace('v', ''));
  });

  it('opens one stream for two subscribe commands', async () => {
    const { urls, subscribe } = open();
    await subscribe();
    await subscribe();
    expect(urls).toHaveLength(1);
  });

  it('can subscribe again after an unsubscribe', async () => {
    const { urls, send, subscribe } = open();
    await send({ cmd: 'unsubscribe' });
    await subscribe();
    expect(urls).toHaveLength(1);
  });

  it('opens the stream although the port refuses a status message', async () => {
    const { urls, subscribe } = open(() => { throw new Error('Attempting to use a disconnected port object'); });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    await subscribe();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(urls).toHaveLength(1);
  });

  it('goes on listening when the port refuses an event', async () => {
    const connects: number[] = [];
    let emit: (m: unknown) => void = () => {};
    let disconnect: () => void = () => {};
    const reply = (body: object[]) => ({ ok: true, json: async () => body }) as Response;
    const port: StreamPort = {
      postMessage: (m) => {
        if ((m as { type: string }).type === 'event') throw new Error('disconnected port');
      },
      onMessage: { addListener: (cb) => { emit = cb; } },
      onDisconnect: { addListener: (cb) => { disconnect = cb; } },
    };
    handleStreamPort(port, {
      fetchImpl: (async (_url: string, init: { body: string }) => {
        const { channel } = JSON.parse(init.body)[0] as { channel: string };
        if (channel !== '/meta/connect') return reply([{ channel, clientId: 'c', successful: true }]);
        connects.push(1);
        if (connects.length > 1) return new Promise<Response>(() => {});
        return reply([{ channel: '/event/E__e', data: {} }, { channel, successful: true }]);
      }) as unknown as typeof fetch,
      cookieGet: async () => 'SID',
      senderOrigin: MY,
      isAllowedOrigin: () => true,
    });
    emit({ cmd: 'subscribe', channelPath: '/event/E__e' });
    await new Promise((r) => setTimeout(r, 30));
    disconnect();
    expect(connects).toHaveLength(2);
  });
});
