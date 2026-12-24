import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  stripAnsi,
  SMART_DEPLOY_PREVIEW_ARGS,
  readSmartDeployJson,
  summaryLines,
  deployActionFor,
  isValidationJobId,
  buildQuickDeployCommand,
  type SmartDeploySummary,
} from '../src/lib/smart-deploy-output.js';

// What `sfdt deploy --smart --dry-run --json` prints. The CLI's own test
// (test/commands/deploy.test.js) checks that it emits exactly these files.
const fixture = (name: string) =>
  readFileSync(new URL(`../../test/fixtures/sfdt-deploy-smart-json/${name}`, import.meta.url), 'utf8');
const PASSED = fixture('validate-passed.json');
const FAILED = fixture('validate-failed.json');
const CHECK_FAILED = fixture('check-failed.json');
const CHECK_PASSED = fixture('check-passed.json');
const PROGRESS = '  Delta: 9 additive, 9 destructive component(s).\n  Validation succeeded — no changes applied.';

function summaryOf(stdout: string): SmartDeploySummary {
  const read = readSmartDeployJson(stdout);
  if (read.kind !== 'summary') throw new Error(`expected a summary, got ${read.kind}`);
  return read.summary;
}

describe('stripAnsi', () => {
  it('removes color escapes but not bracketed words', () => {
    expect(stripAnsi('[36m  Delta: 1 additive[39m')).toBe('  Delta: 1 additive');
    expect(stripAnsi('org [PRODUCTION] [validate]')).toBe('org [PRODUCTION] [validate]');
  });
});

describe('readSmartDeployJson', () => {
  it('U176: the preview asks the CLI for its --json envelope', () => {
    expect(SMART_DEPLOY_PREVIEW_ARGS).toEqual(['deploy', '--smart', '--dry-run', '--json']);
  });

  it('U176: reads the delta, test level, production flag and validation job id from the envelope', () => {
    expect(summaryOf(PASSED)).toEqual({
      org: 'dev',
      base: 'main',
      head: 'HEAD',
      production: true,
      validation: true,
      addCount: 2,
      delCount: 1,
      overwriteProtected: 0,
      unmappedCount: 0,
      notDeleted: [],
      testLevel: 'RunSpecifiedTests',
      tests: ['N1FixATest'],
      testReason: 'changed Apex',
      noChanges: false,
      succeeded: true,
      failed: false,
      failureDetail: undefined,
      jobId: '0Af000000000001AAA',
      quickDeployEligible: true,
      report: [
        'Validated Source [6]:',
        '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls)',
        '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls-meta.xml)',
        '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls)',
        '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls-meta.xml)',
        '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls)',
        '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls-meta.xml)',
        'Tests: 1 passing, 0 failing, 1 total (52 ms)',
        'Deploy URL: <deploy-url>',
      ],
    });
  });

  it('U006: a passed validation carries one line per file sf validated, for the SFDT Results channel', () => {
    const report = summaryOf(PASSED).report;
    expect(report[0]).toBe('Validated Source [6]:');
    expect(report.filter((l) => /^ {2}(Changed|Unchanged) ApexClass /.test(l))).toHaveLength(6);
  });

  it('U006: a passed NoTestRun check carries the created, changed and unchanged files and the deleted ones', () => {
    const summary = summaryOf(CHECK_PASSED);
    expect(summary.succeeded).toBe(true);
    expect(summary.quickDeployEligible).toBe(false);
    expect(summary.report).toEqual([
      'Validated Source [5]:',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls)',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls-meta.xml)',
      '  Unchanged ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls)',
      '  Unchanged ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls-meta.xml)',
      '  Created CustomObject Example__c (force-app/main/default/objects/Example__c/Example__c.object-meta.xml)',
      'Deleted Source [2]:',
      '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls)',
      '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls-meta.xml)',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: every report line reaches the summary: a long file list is not capped', () => {
    const envelope = JSON.parse(CHECK_PASSED);
    envelope.result.report = [
      { level: 'info', text: 'Validated Source [3000]:' },
      ...Array.from({ length: 3000 }, (_, i) => ({ level: 'info', text: `  Changed ApexClass Class${i} (classes/Class${i}.cls)` })),
    ];
    expect(summaryOf(JSON.stringify(envelope)).report).toHaveLength(3001);
  });

  it('U176: a failed validation is read from the error envelope data, with sf\'s reason', () => {
    const summary = summaryOf(FAILED);
    expect(summary.failed).toBe(true);
    expect(summary.succeeded).toBe(false);
    expect(summary.jobId).toBe('0Af000000000002AAA');
    expect(summary.quickDeployEligible).toBe(false);
    expect(summary.failureDetail).toContain('N1FixATest.testA');
  });

  it('U006: a failed check carries what sf reported: each component failure with its type, name, problem and line:column', () => {
    const summary = summaryOf(CHECK_FAILED);
    expect(summary.failed).toBe(true);
    expect(summary.failureDetail).toContain('ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
    expect(summary.report).toEqual([
      'Component failures [2]:',
      '  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)',
      '  CustomObject Example__c: Must specify a non-empty label for the CustomObject',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: a failed validation names sf project deploy report for the full detail', () => {
    expect(summaryOf(FAILED).report).toEqual([
      'For each component and test failure with its stack trace: sf project deploy report --job-id 0Af000000000002AAA --target-org dev',
    ]);
  });

  it('U006: the SFDT Results channel shows those lines', () => {
    const extensionSource = readFileSync(new URL('../src/extension.ts', import.meta.url), 'utf8');
    expect(extensionSource).toMatch(/for \(const line of read\.summary\.report\) results\.appendLine\(line\)/);
  });

  it('U176: printed progress lines are not parsed; without an envelope the CLI is too old', () => {
    expect(readSmartDeployJson(PROGRESS)).toEqual({ kind: 'none' });
    expect(readSmartDeployJson('')).toEqual({ kind: 'none' });
  });

  it('U176: an error envelope without an outcome (no config, unknown org) is an error', () => {
    const stdout = JSON.stringify({ status: 2, name: 'ConfigError', message: 'Run sfdt init', exitCode: 2, warnings: [] });
    expect(readSmartDeployJson(stdout)).toEqual({ kind: 'error', message: 'Run sfdt init' });
  });

  it('progress on stderr before the envelope does not matter', () => {
    expect(summaryOf(`${PROGRESS}\n${PASSED}`).jobId).toBe('0Af000000000001AAA');
  });
});

describe('summaryLines', () => {
  it('renders the summary with the validation job', () => {
    expect(summaryLines(summaryOf(PASSED))).toEqual([
      'Org: dev  ⚠ PRODUCTION',
      'Delta range: main...HEAD',
      'Delta: 2 additive, 1 destructive component(s)',
      'Test level: RunSpecifiedTests (N1FixATest) — changed Apex',
      'Validation job: 0Af000000000001AAA',
    ]);
  });

  it('U011: names each removed component the CLI did not delete, with its reason, also when nothing else changed', () => {
    const reason = 'still in the source at force-app/parked/classes/Parked.cls, which is not deployed (.forceignore or __tests__)';
    const envelope = JSON.parse(PASSED);
    envelope.result.notDeleted = [{ type: 'ApexClass', member: 'Parked', code: 'in-source-not-deployed', reason, path: 'force-app/parked/classes/Parked.cls' }];
    const summary = summaryOf(JSON.stringify(envelope));

    expect(summary.notDeleted).toEqual([`ApexClass:Parked: ${reason}`]);
    expect(summaryLines(summary)).toContain(`Removed, not deleted: ApexClass:Parked: ${reason}`);
    expect(summaryLines({ ...summary, noChanges: true })).toEqual([
      'Org: dev  ⚠ PRODUCTION',
      'Delta range: main...HEAD',
      'No metadata changes detected — nothing to deploy.',
      `Removed, not deleted: ApexClass:Parked: ${reason}`,
    ]);
  });

  it('short-circuits on an empty delta', () => {
    const summary = { ...summaryOf(PASSED), noChanges: true };
    expect(summaryLines(summary)).toEqual(['Org: dev  ⚠ PRODUCTION', 'Delta range: main...HEAD', 'No metadata changes detected — nothing to deploy.']);
  });
});

describe('deployActionFor', () => {
  it('U177: a passed production validation is promoted with sf project deploy quick --job-id, behind a confirmation that names the job', () => {
    const action = deployActionFor(summaryOf(PASSED), 'fallback-org');
    expect(action.kind).toBe('quick');
    if (action.kind !== 'quick') return;
    expect(action.jobId).toBe('0Af000000000001AAA');
    expect(action.command).toBe('sf project deploy quick --job-id 0Af000000000001AAA --target-org dev');
    expect(action.confirmLabel).toBe('Deploy to PRODUCTION');
    expect(action.message).toContain('0Af000000000001AAA');
    expect(action.message).toContain('"dev"');
    expect(action.message).toMatch(/PRODUCTION/);
  });

  it('U177: no quick deploy without an eligible job; the delta is deployed again with sfdt deploy --smart', () => {
    for (const change of [
      { quickDeployEligible: false },
      { jobId: undefined },
      { jobId: 'not-a-job-id' },
    ] as Partial<SmartDeploySummary>[]) {
      const action = deployActionFor({ ...summaryOf(PASSED), ...change }, 'fallback-org');
      expect(action, JSON.stringify(change)).toMatchObject({ kind: 'redeploy', args: ['deploy', '--smart'] });
    }
  });

  it('keeps the sandbox wording for a non-production redeploy', () => {
    const action = deployActionFor({ ...summaryOf(PASSED), production: false, quickDeployEligible: false, org: undefined }, 'uat');
    expect(action).toMatchObject({ kind: 'redeploy', confirmLabel: 'Deploy' });
    expect(action.message).toContain('"uat"');
  });
});

describe('isValidationJobId', () => {
  it('accepts 15- and 18-char 0Af ids', () => {
    expect(isValidationJobId('0Af5g00000KxYzD')).toBe(true);
    expect(isValidationJobId('0Af5g00000KxYzDcAB')).toBe(true);
  });
  it('rejects wrong prefixes, lengths, and characters', () => {
    expect(isValidationJobId('0055g00000KxYzD')).toBe(false);
    expect(isValidationJobId('0Af5g00000KxYz')).toBe(false);
    expect(isValidationJobId('0Af5g00000KxYzDc')).toBe(false);
    expect(isValidationJobId('0Af5g00000KxYzD; rm -rf /')).toBe(false);
    expect(isValidationJobId(' 0Af5g00000KxYzD')).toBe(false);
    expect(isValidationJobId('')).toBe(false);
  });
});

describe('buildQuickDeployCommand', () => {
  // The command targets the sf CLI directly: the sfdt deployment-assistant
  // path can't promote a smart-deploy validation job (its quick-deploy
  // confirm read is not SFDT_NON_INTERACTIVE-gated and its non-interactive
  // branch requires — and would archive/tag — a manifest/release manifest).
  it('builds the direct sf quick-deploy command', () => {
    expect(buildQuickDeployCommand({ jobId: '0Af5g00000KxYzD', org: 'dev' })).toBe(
      'sf project deploy quick --job-id 0Af5g00000KxYzD --target-org dev',
    );
  });
  it('quotes an org alias with spaces', () => {
    expect(buildQuickDeployCommand({ jobId: '0Af5g00000KxYzD', org: 'My Org' })).toBe(
      `sf project deploy quick --job-id 0Af5g00000KxYzD --target-org 'My Org'`,
    );
  });
  it('omits the org when not given', () => {
    expect(buildQuickDeployCommand({ jobId: '0Af5g00000KxYzD' })).toBe(
      'sf project deploy quick --job-id 0Af5g00000KxYzD',
    );
  });
  it('contains no shell redirects or env prefixes (PowerShell-safe)', () => {
    const cmd = buildQuickDeployCommand({ jobId: '0Af5g00000KxYzD', org: 'dev' });
    expect(cmd).not.toMatch(/[<>]|SFDT_/);
  });
});
