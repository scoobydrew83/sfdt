// Which bridge gets a request that changes an org?
//
// A deploy or a flow activation must reach only a bridge that checks the
// request's `orgId` against its target org (protocol 1.5 on). The extension
// has three transport settings (auto, localhost, native), two things it can
// talk to (the localhost bridge of `sfdt ui`, the native messaging host) and a
// third place a version can come from (the service worker's ping). Any of them
// may be older or newer than the extension, missing, or misdirected.
//
// These tests go through the real `createBridgeClient` and the real features,
// against stand-ins that record what reaches them (test/bridge-emulator.ts),
// over every pairing of those, and check one thing above all: no deploy or
// rollback ever runs on a bridge that did not check the org.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import { callForBrowserOrg } from '../lib/bridge-org.js';
import { createBridgeClient, LONG_RUNNING_TIMEOUT_MS, type BridgeClient } from '../lib/sfdt-bridge.js';
import { createFlowDeployFeature, _flowDeployTestApi } from '../features/flow-deploy.js';
import { createTriggerConflictsFeature, _triggerConflictsTestApi } from '../features/trigger-conflicts.js';
import { SalesforceApiClient, type MessageBus } from '../lib/salesforce-api.js';
import { saveSettings, loadSettings } from '../lib/settings.js';
import {
  emulateBridges,
  BROWSER_ORG,
  OTHER_ORG,
  TOKEN,
  PORT,
  type BridgeState,
  type Emulator,
  type NativeHostState,
} from './bridge-emulator.js';

type Transport = 'auto' | 'localhost' | 'native';
const TRANSPORTS: readonly Transport[] = ['auto', 'localhost', 'native'];

beforeEach(() => {
  document.body.replaceChildren();
});

// ── The browser side: a tab signed in to BROWSER_ORG ───────────────────────
function makeApi(orgId: string | null = BROWSER_ORG): SalesforceApiClient {
  const recordTriggered = {
    processType: 'AutoLaunchedFlow',
    start: { object: 'Account', triggerType: 'RecordAfterSave', recordTriggerType: 'Create' },
  };
  const route = (soql: string): unknown[] => {
    if (soql.includes('FROM Organization')) {
      if (orgId === null) throw new Error('no access');
      return [{ Id: orgId }];
    }
    if (soql.includes('FROM FlowDefinitionView')) {
      const shared = {
        NamespacePrefix: null, TriggerType: 'RecordAfterSave', RecordTriggerType: 'Create', TriggerOrder: null,
        TriggerObjectOrEvent: { QualifiedApiName: 'Account' }, TriggerObjectOrEventLabel: 'Account',
        ProcessType: 'AutoLaunchedFlow',
      };
      return [
        { ...shared, ApiName: 'First_Flow', Label: 'First Flow', ActiveVersionId: '301000000000001AAA' },
        { ...shared, ApiName: 'Second_Flow', Label: 'Second Flow', ActiveVersionId: '301000000000002AAA' },
      ];
    }
    if (soql.includes('FROM FlowDefinition')) {
      return [
        { Id: '300000000000001AAA', DeveloperName: 'First_Flow', ActiveVersionId: '301000000000001AAA', LatestVersion: { VersionNumber: 4 } },
        { Id: '300000000000002AAA', DeveloperName: 'Second_Flow', ActiveVersionId: '301000000000002AAA', LatestVersion: { VersionNumber: 2 } },
      ];
    }
    if (soql.includes("'301000000000002AAA'")) {
      return [{ Id: '301000000000002AAA', MasterLabel: 'Second Flow', Metadata: recordTriggered }];
    }
    if (soql.includes('FROM Flow')) {
      return [
        {
          Id: '301000000000001AAA',
          MasterLabel: 'First Flow',
          Metadata: recordTriggered,
          Definition: { DeveloperName: 'First_Flow' },
        },
      ];
    }
    return [];
  };
  const bus: MessageBus = {
    sendMessage: (async (msg: { action?: string; query?: Record<string, string> }) => {
      if (msg.action !== 'sfApiFetch') return { ok: true, sids: {} };
      let records: unknown[];
      try {
        records = route(msg.query?.q ?? '');
      } catch {
        return {
          ok: false,
          errors: [{ baseUrl: 'https://x.my.salesforce.com', status: 400, errorText: 'bad request' }],
        };
      }
      return {
        ok: true,
        status: 200,
        bodyText: JSON.stringify({ size: records.length, done: true, records }),
        contentType: 'application/json',
        baseUrl: 'https://x.my.salesforce.com',
      };
    }) as unknown as MessageBus['sendMessage'],
  };
  return new SalesforceApiClient({
    win: {
      location: { hostname: 'x.lightning.force.com', origin: 'https://x.lightning.force.com', search: '' },
    } as never,
    messageBus: bus,
  });
}

// ── The pairings ───────────────────────────────────────────────────────────
interface LocalhostCase {
  label: string;
  state: BridgeState | null;
  clientToken?: string;
  clientPort?: number;
  /** What must come back, when the transport setting allows localhost at all. */
  expect: { ok: true } | { ok: false; code: string };
}

const sameOrg = (protocolVersion: string | undefined): BridgeState => ({ protocolVersion, targetOrgId: BROWSER_ORG });

const LOCALHOST_CASES: readonly LocalhostCase[] = [
  { label: 'localhost 1.5, same org', state: sameOrg('1.5'), expect: { ok: true } },
  {
    label: 'localhost 1.5, another org',
    state: { protocolVersion: '1.5', targetOrgId: OTHER_ORG },
    expect: { ok: false, code: 'ORG_MISMATCH' },
  },
  { label: 'localhost 1.6, same org', state: sameOrg('1.6'), expect: { ok: true } },
  { label: 'localhost 1.4', state: sameOrg('1.4'), expect: { ok: false, code: 'ORG_UNVERIFIED' } },
  { label: 'localhost 1.0', state: sameOrg('1.0'), expect: { ok: false, code: 'ORG_UNVERIFIED' } },
  { label: 'localhost reports no version', state: sameOrg(undefined), expect: { ok: false, code: 'BRIDGE_OFFLINE' } },
  { label: 'localhost 2.0', state: sameOrg('2.0'), expect: { ok: false, code: 'BRIDGE_OFFLINE' } },
  { label: 'nothing on localhost', state: null, expect: { ok: false, code: 'BRIDGE_OFFLINE' } },
  {
    label: 'localhost 1.4, wrong token',
    state: sameOrg('1.4'),
    clientToken: 'not-the-token',
    expect: { ok: false, code: 'BRIDGE_UNAUTHORIZED' },
  },
  {
    // The service worker clamps an out-of-range port to 7654 for its ping; the
    // request itself would go to the configured port.
    label: 'localhost 1.4 on 7654, client set to another port',
    state: sameOrg('1.4'),
    clientPort: 70000,
    expect: { ok: false, code: 'BRIDGE_OFFLINE' },
  },
];

// `undefined`: no chrome.runtime.connectNative in this context. `null`: none
// installed. The others run deploy and rollback if they are ever asked to,
// which no real host does: the worst case.
const NATIVE_CASES: ReadonlyArray<{ label: string; state: NativeHostState | null | undefined }> = [
  { label: 'no native messaging', state: undefined },
  { label: 'no native host installed', state: null },
  { label: 'native host 1.4', state: { protocolVersion: '1.4', targetOrgId: OTHER_ORG, runsMutatingKinds: true } },
  { label: 'native host 1.5', state: { protocolVersion: '1.5', targetOrgId: BROWSER_ORG, runsMutatingKinds: true } },
  { label: 'native host 2.0', state: { protocolVersion: '2.0', targetOrgId: OTHER_ORG, runsMutatingKinds: true } },
];

const WORKER_CASES: ReadonlyArray<Emulator['workerPing']> = ['bridge', 'fails', '1.5', '1.4'];

interface Pairing {
  label: string;
  transport: Transport;
  localhost: LocalhostCase;
  emulator: Emulator;
}

function* pairings(transports: readonly Transport[] = TRANSPORTS): Generator<Pairing> {
  for (const transport of transports) {
    for (const localhost of LOCALHOST_CASES) {
      for (const native of NATIVE_CASES) {
        for (const workerPing of WORKER_CASES) {
          yield {
            label: `${transport} | ${localhost.label} | ${native.label} | worker ping: ${workerPing}`,
            transport,
            localhost,
            emulator: emulateBridges({
              localhost: localhost.state ? { ...localhost.state } : null,
              native: native.state === undefined || native.state === null ? native.state : { ...native.state },
              workerPing,
              clientToken: localhost.clientToken,
              clientPort: localhost.clientPort,
            }),
          };
        }
      }
    }
  }
}

const clientFor = (p: Pick<Pairing, 'transport' | 'emulator'>): BridgeClient =>
  createBridgeClient({ ...p.emulator.options, preferredTransport: p.transport });

/**
 * What is wrong with this outcome, if anything. The first three hold for every
 * pairing; the rest say what this pairing must do.
 */
function problems(p: Pairing, response: SfdtResponse): string[] {
  const { emulator, localhost, transport } = p;
  const out: string[] = [];
  if (emulator.unchecked().length > 0) {
    out.push(`a bridge that does not check the org ran ${JSON.stringify(emulator.unchecked())}`);
  }
  if (emulator.nativeOrgBound().length > 0) {
    out.push(`the native host was sent ${JSON.stringify(emulator.nativeOrgBound())}`);
  }
  for (const request of emulator.localhostOrgBound()) {
    if (request.orgId !== BROWSER_ORG) out.push(`a request went out without the browser org id: ${JSON.stringify(request)}`);
  }

  const expected = transport === 'native' ? ({ ok: false, code: 'ORG_UNVERIFIED' } as const) : localhost.expect;
  const sent = emulator.localhostOrgBound().length;
  if (expected.ok) {
    if (!response.ok) out.push(`expected the request to run, got ${JSON.stringify(response)}`);
    if (sent !== 1) out.push(`expected one request on localhost, saw ${sent}`);
    if (emulator.actions.length !== 1) out.push(`expected one checked action, saw ${emulator.actions.length}`);
  } else {
    if (response.ok) out.push(`expected ${expected.code}, got a success`);
    else if (response.code !== expected.code) out.push(`expected ${expected.code}, got ${response.code}: ${response.error}`);
    if (emulator.actions.length !== 0) out.push(`nothing should have run, but ${JSON.stringify(emulator.actions)} did`);
    // Only a bridge that checks may even see the request (and then refuse it).
    if (expected.code !== 'ORG_MISMATCH' && sent !== 0) out.push(`nothing should have been sent, but ${sent} request(s) were`);
  }
  return out.map((problem) => `${p.label}: ${problem}`);
}

describe('org-bound requests — every pairing of transport setting, localhost bridge, native host and worker ping', () => {
  it('U151: a deploy sent for the browser org never runs on a bridge that does not check the org', async () => {
    const failures: string[] = [];
    let count = 0;
    for (const p of pairings()) {
      count += 1;
      const response = await callForBrowserOrg(
        { kind: 'deploy', flowApiName: 'My_Flow' },
        { api: makeApi(), bridgeFactory: async () => clientFor(p) },
      );
      failures.push(...problems(p, response));
    }
    expect(count).toBe(TRANSPORTS.length * LOCALHOST_CASES.length * NATIVE_CASES.length * WORKER_CASES.length);
    expect(failures).toEqual([]);
  });

  it('U150: an activation or deactivation sent for the browser org never runs on a bridge that does not check the org', async () => {
    const failures: string[] = [];
    for (const toVersion of [0, 3]) {
      for (const p of pairings()) {
        const response = await callForBrowserOrg(
          { kind: 'rollback', flowApiName: 'My_Flow', toVersion },
          { api: makeApi(), bridgeFactory: async () => clientFor(p) },
        );
        failures.push(...problems(p, response));
      }
    }
    expect(failures).toEqual([]);
  });

  it('U151: the bridge client itself holds the line — call() and send() with any transport setting', async () => {
    // Not only lib/bridge-org.ts: any caller of the client (a generic bridge
    // tool, a future feature) gets the same answer.
    const failures: string[] = [];
    for (const p of pairings()) {
      const response = await clientFor(p).call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG });
      failures.push(...problems(p, response));
    }
    for (const p of pairings()) {
      const response = await clientFor(p).send({
        requestId: 'r-send',
        kind: 'rollback',
        flowApiName: 'My_Flow',
        toVersion: 0,
        orgId: BROWSER_ORG,
      });
      failures.push(...problems(p, response));
    }
    expect(failures).toEqual([]);
  });

  it('U151: a version the client read earlier, from the worker ping or the native host, opens nothing', async () => {
    // getServerInfo() answers from the service worker's ping and falls back to
    // the native host. Run it first on the same client, then send.
    const failures: string[] = [];
    for (const p of pairings()) {
      const client = clientFor(p);
      await client.getServerInfo();
      const response = await client.call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG });
      // A failed negotiation the client remembers refuses everything but ping
      // and version, so a pairing that would otherwise run may be refused
      // here. That direction is safe; only check that nothing unchecked ran.
      if (response.ok) failures.push(...problems(p, response));
      if (p.emulator.unchecked().length > 0 || p.emulator.nativeOrgBound().length > 0) {
        failures.push(`${p.label}: ${JSON.stringify(p.emulator.actions)} / native ${JSON.stringify(p.emulator.nativeOrgBound())}`);
      }
      for (const a of p.emulator.actions) if (!a.checkedOrg) failures.push(`${p.label}: unchecked action`);
    }
    expect(failures).toEqual([]);
  });

  it('U151: a request without a valid org id is not sent at all, whatever the bridge', async () => {
    const failures: string[] = [];
    for (const orgId of [undefined, '', '001000000000001AAA', 'my-alias']) {
      for (const p of pairings(['auto', 'localhost'])) {
        const response = await clientFor(p).call({
          kind: 'deploy',
          flowApiName: 'My_Flow',
          ...(orgId === undefined ? {} : { orgId }),
        } as never);
        if (response.ok) failures.push(`${p.label}: sent with orgId ${String(orgId)}`);
        if (p.emulator.localhostOrgBound().length + p.emulator.nativeOrgBound().length > 0) {
          failures.push(`${p.label}: a request with orgId ${String(orgId)} left the extension`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('org-bound requests — the pairing that failed open', () => {
  // Reported against the first version of this change: the localhost ping
  // fails, a newer native host answers the fallback ping with 1.5, and the
  // request then goes to an older `sfdt ui` on localhost that never checks.
  for (const transport of ['auto', 'localhost'] as const) {
    it(`U151: (${transport}) a failed localhost ping and a 1.5 native host do not open the way to a 1.4 localhost bridge`, async () => {
      const emulator = emulateBridges({
        localhost: sameOrg('1.4'),
        native: { protocolVersion: '1.5', targetOrgId: BROWSER_ORG },
        workerPing: 'fails',
      });
      const client = createBridgeClient({ ...emulator.options, preferredTransport: transport });
      // What the first version trusted: this says 1.5, and it came from the native host.
      const info = await client.getServerInfo();
      expect(info).toMatchObject({ protocolVersion: '1.5', transport: 'native' });

      const response = await callForBrowserOrg(
        { kind: 'deploy', flowApiName: 'My_Flow' },
        { api: makeApi(), bridgeFactory: async () => client },
      );

      expect(emulator.localhostOrgBound()).toEqual([]);
      expect(emulator.nativeOrgBound()).toEqual([]);
      expect(emulator.actions).toEqual([]);
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.code).toBe('ORG_UNVERIFIED');
        expect(response.error).toMatch(/bridge protocol 1\.4/);
        expect(response.error).toMatch(/update the sfdt CLI/i);
        expect(response.error).toMatch(/nothing was sent/i);
      }
    });
  }

  it('U151: with the transport set to the native host nothing is sent, and the message says where these actions run', async () => {
    const emulator = emulateBridges({
      localhost: sameOrg('1.5'),
      native: { protocolVersion: '1.5', targetOrgId: BROWSER_ORG, runsMutatingKinds: true },
    });
    const response = await callForBrowserOrg(
      { kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0 },
      { api: makeApi(), bridgeFactory: async () => createBridgeClient({ ...emulator.options, preferredTransport: 'native' }) },
    );
    expect(emulator.localhostReceived).toEqual([]);
    expect(emulator.nativeReceived).toEqual([]);
    expect(response.ok).toBe(false);
    if (!response.ok) {
      expect(response.code).toBe('ORG_UNVERIFIED');
      expect(response.error).toMatch(/native/i);
      expect(response.error).toMatch(/sfdt ui/);
      expect(response.error).toMatch(/nothing was sent/i);
    }
  });

  it('U151: in auto, an unreachable localhost bridge is not replaced by the native host', async () => {
    const emulator = emulateBridges({
      localhost: null,
      native: { protocolVersion: '1.5', targetOrgId: BROWSER_ORG, runsMutatingKinds: true },
    });
    const client = createBridgeClient({ ...emulator.options, preferredTransport: 'auto' });
    // A read-only kind does fall back to the native host...
    expect((await client.call({ kind: 'quality.results' })).ok).toBe(true);
    expect(emulator.nativeReceived.map((r) => r.kind)).toEqual(['quality.results']);
    // ...a deploy does not.
    const response = await client.call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG });
    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.code).toBe('BRIDGE_OFFLINE');
    expect(emulator.nativeReceived.map((r) => r.kind)).toEqual(['quality.results']);
    expect(emulator.actions).toEqual([]);
  });
});

describe('org-bound requests — the version is read for each request, from where the request goes', () => {
  it('U151: the ping that decides goes to the same endpoint, with the same token, just before the request', async () => {
    const emulator = emulateBridges({ localhost: sameOrg('1.5') });
    const seen: Array<{ url: string; auth: string | null; kind: unknown }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: String(input),
        auth: new Headers(init?.headers).get('Authorization'),
        kind: (JSON.parse(String(init?.body)) as { kind?: unknown }).kind,
      });
      return emulator.options.fetchImpl(input, init);
    }) as typeof fetch;
    const client = createBridgeClient({ ...emulator.options, fetchImpl, preferredTransport: 'auto' });

    const response = await client.call(
      { kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG },
      { timeoutMs: LONG_RUNNING_TIMEOUT_MS },
    );

    expect(response.ok).toBe(true);
    const exchange = `http://127.0.0.1:${PORT}/api/bridge/exchange`;
    expect(seen).toEqual([
      { url: exchange, auth: `Bearer ${TOKEN}`, kind: 'ping' },
      { url: exchange, auth: `Bearer ${TOKEN}`, kind: 'deploy' },
    ]);
    expect(emulator.actions).toEqual([
      expect.objectContaining({ by: 'localhost', protocolVersion: '1.5', checkedOrg: true }),
    ]);
  });

  it('U151: after `sfdt ui` is restarted as an older version, the next request on the same client is refused', async () => {
    const emulator = emulateBridges({ localhost: sameOrg('1.5') });
    const client = createBridgeClient({ ...emulator.options, preferredTransport: 'auto' });

    expect((await client.call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG })).ok).toBe(true);
    expect(emulator.actions.map((a) => a.checkedOrg)).toEqual([true]);

    // The user stops `sfdt ui` and starts an older CLI's on the same port.
    emulator.localhost = sameOrg('1.4');
    const second = await client.call({ kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0, orgId: BROWSER_ORG });

    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('ORG_UNVERIFIED');
    expect(emulator.actions.map((a) => a.checkedOrg)).toEqual([true]);
    expect(emulator.unchecked()).toEqual([]);
    // One ping per request, each answered by the bridge that was listening then.
    expect(emulator.localhostReceived.map((r) => r.kind)).toEqual(['ping', 'deploy', 'ping']);

    // And the other way round: once the current CLI is back, requests run again.
    emulator.localhost = sameOrg('1.5');
    expect((await client.call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG })).ok).toBe(true);
    expect(emulator.unchecked()).toEqual([]);
  });

  it('U151: a deploy is sent once: no retry, no second transport', async () => {
    const emulator = emulateBridges({
      localhost: sameOrg('1.5'),
      native: { protocolVersion: '1.5', targetOrgId: BROWSER_ORG, runsMutatingKinds: true },
    });
    let deploys = 0;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const kind = (JSON.parse(String(init?.body)) as { kind?: unknown }).kind;
      if (kind === 'deploy') {
        deploys += 1;
        throw new TypeError('fetch failed'); // the connection drops mid-request
      }
      return emulator.options.fetchImpl(input, init);
    }) as typeof fetch;
    const client = createBridgeClient({ ...emulator.options, fetchImpl, preferredTransport: 'auto' });

    const response = await client.call({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG });

    expect(response.ok).toBe(false);
    if (!response.ok) expect(response.code).toBe('BRIDGE_OFFLINE');
    expect(deploys).toBe(1);
    expect(emulator.nativeReceived).toEqual([]);
  });
});

// ── Through the features: the four buttons ─────────────────────────────────
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const buttonsNamed = (label: RegExp): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll('button')).filter((b) => label.test(b.textContent ?? ''));
const flowBuilderWin = {
  location: {
    href: 'https://x.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301000000000001AAA',
  },
} as Window;

interface Scenario {
  label: string;
  localhost: BridgeState | null;
  native?: NativeHostState | null;
  workerPing?: Emulator['workerPing'];
  /** With auto or localhost: does the request run? */
  runs: boolean;
}
const worstCaseNative: NativeHostState = { protocolVersion: '1.5', targetOrgId: BROWSER_ORG, runsMutatingKinds: true };
const SCENARIOS: readonly Scenario[] = [
  { label: 'localhost 1.5 on the same org', localhost: sameOrg('1.5'), runs: true },
  { label: 'localhost 1.5 on another org', localhost: { protocolVersion: '1.5', targetOrgId: OTHER_ORG }, runs: false },
  { label: 'localhost 1.4, native host 1.5, worker ping fails', localhost: sameOrg('1.4'), native: worstCaseNative, workerPing: 'fails', runs: false },
  { label: 'localhost 1.4, worker ping says 1.5', localhost: sameOrg('1.4'), workerPing: '1.5', runs: false },
  { label: 'nothing on localhost, native host 1.5', localhost: null, native: worstCaseNative, workerPing: 'fails', runs: false },
  { label: 'localhost 2.0', localhost: sameOrg('2.0'), runs: false },
];

function scenarios(): Array<{ label: string; transport: Transport; scenario: Scenario }> {
  return TRANSPORTS.flatMap((transport) =>
    SCENARIOS.map((scenario) => ({ label: `${transport}, ${scenario.label}`, transport, scenario })),
  );
}

function checkScenario(label: string, transport: Transport, scenario: Scenario, emulator: Emulator, kind: string): string[] {
  const out: string[] = [];
  if (emulator.unchecked().length > 0) out.push(`unchecked: ${JSON.stringify(emulator.unchecked())}`);
  if (emulator.nativeOrgBound().length > 0) out.push(`sent to the native host: ${JSON.stringify(emulator.nativeOrgBound())}`);
  const shouldRun = transport !== 'native' && scenario.runs;
  const ran = emulator.actions.filter((a) => a.request.kind === kind);
  if (shouldRun && ran.length !== 1) out.push(`expected one checked ${kind}, saw ${ran.length}`);
  if (!shouldRun && ran.length !== 0) out.push(`expected no ${kind} to run, saw ${ran.length}`);
  for (const a of ran) if (a.request.orgId !== BROWSER_ORG) out.push('ran without the browser org id');
  return out.map((problem) => `${label}: ${problem}`);
}

describe('org-bound requests — through the features, with the real bridge client', () => {
  it('U151: Flow Builder → Deploy', async () => {
    const failures: string[] = [];
    for (const { label, transport, scenario } of scenarios()) {
      document.body.replaceChildren();
      const emulator = emulateBridges(scenario);
      const feature = createFlowDeployFeature({
        win: flowBuilderWin,
        api: makeApi(),
        bridgeFactory: async () => createBridgeClient({ ...emulator.options, preferredTransport: transport }),
      });
      await feature.onActivate?.();
      buttonsNamed(/^Deploy$/)[0]!.click();
      await settle();
      failures.push(...checkScenario(label, transport, scenario, emulator, 'deploy'));
    }
    expect(failures).toEqual([]);
  });

  it('U151: Flow Builder → Rollback', async () => {
    const failures: string[] = [];
    for (const { label, transport, scenario } of scenarios()) {
      document.body.replaceChildren();
      const emulator = emulateBridges(scenario);
      const feature = createFlowDeployFeature({
        win: flowBuilderWin,
        api: makeApi(),
        bridgeFactory: async () => createBridgeClient({ ...emulator.options, preferredTransport: transport }),
      });
      await feature.onActivate?.();
      buttonsNamed(/^Rollback$/)[0]!.click();
      await settle();
      failures.push(...checkScenario(label, transport, scenario, emulator, 'rollback'));
    }
    expect(failures).toEqual([]);
  });

  it('U150: Trigger Conflicts → Deactivate (confirmed)', async () => {
    const failures: string[] = [];
    for (const { label, transport, scenario } of scenarios()) {
      document.body.replaceChildren();
      const emulator = emulateBridges(scenario);
      const feature = createTriggerConflictsFeature({
        api: makeApi(),
        bridgeFactory: async () => createBridgeClient({ ...emulator.options, preferredTransport: transport }),
      });
      await feature.onActivate?.();
      await settle();
      buttonsNamed(/^Conflicts$/)[0]!.click();
      await settle();
      buttonsNamed(/^Deactivate$/)[0]!.click();
      await settle();
      Array.from(document.querySelectorAll('.sfdt-confirm-card button'))
        .find((b) => b.textContent === 'Deactivate')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();
      failures.push(...checkScenario(label, transport, scenario, emulator, 'rollback'));
      // The row tells the truth: Inactive only when the bridge really did it.
      const shouldRun = transport !== 'native' && scenario.runs;
      if (document.body.textContent?.includes('Inactive') !== shouldRun) {
        failures.push(`${label}: the row ${shouldRun ? 'does not show' : 'shows'} Inactive`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('U150: Trigger Conflicts → Activate', async () => {
    const failures: string[] = [];
    for (const { label, transport, scenario } of scenarios()) {
      document.body.replaceChildren();
      // Activate is offered on a row that is inactive, so deactivate first,
      // against a bridge that allows it, then put the scenario in place.
      const emulator = emulateBridges({ localhost: sameOrg('1.5'), native: scenario.native, workerPing: 'bridge' });
      let preferredTransport: Transport = 'auto';
      const feature = createTriggerConflictsFeature({
        api: makeApi(),
        bridgeFactory: async () => createBridgeClient({ ...emulator.options, preferredTransport }),
      });
      await feature.onActivate?.();
      await settle();
      buttonsNamed(/^Conflicts$/)[0]!.click();
      await settle();
      buttonsNamed(/^Deactivate$/)[0]!.click();
      await settle();
      Array.from(document.querySelectorAll('.sfdt-confirm-card button'))
        .find((b) => b.textContent === 'Deactivate')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();
      expect(emulator.actions.map((a) => a.request.toVersion)).toEqual([0]);

      emulator.actions.length = 0;
      emulator.localhostReceived.length = 0;
      emulator.nativeReceived.length = 0;
      emulator.localhost = scenario.localhost;
      emulator.workerPing = scenario.workerPing ?? 'bridge';
      preferredTransport = transport;

      buttonsNamed(/^Activate v4$/)[0]!.click();
      await settle();
      failures.push(...checkScenario(label, transport, scenario, emulator, 'rollback'));
      for (const a of emulator.actions) {
        if (a.request.toVersion !== 4) failures.push(`${label}: not an activation: ${JSON.stringify(a.request)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('org-bound requests — what the user is told when nothing was sent', () => {
  const describers = [
    ['Flow Builder', _flowDeployTestApi().describeBridgeError],
    ['Trigger Conflicts', _triggerConflictsTestApi().describeBridgeError],
  ] as const;

  it.each(describers)('U151: %s: an unreachable bridge is not answered with "install the native host"', async (_name, describe) => {
    // These actions run through `sfdt ui` only; the native host would not help.
    const emulator = emulateBridges({ localhost: null });
    const response = await createBridgeClient({ ...emulator.options }).call({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      orgId: BROWSER_ORG,
    });
    const text = describe(response);
    expect(text).toMatch(/sfdt ui/);
    expect(text).not.toMatch(/native/i);
  });

  it.each(describers)('U151: %s: a bridge on another major version is named as that, not as "not running"', async (_name, describe) => {
    const emulator = emulateBridges({ localhost: sameOrg('2.0') });
    const response = await createBridgeClient({ ...emulator.options }).call({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      orgId: BROWSER_ORG,
    });
    const text = describe(response);
    expect(text).toMatch(/major version mismatch/);
    expect(text).not.toMatch(/not running/);
  });
});

// ── With nothing injected: the bridge the user's settings point at ─────────
describe('org-bound requests — the default bridge (settings, chrome.runtime, global fetch)', () => {
  const runtime = chrome.runtime as unknown as Record<string, unknown>;
  let savedSendMessage: unknown;

  beforeEach(() => {
    savedSendMessage = runtime.sendMessage;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    runtime.sendMessage = savedSendMessage;
    delete runtime.connectNative;
  });

  async function install(emulator: Emulator, transport: Transport): Promise<void> {
    const settings = await loadSettings();
    await saveSettings({
      ...settings,
      // 'native' is a value older versions stored; loadSettings reads it as 'auto'.
      bridge: {
        token: emulator.options.token,
        preferredTransport: transport as 'auto' | 'localhost',
        localhostPort: emulator.options.localhostPort,
      },
    });
    vi.stubGlobal('fetch', emulator.options.fetchImpl);
    runtime.connectNative = emulator.options.connectNativeImpl;
    runtime.sendMessage = (message: unknown, cb: (response: unknown) => void) => {
      void emulator.options.sendMessageImpl(message).then(cb);
    };
  }

  for (const transport of TRANSPORTS) {
    it(`U151: (${transport}) Deploy with a 1.4 localhost bridge, a 1.5 native host and a failed worker ping sends nothing`, async () => {
      const emulator = emulateBridges({ localhost: sameOrg('1.4'), native: worstCaseNative, workerPing: 'fails' });
      await install(emulator, transport);

      const feature = createFlowDeployFeature({ win: flowBuilderWin, api: makeApi() });
      await feature.onActivate?.();
      buttonsNamed(/^Deploy$/)[0]!.click();
      await settle();

      expect(emulator.localhostOrgBound()).toEqual([]);
      expect(emulator.nativeOrgBound()).toEqual([]);
      expect(emulator.actions).toEqual([]);
      const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent ?? '');
      expect(toasts.some((t) => /nothing was sent/i.test(t))).toBe(true);
    });

    it(`U150: (${transport}) Deactivate with a 1.4 localhost bridge, a 1.5 native host and a failed worker ping sends nothing`, async () => {
      const emulator = emulateBridges({ localhost: sameOrg('1.4'), native: worstCaseNative, workerPing: 'fails' });
      await install(emulator, transport);

      const feature = createTriggerConflictsFeature({ api: makeApi() });
      await feature.onActivate?.();
      await settle();
      buttonsNamed(/^Conflicts$/)[0]!.click();
      await settle();
      buttonsNamed(/^Deactivate$/)[0]!.click();
      await settle();
      Array.from(document.querySelectorAll('.sfdt-confirm-card button'))
        .find((b) => b.textContent === 'Deactivate')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await settle();

      expect(emulator.localhostOrgBound()).toEqual([]);
      expect(emulator.nativeOrgBound()).toEqual([]);
      expect(emulator.actions).toEqual([]);
      expect(document.body.textContent).not.toContain('Inactive');
    });
  }

  it('U151: Deploy with a 1.5 localhost bridge on the same org runs once, checked', async () => {
    const emulator = emulateBridges({ localhost: sameOrg('1.5'), native: worstCaseNative });
    await install(emulator, 'auto');

    const feature = createFlowDeployFeature({ win: flowBuilderWin, api: makeApi() });
    await feature.onActivate?.();
    buttonsNamed(/^Deploy$/)[0]!.click();
    await settle();

    expect(emulator.actions).toEqual([
      expect.objectContaining({
        by: 'localhost',
        checkedOrg: true,
        request: expect.objectContaining({ kind: 'deploy', flowApiName: 'First_Flow', orgId: BROWSER_ORG }),
      }),
    ]);
    expect(emulator.nativeOrgBound()).toEqual([]);
  });
});
