import { describe, it, expect } from 'vitest';
import fs from 'fs';
import * as prompts from '../../src/lib/prompts.js';

const { getPrompt } = prompts;

describe('review prompt: Code Analyzer findings (U060)', () => {
  it('U060: the review prompt tells the model to triage Code Analyzer findings instead of hunting for them', async () => {
    const text = await getPrompt('review');
    const rule = text.split('\n').find((l) => l.includes('CODE ANALYZER FINDINGS'));
    expect(rule).toBeDefined();
    expect(rule).toMatch(/confirm or dismiss/);
    expect(rule).toMatch(/do not hunt/i);
  });
});

describe('review prompt: security guidance (U059)', () => {
  it('U059: the Security rubric line recommends WITH USER_MODE and AccessLevel.USER_MODE, not WITH SECURITY_ENFORCED', async () => {
    const text = await getPrompt('review');
    const line = text.split('\n').find((l) => l.startsWith('- Security:'));
    expect(line).toBeDefined();
    expect(line).toContain('WITH USER_MODE');
    expect(line).toContain('AccessLevel.USER_MODE');
    expect(text).not.toMatch(/missing WITH SECURITY_ENFORCED/);
    for (const l of text.split('\n').filter((x) => x.includes('SECURITY_ENFORCED'))) {
      expect(l).toMatch(/never recommend/i);
    }
  });

  it('U059: the security guidance follows sourceApiVersion (below 67.0: system mode by default)', () => {
    expect(typeof prompts.reviewSecurityGuidance).toBe('function');
    const below = prompts.reviewSecurityGuidance('66.0');
    expect(below).toContain('API 66.0');
    expect(below).toMatch(/system mode/i);
    expect(below).toContain('WITH USER_MODE');
    expect(below).toContain('AccessLevel.USER_MODE');
    expect(below).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile at API 67\.0/);
  });

  it('U059: the security guidance follows sourceApiVersion (67.0 and later: user mode by default)', () => {
    const at = prompts.reviewSecurityGuidance('67.0');
    expect(at).toContain('API 67.0');
    expect(at).toMatch(/user mode by default/i);
    expect(at).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile/);
    expect(at).toMatch(/SYSTEM_MODE/);
    expect(prompts.reviewSecurityGuidance('68.0')).toMatch(/user mode by default/i);
  });

  it('U059: an unknown sourceApiVersion is named as unknown and gets both rules', () => {
    const unknown = prompts.reviewSecurityGuidance(undefined);
    expect(unknown).toMatch(/unknown/i);
    expect(unknown).toContain('WITH USER_MODE');
    expect(unknown).toMatch(/WITH SECURITY_ENFORCED[^\n]*does not compile at API 67\.0/);
  });

  function groups(text) {
    const [head, ...rest] = text.split('\n### ');
    return { head, at: rest.find((g) => g.startsWith('API 67.0')), below: rest.find((g) => g.startsWith('Below')), unknown: rest.find((g) => g.startsWith('API version unknown')) };
  }

  it('U059: files of mixed versions get the guidance per version group, each file named with its version', () => {
    const text = prompts.reviewSecurityGuidance('67.0', [
      { path: 'c/New.cls', apiVersion: 67 },
      { path: 'c/Newer.cls', apiVersion: 68 },
      { path: 'c/Old.cls', apiVersion: 66 },
      { path: 't/Older.trigger', apiVersion: 58 },
      { path: 'c/Odd.cls', apiVersion: null },
    ]);
    const { at, below, unknown } = groups(text);
    expect(at).toContain('c/New.cls (API 67.0), c/Newer.cls (API 68.0)');
    expect(at).toContain('is not a finding');
    expect(below).toContain('c/Old.cls (API 66.0), t/Older.trigger (API 58.0)');
    expect(below).toMatch(/system mode by default/);
    expect(below).not.toContain('is not a finding');
    expect(unknown).toContain('c/Odd.cls');
    expect(unknown).not.toContain('is not a finding');
  });

  it('U059: when every file has one version the text is that of the version, whatever the project version', () => {
    const files = (v) => [{ path: 'a.cls', apiVersion: v }, { path: 'b.cls', apiVersion: v }];
    expect(prompts.reviewSecurityGuidance('67.0', files(67))).toBe(prompts.reviewSecurityGuidance('67.0'));
    const older = prompts.reviewSecurityGuidance('67.0', files(66));
    expect(older.split('\n').slice(1)).toEqual(prompts.reviewSecurityGuidance('66.0').split('\n').slice(1));
    expect(older).toContain('API 66.0');
    expect(older).not.toContain('sourceApiVersion: API 66.0');
    expect(prompts.reviewSecurityGuidance('67.0', files(null))).not.toContain('is not a finding');
  });

  it('U059: the file lists are bounded, and a file left out of them is never taken as 67.0 or later', () => {
    const files = Array.from({ length: 500 }, (_, i) => ({ path: `c/N${i}.cls`, apiVersion: 67 }));
    const text = prompts.reviewSecurityGuidance('67.0', [...files, { path: 'c/Old.cls', apiVersion: 66 }]);
    expect(text).toContain('c/N0.cls (API 67.0)');
    expect(text).not.toContain('c/N499.cls');
    expect(text.length).toBeLessThan(6000);
    const last = text.split('\n').at(-1);
    expect(last).toMatch(/450 reviewed files/);
    expect(last).toMatch(/not named above/);
    expect(last).toMatch(/system mode/);
    expect(last).toContain('-meta.xml');
  });
});

const SF_COMMAND_IDS = new Set(
  JSON.parse(fs.readFileSync(new URL('../fixtures/sf-2.161.16/commands.json', import.meta.url), 'utf8')).map((c) => c.id),
);

function commandIds(text) {
  const ids = [];
  for (const m of text.matchAll(/`sf ([^`]+)`/g)) {
    const words = [];
    for (const w of m[1].split(/\s+/)) {
      if (!/^[a-z][a-z-]*$/.test(w)) break;
      words.push(w);
    }
    ids.push(words.join(':'));
  }
  return ids;
}

describe('explain prompt: current sf command names (U066)', () => {
  it('U066: the explain prompt gives the current sf commands instead of asking the model to recall them', async () => {
    const text = await getPrompt('explain');
    expect(text).not.toContain('Give the sf CLI command if applicable');
    expect(text).toContain('CURRENT SF COMMANDS');
    const ids = commandIds(text);
    for (const id of [
      'project:deploy:start',
      'project:deploy:validate',
      'project:deploy:quick',
      'project:deploy:report',
      'project:retrieve:start',
      'apex:run:test',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('U066: every sf command the explain prompt names exists in the installed Salesforce CLI 2.161.16', async () => {
    const ids = commandIds(await getPrompt('explain'));
    expect(ids.length).toBeGreaterThan(5);
    for (const id of ids) expect(SF_COMMAND_IDS.has(id), id).toBe(true);
    expect(prompts.CURRENT_SF_COMMANDS.length).toBeGreaterThan(5);
    for (const c of prompts.CURRENT_SF_COMMANDS) expect(SF_COMMAND_IDS.has(commandIds(`\`${c.command}\``)[0]), c.command).toBe(true);
  });
});
