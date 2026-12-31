# `sf apex run test` fixtures (Salesforce CLI 2.161.16)

Captured from `sf apex run test --json` of the installed Salesforce CLI 2.161.16 (plugin-apex
4.4.7) against a Developer scratch org, API 68.0, and scrubbed: ids, usernames, the instance URL
and paths are placeholders. Each file is what the command printed on stdout; stderr was empty in
every run. The exit code is the `status` of the file.

| File | What was selected | Exit code |
|---|---|---|
| `classes-one-failing.json` | the classes `XtwoCalcTest` and `XtwoFailTest`, with code coverage | 100 |
| `suite-passing.json` | the suite `XtwoSuite`, with code coverage | 0 |
| `method-passing.json` | the method `XtwoCalcTest.adds`, with code coverage | 0 |
| `method-not-found-skipped.json` | `XtwoCalcTest.nope`, a method the class does not have. The run ends with outcome `Skipped`, nothing passing and nothing failing | 0 |
| `suite-not-found.json` | a suite the org does not have | 1 |
| `class-not-found.json` | a class the org does not have | 1 |

With `--output-dir`, the class run wrote these files, `<id>` being the test run id:
`test-result-<id>.json`, `test-result-<id>-codecoverage.json`, `test-result-<id>-junit.xml`,
`test-result-codecoverage.json` and `test-run-id.txt`. Their content is not kept here. A test
that needs them to exist writes the stdout reply into files of these names, which is not what sf
writes there: no reader of sfdt opens them, and that is what the test shows.

Read by `test/lib/enhanced-test-runner-script.test.js` and `test/lib/smoke.test.js`.
