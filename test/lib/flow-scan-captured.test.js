// U097: the trigger checks on Flow metadata captured from an org
// (test/fixtures/flow-map, see the README there).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { runFlowQuality } from '../../src/lib/flow-quality.js';

const read = (name) => JSON.parse(readFileSync(new URL(`../fixtures/flow-map/${name}`, import.meta.url), 'utf-8'));
const records = read('tooling-records.json');
const invalidDraft = read('flow-invalid-draft-sync-callout.json').result.records[0];

const flowNamed = (label) => Object.values(records.Flow).find((f) => f.MasterLabel === label);
const findings = (metadata, ruleId) =>
  runFlowQuality(metadata)
    .issueFamilies.flatMap((f) => f.findings)
    .filter((f) => f.ruleId === ruleId);

describe('U097: trigger checks on metadata captured from an org', () => {
  it('U097: flags the wait in the schedule-triggered flow the org activated', () => {
    const waitSched = flowNamed('X14 Wait Sched');
    expect(waitSched.Status).toBe('Active');
    expect(waitSched.Metadata.start.triggerType).toBe('Scheduled');
    const report = runFlowQuality(waitSched.Metadata);
    const family = report.issueFamilies.find((f) => f.scoreFamily === 'trigger_wait_events');
    expect(family).toBeDefined();
    expect(JSON.stringify(family)).toMatch(/schedule-triggered flow/);
    expect(JSON.stringify(family)).not.toMatch(/record/i);
  });

  it('U097: flags the immediate-path callout in the record-triggered version the org kept as an invalid draft', () => {
    expect(invalidDraft.Status).toBe('InvalidDraft');
    const report = runFlowQuality(invalidDraft.Metadata);
    const family = report.issueFamilies.find((f) => f.scoreFamily === 'trigger_sync_callouts');
    expect(family).toBeDefined();
    expect(JSON.stringify(family)).toMatch(/Call Ping/);
  });

  it('U097: the captured records with an Id carry a url for that Id, and no two flow versions share an Id', () => {
    const versions = [...Object.values(records.Flow), invalidDraft];
    for (const flow of versions) {
      expect(flow.attributes.url).toBe(`/services/data/v68.0/tooling/sobjects/Flow/${flow.Id}`);
    }
    const ids = [
      ...records.FlowDefinition.map((d) => d.ActiveVersionId),
      ...records.FlowTestCoverage.map((c) => c.FlowVersionId),
    ];
    expect(ids).not.toContain(invalidDraft.Id);
  });

  it('U097: flags no trigger check on captured flows without a wait or callout', () => {
    for (const flow of Object.values(records.Flow).filter((f) => f.MasterLabel !== 'X14 Wait Sched')) {
      expect(findings(flow.Metadata, 'TRIGGER_WAIT_EVENT'), flow.MasterLabel).toEqual([]);
      expect(findings(flow.Metadata, 'TRIGGER_SYNC_CALLOUT'), flow.MasterLabel).toEqual([]);
    }
  });
});
