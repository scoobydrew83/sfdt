import { describe, it, expect, beforeEach } from 'vitest';
import type { SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import { callForBrowserOrg, readBrowserOrgId, type OrgBoundBridge } from '../lib/bridge-org.js';
import { createBridgeClient, LONG_RUNNING_TIMEOUT_MS } from '../lib/sfdt-bridge.js';
import { createFlowDeployFeature, _flowDeployTestApi } from '../features/flow-deploy.js';
import { SalesforceApiClient, type MessageBus } from '../lib/salesforce-api.js';
import { emulateBridges, type Emulator } from './bridge-emulator.js';
import { FEATURE_ICONS } from '../lib/feature-icons.js';
import featureManifests from '../lib/feature-manifests.json';

const BROWSER_ORG = '00D000000000001AAA';

beforeEach(() => {
  document.body.replaceChildren();
});

interface FakeBridge {
  bridge: OrgBoundBridge;
  calls: Array<{ request: Record<string, unknown>; options: unknown }>;
}

function makeBridge(opts: { respond?: (request: Record<string, unknown>) => SfdtResponse } = {}): FakeBridge {
  const out: FakeBridge = {
    calls: [],
    bridge: {
      async call(request, options) {
        out.calls.push({ request: request as Record<string, unknown>, options });
        return (
          opts.respond?.(request as Record<string, unknown>) ?? {
            ok: true,
            requestId: 'r',
            data: { status: 'Succeeded', summary: 'done' },
          }
        );
      },
    },
  };
  return out;
}

/** The real bridge client, talking to a localhost bridge of the given protocol version (null: none). */
function realBridge(protocolVersion: string | null): { emulator: Emulator; factory: () => Promise<OrgBoundBridge> } {
  const emulator = emulateBridges({
    localhost: protocolVersion === null ? null : { protocolVersion, targetOrgId: BROWSER_ORG },
  });
  return { emulator, factory: async () => createBridgeClient({ ...emulator.options }) };
}

function makeRoutedApi(route: (soql: string) => unknown[]): SalesforceApiClient {
  const bus: MessageBus = {
    sendMessage: (async (msg: { action?: string; query?: Record<string, string> }) => {
      if (msg.action !== 'sfApiFetch') return { ok: true, sids: {} };
      const soql = msg.query?.q ?? '';
      let records: unknown[];
      try {
        records = route(soql);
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

const orgApi = (orgId: string | null = BROWSER_ORG): SalesforceApiClient =>
  makeRoutedApi((soql) => {
    if (soql.includes('FROM Organization')) {
      if (orgId === null) throw new Error('no access');
      return [{ Id: orgId }];
    }
    if (soql.includes('FROM Flow')) {
      return [{ Id: '301000000000001AAA', Definition: { DeveloperName: 'My_Flow' } }];
    }
    return [];
  });

describe('extension/lib/bridge-org', () => {
  it('U151: readBrowserOrgId returns the id of the org the tab is signed in to', async () => {
    expect(await readBrowserOrgId(orgApi())).toBe(BROWSER_ORG);
  });

  it('U151: readBrowserOrgId returns null when the id cannot be read or is not an org id', async () => {
    expect(await readBrowserOrgId(orgApi(null))).toBeNull();
    expect(await readBrowserOrgId(orgApi('001000000000001AAA'))).toBeNull();
    expect(await readBrowserOrgId(makeRoutedApi(() => []))).toBeNull();
  });

  it('U151: a deploy request carries the browser org id', async () => {
    const fake = makeBridge();
    const res = await callForBrowserOrg(
      { kind: 'deploy', flowApiName: 'My_Flow' },
      { api: orgApi(), bridgeFactory: async () => fake.bridge },
    );
    expect(res.ok).toBe(true);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.request).toEqual({ kind: 'deploy', flowApiName: 'My_Flow', orgId: BROWSER_ORG });
    expect(fake.calls[0]!.options).toEqual({ timeoutMs: LONG_RUNNING_TIMEOUT_MS });
  });

  it('U151: a rollback request carries the browser org id', async () => {
    const fake = makeBridge();
    await callForBrowserOrg(
      { kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0 },
      { api: orgApi(), bridgeFactory: async () => fake.bridge },
    );
    expect(fake.calls[0]!.request).toEqual({
      kind: 'rollback',
      flowApiName: 'My_Flow',
      toVersion: 0,
      orgId: BROWSER_ORG,
    });
  });

  it('U151: nothing is sent when the browser org id cannot be read', async () => {
    const fake = makeBridge();
    const res = await callForBrowserOrg(
      { kind: 'deploy', flowApiName: 'My_Flow' },
      { api: orgApi(null), bridgeFactory: async () => fake.bridge },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('ORG_UNVERIFIED');
      expect(res.error).toMatch(/nothing was sent/i);
    }
    expect(fake.calls).toHaveLength(0);
  });

  it('U151: nothing is sent to a bridge that does not check the org (protocol 1.4)', async () => {
    const { emulator, factory } = realBridge('1.4');
    const res = await callForBrowserOrg(
      { kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0 },
      { api: orgApi(), bridgeFactory: factory },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('ORG_UNVERIFIED');
      expect(res.error).toMatch(/update the sfdt CLI/i);
      expect(res.error).toMatch(/nothing was sent/i);
    }
    expect(emulator.localhostReceived.map((r) => r.kind)).toEqual(['ping']);
    expect(emulator.actions).toEqual([]);
  });

  it('U151: a 1.5 bridge gets the request, checks the org and runs it', async () => {
    const { emulator, factory } = realBridge('1.5');
    const res = await callForBrowserOrg(
      { kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0 },
      { api: orgApi(), bridgeFactory: factory },
    );
    expect(res.ok).toBe(true);
    expect(emulator.actions).toEqual([
      expect.objectContaining({
        checkedOrg: true,
        request: expect.objectContaining({ kind: 'rollback', toVersion: 0, orgId: BROWSER_ORG }),
      }),
    ]);
  });

  it('U151: nothing is sent when the bridge is offline or on another major protocol', async () => {
    const offline = realBridge(null);
    const res = await callForBrowserOrg(
      { kind: 'deploy', flowApiName: 'My_Flow' },
      { api: orgApi(), bridgeFactory: offline.factory },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('BRIDGE_OFFLINE');
    expect(offline.emulator.localhostReceived).toEqual([]);

    const major = realBridge('9.0');
    const res2 = await callForBrowserOrg(
      { kind: 'deploy', flowApiName: 'My_Flow' },
      { api: orgApi(), bridgeFactory: major.factory },
    );
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error).toMatch(/major version mismatch/);
    expect(major.emulator.localhostReceived.map((r) => r.kind)).toEqual(['ping']);
    expect(major.emulator.actions).toEqual([]);
  });

  it("U151: the bridge's refusal comes back unchanged", async () => {
    const fake = makeBridge({
      respond: () => ({ ok: false, requestId: 'r', error: 'wrong org', code: 'ORG_MISMATCH' }),
    });
    const res = await callForBrowserOrg(
      { kind: 'deploy', flowApiName: 'My_Flow' },
      { api: orgApi(), bridgeFactory: async () => fake.bridge },
    );
    expect(res).toEqual({ ok: false, requestId: 'r', error: 'wrong org', code: 'ORG_MISMATCH' });
  });
});

describe('extension/features/flow-deploy — which org', () => {
  const win = {
    location: {
      href: 'https://x.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301000000000001AAA',
    },
  } as Window;
  const click = (label: string): void => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
    if (!btn) throw new Error(`no "${label}" button`);
    btn.click();
  };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it('U151: Deploy sends the browser org id with the request', async () => {
    const fake = makeBridge();
    const feature = createFlowDeployFeature({ win, api: orgApi(), bridgeFactory: async () => fake.bridge });
    await feature.onActivate?.();
    click('Deploy');
    await settle();
    expect(fake.calls.map((c) => c.request)).toEqual([
      { kind: 'deploy', flowApiName: 'My_Flow', flowId: '301000000000001AAA', orgId: BROWSER_ORG },
    ]);
  });

  it('U045: the action that turns a flow off is called Deactivate, and its request keeps the kind', async () => {
    const fake = makeBridge({
      respond: () => ({ ok: true, requestId: 'r', data: { status: 'Succeeded' } }),
    });
    const feature = createFlowDeployFeature({ win, api: orgApi(), bridgeFactory: async () => fake.bridge });
    expect(feature.manifest.name).toBe('Deploy or Deactivate…');
    expect(FEATURE_ICONS['flow-deploy']?.label).toBe('Deploy or Deactivate…');
    expect(featureManifests.find((m) => m.id === 'flow-deploy')?.name).toBe('Deploy or Deactivate…');

    await feature.onActivate?.();
    expect(document.body.textContent).toContain('Deploy / Deactivate this Flow');
    expect(document.body.textContent).not.toMatch(/roll\s?back/i);
    click('Deactivate');
    const said: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      said.push(...Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent ?? ''));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(said).toContain('Deactivating My_Flow…');
    expect(said).toContain('Flow "My_Flow" deactivated');
    expect(said.join(' ')).not.toMatch(/roll/i);
    expect(fake.calls.map((c) => c.request.kind)).toEqual(['rollback']);
    expect(fake.calls[0]?.request.toVersion).toBe(0);
  });

  it('U045: off the canvas, the hint names deploy and deactivate', async () => {
    const elsewhere = { location: { href: 'https://example.com/not-salesforce' } } as Window;
    await createFlowDeployFeature({ win: elsewhere }).onActivate?.();
    expect(document.querySelector('.sfdt-toast')?.textContent).toBe(
      'Open the Flow Builder canvas to deploy or deactivate.',
    );
  });

  it('U151: Deactivate sends the browser org id with the request', async () => {
    const fake = makeBridge();
    const feature = createFlowDeployFeature({ win, api: orgApi(), bridgeFactory: async () => fake.bridge });
    await feature.onActivate?.();
    click('Deactivate');
    await settle();
    expect(fake.calls.map((c) => c.request)).toEqual([
      {
        kind: 'rollback',
        flowApiName: 'My_Flow',
        flowId: '301000000000001AAA',
        toVersion: 0,
        orgId: BROWSER_ORG,
      },
    ]);
  });

  it("U151: Deploy shows the bridge's reason when the bridge targets another org", async () => {
    const reason = 'The org open in the browser (00D000000000001) is not the org sfdt would act on';
    const fake = makeBridge({
      respond: () => ({ ok: false, requestId: 'r', error: reason, code: 'ORG_MISMATCH' }),
    });
    const feature = createFlowDeployFeature({ win, api: orgApi(), bridgeFactory: async () => fake.bridge });
    await feature.onActivate?.();
    click('Deploy');
    await settle();
    const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent);
    expect(toasts.some((t) => t?.includes(reason))).toBe(true);
  });

  it('U151: Deploy sends nothing when the browser org id cannot be read', async () => {
    const fake = makeBridge();
    const api = makeRoutedApi((soql) => {
      if (soql.includes('FROM Organization')) throw new Error('no access');
      if (soql.includes('FROM Flow')) {
        return [{ Id: '301000000000001AAA', Definition: { DeveloperName: 'My_Flow' } }];
      }
      return [];
    });
    const feature = createFlowDeployFeature({ win, api, bridgeFactory: async () => fake.bridge });
    await feature.onActivate?.();
    click('Deploy');
    await settle();
    expect(fake.calls).toHaveLength(0);
    const toasts = Array.from(document.querySelectorAll('.sfdt-toast')).map((t) => t.textContent);
    expect(toasts.some((t) => /nothing was sent/i.test(t ?? ''))).toBe(true);
  });

  it('describeBridgeError passes the org refusals through as written by the bridge', () => {
    const { describeBridgeError } = _flowDeployTestApi();
    for (const code of ['ORG_MISMATCH', 'ORG_UNVERIFIED'] as const) {
      expect(describeBridgeError({ ok: false, requestId: 'r', error: 'the reason', code })).toBe('the reason');
    }
  });
});
