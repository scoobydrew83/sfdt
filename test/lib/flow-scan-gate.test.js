import { describe, it, expect } from 'vitest';
import { evaluateFlowScanGate, parseFlowScanGateOptions } from '../../src/lib/flow-scan-gate.js';

const report = (developerName, overallScore, severities) => ({
  developerName,
  label: developerName.replace(/_/g, ' '),
  overallScore,
  issueFamilies: severities.map((severity, i) => ({
    scoreFamily: `family_${i}`,
    title: `Family ${i}`,
    severity,
    instanceCount: 1,
  })),
});

const scan = {
  totalFlows: 3,
  reports: [
    report('Low_Score', 48, ['high', 'low']),
    report('Medium_Only', 82, ['medium', 'info']),
    report('Clean', 100, ['info']),
  ],
  errors: [{ developerName: 'Unreadable', message: 'fetch failed' }],
};

describe('U098: flow scan CI gate', () => {
  it('U098: --fail-on high fails only flows with a high-severity issue', () => {
    const gate = evaluateFlowScanGate(scan, { failOn: 'high' });
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((f) => f.developerName)).toEqual(['Low_Score']);
    expect(gate.failures[0].reasons[0]).toMatch(/high/);
  });

  it('U098: --fail-on medium also catches medium findings, never info', () => {
    const gate = evaluateFlowScanGate(scan, { failOn: 'medium' });
    expect(gate.failures.map((f) => f.developerName)).toEqual(['Low_Score', 'Medium_Only']);
  });

  it('U098: --min-score fails flows that score below the floor', () => {
    const gate = evaluateFlowScanGate(scan, { minScore: 80 });
    expect(gate.passed).toBe(false);
    expect(gate.failures.map((f) => f.developerName)).toEqual(['Low_Score']);
    expect(gate.failures[0].reasons[0]).toMatch(/48.*80/);
  });

  it('U098: passes when every flow was read and nothing crosses the thresholds', () => {
    const gate = evaluateFlowScanGate(scan, { failOn: 'high', minScore: 40 });
    expect(gate.passed).toBe(false);
    const lenient = evaluateFlowScanGate({ reports: [scan.reports[2]], errors: [] }, { failOn: 'low', minScore: 90 });
    expect(lenient).toMatchObject({ passed: true, checked: 1, failures: [], unchecked: [] });
  });

  it('U098: fails when a flow could not be read, and names it', () => {
    const partial = evaluateFlowScanGate({ ...scan, reports: [scan.reports[2]] }, { failOn: 'low', minScore: 90 });
    expect(partial).toMatchObject({ passed: false, checked: 1, failures: [], unchecked: ['Unreadable'] });
  });

  it('U098: fails when no flow was read at all', () => {
    const none = evaluateFlowScanGate(
      { reports: [], errors: [{ developerName: 'A', message: 'INVALID_SESSION_ID' }, { developerName: 'B', message: 'INVALID_SESSION_ID' }] },
      { failOn: 'high' },
    );
    expect(none).toMatchObject({ passed: false, checked: 0, failures: [], unchecked: ['A', 'B'] });
  });

  it('U098: passes an org with no active flows and no errors, with nothing checked', () => {
    expect(evaluateFlowScanGate({ reports: [], errors: [] }, { failOn: 'high' })).toMatchObject({
      passed: true,
      checked: 0,
      unchecked: [],
    });
  });

  it('U098: a flow with no score fails --min-score instead of slipping through', () => {
    const gate = evaluateFlowScanGate({ reports: [{ developerName: 'No_Score', issueFamilies: [] }], errors: [] }, { minScore: 50 });
    expect(gate).toMatchObject({ passed: false, failures: [{ developerName: 'No_Score', reasons: [expect.stringMatching(/no score/)] }] });
  });

  it('U098: no gate options means no gate', () => {
    expect(evaluateFlowScanGate(scan, {})).toBeNull();
  });

  it('U098: rejects an unknown severity or a score outside 0-100', () => {
    expect(() => parseFlowScanGateOptions({ failOn: 'critical' })).toThrow(/--fail-on/);
    expect(() => parseFlowScanGateOptions({ minScore: '101' })).toThrow(/--min-score/);
    expect(() => parseFlowScanGateOptions({ minScore: 'abc' })).toThrow(/--min-score/);
    expect(parseFlowScanGateOptions({ failOn: 'MEDIUM', minScore: '70' })).toEqual({ failOn: 'medium', minScore: 70 });
    expect(parseFlowScanGateOptions({})).toEqual({ failOn: null, minScore: null });
  });
});
