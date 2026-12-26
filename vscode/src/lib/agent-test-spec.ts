/**
 * Pure helpers for the Agentforce agent-test CodeLens/command. An agent test is
 * an `AiEvaluationDefinition` (run by the Testing Center runner) or an
 * `AiTestingDefinition` (run by the Agentforce Studio runner) metadata file
 * whose API name (the value passed to `sfdt agent-test --spec`) is its file
 * basename minus the metadata suffix.
 *
 * Free of any `vscode` import so it can be unit-tested in isolation.
 */

import { basenameWithoutSuffix } from './basename.js';

export type AgentTestRunner = 'agentforce-studio' | 'testing-center';

/** Metadata file suffix of each agent test definition type, with its `--test-runner` value. */
const SUFFIXES: ReadonlyArray<{ suffix: string; testRunner: AgentTestRunner }> = [
  { suffix: '.aiEvaluationDefinition-meta.xml', testRunner: 'testing-center' },
  { suffix: '.aiTestingDefinition-meta.xml', testRunner: 'agentforce-studio' },
];

/** Glob (and CodeLens document pattern) for Agentforce agent-test spec files. */
export const AGENT_TEST_GLOB = '**/*.{aiEvaluationDefinition-meta.xml,aiTestingDefinition-meta.xml}';

/** Prompt shown when the palette command cannot take the spec from the active editor. */
export const AGENT_TEST_PROMPT = 'Agent test API name (AiEvaluationDefinition or AiTestingDefinition)';

/**
 * Derive the agent test's API name and its runner from a file path, or null
 * when the path is not an agent test definition file.
 */
export function specFromFile(filePath: string): { name: string; testRunner: AgentTestRunner } | null {
  for (const { suffix, testRunner } of SUFFIXES) {
    const name = basenameWithoutSuffix(filePath, suffix);
    if (name) return { name, testRunner };
  }
  return null;
}

/**
 * Derive the agent-test spec (definition API name) from a file path, or null
 * when the path is not an agent-test spec file.
 */
export function specNameFromFile(filePath: string): string | null {
  return specFromFile(filePath)?.name ?? null;
}
