/**
 * The CodeLens actions the extension puts in the editor, as pure data so the
 * set can be tested without VS Code. extension.ts registers one provider per
 * spec.
 *
 * There is no "Run test class" lens on Apex classes (DEC-23): the Salesforce
 * Apex extension puts its own Run Test lenses on the same files and runs them
 * from the Testing sidebar. `SFDT: Run This Test Class` stays in the command
 * palette for runs that land in sfdt's test history.
 *
 * Free of any `vscode` import.
 */

import { specFromFile, specNameFromFile, AGENT_TEST_GLOB } from './agent-test-spec.js';

export interface CodeLensSpec {
  /** Document glob the provider is registered for. */
  pattern: string;
  /** Lens title. */
  title: string;
  /** Command the lens runs. */
  command: string;
  /** The command's first argument for this file, or null for no lens. */
  argFor: (filePath: string) => string | null;
  /** Further command arguments for this file. */
  extraArgsFor?: (filePath: string) => string[];
}

export const CODELENS_SPECS: CodeLensSpec[] = [
  {
    pattern: AGENT_TEST_GLOB,
    title: '▶ Run agent test',
    command: 'sfdt.agentTest',
    argFor: specNameFromFile,
    extraArgsFor: (filePath) => {
      const spec = specFromFile(filePath);
      return spec ? [spec.testRunner] : [];
    },
  },
];
