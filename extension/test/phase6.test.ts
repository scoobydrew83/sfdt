import { describe, it, expect, beforeEach } from 'vitest';
import {
  _triggerConflictsTestApi,
  createTriggerConflictsFeature,
  type ConflictScan,
} from '../features/trigger-conflicts.js';
import {
  _subflowGraphTestApi,
  createSubflowGraphFeature,
} from '../features/subflow-graph.js';
import {
  _flowDeployTestApi,
  createFlowDeployFeature,
} from '../features/flow-deploy.js';
import {
  buildSubflowGraph,
  type OrderedConflictFlow,
  type OrderedFlowConflictGroup,
} from '@sfdt/flow-core';

beforeEach(() => {
  document.body.replaceChildren();
});

async function confirmDeactivate(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const card = document.querySelector('.sfdt-confirm-card');
  const confirm = Array.from(card?.querySelectorAll('button') ?? []).find(
    (b) => b.textContent === 'Deactivate',
  );
  if (!confirm) throw new Error('no Deactivate confirmation was shown');
  confirm.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('extension/features/trigger-conflicts', () => {
  it('feature id is stable', () => {
    expect(createTriggerConflictsFeature().manifest.id).toBe('trigger-conflicts');
  });

  function render(groups: OrderedFlowConflictGroup[], extras: ConflictScan['extras'] = {}, actions = {}): HTMLElement {
    const results = document.createElement('div');
    document.body.appendChild(results);
    _triggerConflictsTestApi().renderConflicts(document, results, { groups, extras, unplaced: [] }, actions);
    return results;
  }

  const flow = (flowId: string, label: string, over: Partial<OrderedConflictFlow> = {}): OrderedConflictFlow => ({
    flowId, label, entryCriteriaSummary: null, entryCriteriaRead: true, apiName: flowId,
    triggerOrder: null, orderIssue: 'unset', scheduledPaths: 0, ...over,
  });
  const group = (...flows: OrderedConflictFlow[]): OrderedFlowConflictGroup => ({
    objectApiName: 'Account', triggerTiming: 'AfterSave', triggerEvent: 'Create', flows, flagged: true,
  });

  it('renderConflicts shows the empty state when no groups are present', () => {
    expect(render([]).textContent).toContain('No record-triggered flows');
  });

  it('renderConflicts lists each group with object · timing · event', () => {
    const text = render([
      group(flow('A', 'Flow A', { entryCriteriaSummary: '1 start filter configured' }), flow('B', 'Flow B')),
    ]).textContent;
    expect(text).toContain('Account · AfterSave · Create');
    expect(text).toContain('Flow A');
    expect(text).toContain('Flow B');
    expect(text).toContain('no entry criteria');
  });

  it('renderConflicts renders Activate/Deactivate buttons that fire the bridge callbacks', async () => {
    const calls: Array<{ kind: string; flowApiName: string; toVersion?: number }> = [];
    render([group(flow('ns__My_Flow', 'My Flow'))], {
      ns__My_Flow: { developerName: 'My_Flow', latestVersionNumber: 3, active: true },
    }, {
      onActivate: async (flowApiName: string, toVersion: number) => {
        calls.push({ kind: 'activate', flowApiName, toVersion });
        return { ok: true };
      },
      onDeactivate: async (flowApiName: string) => {
        calls.push({ kind: 'deactivate', flowApiName });
        return { ok: true };
      },
    });

    const buttons = Array.from(document.querySelectorAll('button'));
    const activateBtn = buttons.find((b) => /Activate v3/.test(b.textContent ?? ''));
    const deactivateBtn = buttons.find((b) => b.textContent === 'Deactivate');
    expect(activateBtn).toBeTruthy();
    expect(deactivateBtn).toBeTruthy();

    expect((activateBtn as HTMLButtonElement).disabled).toBe(true);
    expect((deactivateBtn as HTMLButtonElement).disabled).toBe(false);

    (deactivateBtn as HTMLButtonElement).click();
    await confirmDeactivate();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([{ kind: 'deactivate', flowApiName: 'My_Flow' }]);
    expect(document.body.textContent).toContain('Inactive');

    expect((activateBtn as HTMLButtonElement).disabled).toBe(false);
    expect((deactivateBtn as HTMLButtonElement).disabled).toBe(true);

    (activateBtn as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([
      { kind: 'deactivate', flowApiName: 'My_Flow' },
      { kind: 'activate', flowApiName: 'My_Flow', toVersion: 3 },
    ]);
  });

  it('renderConflicts surfaces bridge errors on the row without crashing', async () => {
    render([group(flow('My_Flow', 'My Flow'))], {
      My_Flow: { developerName: 'My_Flow', latestVersionNumber: 2, active: true },
    }, {
      onDeactivate: async () => ({ ok: false, error: 'sfdt offline' }),
    });
    const buttons = Array.from(document.querySelectorAll('button'));
    const deactivateBtn = buttons.find((b) => b.textContent === 'Deactivate') as HTMLButtonElement;
    deactivateBtn.click();
    await confirmDeactivate();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.body.textContent).toContain('Active');
    const status = document.querySelector('span[title="sfdt offline"]');
    expect(status).toBeTruthy();
    expect(status!.textContent).toBe('Failed');
    expect(document.body.textContent).not.toContain('Inactive');
  });

  it('describeBridgeError maps each bridge code to a user-facing string', () => {
    const { describeBridgeError } = _triggerConflictsTestApi();
    const mk = (code?: string, error = 'raw error') =>
      describeBridgeError({ ok: false, requestId: 'r', error, code: code as never });
    expect(describeBridgeError({ ok: true, requestId: 'r', data: {} } as never)).toBe('OK');
    expect(mk('BRIDGE_UNAUTHORIZED')).toMatch(/token/i);
    expect(mk('BRIDGE_FORBIDDEN')).toMatch(/origin/i);
    expect(mk('NOT_IMPLEMENTED')).toMatch(/not support/i);
    expect(mk('BRIDGE_OFFLINE')).toMatch(/sfdt is not running/);
    expect(mk('NOT_FOUND')).toBe('raw error');
    expect(mk('SOME_OTHER_CODE')).toBe('raw error');
    expect(mk(undefined)).toMatch(/sfdt is not running/);
  });
});

describe('extension/features/subflow-graph', () => {
  it('feature id is stable', () => {
    expect(createSubflowGraphFeature().manifest.id).toBe('subflow-graph');
  });

  it('buildSubflowGraphModal surfaces cycles at the top in a red banner', () => {
    const { buildSubflowGraphModal } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      {
        id: 'A',
        metadata: { processType: 'Flow', subflows: [{ name: 'callB', flowName: 'B' }] },
      },
      {
        id: 'B',
        metadata: { processType: 'Flow', subflows: [{ name: 'callA', flowName: 'A' }] },
      },
    ]);
    buildSubflowGraphModal(document, graph);
    const overlay = document.querySelector('.sfdt-view-overlay')!;
    expect(overlay.textContent).toContain('1 cycle detected');
    expect(overlay.textContent).toMatch(/A → B → A/);
  });

  it('buildSubflowGraphModal surfaces unresolved subflow references', () => {
    const { buildSubflowGraphModal } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      {
        id: 'A',
        metadata: { processType: 'Flow', subflows: [{ name: 'callX', flowName: 'Ghost' }] },
      },
    ]);
    buildSubflowGraphModal(document, graph);
    const overlay = document.querySelector('.sfdt-view-overlay')!;
    expect(overlay.textContent).toContain(`reference`);
    expect(overlay.textContent).toContain('Ghost');
  });

  it('buildSubflowGraphModal lists every flow with depth + call counts', () => {
    const { buildSubflowGraphModal } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      { id: 'A', metadata: { processType: 'Flow', subflows: [{ name: 'b', flowName: 'B' }] } },
      { id: 'B', metadata: { processType: 'Flow', subflows: [] } },
    ]);
    buildSubflowGraphModal(document, graph);
    const overlay = document.querySelector('.sfdt-view-overlay')!;
    expect(overlay.textContent).toContain('depth 1');
    expect(overlay.textContent).toContain('depth 0');
  });

  it('buildSubflowGraphSvg renders one rect per node and an edge per outgoing call', () => {
    const { buildSubflowGraphSvg } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      { id: 'A', metadata: { processType: 'Flow', subflows: [{ name: 'b', flowName: 'B' }] } },
      { id: 'B', metadata: { processType: 'Flow', subflows: [{ name: 'c', flowName: 'C' }] } },
      { id: 'C', metadata: { processType: 'Flow', subflows: [] } },
    ]);
    const svg = buildSubflowGraphSvg(document, graph);
    document.body.appendChild(svg);
    expect(svg.querySelectorAll('rect')).toHaveLength(3);
    const directChildPaths = Array.from(svg.children).filter(
      (n): n is SVGPathElement => n.tagName.toLowerCase() === 'path',
    );
    expect(directChildPaths).toHaveLength(2);
    expect(directChildPaths.every((p) => /C/.test(p.getAttribute('d') ?? ''))).toBe(true);
  });

  it('buildSubflowGraphSvg strokes cycle edges and nodes red', () => {
    const { buildSubflowGraphSvg } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      { id: 'A', metadata: { processType: 'Flow', subflows: [{ name: 'b', flowName: 'B' }] } },
      { id: 'B', metadata: { processType: 'Flow', subflows: [{ name: 'a', flowName: 'A' }] } },
    ]);
    const svg = buildSubflowGraphSvg(document, graph);
    const rects = Array.from(svg.querySelectorAll('rect'));
    expect(rects.every((r) => r.style.stroke === 'var(--sfdt-color-error)')).toBe(true);
    const directChildPaths = Array.from(svg.children).filter(
      (n): n is SVGPathElement => n.tagName.toLowerCase() === 'path',
    );
    const cycleEdges = directChildPaths.filter((p) => p.style.stroke === 'var(--sfdt-color-error)');
    expect(cycleEdges).toHaveLength(2);
  });

  it('buildSubflowGraphSvg dashes the stub for unresolved subflow references', () => {
    const { buildSubflowGraphSvg } = _subflowGraphTestApi();
    const graph = buildSubflowGraph([
      {
        id: 'A',
        metadata: { processType: 'Flow', subflows: [{ name: 'ghost', flowName: 'Ghost' }] },
      },
    ]);
    const svg = buildSubflowGraphSvg(document, graph);
    const stubs = Array.from(svg.querySelectorAll('line'));
    expect(stubs).toHaveLength(1);
    expect(stubs[0]!.getAttribute('stroke-dasharray')).toBeTruthy();
  });
});

describe('extension/features/flow-deploy', () => {
  it('feature id is stable', () => {
    expect(createFlowDeployFeature().manifest.id).toBe('flow-deploy');
  });

  it('describeBridgeError maps every code to a user-facing string', () => {
    const { describeBridgeError } = _flowDeployTestApi();
    expect(
      describeBridgeError({
        ok: false,
        requestId: 'r',
        error: 'x',
        code: 'BRIDGE_UNAUTHORIZED',
      }),
    ).toMatch(/Bearer token/i);
    expect(
      describeBridgeError({
        ok: false,
        requestId: 'r',
        error: 'x',
        code: 'BRIDGE_FORBIDDEN',
      }),
    ).toMatch(/origin/i);
    expect(
      describeBridgeError({
        ok: false,
        requestId: 'r',
        error: 'x',
        code: 'NOT_IMPLEMENTED',
      }),
    ).toMatch(/not available/i);
    expect(
      describeBridgeError({
        ok: false,
        requestId: 'r',
        error: 'x',
        code: 'BRIDGE_OFFLINE',
      }),
    ).toMatch(/sfdt is not running/);
    expect(
      describeBridgeError({ ok: false, requestId: 'r', error: 'underlying' }),
    ).toBe('sfdt is not running. Start `sfdt ui` in your Salesforce project and try again.');
  });

  it('describeBridgeError returns the raw error for an unrecognised code', () => {
    const { describeBridgeError } = _flowDeployTestApi();
    expect(
      describeBridgeError({
        ok: false,
        requestId: 'r',
        error: 'something specific',
        code: 'SOME_NEW_CODE' as never,
      }),
    ).toBe('something specific');
  });

  it('describeBridgeError returns OK for a successful response', () => {
    const { describeBridgeError } = _flowDeployTestApi();
    expect(describeBridgeError({ ok: true, requestId: 'r', data: {} } as never)).toBe('OK');
  });

  it('onActivate warns and opens no modal when not on the Flow Builder canvas', async () => {
    const win = { location: { href: 'https://example.com/not-salesforce' } } as Window;
    const feature = createFlowDeployFeature({ win });
    await feature.onActivate?.();
    expect(document.querySelector('.sfdt-toast')?.textContent).toMatch(/Flow Builder canvas/);
    expect(document.body.querySelector('button')).toBeNull();
  });

  it('onActivate errors when the Flow Builder URL carries no flowId', async () => {
    const win = {
      location: { href: 'https://x.lightning.force.com/builder_platform_interaction/flowBuilder.app' },
    } as Window;
    const feature = createFlowDeployFeature({ win });
    await feature.onActivate?.();
    expect(document.querySelector('.sfdt-toast')?.textContent).toMatch(/could not determine the current flow id/i);
  });

  it('onActivate renders the deploy/deactivate modal which Cancel dismisses', async () => {
    const win = {
      location: {
        href: 'https://x.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301AB0000001abcAAA',
      },
    } as Window;
    const feature = createFlowDeployFeature({ win });
    await feature.onActivate?.();

    const buttons = Array.from(document.querySelectorAll('button')).map((b) => b.textContent);
    expect(buttons).toEqual(expect.arrayContaining(['Deploy', 'Deactivate', 'Cancel']));

    const cancel = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!;
    cancel.click();
    expect(Array.from(document.querySelectorAll('button')).some((b) => b.textContent === 'Deploy')).toBe(false);
  });
});
