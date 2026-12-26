import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CODELENS_SPECS } from '../src/lib/codelens.js';
import { RUN_TEST_CLASS_HINT } from '../src/lib/apex-test-detect.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  contributes: {
    commands: Array<{ command: string }>;
    menus: { commandPalette: Array<{ command: string; when?: string }> };
  };
};

describe('CodeLens providers', () => {
  it('V20: there is no "Run test class" CodeLens on Apex classes (DEC-23: the Salesforce Apex extension has its own)', () => {
    expect(CODELENS_SPECS.map((s) => s.command)).not.toContain('sfdt.runTestClass');
    expect(CODELENS_SPECS.some((s) => /\.cls\b/.test(s.pattern))).toBe(false);
    expect(CODELENS_SPECS.some((s) => /test class/i.test(s.title))).toBe(false);
  });

  it('V20: SFDT: Run This Test Class stays in the command palette, and its hint points to the Testing sidebar', () => {
    expect(pkg.contributes.commands.map((c) => c.command)).toContain('sfdt.runTestClass');
    const hidden = pkg.contributes.menus.commandPalette.find((m) => m.command === 'sfdt.runTestClass');
    expect(hidden?.when).not.toBe('false');
    expect(RUN_TEST_CLASS_HINT).not.toMatch(/CodeLens/i);
    expect(RUN_TEST_CLASS_HINT).toMatch(/Testing/);
  });

  it('keeps the agent-test CodeLens, which resolves the spec from the file name', () => {
    const agent = CODELENS_SPECS.find((s) => s.command === 'sfdt.agentTest');
    expect(agent?.title).toBe('▶ Run agent test');
    expect(agent?.argFor('a/b/Support.aiTestingDefinition-meta.xml')).toBe('Support');
    expect(agent?.argFor('a/b/Service.cls')).toBeNull();
  });

  it('U085: the agent-test CodeLens also passes the runner that matches the definition type', () => {
    const agent = CODELENS_SPECS.find((s) => s.command === 'sfdt.agentTest');
    expect(agent?.extraArgsFor?.('a/b/Support.aiTestingDefinition-meta.xml')).toEqual(['agentforce-studio']);
    expect(agent?.extraArgsFor?.('a/b/Support.aiEvaluationDefinition-meta.xml')).toEqual(['testing-center']);
    expect(agent?.extraArgsFor?.('a/b/Service.cls')).toEqual([]);
  });
});
