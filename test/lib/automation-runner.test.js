import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

vi.mock('../../src/lib/org-query.js', async (importOriginal) => ({ ...(await importOriginal()), query: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { query } from '../../src/lib/org-query.js';
import { findAutomationType } from '@sfdt/flow-core';
import {
  resolveTarget,
  fetchMetadata,
  flipStatusXml,
  setAutomationState,
} from '../../src/lib/automation-runner.js';
import { readLedger, foldEntries, undoChange, recordIntent, recordOutcome, _resetReversersForTests } from '../../src/lib/ledger.js';
import { isProductionOrg, guardProduction } from '../../src/lib/org-facts.js';
import { forgetSandboxStatus } from '../../src/lib/org-session.js';

let logDir;
let config;

beforeEach(async () => {
  logDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-auto-'));
  config = { _projectRoot: logDir, logDir };
  vi.mocked(query).mockReset().mockResolvedValue([]);
  vi.mocked(execa).mockReset().mockResolvedValue({ stdout: '{"status":0}' });
});

afterEach(async () => {
  await fs.remove(logDir);
});

const VR = {
  Id: '03dx',
  ValidationName: 'Region_Required',
  Active: true,
  EntityDefinition: { QualifiedApiName: 'Account' },
};
const VR_METADATA = {
  active: true,
  errorConditionFormula: 'ISBLANK(Region__c)',
  errorMessage: 'Region is required',
  description: 'keep me',
};

/** Route SOQL by pattern. */
function routeQueries(handlers) {
  vi.mocked(query).mockImplementation(async (_org, soql) => {
    for (const [pattern, rows] of handlers) {
      if (pattern.test(soql)) {
        if (rows instanceof Error) throw rows;
        return rows;
      }
    }
    return [];
  });
}

describe('resolveTarget', () => {
  it('refuses an ambiguous bare name rather than toggling the wrong rule', async () => {
    routeQueries([[/FROM ValidationRule/, [
      { ...VR, Id: '1', EntityDefinition: { QualifiedApiName: 'Account' } },
      { ...VR, Id: '2', EntityDefinition: { QualifiedApiName: 'Contact' } },
    ]]]);

    await expect(resolveTarget('dev', 'validation-rule', 'Region_Required')).rejects.toThrow(
      /Qualify it as <Object>\.<Name>/,
    );
  });

  it('resolves a qualified Object.Name', async () => {
    routeQueries([[/FROM ValidationRule/, [
      { ...VR, Id: '1', EntityDefinition: { QualifiedApiName: 'Account' } },
      { ...VR, Id: '2', EntityDefinition: { QualifiedApiName: 'Contact' } },
    ]]]);

    const { row } = await resolveTarget('dev', 'validation-rule', 'Contact.Region_Required');
    expect(row.id).toBe('2');
  });

  it('errors clearly when nothing matches', async () => {
    routeQueries([[/FROM ValidationRule/, []]]);
    await expect(resolveTarget('dev', 'validation-rule', 'Nope')).rejects.toThrow(/No Validation rule named/);
  });
});

describe('fetchMetadata', () => {
  it('refuses to proceed when Metadata could not be read', async () => {
    routeQueries([[/FROM ValidationRule/, [{ Id: '03dx', Metadata: null }]]]);

    await expect(fetchMetadata('dev', findAutomationType('validation-rule'), '03dx')).rejects.toThrow(
      /nothing safe to write back/,
    );
  });
});

describe('setAutomationState — Tooling path', () => {
  beforeEach(() => {
    routeQueries([
      [/FROM ValidationRule WHERE Id/, [{ Id: '03dx', Metadata: VR_METADATA }]],
      [/FROM ValidationRule/, [VR]],
    ]);
  });

  it('writes back the WHOLE Metadata object, not just the flag', async () => {
    await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir });

    const call = vi.mocked(execa).mock.calls.find(([, args]) => args?.includes('update'));
    const values = call[1][call[1].indexOf('--values') + 1];
    const written = JSON.parse(values.replace(/^Metadata=/, ''));

    expect(written).toEqual({ ...VR_METADATA, active: false });
    expect(written.errorConditionFormula).toBe('ISBLANK(Region__c)');
    expect(written.description).toBe('keep me');
  });

  it('records the before-state in the ledger BEFORE writing', async () => {
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir });

    const entries = await readLedger(logDir);
    const intent = entries.find((e) => e.kind === 'automation.validation-rule');
    expect(intent.before.metadata).toEqual(VR_METADATA);
    expect(intent.after.metadata.active).toBe(false);
    expect(result.ledgerId).toBe(intent.id);
    expect(foldEntries(entries)[0].status).toBe('applied');
  });

  it('writes NOTHING on --dry-run, and records nothing', async () => {
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, {
      dryRun: true, logDir,
    });

    expect(result.outcome).toBe('dry-run');
    expect(vi.mocked(execa).mock.calls.some(([, a]) => a?.includes('update'))).toBe(false);
    expect(await readLedger(logDir)).toEqual([]);
  });

  it('is a no-op when already in the requested state', async () => {
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', true, { logDir });

    expect(result.outcome).toBe('no-op');
    expect(await readLedger(logDir)).toEqual([]);
  });

  it('records a failed write as failed rather than swallowing it', async () => {
    vi.mocked(execa).mockRejectedValue(new Error('FIELD_INTEGRITY_EXCEPTION'));

    await expect(
      setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir }),
    ).rejects.toThrow('FIELD_INTEGRITY_EXCEPTION');

    expect(foldEntries(await readLedger(logDir))[0].status).toBe('failed');
  });

  it('carries the write-mechanism note out to the caller', async () => {
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir });
    expect(result.writeNote).toContain('replaces rather than merges');
  });
});

describe('setAutomationState — flow', () => {
  it('deactivates by setting activeVersionNumber to 0', async () => {
    routeQueries([
      [/FROM FlowDefinition WHERE Id/, [{ Id: '300x', Metadata: { activeVersionNumber: 4 } }]],
      [/FROM FlowDefinition/, [
        { Id: '300x', DeveloperName: 'Set_Region', ActiveVersionId: '301x', ActiveVersion: { VersionNumber: 4 } },
      ]],
    ]);

    await setAutomationState(config, 'dev', 'flow', 'Set_Region', false, { logDir });

    const call = vi.mocked(execa).mock.calls.find(([, args]) => args?.includes('update'));
    const written = JSON.parse(call[1][call[1].indexOf('--values') + 1].replace(/^Metadata=/, ''));
    expect(written.activeVersionNumber).toBe(0);
  });

  it('records the version that WAS active — deactivating discards it', async () => {
    routeQueries([
      [/FROM FlowDefinition WHERE Id/, [{ Id: '300x', Metadata: { activeVersionNumber: 4 } }]],
      [/FROM FlowDefinition/, [
        { Id: '300x', DeveloperName: 'Set_Region', ActiveVersionId: '301x', ActiveVersion: { VersionNumber: 4 } },
      ]],
    ]);

    await setAutomationState(config, 'dev', 'flow', 'Set_Region', false, { logDir });
    const intent = (await readLedger(logDir)).find((e) => e.kind === 'automation.flow');

    expect(intent.before.metadata.activeVersionNumber).toBe(4);
  });
});

describe('setAutomationState — activating a flow with no known version', () => {
  it('refuses to guess a version number', async () => {
    routeQueries([
      [/FROM FlowDefinition WHERE Id/, [{ Id: '300x', Metadata: { activeVersionNumber: 0 } }]],
      [/FROM FlowDefinition/, [{ Id: '300x', DeveloperName: 'Set_Region', ActiveVersionId: null }]],
    ]);
    await expect(setAutomationState(config, 'dev', 'flow', 'Set_Region', true, { logDir })).rejects.toThrow(
      /without knowing which version/,
    );
    expect(vi.mocked(execa).mock.calls.some(([, a]) => a?.includes('update'))).toBe(false);
  });
});

describe('setAutomationState — deploy path', () => {
  const REL = path.join('triggers', 'Good.trigger-meta.xml');
  const retrieves = () => vi.mocked(execa).mock.calls.filter(([, a]) => a?.includes('retrieve'));

  beforeEach(() => {
    routeQueries([[/FROM ApexTrigger/, [{ Id: '01q', Name: 'Good', Status: 'Active' }]]]);
    vi.mocked(execa).mockImplementation(async (_cmd, args) => {
      if (args.includes('retrieve')) {
        const dir = args[args.indexOf('--output-dir') + 1];
        await fs.outputFile(path.join(dir, REL), '<status>Active</status>');
      }
      return { stdout: '{"status":0}' };
    });
  });

  it('retrieves once and deploys that same copy', async () => {
    const r = await setAutomationState(config, 'dev', 'apex-trigger', 'Good', false, { logDir });
    expect(r.outcome).toBe('applied');
    expect(retrieves()).toHaveLength(1);
  });

  it('records the source path so an undo can rebuild the tree', async () => {
    await setAutomationState(config, 'dev', 'apex-trigger', 'Good', false, { logDir });
    const intent = (await readLedger(logDir)).find((e) => e.kind === 'automation.apex-trigger');
    expect(intent.before.relPath).toBe(REL);
  });
});

describe('flipStatusXml', () => {
  it('flips a trigger status', () => {
    const t = findAutomationType('apex-trigger');
    expect(flipStatusXml('<status>Active</status>', t, false)).toBe('<status>Inactive</status>');
    expect(flipStatusXml('<status>Inactive</status>', t, true)).toBe('<status>Active</status>');
  });

  it('flips a workflow rule active flag', () => {
    const t = findAutomationType('workflow-rule');
    expect(flipStatusXml('<active>true</active>', t, false)).toBe('<active>false</active>');
  });

  it('flips the NAMED rule, not whichever appears first in the file', () => {
    const t = findAutomationType('workflow-rule');
    const xml = [
      '<Workflow>',
      '  <rules><fullName>Other_Rule</fullName><active>true</active></rules>',
      '  <rules><fullName>Region_Required</fullName><active>true</active></rules>',
      '</Workflow>',
    ].join('\n');

    const out = flipStatusXml(xml, t, false, 'Region_Required');

    expect(out).toContain('<fullName>Other_Rule</fullName><active>true</active>');
    expect(out).toContain('<fullName>Region_Required</fullName><active>false</active>');
  });

  it('refuses an ambiguous file rather than guessing, when no rule is named', () => {
    const t = findAutomationType('workflow-rule');
    const xml = '<Workflow><rules><active>true</active></rules><rules><active>true</active></rules></Workflow>';
    expect(flipStatusXml(xml, t, false)).toBe(xml);
  });

  it('returns the input UNCHANGED when no flag is found, so the caller can refuse', () => {
    const t = findAutomationType('apex-trigger');
    expect(flipStatusXml('<somethingElse/>', t, false)).toBe('<somethingElse/>');
  });
});

describe('the production guard', () => {
  beforeEach(() => forgetSandboxStatus());
  const orgAnswers = (...rows) => vi.mocked(query).mockResolvedValue(rows);

  it('FAILS SAFE — an org whose sandbox status cannot be read is production', async () => {
    orgAnswers({});
    expect(await isProductionOrg('x')).toBe(true);

    forgetSandboxStatus();
    vi.mocked(query).mockRejectedValue(new Error('no auth'));
    expect(await isProductionOrg('x')).toBe(true);
  });

  it('recognises a sandbox', async () => {
    orgAnswers({ IsSandbox: true });
    expect(await isProductionOrg('x')).toBe(false);
  });

  it('refuses a production write without --production', async () => {
    orgAnswers({ IsSandbox: false });
    await expect(guardProduction('prod', {}, 'change things')).rejects.toThrow(/Re-run with --production/);
  });

  it('allows a sandbox write without the flag', async () => {
    orgAnswers({ IsSandbox: true });
    await expect(guardProduction('dev', {}, 'change things')).resolves.toMatchObject({ isProduction: false });
  });

  it('allows production when acknowledged', async () => {
    orgAnswers({ IsSandbox: false });
    await expect(guardProduction('prod', { production: true }, 'x')).resolves.toMatchObject({ acknowledged: true });
  });
});

describe('a forged ledger entry cannot write outside the staging directory', () => {
  it.each([
    ['parent traversal', '../../../../../../tmp/sfdt-pwned'],
    ['absolute path', '/tmp/sfdt-pwned-absolute'],
    ['traversal mid-path', 'triggers/../../../../tmp/sfdt-pwned-mid'],
  ])('refuses %s', async (_label, relPath) => {
    const logDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-forge-'));
    try {
      const entry = await recordIntent(logDir2, {
        org: 'dev',
        kind: 'automation.apex-trigger',
        target: 'Evil',
        summary: 'forged',
        before: { mode: 'deploy', relPath, xml: '<pwned/>', id: '01q', active: true },
        after: { mode: 'deploy', relPath, xml: '<x/>', id: '01q', active: false },
      });
      await recordOutcome(logDir2, entry.id, { status: 'applied' });

      await expect(
        undoChange(logDir2, entry.id, { org: 'dev', config }),
      ).rejects.toThrow(/escapes the staging directory/);

      expect(await fs.pathExists('/tmp/sfdt-pwned-absolute')).toBe(false);
      const deployed = vi.mocked(execa).mock.calls.some(([, a]) => a?.includes('deploy'));
      expect(deployed).toBe(false);
    } finally {
      await fs.remove(logDir2);
    }
  });

  it('rebuilds the recorded folder layout for the undo deploy', async () => {
    const relPath = path.join('triggers', 'Good.trigger-meta.xml');
    const entry = await recordIntent(logDir, {
      org: 'dev',
      kind: 'automation.apex-trigger',
      target: 'Good',
      summary: 'real',
      before: { mode: 'deploy', relPath, xml: '<status>Active</status>', id: '01q', active: true },
      after: { mode: 'deploy', relPath, xml: '<status>Inactive</status>', id: '01q', active: false },
    });
    await recordOutcome(logDir, entry.id, { status: 'applied' });

    let deployedXml = null;
    vi.mocked(execa).mockImplementation(async (_cmd, args) => {
      const dir = args[args.indexOf('--source-dir') + 1];
      deployedXml = await fs.readFile(path.join(dir, relPath), 'utf8').catch(() => null);
      return { stdout: '{"status":0}' };
    });
    await undoChange(logDir, entry.id, { org: 'dev', config });
    expect(deployedXml).toBe('<status>Active</status>');
  });

  it('still restores a legitimate relative path', async () => {
    const logDir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-ok-'));
    try {
      const entry = await recordIntent(logDir2, {
        org: 'dev',
        kind: 'automation.apex-trigger',
        target: 'Good',
        summary: 'real',
        before: { mode: 'deploy', relPath: 'triggers/Good.trigger-meta.xml', xml: '<status>Active</status>', id: '01q', active: true },
        after: { mode: 'deploy', relPath: 'triggers/Good.trigger-meta.xml', xml: '<status>Inactive</status>', id: '01q', active: false },
      });
      await recordOutcome(logDir2, entry.id, { status: 'applied' });

      await expect(undoChange(logDir2, entry.id, { org: 'dev', config })).resolves.toMatchObject({ ok: true });
    } finally {
      await fs.remove(logDir2);
    }
  });
});

describe('undo restores the recorded Metadata verbatim', () => {
  const REDACTION_HOSTILE_METADATA = {
    active: true,
    errorConditionFormula: 'ISBLANK(Region__c)',
    errorMessage: 'Region is required — quote token = 4f9ab2c1 when contacting support',
    description: 'keep me',
  };

  it('does NOT redact the restore payload — a redacted before-state corrupts the org', async () => {
    routeQueries([
      [/FROM ValidationRule WHERE Id/, [{ Id: '03dx', Metadata: REDACTION_HOSTILE_METADATA }]],
      [/FROM ValidationRule/, [VR]],
    ]);
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir });

    vi.mocked(execa).mockClear();
    await undoChange(logDir, result.ledgerId, { org: 'dev', config });

    const call = vi.mocked(execa).mock.calls.find(([, args]) => args?.includes('update'));
    const written = JSON.parse(call[1][call[1].indexOf('--values') + 1].replace(/^Metadata=/, ''));

    expect(written).toEqual(REDACTION_HOSTILE_METADATA);
    expect(JSON.stringify(written)).not.toContain('[REDACTED]');
  });

  it('writes back exactly what was read, with no re-derivation', async () => {
    routeQueries([
      [/FROM ValidationRule WHERE Id/, [{ Id: '03dx', Metadata: VR_METADATA }]],
      [/FROM ValidationRule/, [VR]],
    ]);
    const result = await setAutomationState(config, 'dev', 'validation-rule', 'Account.Region_Required', false, { logDir });

    vi.mocked(execa).mockClear();
    await undoChange(logDir, result.ledgerId, { org: 'dev', config });

    const call = vi.mocked(execa).mock.calls.find(([, args]) => args?.includes('update'));
    const written = JSON.parse(call[1][call[1].indexOf('--values') + 1].replace(/^Metadata=/, ''));
    expect(written).toEqual(VR_METADATA);
  });
});
