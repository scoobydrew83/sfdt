# Salesforce CLI 2.161.16 fixtures

- `commands.json`, `plugins.json`: captured from the installed CLI.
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
