# Code Analyzer 5.17.0 results fixture

`run-results.json` stands in for the file `sf code-analyzer run --output-file <name>.json` writes.

## Where it comes from

It is **hand-written, not captured**. Code Analyzer is a just-in-time plugin of the Salesforce CLI:
it is installed the first time one of its commands runs, so it was not run to make this file.

The shape follows the JSON results formatter of `@salesforce/code-analyzer-core` 0.54.0, the core
package that `@salesforce/plugin-code-analyzer` 5.17.0 depends on (exact version). Read from the
published package, without running it:

- `dist/output-formats/results/json-run-results-format.d.ts`: the `JsonResultsOutput` type (`runDir`,
  `violationCounts` with `total` and `sev1` to `sev5`, `versions`, `violations[]` with `rule`,
  `engine`, `severity`, `tags`, `primaryLocationIndex`, `locations[]` (`file`, `startLine`,
  `startColumn`, `endLine`, `endColumn`), `message`, `resources`, and optional `fixes` and
  `suggestions`).
- `dist/output-formats/results/json-run-results-format.js`: `makeRelativeIfPossible` removes the
  `runDir` prefix from a file path, so files under the run directory are relative to it and other
  files stay absolute.
- `dist/results.js`: `runDir` defaults to `process.cwd()` plus the path separator.

Scrubbed: `runDir` is the placeholder `/PROJECT/`, and the PMD version is `0.0.0-placeholder`.
The tests that need a real run directory replace `runDir` with the directory the stub ran in.

## Not confirmed

- Whether the plugin passes its own run directory to the core instead of the default.
- How several `--workspace` values combine with `--target`.
- The exit codes of `sf code-analyzer run` (with and without violations).
- That an installed plugin is listed by `sf plugins --json` with a `type` other than `jit`.
- The rule names, severities, tags and messages of the three violations: they are examples, not
  output of the PMD engine.
