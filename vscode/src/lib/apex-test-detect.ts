/**
 * Pure helpers for the `SFDT: Run This Test Class` palette command. Detects
 * whether a `.cls` source is an Apex test class and derives the class name
 * (which `sfdt test --class-names <name>` runs). Free of any `vscode` import.
 */

import { basenameWithoutSuffix } from './basename.js';

/** Shown when the active editor is not an Apex test class. */
export const RUN_TEST_CLASS_HINT =
  'SFDT: open an Apex test class (a .cls with @isTest) to run it with sfdt. For ad-hoc runs, the Salesforce Apex extension runs tests from the Testing sidebar.';

/**
 * Whether an Apex source is a test class — i.e. it carries an `@IsTest`
 * annotation or the legacy `testMethod` keyword. Case-insensitive; tolerant of
 * whitespace between `@` and `IsTest`. Line/# comments are stripped first so a
 * commented-out annotation doesn't count.
 */
export function isApexTestClass(source: string): boolean {
  if (!source) return false;
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, ' ') // block comments
    .replace(/\/\/[^\n]*/g, ' '); // line comments
  return /@\s*isTest\b/i.test(code) || /\btestMethod\b/i.test(code);
}

/** Derive the Apex class name from a `.cls` file path, or null when not a class file. */
export function classNameFromFile(filePath: string): string | null {
  return basenameWithoutSuffix(filePath, '.cls');
}
