// Rule parity with Salesforce Code Analyzer's Flow engine (U097). The inputs
// are Tooling API Flow.Metadata shapes: the Tooling API returns absent
// connectors as null and absent lists as [], so the fixtures do too.

import { describe, it, expect } from 'vitest';
import { normalize, type RawFlowMetadata } from '../src/normalize.js';
import { evaluate, CODE_ANALYZER_FLOW_RULES } from '../src/rules.js';
import { runFlowQuality } from '../src/flow-quality.js';
import type { Finding } from '../src/types.js';

function run(meta: RawFlowMetadata): Finding[] {
  return evaluate(normalize(meta));
}

function byRule(findings: Finding[], ruleId: string): Finding[] {
  return findings.filter((f) => f.ruleId === ruleId);
}

const recordTriggeredStart = (connector: string | null, scheduledPaths: unknown[] = []) => ({
  object: 'Account',
  triggerType: 'RecordAfterSave',
  recordTriggerType: 'Update',
  connector: connector ? { targetReference: connector } : null,
  scheduledPaths,
  filters: [{ field: 'Name', operator: 'IsChanged', value: { booleanValue: true } }],
});

describe('U097: rules Salesforce Code Analyzer has and sfdt lacked', () => {
  it('U097: flags a resource that nothing in the flow references (UnusedResource)', () => {
    const findings = run({
      start: { connector: { targetReference: 'Set_Name' } },
      assignments: [
        {
          name: 'Set_Name',
          label: 'Set name',
          connector: null,
          assignmentItems: [
            { assignToReference: 'varTarget.Name', operator: 'Assign', value: { elementReference: 'frmName' } },
          ],
        },
      ],
      variables: [
        { name: 'varTarget', dataType: 'SObject', objectType: 'Account' },
        { name: 'varNeverUsed', dataType: 'String' },
        { name: 'varInTemplate', dataType: 'String' },
      ],
      formulas: [{ name: 'frmName', dataType: 'String', expression: '{!varInTemplate} & "x"' }],
      constants: [{ name: 'conOrphan', dataType: 'String', value: { stringValue: 'x' } }],
      textTemplates: [],
    });
    const unused = byRule(findings, 'UNUSED_RESOURCE').map((f) => f.location?.resourceName);
    expect(unused.sort()).toEqual(['conOrphan', 'varNeverUsed']);
    expect(byRule(findings, 'UNUSED_RESOURCE')[0]?.codeAnalyzerRule).toBe('UnusedResource');
  });

  it('U097: flags an element not connected to the start element (UnreachableElement)', () => {
    const findings = run({
      start: { connector: { targetReference: 'Check' } },
      decisions: [
        {
          name: 'Check',
          label: 'Check',
          rules: [{ name: 'Yes', label: 'Yes', connector: { targetReference: 'Get_Contacts' } }],
          defaultConnector: null,
        },
      ],
      recordLookups: [
        {
          name: 'Get_Contacts',
          label: 'Get contacts',
          object: 'Contact',
          connector: null,
          faultConnector: { targetReference: 'Log_Error' },
        },
      ],
      assignments: [
        { name: 'Log_Error', label: 'Log error', connector: null },
        { name: 'Orphan', label: 'Orphan', connector: { targetReference: 'Orphan_Child' } },
        { name: 'Orphan_Child', label: 'Orphan child', connector: null },
      ],
      waits: [],
    });
    const unreachable = byRule(findings, 'UNREACHABLE_ELEMENT').map((f) => f.location?.elementApiName);
    expect(unreachable.sort()).toEqual(['Orphan', 'Orphan_Child']);
    expect(byRule(findings, 'UNREACHABLE_ELEMENT')[0]?.codeAnalyzerRule).toBe('UnreachableElement');
  });

  it('U097: does not flag every element when the flow has no start connector to follow', () => {
    const findings = run({ assignments: [{ name: 'A', label: 'A', connector: null }] });
    expect(byRule(findings, 'UNREACHABLE_ELEMENT')).toEqual([]);
  });

  it('U097: follows wait-event and scheduled-path connectors when judging reachability', () => {
    const findings = run({
      start: recordTriggeredStart('Wait_Here', [
        { name: 'Later', connector: { targetReference: 'Async_Step' }, pathType: 'AsyncAfterCommit' },
      ]),
      waits: [
        {
          name: 'Wait_Here',
          label: 'Wait',
          waitEvents: [{ name: 'Ev', connector: { targetReference: 'After_Wait' } }],
          defaultConnector: null,
        },
      ],
      assignments: [
        { name: 'After_Wait', label: 'After wait', connector: null },
        { name: 'Async_Step', label: 'Async step', connector: null },
      ],
    });
    expect(byRule(findings, 'UNREACHABLE_ELEMENT')).toEqual([]);
  });

  it('U097: flags a loop with no next-value connector (MissingNextValueConnector)', () => {
    const findings = run({
      start: { connector: { targetReference: 'Each_Contact' } },
      loops: [
        {
          name: 'Each_Contact',
          label: 'Each contact',
          collectionReference: 'colContacts',
          nextValueConnector: null,
          noMoreValuesConnector: null,
        },
        {
          name: 'Each_Case',
          label: 'Each case',
          collectionReference: 'colCases',
          nextValueConnector: { targetReference: 'Each_Contact' },
          noMoreValuesConnector: null,
        },
      ],
    });
    const flagged = byRule(findings, 'LOOP_MISSING_NEXT_VALUE');
    expect(flagged.map((f) => f.location?.elementApiName)).toEqual(['Each_Contact']);
    expect(flagged[0]?.severity).toBe('high');
    expect(flagged[0]?.codeAnalyzerRule).toBe('MissingNextValueConnector');
  });

  it('U097: flags an external-service callout on the synchronous path of a record trigger (TriggerCallout)', () => {
    const findings = run({
      processType: 'AutoLaunchedFlow',
      start: recordTriggeredStart('Call_Now', [
        { name: 'Async', connector: { targetReference: 'Call_Later' }, pathType: 'AsyncAfterCommit' },
      ]),
      actionCalls: [
        {
          name: 'Call_Now',
          label: 'Call now',
          actionType: 'externalService',
          actionName: 'Payments.charge',
          connector: null,
          faultConnector: null,
        },
        {
          name: 'Call_Later',
          label: 'Call later',
          actionType: 'externalService',
          actionName: 'Payments.charge',
          connector: null,
          faultConnector: null,
        },
      ],
    });
    const flagged = byRule(findings, 'TRIGGER_SYNC_CALLOUT');
    expect(flagged.map((f) => f.location?.elementApiName)).toEqual(['Call_Now']);
    expect(flagged[0]?.codeAnalyzerRule).toBe('TriggerCallout');
  });

  it('U097: does not flag a callout in a flow with no trigger type', () => {
    const findings = run({
      processType: 'AutoLaunchedFlow',
      start: { connector: { targetReference: 'Call_Now' } },
      actionCalls: [
        { name: 'Call_Now', label: 'Call now', actionType: 'externalService', connector: null, faultConnector: null },
      ],
    });
    expect(byRule(findings, 'TRIGGER_SYNC_CALLOUT')).toEqual([]);
  });

  it('U097: flags a callout on the start path of a schedule-triggered flow, in words that fit a schedule (TriggerCallout)', () => {
    const findings = run({
      processType: 'AutoLaunchedFlow',
      start: {
        triggerType: 'Scheduled',
        object: 'Account',
        schedule: { frequency: 'Daily', startDate: '2026-12-22', startTime: '03:30:00.000Z' },
        connector: { targetReference: 'Call_Now' },
        scheduledPaths: [],
      },
      actionCalls: [
        { name: 'Call_Now', label: 'Call now', actionType: 'externalService', connector: null, faultConnector: null },
      ],
    });
    const flagged = byRule(findings, 'TRIGGER_SYNC_CALLOUT');
    expect(flagged.map((f) => f.location?.elementApiName)).toEqual(['Call_Now']);
    const words = `${flagged[0]?.title} ${flagged[0]?.message} ${flagged[0]?.recommendation}`;
    expect(words).toMatch(/schedule-triggered flow/);
    expect(words).not.toMatch(/record/i);
    expect(words).not.toMatch(/Run Asynchronously|scheduled path/i);
  });

  it('U097: flags a wait element in a record-triggered flow (TriggerWaitEvent)', () => {
    const findings = run({
      start: recordTriggeredStart('Pause'),
      waits: [{ name: 'Pause', label: 'Pause', waitEvents: [], defaultConnector: null }],
    });
    const flagged = byRule(findings, 'TRIGGER_WAIT_EVENT');
    expect(flagged.map((f) => f.location?.elementApiName)).toEqual(['Pause']);
    expect(flagged[0]?.codeAnalyzerRule).toBe('TriggerWaitEvent');
    expect(flagged[0]?.message).toMatch(/record-triggered flow/);

    const autolaunched = run({
      start: { connector: { targetReference: 'Pause' } },
      waits: [{ name: 'Pause', label: 'Pause', waitEvents: [], defaultConnector: null }],
    });
    expect(byRule(autolaunched, 'TRIGGER_WAIT_EVENT')).toEqual([]);
  });

  it('U097: flags a wait element in a schedule-triggered flow, in words that fit it', () => {
    // The shape of X14_Wait_Sched, an active flow in the captured records (test/fixtures/flow-map).
    const findings = run({
      processType: 'AutoLaunchedFlow',
      start: {
        triggerType: 'Scheduled',
        object: null,
        schedule: { frequency: 'Daily', startDate: '2026-12-22', startTime: '05:00:00.000Z' },
        connector: { targetReference: 'Pause' },
        scheduledPaths: [],
      },
      waits: [{ name: 'Pause', label: 'Pause', waitEvents: [], defaultConnector: null }],
    });
    const flagged = byRule(findings, 'TRIGGER_WAIT_EVENT');
    expect(flagged.map((f) => f.location?.elementApiName)).toEqual(['Pause']);
    const words = `${flagged[0]?.title} ${flagged[0]?.message} ${flagged[0]?.recommendation}`;
    expect(words).toMatch(/schedule-triggered flow/);
    expect(words).not.toMatch(/record/i);
    expect(words).not.toMatch(/scheduled path/i);
  });

  // A before-save flow can only update the triggering record (Salesforce Help). The "Scheduled Paths" page
  // of Salesforce Help lists "A record is deleted" among the record-triggered flows that can have scheduled
  // paths; whether a before-delete flow can have a scheduled or Run Asynchronously path was not confirmed
  // in an org.
  const recordFlow = (triggerType: string): RawFlowMetadata => ({
    start: { triggerType, object: 'Account', connector: { targetReference: 'C' } },
    actionCalls: [{ name: 'C', actionType: 'externalService', connector: { targetReference: 'W' } }],
    waits: [{ name: 'W', waitEvents: [] }],
  });
  const adviceFor = (triggerType: string, ruleId: string): string => {
    const flagged = byRule(run(recordFlow(triggerType)), ruleId);
    expect(flagged, triggerType).toHaveLength(1);
    return flagged[0]?.recommendation ?? '';
  };

  it('U097: the advice of a before-delete callout finding names asynchronous Apex, and no Run Asynchronously path, scheduled path or after-save flow', () => {
    const advice = adviceFor('RecordBeforeDelete', 'TRIGGER_SYNC_CALLOUT');
    // The advice relies on no path of a record-triggered flow, so none is named.
    expect(advice).not.toMatch(/Run Asynchronously|scheduled path|asynchronous path|after-save/i);
    expect(advice).toMatch(/asynchronous Apex/);
  });

  it('U097: a before-save callout finding points at an after-save flow, not at a path of its own', () => {
    const advice = adviceFor('RecordBeforeSave', 'TRIGGER_SYNC_CALLOUT');
    expect(advice).not.toMatch(/^Move the callout to a Run Asynchronously or scheduled path/);
    expect(advice).toMatch(/after-save record-triggered flow/);
  });

  it('U097: a before-save wait finding points at an after-save flow, and a before-delete one at a schedule-triggered flow', () => {
    const beforeSave = adviceFor('RecordBeforeSave', 'TRIGGER_WAIT_EVENT');
    expect(beforeSave).toMatch(/scheduled path of an after-save record-triggered flow/);
    const beforeDelete = adviceFor('RecordBeforeDelete', 'TRIGGER_WAIT_EVENT');
    expect(beforeDelete).not.toMatch(/scheduled path|after-save/i);
    expect(beforeDelete).toMatch(/schedule-triggered flow/);
  });

  it('U097: an after-save finding advises the paths that flow has', () => {
    expect(adviceFor('RecordAfterSave', 'TRIGGER_SYNC_CALLOUT')).toMatch(/Run Asynchronously or scheduled path/);
    expect(adviceFor('RecordAfterSave', 'TRIGGER_WAIT_EVENT')).toMatch(/^Use a scheduled path/);
  });

  it('U097: advice that names a scheduled path of another flow says it must be after-save', () => {
    expect(adviceFor('PlatformEvent', 'TRIGGER_WAIT_EVENT')).toMatch(/scheduled path of an after-save record-triggered flow/);
  });

  it('U097: names record, schedule and platform event triggers, and calls any other "a triggered flow"', () => {
    const names: Record<string, string> = {
      RecordAfterSave: 'a record-triggered flow',
      RecordBeforeSave: 'a record-triggered flow',
      RecordBeforeDelete: 'a record-triggered flow',
      Scheduled: 'a schedule-triggered flow',
      PlatformEvent: 'a platform event-triggered flow',
      Capability: 'a triggered flow',
      Segment: 'a triggered flow',
    };
    for (const [triggerType, name] of Object.entries(names)) {
      const findings = run(recordFlow(triggerType));
      expect(byRule(findings, 'TRIGGER_SYNC_CALLOUT')[0]?.title, triggerType).toContain(` of ${name}`);
      expect(byRule(findings, 'TRIGGER_WAIT_EVENT')[0]?.title, triggerType).toContain(` in ${name}`);
    }
  });

  it('U097: applies both trigger checks to every flow with a trigger type, as the engine does', () => {
    for (const triggerType of ['PlatformEvent', 'Capability']) {
      const findings = run({
        start: { triggerType, connector: { targetReference: 'Call_Now' }, scheduledPaths: [] },
        actionCalls: [
          { name: 'Call_Now', label: 'Call now', actionType: 'externalService', connector: { targetReference: 'Pause' }, faultConnector: null },
        ],
        waits: [{ name: 'Pause', label: 'Pause', waitEvents: [], defaultConnector: null }],
      });
      expect(byRule(findings, 'TRIGGER_SYNC_CALLOUT'), triggerType).toHaveLength(1);
      expect(byRule(findings, 'TRIGGER_WAIT_EVENT'), triggerType).toHaveLength(1);
      for (const f of [...byRule(findings, 'TRIGGER_SYNC_CALLOUT'), ...byRule(findings, 'TRIGGER_WAIT_EVENT')]) {
        // The title and message describe this flow; only advice may point at another flow type.
        expect(`${f.title} ${f.message}`, triggerType).not.toMatch(/record/i);
      }
    }
  });

  it('U097: the trigger check family titles fit every trigger type', () => {
    const report = runFlowQuality({
      label: 'Nightly',
      description: 'documented',
      start: { triggerType: 'Scheduled', connector: { targetReference: 'Call_Now' }, scheduledPaths: [] },
      actionCalls: [
        { name: 'Call_Now', label: 'Call now', description: 'x', actionType: 'externalService', connector: { targetReference: 'Pause' }, faultConnector: { targetReference: 'Pause' } },
      ],
      waits: [{ name: 'Pause', label: 'Pause', description: 'x', waitEvents: [], defaultConnector: null }],
    });
    const titles = report.issueFamilies
      .filter((f) => f.scoreFamily === 'trigger_sync_callouts' || f.scoreFamily === 'trigger_wait_events')
      .map((f) => f.title);
    expect(titles).toHaveLength(2);
    for (const title of titles) expect(title).not.toMatch(/record/i);
  });

  it('U097: maps sfdt rule ids to Code Analyzer Flow rule names', () => {
    expect(CODE_ANALYZER_FLOW_RULES).toMatchObject({
      UNUSED_RESOURCE: 'UnusedResource',
      UNREACHABLE_ELEMENT: 'UnreachableElement',
      LOOP_MISSING_NEXT_VALUE: 'MissingNextValueConnector',
      TRIGGER_SYNC_CALLOUT: 'TriggerCallout',
      TRIGGER_WAIT_EVENT: 'TriggerWaitEvent',
      FAULT_PATH_MISSING: 'MissingFaultHandler',
      DML_INSIDE_LOOP: 'DbInLoop',
      QUERIES_INSIDE_LOOP: 'DbInLoop',
      HARD_CODED_ID: 'HardcodedId',
      BROAD_ENTRY_CRITERIA: 'TriggerEntryCriteria',
      FLOW_DESC_MISSING: 'MissingDescription',
    });
    const findings = run({ label: 'X' });
    expect(byRule(findings, 'FLOW_DESC_MISSING')[0]?.codeAnalyzerRule).toBe('MissingDescription');
  });

  it('U097: the new checks reach the scored report with readable family titles', () => {
    const report = runFlowQuality({
      label: 'Orders',
      description: 'documented',
      start: { connector: null },
      variables: [{ name: 'varNeverUsed', dataType: 'String', description: 'x' }],
    });
    const family = report.issueFamilies.find((f) => f.scoreFamily === 'unused_resources');
    expect(family?.title).toBe('Unused resources');
    expect(family?.severity).toBe('medium');
  });
});
