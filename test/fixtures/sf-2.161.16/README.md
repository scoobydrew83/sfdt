# Salesforce CLI 2.161.16 fixtures

Output of the Salesforce CLI (`@salesforce/cli` 2.161.16) that tests read. Every id, name and
value that could identify an org or a person is a placeholder.

## Captured from the installed CLI

| File | Command | Read by |
|---|---|---|
| `commands.json` | `sf commands --json`, reduced to the command ids | `test/lib/doctor-runner.test.js` |
| `agent-test-run-no-org.json` | `sf agent test run --json` with an alias that is not signed in (no org was contacted); the stack trace is removed | `test/commands/agent-test.test.js` |
| `plugins.json` | `sf plugins --json`, reduced to plugin name, version and type | `test/lib/doctor-runner.test.js` |
| `org-list-metadata/*.json` | `sf org list metadata --json` (plugin-org 7.0.20) run against a local stand-in for the Metadata API `listMetadata` call, no org. The envelope, the array made of a single result and the empty-result warning are the CLI's own; the rows follow the FileProperties schema of the installed jsforce 3.13.4 | `test/lib/overwrite-guard.test.js`, `test/commands/deploy.test.js` |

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

`data-export-bulk-wait-ended.json` is built the same way, because no export of the scratch org
took longer than the shortest wait (one minute): what `sf data export bulk --wait 1 --json` prints
when the wait ends before the job does. With a wait, `lib/commands/data/export/bulk.js` of
`@salesforce/plugin-data` 5.1.32 polls through `QueryJobV2.poll()` of `@jsforce/jsforce-node`
3.13.4 (`lib/api/bulk2.js`), which throws `JobPollingTimeoutError` with the message
`Polling timed out after <ms>ms. Job Id = <id>`; nothing was written by then, and no entry for
`sf data export resume` is saved (that happens only without a wait). The other keys are those of
the captured `data-export-bulk-bad-query.json` without `data`. sfdt reads `message` only.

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
- `command-flags-typed.json`: flag definitions (type, short name, aliases) of the `sf` commands the
  fake CLI in `test/helpers/fake-sf-cli.mjs` parses, read from the installed CLI. `command-flags.json`
  is a different file with flag names only, read by `test/helpers/sf-flags.js`.
- `project-retrieve-preview-real.json`: `sf project retrieve preview --json`
  captured from a Developer Edition scratch org at API 68.0 with the installed
  CLI, then scrubbed (the project path is a placeholder; no username, org id or
  URL is in it). `toRetrieve`, `toDelete`, `conflicts` and `ignored` are filled;
  `toDeploy` is empty. Unlike the hand-written
  `project-retrieve-preview.json`, the real `ignored` entry for a component that
  exists only in the org carries `operation` and no `path`.
- `project-retrieve-start-tracked-real.json`: `sf project retrieve start --target-org <alias> --json`
  without a selection, so that the org's source tracking decides what comes. Captured from a
  Developer Edition scratch org with source tracking at API 68.0 after one class was changed in
  the org, then scrubbed (project path, ids, names and dates are placeholders).
- `project-deploy-preview-real.json`: `sf project deploy preview --json`
  captured from a Developer Edition scratch org with source tracking at API
  68.0 with the installed CLI, then scrubbed (the project path is a placeholder;
  no username, org id or URL is in it). The local source had one changed class,
  one new class and one deleted class: `toDeploy` holds the changed and the new
  one with nothing that tells them apart, `toDelete` the deleted one.
- `project-retrieve-preview-not-tracked.json`: NOT captured from an org. No
  production org may be used by this build, so the envelope is built from the
  installed CLI's own code: `@salesforce/source-tracking` 8.1.16,
  `lib/shared/remote/remoteSourceTrackingService.js`, throws
  `new SfError('This org does not have source tracking.', 'NonSourceTrackedOrgError')`
  when the org has no `SourceMember` object (production, most Developer Edition
  orgs, a sandbox without tracking), and `sf project retrieve preview` and
  `sf project deploy preview` end with it. The other keys follow the error
  envelope of `project-retrieve-start-source-conflict-error-real.json`.
- `project-deploy-report-validated.json`: `sf project deploy report --json` for
  a check-only validation that ran tests, captured from a Developer Edition
  scratch org at API 68.0 with the installed CLI, then scrubbed (ids, the
  creator and the project path are placeholders; no username, org id or URL is
  in it). Every line of both classes is covered. The CLI printed its update
  notice on stderr, not in this JSON.
- `project-retrieve-start-output-dir-real.json` and
  `project-retrieve-start-hidden-output-dir-real.json`: `sf project retrieve start
  --metadata ApexClass:<one class> --output-dir <dir> --json`, captured from a
  Developer Edition scratch org at API 68.0 with the installed CLI, then scrubbed
  (user ids, names, record ids and the project path are placeholders; no username,
  org id or URL is in them). The first went into a plain directory of the project
  and lists the two files it wrote. The second went into a directory whose path
  has a part that starts with a dot: same exit code 0, `success: true` and
  `fileProperties`, but `files` is empty and nothing was written. The same
  happens for a directory listed in `.forceignore`.
- `org-inventory-real/`: what `sf org list metadata-types`, `sf org list metadata
  --metadata-type <type> [--folder <folder>]` and one `sf data query` on `Folder`
  printed with `--json` against a Developer Edition scratch org at API 68.0 that
  held a report folder with a nested folder, an email folder, a custom object
  and three classes. Each file is cut to the rows the tests read; user ids,
  names, record ids and dates are placeholders, and the username in the warning
  of `list-Report-no-folder.json` is `<username>`. `list-ContentWorkspace-fault.json`
  is the error the CLI prints for a type the org cannot list (exit code 1), with
  `cause` cut to its first line. Read by `test/lib/org-inventory-coverage.test.js`.
- `apex-run-test-fetch-failed-real.json`: the error envelope of `sf apex run test
  --test-level RunLocalTests --code-coverage --target-org <alias> --json` (exit
  code 10) when the connection to the org is refused, captured with the installed
  CLI against a Developer Edition scratch org whose proxy was set to a closed
  port. `cause` is cut to its first line (the rest is a stack trace with paths of
  the machine). No username, org id or URL is in it.
- `data-update-record-metadata-string-real.json`: the error envelope of `sf data
  update record --use-tooling-api --sobject FlowDefinition --record-id <id>
  --values 'Metadata={"activeVersionNumber":0}' --json` (exit code 1), captured
  from the same kind of org. The CLI's `--values` parser drops the double quotes,
  so the org receives the text `{activeVersionNumber:0}` for a complex field. The
  `cause` field (a stack trace) is dropped; nothing else needed scrubbing. With
  `--values "Metadata='{\"activeVersionNumber\":0}'"` the same command succeeded
  with `{ id, success: true, errors: [] }`.
- `errors.json`: error envelopes of the installed CLI. `noDefaultEnv` is `sf org
  display --json` with no org signed in. `namedOrgNotFound` and the three
  envelopes under `retrieveStart` are real captures from a machine signed in to
  Developer Edition scratch orgs at API 68.0, then scrubbed: the suggested alias,
  the retrieve id and every path are placeholders (`<alias>`, `<retrieve-id>`,
  `%s`), and no username, org id, record id, URL or token is in the file. The
  three `retrieveStart` envelopes are what `sf project retrieve start
  --output-dir <dir> --json` printed for a `<dir>` inside a package directory,
  outside the project, and below a symbolic link inside the project. The last
  one is reported as `MetadataTransferError` with the message prefixed
  `Metadata API request failed: `, not under the name of the file writer's own
  error.
- `project-retrieve-start-tracking-store-error-real.json`: a real capture,
  scrubbed. The error one of twelve parallel `sf project retrieve start
  --metadata ... --output-dir <batch folder> --json` calls of a backup ended
  with (exit code 1) against a source-tracked Developer Edition scratch org at
  API 68.0: the parallel processes shared the source-tracking store of the
  project they ran in.
  The file is what the check's recording kept of the envelope (`name`,
  `message`, `exitCode`, `status`, `warnings`, plus `outputDir` and `result:
  null`; it has no `context`, `code` or `commandName`, which other error
  envelopes of this CLI carry). The project path, the org alias and the
  timestamp in `outputDir` are placeholders; the two hexadecimal strings in the
  message are the CLI's own text (bytes of its index file and a checksum), not
  ids. No username, org id, record id, URL or token is in it.
- `project-retrieve-start-one-missing-member-real.json`: a real capture,
  scrubbed. `sf project retrieve start --metadata ApexClass:<a class>
  --metadata ApexClass:NoSuchClassAtAll --output-dir <dir> --json` against the
  same kind of org: exit code 0, `success: true`, and the class the org does not
  have as a `Failed` entry of `files` with the org's reason. User ids, names,
  record ids and the project path are placeholders.
- `project-retrieve-start-registry-error-real.json`: a real capture, scrubbed.
  The error a backup batch of 100 `--metadata` members ended with (exit code 1)
  against the same kind of org, because three of them were of the type
  `ContentWorkspacePermission`, which the org lists and the registry of the
  bundled `@salesforce/source-deploy-retrieve` 13.14.5 does not have. Recorded
  and scrubbed like `project-retrieve-start-tracking-store-error-real.json`.
- `project-retrieve-start-source-conflict-error-real.json`: a real capture,
  scrubbed. The error `sf project retrieve start --json` ended with (exit code 1)
  in a project whose local source had changes that conflict with changes in a
  source-tracked Developer Edition scratch org at API 68.0. `data` lists each
  conflict with the path of the file in the project's source. `stack` and
  `cause` are dropped and the project path is a placeholder; no username, org
  id, record id, URL or token is in it.
- `project-retrieve-start-full-manifest-summary-real.json`: a real capture,
  reduced and scrubbed. One `sf project retrieve start --manifest <package.xml>
  --output-dir <dir> --json` that named the whole inventory of the same kind of
  org (1104 components of 42 types; the type the CLI's registry does not have
  was left out of the manifest). It is a summary, not the whole result: `failed`
  holds the `Failed` entries of `files`, `nfiles` is the number of entries
  `files` had, and `fileProperties` is dropped. It shows that one request for a
  whole inventory succeeds while the org leaves some listed members out. A
  Profile in it had 7487 lines, against 397 from a batch of 100 components.
- `project-retrieve-start-failed-entries-without-names-real.json`: a real
  capture, reduced and scrubbed. Batch 1 of a backup (`sf project retrieve
  start --metadata ... --output-dir <dir> --json`): the retrieve succeeded, and
  two entries of `files` are `Failed` with an empty `type` and an empty
  `fullName`, so the org's reason names no component. Reduced to every `Failed`
  entry, the first four written entries and the first three `fileProperties`
  (`note` says so; `exitCode` and `note` were added by the recording, they are
  not keys of the CLI's output). The alias and the timestamp in the paths are
  replaced by `<alias>-<timestamp>`.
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

## Sandbox or production (#130)

- `data-query-organization-sandbox.json`, `data-query-organization-production.json`:
  the `sf data query --json` envelope for
  `SELECT IsSandbox FROM Organization LIMIT 1`. WRITTEN from two things. The
  values were read from real orgs on 2026-12-24 with the installed CLI at API
  68.0 (the query then also selected `OrganizationType` and
  `TrialExpirationDate`): a scratch org answered `IsSandbox: true`, a Developer
  Edition Dev Hub `IsSandbox: false`. The envelope is the one the installed
  `@salesforce/plugin-data` 5.1.32 returns (`lib/commands/data/query.js` hands
  back the query result: `records` with `attributes`, `totalSize`, `done`). The
  record is cut down to the one field sfdt asks for, and the org id in
  `attributes.url` is a placeholder. No sandbox of a production org was read:
  that it answers `true` is Salesforce's documentation of the field, not a
  capture.
- `data-query-no-org.json`: CAPTURED from the installed CLI with a
  `--target-org` alias that has no authorization (no org was contacted), then
  scrubbed (the alias, the suggested username and the stack are placeholders).
  The error envelope is on stdout, exit code 2.
- `command-flags.json` also lists `data:query` (captured with
  `sf commands --json`), the command that asks the org.
- `apex-trace-*.json`: `sf apex trace create`, `list` and `delete` with `--json`, captured from a
  Developer Edition scratch org at API 68.0 with the installed CLI, then scrubbed (ids and the user's
  name are placeholders). `apex-trace-create.json` is a `USER_DEBUG` flag for a user;
  `apex-trace-create-already-traced.json` the same call repeated while the first flag was active;
  `apex-trace-list.json` two active flags of one user and one
  expired flag, in the CLI's own order; `apex-trace-list-class-tracing.json` the list after a
  `CLASS_TRACING` flag was written for a class through the Tooling API; `apex-trace-delete-gone.json`
  the delete of a flag that no longer exists.
- `command-ended-by-signal.stderr.txt`: what a command of the installed CLI prints on stderr when it
  gets `SIGINT`, `SIGTERM` or `SIGHUP`. It prints nothing on stdout and ends by itself with exit code 1,
  so no signal is reported for it; `SIGQUIT` ends it as a signal. Captured without an org and without
  running `sf`: a stand-in command (`Sleep`, which only waits) built on the `SfCommand` class of the
  bundled `@salesforce/sf-plugins-core` 13.0.9, whose `_run` answers these signals with `this.exit(130)`,
  was sent the signal. The install path is a placeholder. Not captured from `sf apex trace create`
  itself, which needs an org.
- `../sf-2.152.14/apex-trace-create.stderr.txt`: what Salesforce CLI 2.152.14, which has no
  `sf apex trace`, printed on stderr for `sf apex trace create --json`. It printed nothing on stdout
  and ended with exit code 127.
- `apex-run-debug-level-detail.json`, `apex-run-category-level.json` and
  `apex-run-category-level-invalid.json`: `sf apex run --file <file> --json` with `--debug-level DETAIL`,
  with `--category-level Apex_code=FINEST --category-level Db=NONE`, and with a category the CLI does
  not know, captured from a Developer Edition scratch org at API 68.0 while the user had no active
  trace flag, then scrubbed (user id and username are placeholders).
- `data-query-apexlog.json`: `sf data query --query "SELECT Id, LogUserId, Operation, Request, Status,
  LogLength, DurationMilliseconds, StartTime FROM ApexLog …" --json` from the same scratch org after
  three test runs, then scrubbed (log ids and the user id are placeholders).
- `apex-get-log.json`: `sf apex get log --log-id <id> --json` for one of those logs, written while
  the user had a `USER_DEBUG` trace flag with the `SFDT_Trace` debug level (Apex profiling at INFO);
  it holds the `LIMIT_USAGE_FOR_NS` block that `sfdt apex capture` reads. Scrubbed (user id, username
  and class id are placeholders).
- `api-request-rest-services-data.json`: `sf api request rest /services/data --json` from the same
  org, cut down to the two response headers kept here and the last entry of the body. `sfdt apex
  capture` reads the org's clock from `result.headers.date`.
- `package-installed-list.json`, `package-installed-list-empty.json` and
  `data-query-installed-packages-tooling.json`: `sf package installed list --json` from a scratch org
  with two installed packages (one without a namespace) and from an org with none, and the Tooling
  query sfdt sent until now (`installedPackagesQuery()` of `@sfdt/flow-core`) from the first org, so
  that the rows of both can be compared. Scrubbed: ids are placeholders, the same package has the
  same placeholder in both files. In the Tooling file the fields `SubscriberPackageId` and
  `SubscriberPackageVersionId` and the order of the two records were set by hand after a second run
  of that exact query against the org: the ids are those of the record URLs beside them, and the
  package without a namespace came first.
- `package-installed-list-no-org.json`: the same command with a `--target-org` alias that has no
  authorization (no org was contacted), scrubbed like `data-query-no-org.json`. Exit code 2, the
  envelope on stdout.
- `data-export-bulk-records.json`, `data-export-bulk.csv`, `data-export-bulk-no-wait.json` and
  `data-export-bulk-bad-query.json`: `sf data export bulk --query <soql> --output-file <file>
  --result-format csv --json` from the same scratch org. With `--wait 10`: `{ totalSize, filePath }`
  and the CSV (cut down to its first record, the id a placeholder). Without `--wait`: exit code 0,
  `{ jobId, filePath }` and no file; `--wait 0` gave the same, and a later
  `sf data export resume --job-id <id>` wrote the file to that `filePath`. With a field that does
  not exist: exit code 1 and an error envelope on stdout. Also seen and not kept as a file: a query
  that matches nothing gives `{ totalSize: 0, filePath }` (as in `data-export-bulk-empty.json`) and
  a file that holds the header line only.

## Agentforce release step (G15)

`agent-release/` holds what two scratch orgs on API 68.0 and the CLI answered while an agent was
moved between them, scrubbed: usernames are `agent.source@example.com` and
`agent.target@example.com`, record ids are placeholders, paths are `/project/...`, and the stack
trace of an error was cut after its first line.

- `project/`: the source of an Agent Script agent with two versions, as `sf project retrieve start`
  wrote it: the definition, both versions and both committed bundles, and the `replacements` of
  `sfdx-project.json` that put the agent user of the target org in place. The graph files of the
  versions were emptied on purpose.
- `deploy-*.json`: `sf project deploy start --json` refused by the org, each for one rule of the agent
  checks (`deploy-definition-alone`, `deploy-version-alone`, `deploy-bundle-alone`,
  `deploy-draft-with-definition`, `deploy-legacy-mix`, `deploy-active-version`).
  `deploy-new-version-alone-existing-agent.json` is the same command accepted by the org: a new Agent
  Script version of an agent that is already there, without its bundle.
- `bot-definitions.json` and `users.json`: the two `sf data query --json` answers the checks read
  (`BotDefinition` with its `BotVersions`, and `User`). `org-display-apiversion.json`:
  `sf org display --json`, cut down to `apiVersion`.
- `publish-ok.json`, `publish-not-found.json`: `sf agent publish authoring-bundle --json`.
  `activate-ok.json`, `activate-already-active.json`, `activate-not-found.json`:
  `sf agent activate --json`; activating the version that is already active succeeds.

`command-flags.json` gained `agent:activate` and `agent:publish:authoring-bundle`, captured with
`sf commands --json` and cut down like the other entries.
