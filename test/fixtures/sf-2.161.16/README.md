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
