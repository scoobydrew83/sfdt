import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  conflictCandidateFromFlowView,
  describeFlowOrder,
  describeGroupOrder,
  detectTriggerConflicts,
  flowApiName,
  flowsSharingATrigger,
  placeUnreadFlows,
  type FlowConflictCandidate,
  type FlowConflictGroup,
  type FlowDefinitionViewRow,
} from '../src/trigger-conflicts.js';
import type { RawFlowMetadata } from '../src/normalize.js';

function recordTriggered(
  triggerType: string,
  recordTriggerType: string,
  object: string,
  filters: number = 0,
): RawFlowMetadata {
  return {
    processType: 'AutoLaunchedFlow',
    start: {
      triggerType,
      recordTriggerType,
      object,
      filters: filters > 0 ? Array.from({ length: filters }, () => ({})) : [],
    },
  };
}

describe('flow-core/trigger-conflicts', () => {
  it('groups two record-triggered flows sharing object + timing + event', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.objectApiName).toBe('Account');
    expect(groups[0]!.flows).toHaveLength(2);
  });

  it('does NOT group flows on different objects', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Opportunity'),
      },
    ]);
    expect(groups).toEqual([]);
  });

  it('does NOT group flows with different timing (before vs after save)', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: recordTriggered('RecordBeforeSave', 'Create', 'Account'),
      },
    ]);
    expect(groups).toEqual([]);
  });

  it('does NOT group flows on different events (Create vs Update)', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: recordTriggered('RecordAfterSave', 'Update', 'Account'),
      },
    ]);
    expect(groups).toEqual([]);
  });

  it('groups a CreateAndUpdate flow with a Create-only flow (they overlap on create)', () => {
    const groups = detectTriggerConflicts([
      { flowId: 'A', label: 'A', metadata: recordTriggered('RecordAfterSave', 'CreateAndUpdate', 'Account') },
      { flowId: 'B', label: 'B', metadata: recordTriggered('RecordAfterSave', 'Create', 'Account') },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.flows.map((f) => f.flowId).sort()).toEqual(['A', 'B']);
  });

  it('reports a pair of CreateAndUpdate flows as ONE conflict, not two', () => {
    const groups = detectTriggerConflicts([
      { flowId: 'A', label: 'A', metadata: recordTriggered('RecordAfterSave', 'CreateAndUpdate', 'Account') },
      { flowId: 'B', label: 'B', metadata: recordTriggered('RecordAfterSave', 'CreateAndUpdate', 'Account') },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.flows).toHaveLength(2);
  });

  it('skips non-record-triggered flows', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: { processType: 'Flow', start: { triggerType: 'None' } },
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: { processType: 'Flow', start: { triggerType: 'None' } },
      },
    ]);
    expect(groups).toEqual([]);
  });

  it('captures the entry criteria summary for each flow in a group', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'A',
        label: 'A',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account', 2),
      },
      {
        flowId: 'B',
        label: 'B',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account', 0),
      },
    ]);
    expect(groups[0]!.flows.map((f) => f.entryCriteriaSummary)).toEqual([
      '2 start filters configured',
      null,
    ]);
  });

  it('returns groups sorted by object, then timing, then event', () => {
    const groups = detectTriggerConflicts([
      {
        flowId: 'X1',
        label: 'X1',
        metadata: recordTriggered('RecordAfterSave', 'Update', 'Opportunity'),
      },
      {
        flowId: 'X2',
        label: 'X2',
        metadata: recordTriggered('RecordAfterSave', 'Update', 'Opportunity'),
      },
      {
        flowId: 'Y1',
        label: 'Y1',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
      {
        flowId: 'Y2',
        label: 'Y2',
        metadata: recordTriggered('RecordAfterSave', 'Create', 'Account'),
      },
    ]);
    expect(groups.map((g) => g.objectApiName)).toEqual(['Account', 'Opportunity']);
  });
});

/** An after-save flow on Account with a trigger order (undefined: the key is absent). */
function ordered(
  flowId: string,
  triggerOrder: number | null | undefined,
  recordTriggerType = 'Create',
  triggerType = 'RecordAfterSave',
): FlowConflictCandidate {
  const metadata = recordTriggered(triggerType, recordTriggerType, 'Account');
  if (triggerOrder !== undefined) metadata.triggerOrder = triggerOrder;
  return { flowId, label: `${flowId} label`, metadata };
}

function onlyGroup(candidates: FlowConflictCandidate[]) {
  const groups = detectTriggerConflicts(candidates);
  expect(groups).toHaveLength(1);
  return groups[0]!;
}

describe('flow-core/trigger-conflicts: trigger order', () => {
  it('U096: reads each trigger order and lists a group in the sequence Salesforce documents', () => {
    const group = onlyGroup([
      ordered('Late', 1500),
      ordered('No_Order', null),
      ordered('Edge_1001', 1001),
      ordered('Edge_1000', 1000),
      ordered('First', 10),
    ]);
    expect(group.flows.map((f) => [f.flowId, f.triggerOrder])).toEqual([
      ['First', 10],
      ['Edge_1000', 1000],
      ['No_Order', null],
      ['Edge_1001', 1001],
      ['Late', 1500],
    ]);
  });

  it('U096: flags a group with an unordered flow and names that flow', () => {
    const group = onlyGroup([ordered('A', 10), ordered('B', null), ordered('C', undefined)]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => f.orderIssue)).toEqual([null, 'unset', 'unset']);
    expect(describeGroupOrder(group)).toMatch(/No trigger order set: B, C\./);
    expect(describeGroupOrder(group)).toMatch(/activation date/);
  });

  it('U149: does not flag a group whose flows all carry distinct explicit orders', () => {
    const group = onlyGroup([ordered('B', 20), ordered('A', 10), ordered('C', 1200)]);
    expect(group.flagged).toBe(false);
    expect(group.flows.map((f) => f.orderIssue)).toEqual([null, null, null]);
    expect(describeGroupOrder(group)).toMatch(/own trigger order value/);
  });

  it('U149: no wording calls an order guaranteed, or not guaranteed', () => {
    const groups = [
      onlyGroup([ordered('A', 10), ordered('B', 20)]),
      onlyGroup([ordered('A', 10), ordered('B', 10)]),
      onlyGroup([ordered('A', null), ordered('B', null)]),
    ];
    for (const g of groups) expect(describeGroupOrder(g)).not.toMatch(/guarantee/i);
    const source = readFileSync(new URL('../src/trigger-conflicts.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/order of execution is not guaranteed/);
  });

  it('U149: flags flows that share a value, listed by API name as Salesforce runs ties', () => {
    const group = onlyGroup([ordered('Zeta', 10), ordered('Alpha', 10), ordered('Own', 5)]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => [f.flowId, f.orderIssue])).toEqual([
      ['Own', null],
      ['Alpha', 'duplicate'],
      ['Zeta', 'duplicate'],
    ]);
    expect(describeGroupOrder(group)).toMatch(/alphabetical order of their API names/);
  });

  it('U149: breaks ties on apiName when flowId is a record id', () => {
    const group = onlyGroup([
      { ...ordered('301B', 10), apiName: 'Alpha' },
      { ...ordered('301A', 10), apiName: 'Zeta' },
    ]);
    expect(group.flows.map((f) => f.apiName)).toEqual(['Alpha', 'Zeta']);
  });

  it('U149: judges each event on its own: a shared value on Update does not flag Create', () => {
    const groups = detectTriggerConflicts([
      ordered('Both', 10, 'CreateAndUpdate'),
      ordered('On_Create', 20, 'Create'),
      ordered('On_Update', 10, 'Update'),
    ]);
    expect(groups.map((g) => [g.triggerEvent, g.flagged])).toEqual([
      ['Create', false],
      ['Update', true],
    ]);
  });

  it('U096: a flow whose order cannot be read counts as unordered, and the text says so', () => {
    const group = onlyGroup([ordered('A', 10), { ...ordered('Managed', undefined), orderReadable: false }]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => [f.flowId, f.orderIssue])).toEqual([
      ['A', null],
      ['Managed', 'unreadable'],
    ]);
    expect(describeGroupOrder(group)).toMatch(/Managed: the trigger order could not be read, so it counts as unordered/);
    expect(describeFlowOrder(group.flows[1]!)).toBe('Trigger order could not be read');
  });

  it('U096: a value outside 1 to 2,000 is not taken for an order', () => {
    const group = onlyGroup([ordered('A', 10), ordered('B', 0), ordered('C', 2001)]);
    expect(group.flows.map((f) => [f.flowId, f.triggerOrder, f.orderIssue])).toEqual([
      ['A', 10, null],
      ['B', null, 'unreadable'],
      ['C', null, 'unreadable'],
    ]);
  });

  it('U149: before-delete flows stay flagged: trigger order is documented for before-save and after-save only', () => {
    const group = onlyGroup([
      ordered('A', 10, 'Delete', 'RecordBeforeDelete'),
      ordered('B', 20, 'Delete', 'RecordBeforeDelete'),
    ]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => f.orderIssue)).toEqual(['unsupported', 'unsupported']);
    expect(describeGroupOrder(group)).toMatch(/before-save and after-save flows only/);
  });

  it('U149: a flow with only scheduled or asynchronous paths is not ordered by its value', () => {
    const later = ordered('Later', 20);
    later.metadata.start!.scheduledPaths = [{ pathType: 'AsyncAfterCommit' }];
    const group = onlyGroup([ordered('A', 10), later]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => f.orderIssue)).toEqual([null, 'noImmediatePath']);
    expect(describeGroupOrder(group)).toMatch(/scheduled or asynchronous paths/);

    later.metadata.start!.connector = { targetReference: 'Set_Fields' };
    const withImmediate = onlyGroup([ordered('A', 10), later]);
    expect(withImmediate.flagged).toBe(false);
    expect(withImmediate.flows[1]!.scheduledPaths).toBe(1);
    expect(describeGroupOrder(withImmediate)).toMatch(/no direct effect on .*asynchronous paths/);
  });

  it('U096: reads the order, and an asynchronous-only flow, from records an org returned', () => {
    const captured = JSON.parse(
      readFileSync(new URL('../../../test/fixtures/flow-map/tooling-records.json', import.meta.url), 'utf8'),
    ) as { Flow: Record<string, { MasterLabel: string; Metadata: RawFlowMetadata }> };
    const byVersion = (id: string): FlowConflictCandidate => ({
      flowId: captured.Flow[id]!.MasterLabel,
      label: captured.Flow[id]!.MasterLabel,
      metadata: captured.Flow[id]!.Metadata,
    });
    const before = onlyGroup([
      byVersion('301PLACEHOLDER0002'),
      ordered('Aaa', 40, 'Create', 'RecordBeforeSave'),
    ]);
    expect(before.flows.map((f) => f.triggerOrder)).toEqual([30, 40]);
    const unset = onlyGroup([
      byVersion('301PLACEHOLDER0004'),
      ordered('Aaa', 40, 'Update', 'RecordBeforeSave'),
    ]);
    expect(unset.flows.map((f) => f.orderIssue)).toEqual([null, 'unset']);
    const after = onlyGroup([byVersion('301PLACEHOLDER0001'), ordered('Aaa', 40)]);
    expect(after.flows.map((f) => [f.triggerOrder, f.orderIssue, f.scheduledPaths])).toEqual([
      [20, 'noImmediatePath', 2],
      [40, null, 0],
    ]);
  });

  it('U096: builds a candidate from a FlowDefinitionView row', () => {
    const row = {
      ApiName: 'ns__Managed',
      Label: 'Managed',
      TriggerType: 'RecordAfterSave',
      RecordTriggerType: 'CreateAndUpdate',
    };
    const withOrder = conflictCandidateFromFlowView({ ...row, TriggerOrder: 30 }, 'Account');
    const without = conflictCandidateFromFlowView(row, 'Account');
    expect(withOrder).toMatchObject({ flowId: 'ns__Managed', label: 'Managed', orderReadable: true });
    expect(without.orderReadable).toBe(false);
    const group = onlyGroup([withOrder, ordered('Mine', 10, 'Update')]);
    expect(group.triggerEvent).toBe('Update');
    expect(group.flows.map((f) => f.triggerOrder)).toEqual([10, 30]);
    // The view does not carry entry criteria, which is not the same as having none.
    expect(group.flows[1]!.entryCriteriaRead).toBe(false);
  });

  const viewRow = (ApiName: string, over: Partial<FlowDefinitionViewRow> = {}): FlowDefinitionViewRow => ({
    ApiName,
    Label: `${ApiName} label`,
    TriggerType: 'RecordAfterSave',
    RecordTriggerType: 'Create',
    TriggerObjectOrEventLabel: 'Account',
    TriggerObjectOrEvent: { QualifiedApiName: 'Account' },
    TriggerOrder: 10,
    ActiveVersionId: null,
    ...over,
  });

  it('U096: places flows whose definition was not returned, by the API name of the object', () => {
    const view = [
      viewRow('Mine', { ActiveVersionId: '301000000000001' }),
      viewRow('ns__Theirs', { ActiveVersionId: '301000000000002AAA', TriggerOrder: 30 }),
      viewRow('ns__Other', {
        ActiveVersionId: '301000000000003AAA',
        TriggerObjectOrEventLabel: 'Angebot',
        TriggerObjectOrEvent: { QualifiedApiName: 'Quote' },
        TriggerOrder: null,
      }),
    ];
    const unread = [
      { flowId: 'ns__Theirs', activeVersionId: '301000000000002' },
      { flowId: 'ns__Other', activeVersionId: '301000000000003' },
      { flowId: 'Not_Record_Triggered', activeVersionId: '301000000000004' },
    ];
    const placed = placeUnreadFlows(unread, view);
    expect(placed.unplaced).toEqual([]);
    expect(placed.candidates.map((c) => [c.flowId, c.apiName, c.metadata.start!.object])).toEqual([
      ['ns__Theirs', 'ns__Theirs', 'Account'],
      ['ns__Other', 'ns__Other', 'Quote'],
    ]);
    const group = onlyGroup([ordered('Mine', 10), ...placed.candidates]);
    expect(group.flows.map((f) => [f.flowId, f.triggerOrder])).toEqual([['Mine', 10], ['ns__Theirs', 30]]);

    expect(placeUnreadFlows(unread, null)).toEqual({
      candidates: [],
      unplaced: ['Not_Record_Triggered', 'ns__Other', 'ns__Theirs'],
    });
  });

  it('U096: finds the row of a flow by API name when the row has no active version id', () => {
    const row = viewRow('Theirs', { NamespacePrefix: 'ns' });
    const placed = placeUnreadFlows([{ flowId: 'ns__Theirs', activeVersionId: null }], [row]);
    expect(placed.candidates.map((c) => [c.flowId, c.apiName])).toEqual([['ns__Theirs', 'ns__Theirs']]);
  });

  it('U096: a full API name carries its namespace exactly once', () => {
    expect(flowApiName('Sync', 'ns')).toBe('ns__Sync');
    expect(flowApiName('ns__Sync', 'ns')).toBe('ns__Sync');
    expect(flowApiName('Sync', null)).toBe('Sync');
  });

  /** Every order of `items`. */
  function permutations<T>(items: T[]): T[][] {
    if (items.length < 2) return [items];
    return items.flatMap((item, i) =>
      permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
    );
  }

  /** Two objects with the label "Invoice"; the unread flow ns__M runs on ns__Invoice__c. */
  function sharedLabel(unreadObject: FlowDefinitionViewRow['TriggerObjectOrEvent']) {
    const on = (flow: FlowConflictCandidate, object: string): FlowConflictCandidate => {
      flow.metadata.start!.object = object;
      return flow;
    };
    const flows = [
      on(ordered('A', 10), 'ns__Invoice__c'),
      on(ordered('B', 20), 'ns__Invoice__c'),
      on(ordered('C', 10), 'Invoice__c'),
    ];
    const rows = [
      ...flows.map((f) =>
        viewRow(f.flowId, {
          TriggerObjectOrEventLabel: 'Invoice',
          TriggerObjectOrEvent: { QualifiedApiName: f.metadata.start!.object! },
        }),
      ),
      viewRow('ns__M', {
        TriggerObjectOrEventLabel: 'Invoice',
        TriggerObjectOrEvent: unreadObject,
        TriggerOrder: null,
      }),
    ];
    return { flows, rows, unread: [{ flowId: 'ns__M', activeVersionId: null }] };
  }

  it('U149: a flow on one of two objects with the same label joins its own object, in any read order', () => {
    const { flows, rows, unread } = sharedLabel({ QualifiedApiName: 'ns__Invoice__c' });
    for (const [i, viewRows] of permutations(rows).entries()) {
      const read = permutations(flows)[i % 6]!;
      const { candidates, unplaced } = placeUnreadFlows(unread, viewRows);
      const groups = detectTriggerConflicts([...read, ...candidates]);
      expect(unplaced).toEqual([]);
      expect(groups.map((g) => [g.objectApiName, g.flagged, g.flows.map((f) => f.flowId)])).toEqual([
        ['ns__Invoice__c', true, ['A', 'B', 'ns__M']],
      ]);
    }
  });

  it('U096: never groups by label: without the API name of the object the flow is unplaced, in any read order', () => {
    for (const missing of [null, undefined, { QualifiedApiName: null }]) {
      const { flows, rows, unread } = sharedLabel(missing);
      for (const [i, viewRows] of permutations(rows).entries()) {
        const read = permutations(flows)[i % 6]!;
        const { candidates, unplaced } = placeUnreadFlows(unread, viewRows);
        expect(candidates).toEqual([]);
        expect(unplaced).toEqual(['ns__M']);
        expect(detectTriggerConflicts([...read, ...candidates]).map((g) => g.objectApiName)).toEqual([
          'ns__Invoice__c',
        ]);
      }
    }
  });

  it('U096: a flow that no other flow can share a trigger with is not called unplaced', () => {
    const alone = viewRow('ns__M', { TriggerObjectOrEventLabel: 'Invoice', TriggerObjectOrEvent: null });
    const unread = [{ flowId: 'ns__M', activeVersionId: null }];
    expect(placeUnreadFlows(unread, [viewRow('A'), alone]).unplaced).toEqual([]);
    expect(placeUnreadFlows(unread, [viewRow('A'), { ...alone, TriggerObjectOrEventLabel: null }]).unplaced).toEqual([
      'ns__M',
    ]);
  });

  it('U096: a flow whose event the view does not name is unplaced, not dropped', () => {
    const rows = [viewRow('A'), viewRow('ns__M', { RecordTriggerType: null })];
    expect(placeUnreadFlows([{ flowId: 'ns__M', activeVersionId: null }], rows)).toEqual({
      candidates: [],
      unplaced: ['ns__M'],
    });
    // A before-delete flow has one possible event.
    const deletes = rows.map((r) => ({ ...r, TriggerType: 'RecordBeforeDelete', RecordTriggerType: null }));
    const { candidates } = placeUnreadFlows([{ flowId: 'ns__M', activeVersionId: null }], deletes);
    expect(candidates[0]!.metadata.start!.recordTriggerType).toBe('Delete');
  });

  it('U149: a flow whose definition was not read never lets its group count as fully ordered', () => {
    const unread = conflictCandidateFromFlowView(viewRow('ns__M', { TriggerOrder: 5 }), 'Account');
    const group = onlyGroup([ordered('A', 10), unread]);
    expect(group.flagged).toBe(true);
    expect(group.flows.map((f) => [f.flowId, f.orderIssue, f.scheduledPaths])).toEqual([
      ['ns__M', 'pathsUnread', null],
      ['A', null, 0],
    ]);
    const text = describeGroupOrder(group);
    expect(text).toMatch(/Definition not read: ns__M\. .*not known.*scheduled or asynchronous paths/);
    expect(text).not.toMatch(/as listed/);
    expect(describeFlowOrder(group.flows[0]!)).toBe('Trigger order 5, paths not read');
  });

  it('U096: says that paths were not read also when the flow has another order issue', () => {
    const unread = conflictCandidateFromFlowView(viewRow('ns__M', { TriggerOrder: 10 }), 'Account');
    const group = onlyGroup([ordered('A', 10), unread]);
    expect(group.flows.map((f) => f.orderIssue)).toEqual(['duplicate', 'duplicate']);
    expect(describeGroupOrder(group)).toMatch(/Definition not read: ns__M\./);
  });

  it('U149: an unread before-save flow has no later paths, so distinct orders are not flagged', () => {
    const unread = conflictCandidateFromFlowView(
      viewRow('ns__M', { TriggerType: 'RecordBeforeSave', TriggerOrder: 20 }),
      'Account',
    );
    const group = onlyGroup([ordered('A', 10, 'Create', 'RecordBeforeSave'), unread]);
    expect(group.flagged).toBe(false);
    expect(group.flows.map((f) => [f.flowId, f.orderIssue, f.scheduledPaths, f.entryCriteriaRead])).toEqual([
      ['A', null, 0, true],
      ['ns__M', null, 0, false],
    ]);
    expect(describeFlowOrder(group.flows[1]!)).toBe('Trigger order 20');
    const text = describeGroupOrder(group);
    expect(text).toMatch(/as listed/);
    expect(text).not.toMatch(/Definition not read|asynchronous/);
  });

  it('U096: an unread before-save flow with a missing, shared or unread order is flagged for that alone', () => {
    const cases = [
      [null, ['unset'], /No trigger order set: ns__M\./],
      [10, ['duplicate', 'duplicate'], /Same trigger order value: A, ns__M\./],
      [undefined, ['unreadable'], /ns__M: the trigger order could not be read/],
    ] as const;
    for (const [TriggerOrder, issues, sentence] of cases) {
      const unread = conflictCandidateFromFlowView(
        viewRow('ns__M', { TriggerType: 'RecordBeforeSave', TriggerOrder }),
        'Account',
      );
      const group = onlyGroup([ordered('A', 10, 'Create', 'RecordBeforeSave'), unread]);
      expect(group.flagged).toBe(true);
      expect(group.flows.map((f) => f.orderIssue).filter(Boolean)).toEqual(issues);
      const text = describeGroupOrder(group);
      expect(text).toMatch(sentence);
      expect(text).not.toMatch(/Definition not read|asynchronous/);
    }
  });

  it('U149: says where to check an unread after-save flow', () => {
    const unread = conflictCandidateFromFlowView(viewRow('ns__M', { TriggerOrder: 5 }), 'Account');
    expect(describeGroupOrder(onlyGroup([ordered('A', 10), unread]))).toContain(
      "it may have only scheduled or asynchronous paths. Check it in Salesforce's Flow Trigger Explorer.",
    );
  });

  it('U096: sentences name flows by API name, which is what breaks a tie', () => {
    const tied = (flowId: string) => ({ ...ordered(flowId, 10), label: 'Sync' });
    const group = onlyGroup([tied('bb__Sync'), tied('aa__Sync')]);
    expect(describeGroupOrder(group)).toContain('Same trigger order value: aa__Sync, bb__Sync.');
  });

  describe('flowsSharingATrigger', () => {
    const ids = (rows: FlowDefinitionViewRow[]) => flowsSharingATrigger(rows).map((r) => r.ApiName);

    it('keeps flows that share object, timing and an event with another one', () => {
      expect(
        ids([
          viewRow('Upd', { RecordTriggerType: 'Update' }),
          viewRow('Both', { RecordTriggerType: 'CreateAndUpdate' }),
          viewRow('Before', { TriggerType: 'RecordBeforeSave' }),
          viewRow('Other_Object', { TriggerObjectOrEvent: { QualifiedApiName: 'Contact' } }),
        ]),
      ).toEqual(['Upd', 'Both']);
    });

    it('U096: compares by label only to rule a flow out, and keeps every flow it cannot rule out', () => {
      const noName = { TriggerObjectOrEvent: null };
      expect(ids([viewRow('A'), viewRow('B', noName)])).toEqual(['A', 'B']);
      expect(ids([viewRow('A'), viewRow('B', { ...noName, TriggerObjectOrEventLabel: 'Contact' })])).toEqual([]);
      expect(ids([viewRow('A'), viewRow('B', { ...noName, TriggerObjectOrEventLabel: null })])).toEqual(['A', 'B']);
    });
  });

  it('U096: keeps the published types: a result is still a FlowConflictGroup and an old literal still compiles', () => {
    const legacy: FlowConflictGroup = {
      objectApiName: 'Account',
      triggerTiming: 'AfterSave',
      triggerEvent: 'Create',
      flows: [{ flowId: 'A', label: 'A', entryCriteriaSummary: null }],
    };
    const result: FlowConflictGroup[] = detectTriggerConflicts([ordered('A', 1), ordered('B', 2)]);
    expect([legacy, ...result]).toHaveLength(2);
  });
});
