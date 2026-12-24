import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Thin-wrap checks for the bundled agent skills (Salesforce currency audit, item X7).
// Each skill keeps its name, its routing to sfdt commands and a short raw-`sf`
// fallback; generic Salesforce guidance that Salesforce's own skills now cover is cut
// to that fallback and points to Salesforce's skills. These read the REAL files.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const lines = (text) => text.split('\n');
const frontmatterName = (text) => text.match(/^---\r?\n[\s\S]*?^name:\s*(\S+)/m)?.[1];

/** The body of one `## ` section, up to the next `## ` heading. */
function section(text, heading) {
  const start = text.indexOf(`\n## ${heading}`);
  if (start === -1) return '';
  const rest = text.slice(start + 1);
  const next = rest.indexOf('\n## ', 3);
  return next === -1 ? rest : rest.slice(0, next);
}

describe('sf-deploy skill (thin-wrap)', () => {
  const text = read('skills/sf-deploy/SKILL.md');

  it('U050: points Claude Code users to the salesforce-development plugin and keeps only a short raw-sf fallback', () => {
    expect(text).toContain('salesforce-development');
    expect(text).toContain('/plugin install salesforce-development@claude-plugins-official');
    const fallback = section(text, 'Raw `sf` fallback');
    expect(fallback, 'a "Raw `sf` fallback" section').not.toBe('');
    // The generic recipe catalog is gone: one compact block, not one heading per recipe.
    expect(text).not.toMatch(/^### Retrieve specific metadata types/m);
    expect(text).not.toMatch(/^### Deploy entire project/m);
    expect((text.match(/^```bash$/gm) ?? []).length).toBeLessThanOrEqual(3);
    expect(lines(text).length).toBeLessThan(150);
  });

  it('V05: keeps the skill name, the sfdt routing, the raw-sf fallback and the production checklist in full', () => {
    expect(frontmatterName(text)).toBe('sf-deploy');
    for (const route of ['sfdt preflight', 'sfdt deploy --smart', 'sfdt deploy --smart --dry-run', 'sfdt rollback', 'sfdt manifest --destructive']) {
      expect(text).toContain(route);
    }
    for (const cmd of [
      'sf project deploy start',
      'sf project deploy validate',
      'sf project deploy quick --job-id',
      'sf project deploy report',
      'sf project deploy cancel',
      'sf project retrieve start',
      '--post-destructive-changes',
      'sf apex run test --target-org <alias>',
    ]) {
      expect(text).toContain(cmd);
    }
    const gate = section(text, 'Before Deploying — Confirm, Then Check for Production');
    for (const item of [
      'sf data query --query "SELECT IsSandbox FROM Organization LIMIT 1" --target-org <alias> --json',
      '`result.records[0].IsSandbox` is literally `true`',
      '- [ ] Validate first: `sf project deploy validate ...` (or `sfdt deploy --smart --dry-run`)',
      '- [ ] Validation passed; tests and coverage meet the threshold',
      '- [ ] Destructive manifest reviewed line by line, if anything is being deleted',
      '- [ ] User confirmed: "deploy <scope> to <alias> (production)"',
      '- [ ] Quick deploy the validated job: `sf project deploy quick --job-id <id>`',
      'Never deploy straight to production without a passing validation',
    ]) {
      expect(gate).toContain(item);
    }
    const checklist = section(text, 'Deployment Checklist');
    expect(checklist.match(/^- \[ \]/gm)).toHaveLength(5);
  });
});

describe('sf-test, sf-pmd-scan and sf-flow-review skills (thin-wrap)', () => {
  const test = read('skills/sf-test/SKILL.md');
  const pmd = read('skills/sf-pmd-scan/SKILL.md');
  const flow = read('skills/sf-flow-review/SKILL.md');

  it("U108: sf-test cuts its generic sections to a short fallback that names Salesforce's test skills", () => {
    expect(test).toContain('platform-apex-test-run');
    expect(test).toContain('platform-apex-test-generate');
    expect(test).toContain('/plugin install salesforce-development@claude-plugins-official');
    // Generic how-to-write-tests material is a short checklist now, not full sample classes.
    expect(test).not.toMatch(/^## Test Data Factory Pattern/m);
    expect(test).not.toContain('public static List<Contact> createContacts');
    expect(test).not.toMatch(/^## Common Coverage Gaps to Check/m);
    expect(lines(test).length).toBeLessThan(140);
  });

  it('V11: each skill keeps its name, its sfdt routing and a short raw-sf fallback', () => {
    expect(frontmatterName(test)).toBe('sf-test');
    expect(test).toContain('sfdt test ');
    expect(test).toContain('sfdt coverage --org <alias>');
    expect(test).toMatch(/^sf apex run test \\$/m);
    expect(test).toContain('sf apex get test');
    // Agents without Salesforce's pack still get the test-writing standards, in short form.
    const standards = section(test, 'Test Class Standards');
    for (const rule of ['@testSetup', '200', 'Test.startTest()', 'Assert.areEqual', 'SeeAllData=false']) {
      expect(standards).toContain(rule);
    }

    expect(frontmatterName(pmd)).toBe('sf-pmd-scan');
    expect(pmd).toContain('sfdt quality');
    expect(pmd).toContain('sf code-analyzer run');
    expect(pmd).toContain('dx-code-analyzer-run');
    expect(pmd).toContain('forcedotcom/run-code-analyzer@v2');

    expect(frontmatterName(flow)).toBe('sf-flow-review');
    expect(flow).toContain('sfdt flow scan --org <alias> --json');
    expect(flow).toContain('sfdt flow conflicts --org <alias> --json');
    expect(flow).toContain('sf code-analyzer run --rule-selector flow');
    // The Flow review checklist has no official counterpart: it stays in full.
    for (const heading of ['### CRITICAL Issues', '#### Missing Fault Paths', '## Output Format']) {
      expect(flow).toContain(heading);
    }
  });
});

describe('sf-org-audit skill', () => {
  const text = read('skills/sf-org-audit/SKILL.md');

  it('U121: the fast path names every current audit and monitor check, and monitor backup as a copy to run on request', async () => {
    const { CHECK_IDS: auditChecks } = await import('../../src/lib/audit-runner.js');
    const { CHECK_IDS: monitorChecks } = await import('../../src/lib/monitor-runner.js');
    const fast = section(text, 'Fast path — native sfdt commands');
    expect(fast).toContain(`${auditChecks.length} checks`);
    for (const id of [...auditChecks, ...monitorChecks]) {
      expect(fast, `fast path names "${id}"`).toContain(`\`${id}\``);
    }
    // The backup is described, but it is not one of the commands the audit runs.
    const prose = fast.replace(/\s+/g, ' ');
    expect(prose).toContain('`sfdt monitor backup --org <alias>` retrieves the metadata the org lists');
    expect(prose).toContain('It is not one of the checks of this audit: run it when the user wants a copy.');
    expect(prose).toMatch(/reports `warn`[^.]*could not confirm every component/);
    expect(prose).not.toMatch(/held back|not yet|do not rely|until its metadata retrieve is fixed|full metadata backup/i);
    expect(fast.match(/```bash\n([\s\S]*?)```/)[1]).not.toContain('backup');
  });

  it('U120: phases 2, 3 and 5 run Code Analyzer (or sfdt quality) and keep grep only as the fallback without Java or Python', () => {
    for (const phase of ['Phase 2: Anti-Pattern Detection', 'Phase 3: Flow Analysis', 'Phase 5: Security Review']) {
      const body = section(text, phase);
      expect(body, phase).toContain('sf code-analyzer run');
      const analyzerAt = body.indexOf('sf code-analyzer run');
      const fallbackAt = body.search(/without Java or Python/);
      expect(fallbackAt, `${phase}: grep is labelled as the fallback`).toBeGreaterThan(analyzerAt);
      const firstGrep = body.indexOf('grep -r');
      if (firstGrep !== -1) expect(firstGrep, `${phase}: grep only after the fallback label`).toBeGreaterThan(fallbackAt);
    }
    expect(section(text, 'Phase 2: Anti-Pattern Detection')).toContain('sfdt quality --output-file');
    expect(section(text, 'Phase 3: Flow Analysis')).toContain('--rule-selector flow');
    expect(section(text, 'Phase 5: Security Review')).toContain('--rule-selector Recommended:Security');
  });
});

describe('sf-data and sf-scratch-org skills (thin-wrap)', () => {
  const data = read('skills/sf-data/SKILL.md');
  const scratch = read('skills/sf-scratch-org/SKILL.md');

  it('U144: the fallback recipes add sf data export bulk and an optional snapshot-based scratch org', () => {
    expect(data).toMatch(/^sf data export bulk .*--output-file \S+.*--result-format csv/m);
    const snapshot = scratch.split('\n').find((l) => /^sf org create scratch .*--snapshot /.test(l));
    expect(snapshot, 'a `sf org create scratch --snapshot` recipe').toBeDefined();
    // Not confirmed GA: offered as optional, never as the default path.
    expect(scratch).toMatch(/optional[^\n]*snapshot|snapshot[^\n]*optional/i);
    expect(data).toContain('--snapshot');
  });

  it("U145: where Salesforce's plugin is installed its skills own raw data writes; sfdt users go to sfdt data", () => {
    expect(data).toMatch(/Salesforce's `salesforce-development` plugin[^\n]*(own|owns) raw[^\n]*data writes/);
    for (const cmd of ['sfdt data list', 'sfdt data export', 'sfdt data import', 'sfdt data load']) {
      expect(data).toContain(cmd);
    }
    // The sfdt routing comes before the raw fallback.
    expect(data.indexOf('sfdt data export')).toBeLessThan(data.indexOf('sf data query'));
  });

  it('V16: both skills keep their names and sfdt routing, point Claude Code users to the plugin and keep a short raw-sf fallback', () => {
    expect(frontmatterName(data)).toBe('sf-data');
    expect(frontmatterName(scratch)).toBe('sf-scratch-org');
    for (const text of [data, scratch]) {
      expect(text).toContain('/plugin install salesforce-development@claude-plugins-official');
      expect(text).toMatch(/^## Raw `sf` fallback/m);
    }
    expect(scratch).toContain('sfdt scratch create|delete|list');
    expect(scratch).toContain('sfdt scratch pool');
    // The confirm-the-org wording stays for agents that have no hook.
    expect(data).toMatch(/Confirm the target org with the user first; on production, get explicit approval\./);
    expect(data).toContain('sf data delete bulk');
    expect(data).toContain('sf apex run');
    expect(scratch).toContain('sf org delete scratch --target-org dev-scratch --no-prompt');
    expect(scratch).toContain('sf org list limits --target-org <devHubAlias>');
    // The generic recipe catalogs are cut down.
    expect(data).not.toMatch(/^### SOQL Date Literals/m);
    expect(scratch).not.toMatch(/^## User Management/m);
    expect(lines(data).length).toBeLessThan(130);
    expect(lines(scratch).length).toBeLessThan(130);
  });
});

describe('sf-lwc and sf-apex-review skills (kept, with a pointer and a deprecation notice)', () => {
  const firstBodyLine = (text) =>
    text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split('\n').find((l) => l.trim() !== '');
  const skillDirs = fs
    .readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  it("V12: each skill's first line points to Salesforce's replacement skill and the skills say they will be removed", () => {
    for (const [dir, replacement] of [
      ['sf-lwc', 'experience-lwc-generate'],
      ['sf-apex-review', 'platform-apex-generate'],
    ]) {
      const text = read(`skills/${dir}/SKILL.md`);
      expect(frontmatterName(text)).toBe(dir);
      const first = firstBodyLine(text);
      expect(first, `${dir} first line`).toContain(`\`${replacement}\``);
      expect(first).toContain("Salesforce's");
      expect(text).toMatch(/deprecated and will be removed in a future release/);
    }
    // Retirement is a later step: both still ship in the pack.
    expect(skillDirs).toEqual(expect.arrayContaining(['sf-lwc', 'sf-apex-review']));
  });

  it('V12: no sibling skill hands off to sf-apex-review by name any more', () => {
    const offenders = skillDirs
      .filter((d) => d !== 'sf-apex-review')
      .flatMap((d) =>
        fs
          .readdirSync(path.join(ROOT, 'skills', d), { recursive: true })
          .filter((f) => /\.(md|json)$/.test(f))
          .filter((f) => read(`skills/${d}/${f}`).includes('sf-apex-review'))
          .map((f) => `${d}/${f}`),
      );
    expect(offenders).toEqual([]);
  });
});
