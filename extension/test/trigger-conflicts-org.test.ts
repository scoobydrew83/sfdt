import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import { createTriggerConflictsFeature } from '../features/trigger-conflicts.js';
import type { OrgBoundBridge } from '../lib/bridge-org.js';
import { createBridgeClient } from '../lib/sfdt-bridge.js';
import { SalesforceApiClient, type MessageBus } from '../lib/salesforce-api.js';
import { loadSettings, saveSettings } from '../lib/settings.js';

const BROWSER_ORG = '00D000000000001AAA';

beforeEach(() => {
  document.body.replaceChildren();
});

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
    if (soql.includes("'301000000000001AAA'")) {
      return [{ Id: '301000000000001AAA', MasterLabel: 'First Flow', Metadata: recordTriggered }];
    }
    if (soql.includes("'301000000000002AAA'")) {
      return [{ Id: '301000000000002AAA', MasterLabel: 'Second Flow', Metadata: recordTriggered }];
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

function makeBridge(
  opts: { respond?: () => SfdtResponse } = {},
): { bridge: OrgBoundBridge; requests: Array<Record<string, unknown>> } {
  const requests: Array<Record<string, unknown>> = [];
  return {
    requests,
    bridge: {
      async call(request) {
        requests.push(request as Record<string, unknown>);
        return opts.respond?.() ?? { ok: true, requestId: 'r', data: { status: 'Succeeded' } };
      },
    },
  };
}

const BRIDGE_TOKEN = 'test-bridge-token';

/**
 * A stand-in for `sfdt ui` on localhost, as a `fetch`: it answers a ping with
 * the given protocol version and records every other request it is sent.
 */
function localhostBridge(protocolVersion: string): {
  fetchImpl: typeof fetch;
  requests: Array<Record<string, unknown>>;
} {
  const requests: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const body =
      request.kind === 'ping'
        ? { pong: true, serverVersion: '0.0.0', protocolVersion, transport: 'localhost' }
        : { status: 'Succeeded' };
    if (request.kind !== 'ping') requests.push(request);
    return new Response(JSON.stringify({ ok: true, requestId: request.requestId, data: body }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const buttons = (label: RegExp): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll('button')).filter((b) => label.test(b.textContent ?? ''));
/** Activate and Deactivate are in the panel's Conflicts view; it opens on the list. */
const showConflicts = async (): Promise<void> => {
  buttons(/^Conflicts$/)[0]!.click();
  await settle();
};
/** The row buttons of the first flow in the group (rows are in DeveloperName order). */
const rowDeactivate = (): HTMLButtonElement => buttons(/^Deactivate$/)[0]!;
const confirmCard = (): HTMLElement | null => document.querySelector('.sfdt-confirm-card');
const confirmButton = (label: string): HTMLButtonElement =>
  Array.from(confirmCard()!.querySelectorAll('button')).find((b) => b.textContent === label)!;

async function open(
  bridge: OrgBoundBridge,
  api: SalesforceApiClient = makeApi(),
): Promise<void> {
  const feature = createTriggerConflictsFeature({ api, bridgeFactory: async () => bridge });
  await feature.onActivate?.();
  await settle();
  await showConflicts();
  expect(buttons(/^Deactivate$/)).toHaveLength(2);
}

describe('extension/features/trigger-conflicts — which org, and are you sure', () => {
  it('U150: Deactivate asks for confirmation and sends nothing until it is given', async () => {
    const fake = makeBridge();
    await open(fake.bridge);

    rowDeactivate().click();
    await settle();

    const card = confirmCard();
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('First Flow');
    expect(card!.textContent).toMatch(/stops running/i);
    expect(fake.requests).toHaveLength(0);
    expect(rowDeactivate().disabled).toBe(false);
  });

  it('U150: cancelling the confirmation sends nothing and leaves the flow active', async () => {
    const fake = makeBridge();
    await open(fake.bridge);

    rowDeactivate().click();
    await settle();
    confirmButton('Cancel').click();
    await settle();

    expect(confirmCard()).toBeNull();
    expect(fake.requests).toHaveLength(0);
    expect(rowDeactivate().disabled).toBe(false);
    expect(document.body.textContent).not.toContain('Inactive');
  });

  it('U150: a confirmed Deactivate sends the browser org id with the request', async () => {
    const fake = makeBridge();
    await open(fake.bridge);

    rowDeactivate().click();
    await settle();
    confirmButton('Deactivate').click();
    await settle();

    expect(fake.requests).toEqual([
      { kind: 'rollback', flowApiName: 'First_Flow', toVersion: 0, orgId: BROWSER_ORG },
    ]);
    expect(document.body.textContent).toContain('Inactive');
  });

  it('U150: Activate sends the browser org id with the request', async () => {
    const fake = makeBridge();
    await open(fake.bridge);

    rowDeactivate().click();
    await settle();
    confirmButton('Deactivate').click();
    await settle();
    buttons(/^Activate v4$/)[0]!.click();
    await settle();

    expect(fake.requests[1]).toEqual({
      kind: 'rollback',
      flowApiName: 'First_Flow',
      toVersion: 4,
      orgId: BROWSER_ORG,
    });
    expect(confirmCard()).toBeNull();
  });

  it('U150: when the bridge targets another org the flow stays as it was and the reason is shown', async () => {
    const reason =
      'The org open in the browser (00D000000000001) is not the org sfdt would act on: "prod" is org 00D000000000002. Nothing was changed.';
    const fake = makeBridge({
      respond: () => ({ ok: false, requestId: 'r', error: reason, code: 'ORG_MISMATCH' }),
    });
    await open(fake.bridge);

    rowDeactivate().click();
    await settle();
    confirmButton('Deactivate').click();
    await settle();

    expect(fake.requests[0]!.orgId).toBe(BROWSER_ORG);
    expect(document.body.textContent).not.toContain('Inactive');
    expect(rowDeactivate().disabled).toBe(false);
    const status = Array.from(document.querySelectorAll('span')).find((el) => el.title === reason);
    expect(status?.textContent).toBe('Failed');
    const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent ?? '');
    expect(toasts.some((t) => t.includes(reason))).toBe(true);
  });

  it('U150: sends nothing when the browser org id cannot be read', async () => {
    const fake = makeBridge();
    await open(fake.bridge, makeApi(null));

    rowDeactivate().click();
    await settle();
    confirmButton('Deactivate').click();
    await settle();

    expect(fake.requests).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Inactive');
    const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent ?? '');
    expect(toasts.some((t) => /nothing was sent/i.test(t))).toBe(true);
  });

  it('U150: sends nothing to a bridge that would not check the org (protocol 1.4)', async () => {
    const old = localhostBridge('1.4');
    await open(createBridgeClient({ token: BRIDGE_TOKEN, fetchImpl: old.fetchImpl }));

    rowDeactivate().click();
    await settle();
    confirmButton('Deactivate').click();
    await settle();

    expect(old.requests).toHaveLength(0);
    expect(document.body.textContent).not.toContain('Inactive');
    const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent ?? '');
    expect(toasts.some((t) => /update the sfdt CLI/i.test(t))).toBe(true);
  });
});

describe('extension/features/trigger-conflicts — Activate, through the bridge client the feature builds', () => {
  let bridge: ReturnType<typeof localhostBridge>;

  beforeEach(async () => {
    bridge = localhostBridge('1.5');
    vi.stubGlobal('fetch', bridge.fetchImpl);
    const settings = await loadSettings();
    await saveSettings({
      ...settings,
      bridge: { token: BRIDGE_TOKEN, preferredTransport: 'localhost', localhostPort: 7654 },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function openFeature(): Promise<void> {
    const feature = createTriggerConflictsFeature({ api: makeApi() });
    await feature.onActivate?.();
    await settle();
    await showConflicts();
    expect(buttons(/^Activate v4$/)).toHaveLength(1);
  }

  it('U150: Activate sends the browser org id to the bridge', async () => {
    await openFeature();

    const activate = buttons(/^Activate v4$/)[0]!;
    activate.disabled = false;
    activate.click();
    await settle();

    expect(bridge.requests).toHaveLength(1);
    expect(bridge.requests[0]).toMatchObject({ kind: 'rollback', flowApiName: 'First_Flow', toVersion: 4 });
    expect(bridge.requests[0]!.orgId).toBe(BROWSER_ORG);
  });

  it('U150: Deactivate then Activate, as a user reaches it: both requests name the browser org', async () => {
    await openFeature();

    rowDeactivate().click();
    await settle();
    Array.from(confirmCard()?.querySelectorAll('button') ?? [])
      .find((b) => b.textContent === 'Deactivate')
      ?.click();
    await settle();
    buttons(/^Activate v4$/)[0]!.click();
    await settle();

    const activation = bridge.requests.find((r) => r.toVersion === 4);
    expect(activation).toBeDefined();
    expect(activation!.orgId).toBe(BROWSER_ORG);
    expect(bridge.requests.map((r) => [r.toVersion, r.orgId])).toEqual([
      [0, BROWSER_ORG],
      [4, BROWSER_ORG],
    ]);
  });
});
