import { describe, it, expect } from 'vitest';
import fs from 'fs';
import * as heuristics from '../../src/lib/explain-heuristics.js';

const { runHeuristicAnalysis } = heuristics;

// Captured with the installed Salesforce CLI 2.161.16 (no org exists here): its own
// DeployResultFormatter (plugin-deploy-retrieve 4.4.7) and source-deploy-retrieve turned a
// failed Metadata API deploy response into the `--json` envelope and the terminal text that
// `sf project deploy start|report` print. The response itself is synthetic, with placeholder
// ids and paths; the notification code is a placeholder. `deploy-start-no-org.json` is the
// real error envelope of `sf project deploy start --json` with no org (stack trimmed).
const fixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
const FAILED_JSON = fixture('deploy-start-failed.json');
const FAILED_TEXT = fixture('deploy-start-failed.txt');
const NO_ORG_JSON = fixture('deploy-start-no-org.json');

describe('offline catalogue (U064)', () => {
  it('U064: dependency ordering — a component the deploy references but neither org nor deploy has', () => {
    const { findings } = runHeuristicAnalysis('In field: field - no CustomField named Invoice__c.Amount__c found');
    expect(findings.join('\n')).toMatch(/CustomField Invoice__c\.Amount__c.*deploy it first or in the same deployment/);
    const xref = runHeuristicAnalysis('INVALID_CROSS_REFERENCE_KEY: invalid cross reference id');
    expect(xref.findings.join('\n')).toMatch(/dependency/i);
  });

  it('U064: CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY names the automation that failed', () => {
    const { findings } = runHeuristicAnalysis(
      'first error: CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, AccountTrigger: execution of AfterInsert caused by: System.NullPointerException',
    );
    expect(findings.join('\n')).toMatch(/AccountTrigger/);
    expect(findings.join('\n')).toMatch(/trigger, flow or validation rule/);
  });

  it('U064: test failures and failed assertions during a deploy', () => {
    const text = runHeuristicAnalysis('Test Failures [2]\n• AccountServiceTest.createsInvoice');
    expect(text.findings.join('\n')).toMatch(/2 Apex tests? failed during the deploy/);
    expect(text.findings.join('\n')).toContain('sf apex run test');
    const assertion = runHeuristicAnalysis('System.AssertException: Assertion Failed: Expected: 1, Actual: 0');
    expect(assertion.findings.join('\n')).toMatch(/assertion failed/i);
  });

  it('U064: API version retirement and deprecation notices', () => {
    const deprecated = runHeuristicAnalysis('API versions up to 30 are deprecated. See the help article for more information.');
    expect(deprecated.findings.join('\n')).toMatch(/API version 30 or lower/);
    const retired = runHeuristicAnalysis('The API version must be greater than 21.');
    expect(retired.findings.join('\n')).toMatch(/retired/);
    const soap = runHeuristicAnalysis('UNSUPPORTED_API_VERSION: Invalid Api version specified on URL');
    expect(soap.findings.join('\n')).toMatch(/retired API version/);
  });

  it('U064: the terminal output the CLI prints for a failed deploy hits every new entry', () => {
    const all = runHeuristicAnalysis(FAILED_TEXT).findings.join('\n');
    expect(all).toContain('Invoice__c.Amount__c');
    expect(all).toContain('AccountTrigger');
    expect(all).toMatch(/1 Apex test failed during the deploy/);
    expect(all).toMatch(/API version 30 or lower/);
  });
});

describe('structured deploy result first (U063)', () => {
  it('U063: the --json result is read from componentFailures and runTestResult, not from English text', () => {
    const r = runHeuristicAnalysis(FAILED_JSON);
    expect(r.source).toBe('deploy-result');
    expect(r.structured.status).toBe('Failed');
    expect(r.structured.componentFailures).toEqual([
      expect.objectContaining({ type: 'ApexClass', name: 'AccountService', file: 'classes/AccountService.cls', line: 12, column: 9, problem: 'Variable does not exist: accountRepo' }),
      expect.objectContaining({ type: 'PermissionSet', name: 'Invoice_Access', problem: 'In field: field - no CustomField named Invoice__c.Amount__c found' }),
    ]);
    expect(r.structured.testFailures).toEqual([
      expect.objectContaining({ name: 'AccountServiceTest', methodName: 'createsInvoice', stackTrace: 'Class.AccountServiceTest.createsInvoice: line 14, column 1' }),
    ]);
    const all = r.findings.join('\n');
    expect(all).toContain('ApexClass AccountService (classes/AccountService.cls:12:9): Variable does not exist: accountRepo');
    expect(all).toContain('Test AccountServiceTest.createsInvoice failed');
    expect(all).toContain('Average test coverage across all Apex Classes and Triggers is 61%');
    // catalogue hints still attach to the structured problem text
    expect(all).toContain('`CustomField Invoice__c.Amount__c` is not in the org');
    expect(r.markdown).toContain('structured deploy result');
  });

  it('U063: a failure in wording no pattern knows is still reported from the structured result', () => {
    const env = JSON.parse(FAILED_JSON);
    env.result.details.componentFailures = { ...env.result.details.componentFailures[0], problem: 'Erreur inconnue dans la classe' };
    delete env.result.details.runTestResult;
    delete env.result.notifications;
    const r = runHeuristicAnalysis(JSON.stringify(env));
    expect(r.found).toBe(true);
    expect(r.findings).toEqual(['ApexClass AccountService (classes/AccountService.cls:12:9): Erreur inconnue dans la classe']);
  });

  it('U063: JSON after CLI warning lines (as with 2>&1) and an sfdt deploy archive are read too', () => {
    const piped = ' ›   Warning: @salesforce/cli update available from 2.161.16 to 2.162.7.\n' + FAILED_JSON;
    expect(runHeuristicAnalysis(piped).source).toBe('deploy-result');
    const archive = JSON.stringify({ schemaVersion: 'raw-1', type: 'deploy', rawOutput: FAILED_JSON });
    expect(runHeuristicAnalysis(archive).structured.componentFailures).toHaveLength(2);
  });

  it('U063: an sf error envelope is reported by its name and message', () => {
    const r = runHeuristicAnalysis(NO_ORG_JSON);
    expect(r.source).toBe('deploy-result');
    expect(r.findings[0]).toBe(
      'sf reported NoDefaultEnvError: No default environment found. Use -o or --target-org to specify an environment.',
    );
  });

  it('U063: pasted terminal text keeps the pattern pass', () => {
    const r = runHeuristicAnalysis(FAILED_TEXT);
    expect(r.source).toBe('text');
    expect(r.structured).toBeNull();
  });

  it('U063: the AI gets the failures of the structured result, not the whole JSON', () => {
    const r = runHeuristicAnalysis(FAILED_JSON);
    const text = heuristics.formatStructuredForAi(r.structured);
    expect(text).toContain('AccountService');
    expect(text).toContain('createsInvoice');
    expect(text).not.toContain('componentSuccesses');
    expect(text).not.toContain('AccountServiceTest.cls-meta.xml');
  });
});
