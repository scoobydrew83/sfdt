import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { specNameFromFile, specFromFile, AGENT_TEST_GLOB, AGENT_TEST_PROMPT } from '../src/lib/agent-test-spec.js';

describe('specNameFromFile', () => {
  it('derives the API name from an agent-test spec path', () => {
    expect(specNameFromFile('force-app/main/default/aiEvaluationDefinitions/MyTest.aiEvaluationDefinition-meta.xml')).toBe(
      'MyTest',
    );
  });

  it('handles a bare filename and Windows separators', () => {
    expect(specNameFromFile('SupportAgent_Eval.aiEvaluationDefinition-meta.xml')).toBe('SupportAgent_Eval');
    expect(specNameFromFile('C:\\proj\\a\\Greeting.aiEvaluationDefinition-meta.xml')).toBe('Greeting');
  });

  it('returns null for non-spec files and empty input', () => {
    expect(specNameFromFile('force-app/main/default/classes/MyClass.cls')).toBeNull();
    expect(specNameFromFile('MyBot.bot-meta.xml')).toBeNull();
    expect(specNameFromFile('.aiEvaluationDefinition-meta.xml')).toBeNull(); // no name
    expect(specNameFromFile('')).toBeNull();
  });

  it('exposes a glob that matches the suffix', () => {
    expect(AGENT_TEST_GLOB).toContain('aiEvaluationDefinition-meta.xml');
  });
});

describe('AiTestingDefinition (Agentforce Studio tests)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    activationEvents: string[];
  };

  it('U085: derives the API name and the runner from either definition type', () => {
    expect(specFromFile('force-app/main/default/aiTestingDefinitions/Studio_Test.aiTestingDefinition-meta.xml')).toEqual({
      name: 'Studio_Test',
      testRunner: 'agentforce-studio',
    });
    expect(specFromFile('force-app/main/default/aiEvaluationDefinitions/Eval_Test.aiEvaluationDefinition-meta.xml')).toEqual({
      name: 'Eval_Test',
      testRunner: 'testing-center',
    });
    expect(specNameFromFile('C:\\proj\\Studio_Test.aiTestingDefinition-meta.xml')).toBe('Studio_Test');
    expect(specFromFile('force-app/main/default/classes/MyClass.cls')).toBeNull();
  });

  it('U085: the CodeLens glob and the activation events cover both definition types', () => {
    for (const suffix of ['aiEvaluationDefinition-meta.xml', 'aiTestingDefinition-meta.xml']) {
      expect(AGENT_TEST_GLOB).toContain(suffix.replace('-meta.xml', ''));
      expect(pkg.activationEvents).toContain(`workspaceContains:**/*.${suffix}`);
    }
  });

  it('U173: derives the spec name from an AiTestingDefinition file too', () => {
    expect(
      specNameFromFile('force-app/main/default/aiTestingDefinitions/Support_Studio.aiTestingDefinition-meta.xml'),
    ).toBe('Support_Studio');
    expect(specNameFromFile('C:\\proj\\Greeting.aiTestingDefinition-meta.xml')).toBe('Greeting');
    expect(specNameFromFile('.aiTestingDefinition-meta.xml')).toBeNull();
  });

  it('U173: the CodeLens glob, the activation events and the input prompt name both definition types', () => {
    for (const suffix of ['aiEvaluationDefinition-meta.xml', 'aiTestingDefinition-meta.xml']) {
      expect(AGENT_TEST_GLOB).toContain(suffix.replace('-meta.xml', ''));
      expect(pkg.activationEvents).toContain(`workspaceContains:**/*.${suffix}`);
    }
    expect(AGENT_TEST_PROMPT).toMatch(/AiEvaluationDefinition/);
    expect(AGENT_TEST_PROMPT).toMatch(/AiTestingDefinition/);
  });
});
