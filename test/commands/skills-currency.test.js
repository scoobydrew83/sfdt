import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// Currency checks for retired or wrong Salesforce CLI command names in the bundled
// skills and docs. Command names were checked against the installed Salesforce CLI
// (`sf apex run test`, `sf org list limits`, `sf template generate project`,
// `sf code-analyzer run`, `sf data export tree`, `sf data import tree`).
// These read the REAL files (no mocks).

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('skill and docs currency', () => {
  it('U048: sf-deploy skill points at `sf apex run test`, not the retired `sf apex test run`', () => {
    const text = read('skills/sf-deploy/SKILL.md');
    expect(text).not.toContain('sf apex test run');
    expect(text).toContain('sf apex run test --target-org <alias>');
  });

  it('U104: sf-test skill uses `sf apex run test` on all four lines', () => {
    const text = read('skills/sf-test/SKILL.md');
    expect(text).not.toContain('sf apex test run');
    expect(text.match(/^sf apex run test \\$/gm)).toHaveLength(4);
  });

  it('U105: sf-flow-review skill falls back to Code Analyzer, not the community `sf flow scan`', () => {
    const text = read('skills/sf-flow-review/SKILL.md');
    expect(text).not.toMatch(/^sf flow scan/m);
    expect(text).not.toContain('lightning-flow-scanner');
    expect(text).toContain('sf code-analyzer run --rule-selector flow');
  });

  it('U106: sf-pmd-scan skill no longer lists the `sf scanner` trigger phrase', () => {
    const text = read('skills/sf-pmd-scan/SKILL.md');
    const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
    expect(frontmatter).not.toContain('sf scanner');
  });

  it('U107: sf-pmd-scan skill tells agents to call `sf code-analyzer run` for findings until sfdt quality gates on violations', () => {
    const text = read('skills/sf-pmd-scan/SKILL.md');
    const note = text.split('\n').find((l) => l.startsWith('>') && l.includes('sfdt quality'));
    expect(note).toBeDefined();
    expect(note).toContain('sf code-analyzer run');
    expect(note).not.toContain('prefer');
  });

  it('U143: sf-scratch-org skill checks limits with `sf org list limits`', () => {
    const text = read('skills/sf-scratch-org/SKILL.md');
    expect(text).not.toContain('sf limits api display');
    expect(text).toContain('sf org list limits --target-org <devHubAlias>');
    expect(read('skills/sf-scratch-org/evals/evals.json')).not.toContain('sf limits api display');
  });

  it('U169: sfdt-cli skill names the tree commands and does not advertise data delete', () => {
    const text = read('skills/sfdt-cli/SKILL.md');
    const row = text.split('\n').find((l) => l.startsWith('| `sfdt data '));
    expect(row).toBeDefined();
    expect(row).toContain('sf data export tree');
    expect(row).toContain('sf data import tree');
    expect(row).not.toContain('delete');
  });

  it('U067: USAGE.md example uses `sf project deploy start`, not the `sf deploy metadata` alias', () => {
    const text = read('docs/USAGE.md');
    expect(text).not.toContain('sf deploy metadata');
    expect(text).toContain('sf project deploy start ... 2>&1 | sfdt explain --from-stdin');
  });

  it('U157: MCP.md states the SDK pin that package.json declares', () => {
    const pkg = JSON.parse(read('package.json'));
    const pin = pkg.dependencies['@modelcontextprotocol/sdk'];
    const text = read('docs/MCP.md');
    expect(pin).toMatch(/^~\d/);
    expect(text).toContain(`(\`${pin}\`)`);
    expect(text).not.toContain('~1.29.0');
  });

  it('U181: init help text points at `sf template generate project`', () => {
    const text = read('src/commands/init.js');
    expect(text).not.toContain('sf project generate --name');
    expect(text).toContain('sf template generate project --name my-project');
  });
});
