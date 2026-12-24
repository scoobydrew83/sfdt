# Salesforce CLI 2.161.16 fixtures

Output of the Salesforce CLI (`@salesforce/cli` 2.161.16) that tests read. Every id, name and
value that could identify an org or a person is a placeholder.

## Captured from the installed CLI

| File | Command | Read by |
|---|---|---|
| `commands.json` | `sf commands --json`, reduced to the command ids | `test/lib/doctor-runner.test.js` |
| `agent-test-run-no-org.json` | `sf agent test run --json` with an alias that is not signed in (no org was contacted); the stack trace is removed | `test/commands/agent-test.test.js` |
| `plugins.json` | `sf plugins --json`, reduced to plugin name, version and type | `test/lib/doctor-runner.test.js` |

## Built from the CLI's sources, not captured from a run

`sf agent test run` needs an org with an agent and an agent test, and none was available. These
files were written by hand from the sources bundled with the installed CLI:
`@salesforce/plugin-agent` 2.4.1 and `@salesforce/agents` 2.6.0. Each one is the JSON envelope
`sf ... --json` prints (`{ status, result, warnings }`); only `result` differs.

| File | `result` is | Built from |
|---|---|---|
| `agent-test-run-in-progress.json` | `{ status: 'IN_PROGRESS', runId }`, what `run` and `resume` return when `--wait` ends before the run does | plugin-agent `lib/commands/agent/test/run.js` and `resume.js` |
| `agent-test-run-studio-scorers.json` | An Agentforce Studio run: `{ ...results, status: 'COMPLETED', runId }`, three test cases with `testNumber`, `subjectResponse` and `testScorerResults[].{scorerName, scorerResponse}`. Case 2 fails its `task_resolution` scorer; the statuses use mixed letter case | plugin-agent `lib/commands/agent/test/run.js`; agents `lib/types.d.ts` (`AgentforceStudioTestResultsResponse`, `AgentforceStudioTestCaseResult`, `TestScorerResult`); `scorerResponse` is a JSON string of which plugin-agent `lib/handleTestResults.js` reads `status`, `expectedValue`, `actualValue` and `reasoning`. The installed CLI's sources show no `evaluationType` or `score` in it: `evaluationType` follows Salesforce's Agentforce Testing API documentation ("use evaluationType in the scorerResponse, such as evaluator.task_resolution"), `score` is made up and no code reads it |
| `agent-test-run-legacy-metrics.json` | A legacy (Testing Center) run: `{ ...results, status: 'COMPLETED', runId }` with `subjectName` and two test cases. Each case has the three assertions (`topic_assertion`, `actions_assertion`, `output_validation`) and the four default metrics (`completeness`, `coherence`, `conciseness`, `output_latency_milliseconds`). Every assertion and scored metric is `PASS`; the latency metric has `result: null` and a duration as its score | plugin-agent `lib/commands/agent/test/run.js` and `lib/handleTestResults.js` (`isLegacyResponse`, the latency metric "will never fail"); agents `lib/types.d.ts` (`AgentTestResultsResponse`, `TestCaseResult`, `result: null \| 'PASS' \| 'FAILURE'`), `lib/utils.js` (`metric`), `lib/agentTestResults.js` (expectation names) |
| `agent-test-run-legacy-pass.json` | A legacy run of two test cases, each with the three assertions and the latency metric (`result: null`); every assertion is `PASS` | the same sources as `agent-test-run-legacy-metrics.json` |
| `agent-test-run-legacy-assertion-failure.json` | The same run with `actions_assertion` of case 2 `FAILURE`; the envelope `status` is 0, since assertion failures do not set the exit code | the same, and plugin-agent `lib/commands/agent/test/run.js` (exit code) |
| `agent-test-run-studio-failure.json` | An Agentforce Studio run of two test cases with one scorer each; case 2 is `FAIL`. No `evaluationType` | the same sources as `agent-test-run-studio-scorers.json` |

`generatedData.actionsSequence` in the legacy files is a string, not an array: plugin-agent
`lib/handleTestResults.js` notes that the API returns it that way although the type says
`string[]`.

Tests derive most other variants from these files (one status changed).
When an org is available, replace a built file with a captured, scrubbed run and move it to the
first table.

## Other files

- `apex-run-test.json`: the `sf apex run test --json` result shape of the
  installed CLI (`@salesforce/plugin-apex` 4.4.7, `lib/reporters/jsonReporter.js`,
  and `@salesforce/apex-node` 9.1.19 `TestResultRaw`), written from that source
  because running tests needs an org. Every id, username, email and URL is a
  placeholder.
- `org-create-scratch.json`: the flag definitions of `sf org create scratch`,
  read from the installed `@salesforce/plugin-org` 7.0.20 `oclif.manifest.json`
  (type, short name, required, exclusive, options), and the definition-file
  options a snapshot refuses, read from `SNAPSHOT_UNSUPPORTED_OPTIONS` in the
  installed `@salesforce/core` 9.6.0 `lib/org/scratchOrgInfoGenerator.js`. The
  command was not run.
- `project-retrieve-preview-real.json`: `sf project retrieve preview --json`
  captured from a Developer Edition scratch org at API 68.0 with the installed
  CLI, then scrubbed (the project path is a placeholder; no username, org id or
  URL is in it). `toRetrieve`, `toDelete`, `conflicts` and `ignored` are filled;
  `toDeploy` is empty. Unlike the hand-written
  `project-retrieve-preview.json`, the real `ignored` entry for a component that
  exists only in the org carries `operation` and no `path`.
- `project-deploy-report-validated.json`: `sf project deploy report --json` for
  a check-only validation that ran tests, captured from a Developer Edition
  scratch org at API 68.0 with the installed CLI, then scrubbed (ids, the
  creator and the project path are placeholders; no username, org id or URL is
  in it). Every line of both classes is covered. The CLI printed its update
  notice on stderr, not in this JSON.
- `project-deploy-validate-no-org.json`: `sf project deploy validate --json`
  with a `--target-org` alias that has no authorization, captured from the
  installed CLI in an empty project (no org was contacted), then scrubbed (the
  suggested username and the stack are placeholders). It is the error envelope
  the CLI prints on stdout, exit code 2.
- `project-deploy-validate-succeeded.json`: the `sf project deploy validate
  --json` success envelope. The installed `@salesforce/plugin-deploy-retrieve`
  4.4.7 (`lib/commands/project/deploy/validate.js`) returns the same
  `DeployResultFormatter` JSON as `sf project deploy report` plus `deployUrl`,
  so this is `project-deploy-report-validated.json` with a placeholder
  validation job id (`0Af000000000001AAA`) and `deployUrl: "<deploy-url>"`.
- `project-deploy-validate-failed.json`: the error envelope of a validation
  that failed. Written from the same source: the command throws
  `error.FailedValidation` (name `FailedValidationError`, message "Failed to
  validate the deployment (%s). Due To: …") with `data.deployId`, and the
  envelope keys are the ones the captured `project-deploy-validate-no-org.json`
  shows. The job id is a placeholder.
- `project-deploy-start-dry-run-failed.json`: `sf project deploy start
  --dry-run --test-level NoTestRun --json` for a check that failed on two
  components (the smart deploy's sandbox check). Written from the installed
  `@salesforce/plugin-deploy-retrieve` 4.4.7 source, because it needs an org:
  `lib/commands/project/deploy/start.js` does not throw on a failed deploy; it
  sets the exit code from the deploy status (`Failed` is 1,
  `lib/utils/errorCodes.js`) and returns the `DeployResultFormatter` JSON
  (`lib/formatters/deployResultFormatter.js`, normal verbosity: the whole
  response plus `files`) with `zipSize`, `zipFileCount` and `deployUrl` added.
  So the envelope has `status: 1`, the reason only in
  `result.details.componentFailures` and `result.files`, and no top-level
  `message`. The `files[].error` text with `(line:column)` follows
  `@salesforce/source-deploy-retrieve` `lib/src/client/diagnosticUtil.js`. The
  job id, the creator, the path and the URL are placeholders.
- `project-deploy-start-dry-run-succeeded.json`: `sf project deploy start
  --dry-run --test-level NoTestRun --post-destructive-changes … --json` for a
  check that passed (the smart deploy's sandbox check). Written from the same
  installed `@salesforce/plugin-deploy-retrieve` 4.4.7 source, because it needs
  an org: `status: 0` and the `DeployResultFormatter` JSON of normal verbosity,
  whose `files` holds every file response (`lib/formatters/deployResultFormatter.js`
  `getJson`), sorted by type, then path (`fileResponseSortFn` in
  `lib/utils/output.js`). Those are the rows of the "Validated Source" and
  "Deleted Source" tables the same formatter prints without `--json`
  (`displaySuccesses`, `displayDeletes`). The states (`Created`, `Changed`,
  `Unchanged`, `Deleted`) and the `fullName`, `type`, `filePath` keys follow
  `@salesforce/source-deploy-retrieve` `lib/src/client/types.d.ts`
  (`FileResponseSuccess`) and `lib/src/client/deployMessages.js` (`getState`,
  `createResponses`). No tests ran (`runTestsEnabled: false`). The job id, the
  creator, the paths and the URL are placeholders.
- `command-flags.json` also lists `project:deploy:quick` (captured with
  `sf commands --json`), the command sfdt suggests after a validation, and
  `project:deploy:report` (captured the same way), the command sfdt names for
  the full detail of a failed validation.

## G12 and G03 fixtures

This note covers the fixtures for G12 (monitor `apex-compile` and
`record-counts`, soql size hints) and G03 (deploy advisories). Other files in
this folder belong to other items and are not described here.

The first fixtures were built by hand from the type definitions bundled with
the installed CLI (`sf` 2.161.16), because no org was available. A live check
in a Developer Edition scratch org at API 68.0 on 2026-12-21 then captured real
success outputs; they sit beside the hand-built files, and the hand-built files
were corrected where the real output differed.

## Captured from a live org (API 68.0, 2026-12-21) and scrubbed

| File | Command | What it shows |
|---|---|---|
| `apex-get-compile-status.ok.json` | `sf apex get compile-status --json` | Nothing to report: `result.status` is `"OK"`, `results` is `[]`. |
| `apex-get-compile-status.partial-failure.json` | same | One class that does not compile: `result.status` is `"PARTIAL_FAILURE"`; each row is `{ name, namespace, problems: [{ column, line, message }], success, warnings }`. |
| `org-list-sobject-record-counts.all.json` | `sf org list sobject record-counts --json` | Every object the org counts, as `{ count, name }`. |
| `org-list-sobject-record-counts.account-contact.json` | same, `--sobject Account --sobject Contact` | Contact had no counted records and is left out, not returned with `count: 0`. |
| `org-list-sobject-record-counts.empty.json` | same, `--sobject` naming an object that does not exist | `result` is `[]` and the exit code is 0: no error. |
| `project-deploy-report.soap-no-notifications.json` | `sf project deploy report --json` after a deploy over SOAP | No `notifications` key at all. `numberFiles` and `zipSize` are strings. |
| `project-deploy-start.dry-run-soap.json` | `sf project deploy start --dry-run --json` over SOAP | No `notifications` key. `numberFiles` is a string, `zipSize` a number. |
| `project-deploy-start.rest-empty-notifications.json` | `sf project deploy start --json` over REST | `notifications` is `[]`. `numberFiles` and `zipSize` are numbers. |

The three below were captured by running the installed CLI's own commands
(`@salesforce/plugin-deploy-retrieve` 4.4.7) with the org replaced by stubs, so
the format is the CLI's and the deploy (one class, one failed test) is made up:

| File | Command | Shape |
|---|---|---|
| `project-deploy-start.async.json` | `sf project deploy start --async --json` | `result` has `id`, `done: false`, `status: "Queued"`, `files: []` and `deployUrl`. |
| `project-deploy-start.async-conflict.json` | the same, on a source conflict | An error envelope; `data` is the list of conflicts. `stack` removed. |
| `project-deploy-validate.failed.txt` | `sf project deploy validate`, stdout, not a terminal | The "Deploy ID:" line, then the failure tables. |

Real deploy results carry keys the type-built fixture first left out:
`deployExtensionResults`, `zipSize`, `numberFiles`, `startDate`,
`completedDate`, and on `start` also `deployUrl` and `zipFileCount`; the REST
result adds `canceledBy`, `canceledByName`, `errorMessage`, `errorStatusCode`
and `stateDetail` (all `null` here).

Scrubbed: user ids and names became `<user-id>` and `<user-name>`, deploy and
component ids `<deploy-id>`, the instance URL and deploy path
`<instance-url>/<deploy-path>`, and the local project path `<project-root>`.
Class names (`X15...`) and counts are the probe's own. No username, email, org
id, record id or URL is left.

### What this settles

- `sf apex get compile-status`: `result.status` is `"OK"` or
  `"PARTIAL_FAILURE"`, and the row shape above is confirmed.
- `sf org list sobject record-counts`: objects with zero or no counted records
  are left out; an object that does not exist gives `[]` with exit 0. So an
  object missing from the answer is "no count", not 0. `sfdt soql describe`
  keeps `recordCount: null` and adds `recordCountNote`; `sfdt monitor
  record-counts` treats a missing object as neither growth nor a drop.
- Deploy results: over SOAP the `notifications` key is absent; over REST it is
  `[]`. Both read as "no advisories", not "could not read".

## Built by hand from bundled types

| File | Command | Type it follows | Package and version |
|---|---|---|---|
| `apex-get-compile-status.json` | `sf apex get compile-status --json` | `CompilationResult` (`{ status, results: InvalidApexClassResult[] }`, each `{ name, namespace, success, problems, warnings }`) | `@salesforce/plugin-apex` 4.4.7 |
| `org-list-sobject-record-counts.json` | `sf org list sobject record-counts --json` | `RecordCounts` (`{ name, count }[]`) | `@salesforce/plugin-limits` 4.0.6 |
| `project-deploy-report.notifications.json` | `sf project deploy report --json` | `MetadataApiDeployStatus.notifications` (`DeployNotification \| DeployNotification[]`, each `{ messageCode, messageText }`) | `@salesforce/source-deploy-retrieve` 13.14.5, used by `@salesforce/plugin-deploy-retrieve` 4.4.7 |

The `{ status, result, warnings }` envelope around each result is the standard
`sf --json` envelope. Class names, counts and line numbers are made up.
Corrected after the live check: `apex-get-compile-status.json` now says
`"PARTIAL_FAILURE"` (it was a `"<status>"` placeholder), and
`project-deploy-report.notifications.json` now carries the extra keys real
results have (`deployExtensionResults`, `zipSize`, `numberFiles`, `startDate`,
`completedDate`, with the SOAP string form for `numberFiles` and `zipSize`).
`org-list-sobject-record-counts.json` keeps its made-up large counts, which
the growth tests need; its row shape matches the real output.

Still not confirmed, because no captured run returned them:

- `apex-get-compile-status.json`: the text of compiler warnings (written as a
  placeholder; no captured row had a warning). The problem message is an
  example, not real compiler text.
- `project-deploy-report.notifications.json`: which advisory codes exist
  besides `ApexApiVersionRetirement`, the real `messageText`, and whether a
  result returns one notification as an object or as a one-item array (the
  type allows both; the code reads both). None of the captured deploys
  returned a notification.

## Captured and scrubbed: error outputs

| File | How it was captured |
|---|---|
| `apex-get-compile-status.error.json` | `sf apex get compile-status --target-org <unknown alias> --json` |
| `org-list-sobject-record-counts.error.json` | `sf org list sobject record-counts --target-org <unknown alias> --json` |

Both are real output for an alias with no authorization, so no org was
contacted. Scrubbed: the alias became `<org-alias>` and the stack trace became
`<stack trace removed>`. They hold no username, org id, URL or token.

Refresh this note, and re-capture the outputs from a real org, when the pinned
CLI version changes or an org check runs.
