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
