/**
 * Pure helpers for the Agentforce agent-test CodeLens/command. An agent test is
 * an `AiEvaluationDefinition` (Testing Center) or `AiTestingDefinition`
 * (Agentforce Studio) metadata file whose API name (the value passed to
 * `sfdt agent-test --spec`) is its file basename minus the metadata suffix.
 * `sf agent test run` picks the test runner from the definition type.
 *
 * Free of any `vscode` import so it can be unit-tested in isolation.
 */

import { basenameWithoutSuffix } from './basename.js';

/** Metadata file suffixes of the two agent test definition types. */
const SUFFIXES = ['.aiEvaluationDefinition-meta.xml', '.aiTestingDefinition-meta.xml'];

/** Glob (and CodeLens document pattern) for Agentforce agent-test spec files. */
export const AGENT_TEST_GLOB = '**/*.{aiEvaluationDefinition-meta.xml,aiTestingDefinition-meta.xml}';

/** Prompt shown when the palette command cannot take the spec from the active editor. */
export const AGENT_TEST_PROMPT = 'Agent test API name (AiEvaluationDefinition or AiTestingDefinition)';

/**
 * Derive the agent-test spec (definition API name) from a file path, or null
 * when the path is not an agent-test spec file.
 */
export function specNameFromFile(filePath: string): string | null {
  for (const suffix of SUFFIXES) {
    const name = basenameWithoutSuffix(filePath, suffix);
    if (name) return name;
  }
  return null;
}
