# `sfdt deploy --smart --dry-run --json` envelopes

Written with the CLI's own `smartDeployOutcome` from the sf fixtures in
`../sf-2.161.16`: `validate-passed.json` from
`project-deploy-validate-succeeded.json`, `validate-failed.json` from
`project-deploy-validate-failed.json`, `check-failed.json` (a sandbox
`NoTestRun` check) from `project-deploy-start-dry-run-failed.json`, and
`check-passed.json` (the same check, passed, with a deleted class) from
`project-deploy-start-dry-run-succeeded.json`. The `report` paths are relative
to `/example-project`, the folder the sf fixtures' project is in.
`test/commands/deploy.test.js` checks that `sfdt deploy` emits exactly these, and
the VS Code extension's tests read them, so a change to the envelope fails one
side or the other. The org alias, paths, URLs and job ids are placeholders.
