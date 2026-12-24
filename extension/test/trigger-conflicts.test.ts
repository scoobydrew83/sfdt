// Trigger Conflicts: both views of the panel, driven through the feature. The
// detection engine has its own tests in packages/flow-core.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createTriggerConflictsFeature,
  scanConflicts,
  shapeTriggeredFlows,
  triggerTiming,
  flowBuilderUrl,
  type TriggeredFlowRow,
} from '../features/trigger-conflicts.js';
import { setWorkspaceViewSink } from '../ui/present-view.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';

function clearBody(): void {
  document.body.innerHTML = '';
  setWorkspaceViewSink(null);
  window.history.replaceState({}, '', 'https://x.lightning.force.com/interaction_explorer/flowExplorer');
}

type Answer = { records: unknown[]; totalSize?: number; size?: number; done: boolean };

function fakeApi(
  query: (soql: string) => Promise<Answer>,
  toolingQuery: (soql: string) => Promise<Answer> = async () => {
    throw new Error('no Tooling query expected');
  },
): SalesforceApiClient {
  return { query, toolingQuery } as unknown as SalesforceApiClient;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const ROWS: TriggeredFlowRow[] = [
  { ApiName: 'Acc_After', Label: 'Account After', TriggerType: 'RecordAfterSave', RecordTriggerType: 'CreateAndUpdate', TriggerObjectOrEventLabel: 'Account', TriggerObjectOrEvent: { QualifiedApiName: 'Account' }, ActiveVersionId: '301000000000001', ProcessType: 'AutoLaunchedFlow' },
  { ApiName: 'Acc_Before', Label: 'Account Before', TriggerType: 'RecordBeforeSave', RecordTriggerType: 'Update', TriggerObjectOrEventLabel: 'Account', TriggerObjectOrEvent: { QualifiedApiName: 'Account' }, ActiveVersionId: '301000000000002', ProcessType: 'AutoLaunchedFlow' },
  { ApiName: 'Con_Del', Label: 'Contact Delete', TriggerType: 'RecordBeforeDelete', RecordTriggerType: 'Delete', TriggerObjectOrEventLabel: 'Contact', TriggerObjectOrEvent: { QualifiedApiName: 'Contact' }, ActiveVersionId: '301000000000003', ProcessType: 'AutoLaunchedFlow' },
];

describe('triggerTiming', () => {
  it('maps TriggerType to a timing bucket', () => {
    expect(triggerTiming('RecordBeforeSave')).toBe('BeforeSave');
    expect(triggerTiming('RecordAfterSave')).toBe('AfterSave');
    expect(triggerTiming('RecordBeforeDelete')).toBe('BeforeDelete');
    expect(triggerTiming('Scheduled')).toBe('Other');
    expect(triggerTiming(undefined)).toBe('Other');
  });
});

describe('shapeTriggeredFlows', () => {
  it('groups by object and sorts before-save before after-save before-delete', () => {
    const groups = shapeTriggeredFlows(ROWS);
    expect(groups.map((g) => g.object)).toEqual(['Account', 'Contact']); // alphabetical
    // Within Account: Before Save must come before After Save.
    expect(groups[0]!.flows.map((f) => f.timing)).toEqual(['BeforeSave', 'AfterSave']);
    expect(groups[0]!.flows[0]!.event).toBe('on Update');
    expect(groups[0]!.flows[1]!.event).toBe('on Create or Update');
    expect(groups[1]!.flows[0]!.timingLabel).toBe('Before Delete');
  });

  it('U096: keeps two objects with the same label apart, and names them', () => {
    const on = (ApiName: string, object: string | null): TriggeredFlowRow => ({
      ApiName, TriggerType: 'RecordAfterSave', RecordTriggerType: 'Create', TriggerObjectOrEventLabel: 'Invoice',
      TriggerObjectOrEvent: object === null ? null : { QualifiedApiName: object }, ActiveVersionId: '301',
    });
    const rows = [on('A', 'ns__Invoice__c'), on('B', 'Invoice__c'), on('C', 'ns__Invoice__c'), on('D', null)];
    for (const order of [rows, [...rows].reverse()]) {
      expect(shapeTriggeredFlows(order).map((g) => [g.object, g.flows.map((f) => f.apiName)])).toEqual([
        ['Invoice (API name unknown)', ['D']],
        ['Invoice (Invoice__c)', ['B']],
        ['Invoice (ns__Invoice__c)', ['A', 'C']],
      ]);
    }
  });

  it('U096: breaks ties by the full API name', () => {
    const tied = (ApiName: string, NamespacePrefix: string | null): TriggeredFlowRow => ({
      ...ROWS[0]!, ApiName, NamespacePrefix, TriggerOrder: 10,
    });
    const [group] = shapeTriggeredFlows([tied('Aaa', 'zz'), tied('Mid', null)]);
    expect(group!.flows.map((f) => f.apiName)).toEqual(['Mid', 'zz__Aaa']);
  });

  it('falls back to ApiName and "Unknown object" when labels are missing', () => {
    const groups = shapeTriggeredFlows([
      { ApiName: 'Nameless', TriggerType: 'RecordAfterSave', ActiveVersionId: null },
    ]);
    expect(groups[0]!.object).toBe('Unknown object');
    expect(groups[0]!.flows[0]!.label).toBe('Nameless');
  });
});

describe('flowBuilderUrl', () => {
  it('builds a Flow Builder deep link for the active version', () => {
    expect(flowBuilderUrl('https://x.lightning.force.com', '301abc')).toBe(
      'https://x.lightning.force.com/builder_platform_interaction/flowBuilder.app?flowId=301abc',
    );
  });
});

describe('trigger-conflicts feature: All triggered flows', () => {
  beforeEach(clearBody);

  it('V17: opens on every triggered flow, from one query and without a per-flow read', async () => {
    let capturedSoql = '';
    const query = vi.fn(async (soql: string) => {
      capturedSoql = soql;
      return { records: ROWS, totalSize: ROWS.length, done: true };
    });
    const toolingQuery = vi.fn();
    const sendMessage = vi.spyOn(chrome.runtime, 'sendMessage');
    const feature = createTriggerConflictsFeature({ api: fakeApi(query, toolingQuery) });
    await feature.onActivate?.();
    await flush();

    expect(query).toHaveBeenCalledTimes(1);
    expect(toolingQuery).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled(); // no bridge call either
    expect(capturedSoql).toContain('FROM FlowDefinitionView');
    expect(capturedSoql).toContain('TriggerObjectOrEvent.QualifiedApiName');
    const text = document.body.textContent ?? '';
    expect(text).toContain('All triggered flows');
    expect(text).toContain('Account');
    expect(text).toContain('Account Before');
    expect(text).toContain('Contact Delete');
    // Builder deep links are rendered per active version; Before Save sorts first.
    const links = [...document.querySelectorAll('a[href*="flowBuilder.app"]')] as HTMLAnchorElement[];
    expect(links.map((l) => l.href).join(' ')).toContain('301000000000001');
    expect(links[0]!.href).toContain('301000000000002');
  });

  it('U096: lists the trigger order and sorts by it within a timing', async () => {
    const rows: TriggeredFlowRow[] = [
      { ...ROWS[0]!, ApiName: 'A_Late', Label: 'A late', TriggerOrder: 20 },
      { ...ROWS[0]!, ApiName: 'Z_First', Label: 'Z first', TriggerOrder: 10 },
      { ...ROWS[0]!, ApiName: 'M_Unset', Label: 'M unset', TriggerOrder: null },
      { ...ROWS[2]!, TriggerOrder: null },
    ];
    const query = vi.fn(async () => ({ records: rows, totalSize: 4, done: true }));
    await createTriggerConflictsFeature({ api: fakeApi(query) }).onActivate?.();
    const text = document.body.textContent ?? '';
    const at = ['Z first', 'A late', 'M unset'].map((label) => text.indexOf(label));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).toContain('Trigger order 10');
    // One for the unset flow; none for the before-delete flow, which has no order.
    expect(text.match(/No trigger order/g)).toHaveLength(1);
  });

  it('shows an empty state when there are no triggered flows', async () => {
    const query = vi.fn(async () => ({ records: [], totalSize: 0, done: true }));
    await createTriggerConflictsFeature({ api: fakeApi(query) }).onActivate?.();
    expect(document.body.textContent).toContain('No active record-triggered flows');
  });

  it('surfaces a query error in an error panel', async () => {
    const query = vi.fn(async () => { throw new Error('INVALID_TYPE: FlowDefinitionView'); });
    await createTriggerConflictsFeature({ api: fakeApi(query) }).onActivate?.();
    expect(document.body.textContent).toContain('INVALID_TYPE');
  });
});

describe('trigger-conflicts feature: Conflicts', () => {
  beforeEach(clearBody);

  const afterSave = (ApiName: string, id: string, TriggerOrder: number | null, object = 'Account'): TriggeredFlowRow => ({
    ApiName, Label: `${ApiName} label`, TriggerType: 'RecordAfterSave', RecordTriggerType: 'Update',
    TriggerObjectOrEventLabel: object, TriggerObjectOrEvent: { QualifiedApiName: object }, ActiveVersionId: id, TriggerOrder,
  });
  const metadata = (triggerOrder: number | null) => ({
    processType: 'AutoLaunchedFlow',
    triggerOrder,
    start: { object: 'Account', triggerType: 'RecordAfterSave', recordTriggerType: 'Update' },
  });

  /** `versions` maps an active version id to its Metadata; a missing one fails to read. */
  function orgApi(rows: TriggeredFlowRow[], versions: Record<string, unknown>) {
    const query = vi.fn(async () => ({ records: rows, totalSize: rows.length, done: true }));
    const toolingQuery = vi.fn(async (soql: string) => {
      if (soql.includes('FROM FlowDefinition ')) {
        const records = rows.map((r) => ({
          // Tooling returns the 18-character form of the id.
          DeveloperName: r.ApiName.replace(/^ns__/, ''),
          NamespacePrefix: r.ApiName.startsWith('ns__') ? 'ns' : null,
          ActiveVersionId: `${r.ActiveVersionId ?? '301000000000009'}AAA`,
          LatestVersion: { VersionNumber: 7 },
        }));
        return { records, size: records.length, done: true };
      }
      const id = /WHERE Id = '([^']+)'/.exec(soql)![1]!;
      if (!(id in versions)) throw new Error('INSUFFICIENT_ACCESS');
      return { records: [{ Id: id, MasterLabel: `Flow ${id.slice(-1)}`, Metadata: versions[id] }], size: 1, done: true };
    });
    return { api: fakeApi(query, toolingQuery), query, toolingQuery };
  }

  async function openConflicts(api: SalesforceApiClient): Promise<void> {
    await createTriggerConflictsFeature({ api }).onActivate?.();
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Conflicts')!.click();
    await vi.waitFor(() => expect(document.body.textContent).toMatch(/\d+ groups? ·|Failed/));
  }

  it('V17: reads the definition of flows that share a trigger only', async () => {
    const { api, toolingQuery } = orgApi(
      [afterSave('A', '301000000000001', 1), afterSave('B', '301000000000002', 2), afterSave('Alone', '301000000000003', 1, 'Contact')],
      { '301000000000001': metadata(1), '301000000000002': metadata(2) },
    );
    await openConflicts(api);
    const read = toolingQuery.mock.calls.map(([soql]) => soql).filter((soql) => soql.includes('FROM Flow WHERE'));
    expect(read).toHaveLength(2);
    expect(read.join()).not.toContain('301000000000003');
  });

  it('U149: a group whose flows all have their own trigger order is not flagged', async () => {
    const { api } = orgApi(
      [afterSave('A', '301000000000001', 20), afterSave('B', '301000000000002', 10)],
      { '301000000000001': metadata(20), '301000000000002': metadata(10) },
    );
    await openConflicts(api);
    const text = document.body.textContent ?? '';
    expect(text).toContain('1 group · 0 with trigger order not fully set or known');
    expect(text).toContain('Salesforce runs them in ascending order, as listed.');
    expect(text.indexOf('Flow 2')).toBeLessThan(text.indexOf('Flow 1'));
    expect(text).not.toMatch(/not guaranteed/);
  });

  it('U096: a group with an unordered flow is flagged and names the flow', async () => {
    const { api } = orgApi(
      [afterSave('A', '301000000000001', 10), afterSave('B', '301000000000002', null)],
      { '301000000000001': metadata(10), '301000000000002': metadata(null) },
    );
    await openConflicts(api);
    const text = document.body.textContent ?? '';
    expect(text).toContain('1 group · 1 with trigger order not fully set or known');
    expect(text).toContain('No trigger order set: B.');
  });

  it('U096: a flow whose definition cannot be read stays in its group', async () => {
    const { api } = orgApi(
      [afterSave('A', '301000000000001', 10), afterSave('ns__Managed', '301000000000002', 20)],
      { '301000000000001': metadata(10) },
    );
    await openConflicts(api);
    const text = document.body.textContent ?? '';
    expect(text).toContain('ns__Managed label');
    expect(text).toContain('ns__Managed · Trigger order 20, paths not read · entry criteria not read');
    // What its paths are is not known, so the group is not called fully ordered (U149).
    expect(text).toContain('1 group · 1 with trigger order not fully set or known');
    expect(text).toContain('Definition not read: ns__Managed.');
    expect(text).toContain("Check it in Salesforce's Flow Trigger Explorer.");
  });

  it('U149: an unread before-save flow is flagged for its order only, never for its paths', async () => {
    const beforeSave = (ApiName: string, id: string, order: number | null): TriggeredFlowRow => ({
      ...afterSave(ApiName, id, order), TriggerType: 'RecordBeforeSave',
    });
    const read = metadata(10);
    read.start.triggerType = 'RecordBeforeSave';
    for (const [order, flagged, label] of [
      [20, 0, 'Trigger order 20'],
      [null, 1, 'No trigger order'],
      [10, 1, 'Trigger order 10, shared with another flow'],
    ] as const) {
      clearBody();
      const { api } = orgApi(
        [beforeSave('A', '301000000000001', 10), beforeSave('ns__Managed', '301000000000002', order)],
        { '301000000000001': read },
      );
      await openConflicts(api);
      const text = document.body.textContent ?? '';
      expect(text).toContain(`1 group · ${flagged} with trigger order not fully set or known`);
      expect(text).toContain(`ns__Managed · ${label} · entry criteria not read`);
      expect(text).not.toMatch(/Definition not read|asynchronous/);
    }
  });

  it('U096: reads a flow whose row has no active version id by the id its definition gives', async () => {
    const { api } = orgApi(
      [afterSave('A', '301000000000001', 10), { ...afterSave('ns__B', '', 20), ActiveVersionId: null }],
      { '301000000000001': metadata(10), '301000000000009AAA': metadata(20) },
    );
    await openConflicts(api);
    const text = document.body.textContent ?? '';
    expect(text).toContain('1 group · 0 with trigger order not fully set or known');
    expect(text).toContain('ns__B · Trigger order 20');
  });

  it('U096: a flow without any active version id stays in its group, unread', async () => {
    const scan = await scanConflicts(
      fakeApi(
        async () => ({ records: [], done: true }),
        async (soql) => ({
          records: soql.includes("'301000000000001'") ? [{ Id: '1', MasterLabel: 'A', Metadata: metadata(10) }] : [],
          done: true,
        }),
      ),
      [afterSave('A', '301000000000001', 10), { ...afterSave('B', '', 20), ActiveVersionId: null }],
    );
    expect(scan.groups.map((g) => [g.flagged, g.flows.map((f) => [f.flowId, f.orderIssue])])).toEqual([
      [true, [['A', null], ['B', 'pathsUnread']]],
    ]);
  });

  it('U149: names a flow whose object the org does not name instead of grouping it by label', async () => {
    const { api } = orgApi(
      [
        afterSave('A', '301000000000001', 10),
        { ...afterSave('ns__M', '301000000000002', 5), TriggerObjectOrEvent: null },
      ],
      { '301000000000001': metadata(10) },
    );
    await openConflicts(api);
    const text = document.body.textContent ?? '';
    expect(text).toContain('0 groups');
    expect(text).toContain('Could not be compared, so a group may be missing one: ns__M');
  });

  it('reads the org again on Refresh only', async () => {
    const { api, query } = orgApi([afterSave('A', '301000000000001', 1)], {});
    await openConflicts(api);
    expect(document.body.textContent).toContain('No record-triggered flows in this org share');
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'All triggered flows')!.click();
    await flush();
    expect(query).toHaveBeenCalledTimes(1);
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Refresh')!.click();
    await flush();
    expect(query).toHaveBeenCalledTimes(2);
  });
});
