# Code Analyzer 5.17.0 fixtures

`run-results.json` is the JSON results format (`sf code-analyzer run --output-file x.json`)
of `@salesforce/plugin-code-analyzer` 5.17.0, whose results writer is
`@salesforce/code-analyzer-core` 0.54.0 (`dist/output-formats/results/json-run-results-format.js`:
`runDir`, `violationCounts`, `versions`, `violations[]` with `rule`, `engine`,
`severity`, `tags`, `primaryLocationIndex`, `locations[]` relative to `runDir`, `message`,
`resources`). It was written from that source: the plugin installs on first use, which this
build does not do. Rule names and severities are real (pmd and flow rules of 5.17.0); paths
and messages are placeholders.

## `review-run-results.json` (review and explain grounding)

`review-run-results.json` stands in for the file `sf code-analyzer run --output-file <name>.json` writes.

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

## `engine-not-started.json` (an engine that did not run)

**Hand-written, not captured**, from the source of `@salesforce/code-analyzer-core` 0.54.0, read
without running it:

- `dist/code-analyzer.js`: every engine that could not be created is added to the result of a run,
  whether the rule selector chose it or not (`uninstantiableEnginesMap`). An engine that threw while
  it ran gets `UnexpectedErrorEngineRunResults` with its real version.
- `dist/results.js`: such an engine has the version `unknown` and exactly one violation, without a
  code location (`locations` holds one entry whose only defined field is `comment`,
  "Undefined Code Location").
- `dist/rules.js`: the rule of that violation is `UninstantiableEngineError` (the engine could not be
  created) or `UnexpectedEngineError` (it threw while running); severity 1, no tags, no resources.
- `dist/messages.js`: the messages are `The engine with name '%s' could not be instantiated. %s` and
  `The engine with name '%s' threw an unexpected error: %s`, where the second value is the error and
  its stack.

The error and its stack are a placeholder, and so is `runDir`. The tests build the
`UnexpectedEngineError` result and a result with one healthy and one failed engine from this file
and `test-hint-rule.json`.

## Captured results

Unlike the two files above, these were captured from a real run (`sf code-analyzer run --output-file <file>.json`).
The six files of the table below are result files written by Code Analyzer 5.17.0 (`code-analyzer` 0.54.0 in `versions`) of Salesforce CLI
2.161.16, run against a scratch org and a small project. They were scrubbed before they were copied
here: `runDir`, an absolute path of the machine, was removed. In the unscrubbed files the paths in
`locations[].file` are relative to that `runDir`, as they are here.

| File | What was run | What it shows |
|---|---|---|
| `test-hint-rule.json` | the PMD rule `ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation` on two test classes without a hint | two violations of severity 4 |
| `no-rule-selected.json` | a rule selector that matches no rule | exit 0, no violations, and `versions` lists no engine: nothing was scanned |
| `apexguru-findings.json` | the `apexguru` engine with a target org, on a class with SOQL and DML in a loop | two violations, `insights.apexguru.status` is `completed` |
| `apexguru-clean.json` | the `apexguru` engine with a target org, on classes it has nothing to say about | no violations, `completed` |
| `apexguru-org-not-found.json` | the `apexguru` engine with an org alias that does not exist | exit 0, no violations, `insights.apexguru.status` is `skipped` |
| `apexguru-no-org.json` | the `apexguru` engine with no target org and no default org | exit 0, no violations, `skipped` |

A run with `--severity-threshold` whose threshold was met wrote the same file as `test-hint-rule.json`,
printed `Error (ThresholdExceeded): 2 violations met or exceeded the severity threshold of "Info".`
and exited non-zero. The exit code itself was not captured, so no test depends on its value.

The exact command lines were not kept with the captures.

Read by `test/lib/code-analyzer-script.test.js`, `test/lib/quality-cli.test.js`,
`test/lib/test-hints.test.js` and `test/lib/apexguru-runner.test.js`.
