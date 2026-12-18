import { describe, it, expect, vi, afterEach } from 'vitest';
import { expectedGaApiVersion } from '@sfdt/flow-core';
import { SF_API_VERSION, currentApiVersion, setSessionApiVersion } from '../lib/api-version.js';
import {
  SalesforceApiClient,
  configureSalesforceApi,
  getSalesforceApi,
  resolveSessionApiVersion,
  _resetSalesforceApiSingletonForTests,
  type MessageBus,
} from '../lib/salesforce-api.js';
import type { SfApiFetchResponse } from '../lib/sf-api-proxy.js';
import { traceFlagCollectionEndpoint } from '../features/trace-flags.js';
import { handleStreamPort } from '../lib/sf-stream-worker.js';
import { createSchemaBrowserFeature } from '../features/schema-browser.js';
import { createMetadataRetrieveFeature } from '../features/metadata-retrieve.js';
import { createRestExploreFeature } from '../features/rest-explore.js';

// The shape of Salesforce's unversioned `/services/data` resource ("List
// Available REST API Versions"): one entry per version the org serves. This org
// is on a preview release, one version past GA.
const GA = expectedGaApiVersion(new Date());
// The baseline every client uses before the org answers: the release before
// GA, which every production org serves on any date (GA moves on the 1st of
// February, June and October; Salesforce upgrades production instances over
// several release weekends, some of them later).
const BASELINE = GA - 1;
const ORG_MAX = GA + 1;
const VERSION_LIST = [
  { label: 'Older release', url: `/services/data/v${GA - 1}.0`, version: `${GA - 1}.0` },
  { label: 'GA release', url: `/services/data/v${GA}.0`, version: `${GA}.0` },
  { label: 'Preview release', url: `/services/data/v${ORG_MAX}.0`, version: `${ORG_MAX}.0` },
];

function soapOk(method: string): SfApiFetchResponse {
  return {
    ok: true,
    status: 200,
    bodyText:
      `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soapenv:Body><${method}Response><result/></${method}Response></soapenv:Body></soapenv:Envelope>`,
    contentType: 'text/xml',
    baseUrl: 'https://example.my.salesforce.com',
  };
}

// Answers `/services/data` with VERSION_LIST (or a failure) and anything else
// with a SOAP describeMetadata reply. Records every proxied endpoint.
function makeBus(opts: { versionsOk?: boolean } = {}): MessageBus & { endpoints: string[] } {
  const endpoints: string[] = [];
  return {
    endpoints,
    sendMessage: vi.fn(async (msg: { action?: string; endpoint?: string }) => {
      if (msg.action !== 'sfApiFetch') return null;
      endpoints.push(String(msg.endpoint));
      if (msg.endpoint === '/services/data') {
        if (opts.versionsOk === false) {
          return { ok: false, errors: [{ host: 'https://example.my.salesforce.com', status: 500, errorText: 'boom' }] };
        }
        return {
          ok: true,
          status: 200,
          bodyText: JSON.stringify(VERSION_LIST),
          contentType: 'application/json',
          baseUrl: 'https://example.my.salesforce.com',
        };
      }
      return soapOk('describeMetadata');
    }) as unknown as MessageBus['sendMessage'],
  };
}

const win = { location: { href: 'https://example.lightning.force.com/x', search: '' } } as unknown as Window;

afterEach(() => {
  _resetSalesforceApiSingletonForTests();
  vi.useRealTimers();
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function versionList(max: number): Array<{ label: string; url: string; version: string }> {
  return [max - 2, max - 1, max].map((v) => ({ label: `API ${v}`, url: `/services/data/v${v}.0`, version: `${v}.0` }));
}

// A bus whose `/services/data` answer waits for `gate` and reports `max` as the
// org's highest version; every other call answers an empty query result.
function gatedBus(gate: Promise<void>, max: number): MessageBus & { endpoints: string[] } {
  const endpoints: string[] = [];
  return {
    endpoints,
    sendMessage: vi.fn(async (msg: { action?: string; endpoint?: string }) => {
      if (msg.action !== 'sfApiFetch') return null;
      endpoints.push(String(msg.endpoint));
      const body = msg.endpoint === '/services/data' ? (await gate, versionList(max)) : { totalSize: 0, done: true, records: [] };
      return {
        ok: true,
        status: 200,
        bodyText: JSON.stringify(body),
        contentType: 'application/json',
        baseUrl: 'https://example.my.salesforce.com',
      };
    }) as unknown as MessageBus['sendMessage'],
  };
}

function versionsAbove(endpoints: string[], max: number): string[] {
  return endpoints.filter((e) => {
    const m = /\/(?:services\/data\/v|Soap\/[a-zA-Z]\/)(\d+)\.\d/.exec(e);
    return m !== null && Number(m[1]) > max;
  });
}

describe('extension API version', () => {
  it('U135: the baseline is the release before GA, not v62.0', () => {
    expect(SF_API_VERSION).toBe(`v${BASELINE}.0`);
    expect(SF_API_VERSION).not.toBe('v62.0');
    // Before the org has answered, every client and feature uses the baseline.
    expect(new SalesforceApiClient({ win, messageBus: makeBus() }).apiVersion).toBe(`v${BASELINE}.0`);
    expect(currentApiVersion()).toBe(`v${BASELINE}.0`);
  });

  it('U135: in a release rollout window no call goes above the version the org serves, before or after the read', async () => {
    // 2027-02-05: Spring '27 (69.0) is GA by the calendar, but this production
    // org has not been upgraded yet and serves 68.0 at most.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-02-05T12:00:00Z'));
    vi.resetModules();
    const ver = await import('../lib/api-version.js');
    const sf = await import('../lib/salesforce-api.js');
    try {
      const gate = deferred();
      const bus = gatedBus(gate.promise, 68);
      const api = new sf.SalesforceApiClient({ win, messageBus: bus });
      const read = sf.resolveSessionApiVersion(api);
      // Page-load calls go out before the version read answers.
      await api.query('SELECT Id FROM Account');
      await api.toolingQuery('SELECT Id FROM ApexClass');
      await api.apiSoap('Metadata', 'describeMetadata', {}, { mutating: false }).catch(() => undefined);
      gate.resolve();
      await read;
      expect(ver.currentApiVersion()).toBe('v68.0');
      await api.query('SELECT Id FROM Account');
      expect(bus.endpoints).toContain('/services/data/v68.0/query');
      expect(versionsAbove(bus.endpoints, 68)).toEqual([]);
    } finally {
      sf._resetSalesforceApiSingletonForTests();
    }
  });

  it("U146: a late answer for the previous org does not overwrite the new org's version", async () => {
    const gateA = deferred();
    const gateB = deferred();
    configureSalesforceApi({ targetOrigin: 'https://a.my.salesforce.com' });
    const apiA = new SalesforceApiClient({ win, messageBus: gatedBus(gateA.promise, GA + 2), targetOrigin: 'https://a.my.salesforce.com' });
    const readA = resolveSessionApiVersion(apiA);

    // Org switch while org A's read is still pending.
    configureSalesforceApi({ targetOrigin: 'https://b.my.salesforce.com' });
    const busB = gatedBus(gateB.promise, GA);
    const apiB = new SalesforceApiClient({ win, messageBus: busB, targetOrigin: 'https://b.my.salesforce.com' });
    const readB = resolveSessionApiVersion(apiB);
    gateB.resolve();
    await expect(readB).resolves.toBe(`v${GA}.0`);

    gateA.resolve();
    await readA;
    expect(apiB.apiVersion).toBe(`v${GA}.0`);
    expect(getSalesforceApi().apiVersion).toBe(`v${GA}.0`);
    await apiB.query('SELECT Id FROM Account');
    expect(busB.endpoints.at(-1)).toBe(`/services/data/v${GA}.0/query`);
  });

  it('U146: a failed version read is retried on a later API call', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    let versionsOk = false;
    const endpoints: string[] = [];
    const bus: MessageBus = {
      sendMessage: vi.fn(async (msg: { action?: string; endpoint?: string }) => {
        if (msg.action !== 'sfApiFetch') return null;
        endpoints.push(String(msg.endpoint));
        if (msg.endpoint === '/services/data' && !versionsOk) {
          return { ok: false, errors: [{ host: 'https://example.my.salesforce.com', status: 503, errorText: 'unavailable' }] };
        }
        const body = msg.endpoint === '/services/data' ? VERSION_LIST : { totalSize: 0, done: true, records: [] };
        return { ok: true, status: 200, bodyText: JSON.stringify(body), contentType: 'application/json', baseUrl: 'https://example.my.salesforce.com' };
      }) as unknown as MessageBus['sendMessage'],
    };
    const api = new SalesforceApiClient({ win, messageBus: bus });
    await expect(resolveSessionApiVersion(api)).resolves.toBe(`v${BASELINE}.0`);
    const reads = () => endpoints.filter((e) => e === '/services/data').length;
    expect(reads()).toBe(1);

    // The org recovers. A call right after the failure does not hammer the list...
    versionsOk = true;
    await api.query('SELECT Id FROM Account');
    expect(reads()).toBe(1);

    // ...a later one reads it again, and calls after that use the org's version.
    vi.setSystemTime(new Date('2026-12-18T12:01:00Z'));
    await api.query('SELECT Id FROM Account');
    // The retried read runs in the background; let it answer.
    await new Promise((r) => setTimeout(r, 0));
    expect(reads()).toBe(2);
    expect(api.apiVersion).toBe(`v${ORG_MAX}.0`);
    await api.query('SELECT Id FROM Account');
    expect(endpoints.at(-1)).toBe(`/services/data/v${ORG_MAX}.0/query`);
    // Once read, the version is not read again.
    await api.query('SELECT Id FROM Account');
    expect(reads()).toBe(2);
  });

  it("U146: reads the org's highest version from /services/data once per session and caches it", async () => {
    const bus = makeBus();
    const api = new SalesforceApiClient({ win, messageBus: bus });
    await expect(resolveSessionApiVersion(api)).resolves.toBe(`v${ORG_MAX}.0`);
    await expect(resolveSessionApiVersion(api)).resolves.toBe(`v${ORG_MAX}.0`);
    expect(bus.endpoints.filter((e) => e === '/services/data')).toHaveLength(1);
    expect(api.apiVersion).toBe(`v${ORG_MAX}.0`);
    expect(getSalesforceApi().apiVersion).toBe(`v${ORG_MAX}.0`);
    // An explicit version still wins.
    expect(new SalesforceApiClient({ win, messageBus: bus, apiVersion: 'v60.0' }).apiVersion).toBe('v60.0');

    // A new org (org switcher) is a new session: back to the baseline until it answers.
    configureSalesforceApi({ targetOrigin: 'https://other.my.salesforce.com' });
    expect(getSalesforceApi().apiVersion).toBe(`v${BASELINE}.0`);
  });

  it('U146: keeps the baseline when the version list cannot be read, and tries again later', async () => {
    const failing = makeBus({ versionsOk: false });
    const api = new SalesforceApiClient({ win, messageBus: failing });
    await expect(resolveSessionApiVersion(api)).resolves.toBe(`v${BASELINE}.0`);
    expect(api.apiVersion).toBe(`v${BASELINE}.0`);

    const working = makeBus();
    await expect(
      resolveSessionApiVersion(new SalesforceApiClient({ win, messageBus: working })),
    ).resolves.toBe(`v${ORG_MAX}.0`);
  });

  it("U191: features build their REST paths with the session's org version", async () => {
    expect(traceFlagCollectionEndpoint()).toBe(`/services/data/v${BASELINE}.0/tooling/sobjects/TraceFlag`);
    await resolveSessionApiVersion(new SalesforceApiClient({ win, messageBus: makeBus() }));
    expect(traceFlagCollectionEndpoint()).toBe(`/services/data/v${ORG_MAX}.0/tooling/sobjects/TraceFlag`);
  });

  it('U191: the streaming worker connects CometD at the version the page sends', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      return { ok: true, json: async () => [{ channel: '/meta/handshake', successful: false, error: 'stop' }] } as Response;
    });
    let listener: ((m: unknown) => void) | null = null;
    handleStreamPort(
      {
        postMessage: () => {},
        onMessage: { addListener: (cb) => { listener = cb; } },
        onDisconnect: { addListener: () => {} },
      },
      {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        cookieGet: async () => '<SID>',
        senderOrigin: 'https://example.my.salesforce.com',
        isAllowedOrigin: () => true,
      },
    );
    listener!({ cmd: 'subscribe', channelPath: '/event/E__e', apiVersion: `v${ORG_MAX}.0` });
    await new Promise((r) => setTimeout(r, 20));
    expect(urls[0]).toBe(`https://example.my.salesforce.com/cometd/${ORG_MAX}.0`);
  });

  it("U046: SOAP calls use the org's current version (bare), not 62.0", async () => {
    const bus = makeBus();
    const api = new SalesforceApiClient({ win, messageBus: bus });
    await api.apiSoap('Metadata', 'describeMetadata', {}, { mutating: false });
    expect(bus.endpoints.at(-1)).toMatch(new RegExp(`^/services/Soap/m/${BASELINE}\\.0\\?`));

    await resolveSessionApiVersion(api);
    await api.apiSoap('Metadata', 'describeMetadata', {}, { mutating: false });
    expect(bus.endpoints.at(-1)).toMatch(new RegExp(`^/services/Soap/m/${ORG_MAX}\\.0\\?`));
    expect(bus.endpoints.join(' ')).not.toContain('62.0');
  });
});

describe('extension API version labels', () => {
  const tick = async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  function apiLines(): string[] {
    return Array.from(document.querySelectorAll('span'))
      .map((s) => s.textContent ?? '')
      .filter((t) => t.startsWith('Salesforce API '));
  }

  it('U191: the Schema Browser and Metadata Retrieve status lines follow the session read', async () => {
    const schemaApi = {
      apiVersion: `v${BASELINE}.0`,
      orgOrigin: 'https://labels.my.salesforce.com',
      apiGet: vi.fn(async (endpoint: string) => (endpoint.endsWith('/sobjects/') ? { sobjects: [] } : {})),
      query: vi.fn(),
      toolingQuery: vi.fn(),
      apiRequest: vi.fn(),
    } as unknown as SalesforceApiClient;
    const schema = createSchemaBrowserFeature({
      win: { location: { href: 'https://labels.lightning.force.com/lightning/setup/SetupOneHome/home' } } as unknown as Window,
      api: schemaApi,
    });
    await schema.onActivate!();
    const metadataApi = {
      apiVersion: `v${BASELINE}.0`,
      apiSoap: vi.fn(async () => ({ metadataObjects: [] })),
    } as unknown as SalesforceApiClient;
    const metadata = createMetadataRetrieveFeature({ api: metadataApi });
    await metadata.onActivate?.();
    await tick();
    expect(apiLines()).toEqual([`Salesforce API v${BASELINE}.0`, `Salesforce API v${BASELINE}.0`]);

    // The session read answers after the tools have mounted.
    setSessionApiVersion(ORG_MAX);
    expect(apiLines()).toEqual([`Salesforce API v${ORG_MAX}.0`, `Salesforce API v${ORG_MAX}.0`]);
  });

  it("U191: the REST Explorer's default path follows the session read until the user edits it", async () => {
    const api = { rawRequest: vi.fn() } as unknown as SalesforceApiClient;
    window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/SetupOneHome/home');
    const rest = createRestExploreFeature({ api, skipDestructiveConfirm: true });
    await rest.onActivate?.();
    await tick();
    const path = document.querySelector('input[type="text"]') as HTMLInputElement;
    expect(path.value).toBe(`/services/data/v${BASELINE}.0/`);

    setSessionApiVersion(ORG_MAX);
    expect(path.value).toBe(`/services/data/v${ORG_MAX}.0/`);
    expect(path.placeholder).toBe(`/services/data/v${ORG_MAX}.0/sobjects/Account/describe`);

    // A path the user typed is theirs: a later version change leaves it alone.
    path.value = '/services/data/v60.0/limits/';
    setSessionApiVersion(ORG_MAX + 1);
    expect(path.value).toBe('/services/data/v60.0/limits/');
  });
});
