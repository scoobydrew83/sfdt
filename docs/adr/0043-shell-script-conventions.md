# 0043. Conventions of the shell scripts

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

Amended on 2026-12-27: the scripts that the JavaScript engine superseded are removed.

## Context

The scripts for deployment, tests, preflight, drift and rollback are bash programs that the CLI starts. Their rules were spread over comments.

## Decision

**The Salesforce CLI**

- Only standard output is the answer. The CLI writes update notices and warnings to standard error, `--json` included. Standard error goes to its own file and is
  shown when something failed.
- `sf apex run test` exits with 100 when a test fails and still prints its result. The result decides, not the exit code. Its JSON has capital keys: `Outcome`, `FullName`, `Message`.
- `sf project retrieve preview` exits with 0 when it has a result, conflicts included. It answers with `toRetrieve`, `toDelete`, `conflicts` and `ignored`. Anything else is
  an error: a script that cannot read an answer never reports a clean org.
- `sf project deploy preview` answers the same way, with `toDeploy` in place of `toRetrieve`. Both previews end with the error `NonSourceTrackedOrgError` for an org without
  source tracking. `ops/drift.sh` then lets `src/lib/drift-content.js` retrieve what the local source holds and compare it, and does the same when `sf org list` records the
  org as not tracking source. A part that was not compared makes the result `incomplete`, never `clean`.
- The Code Analyzer version 5 is the only one that is supported. It names the format by the file extension, and `--output-file` may be given twice. `--severity-threshold` is not used,
  since sfdt has its own thresholds. A scan that did not run is `skipped` with a reason, next to the older keys `result` and `_sfdt_unavailable`.
- The test levels in the menu are the exact values of `--test-level`. `RunRelevantTests` is a beta of Spring '26 and needs API 66 or later. "Skip Tests" is offered only for a sandbox.

**Coverage**

- The figure is a whole number from 1 to 100, taken from the JSON report first and from the text report second. 0 means "no figure". A figure must stand on its own in the text.
- A threshold with a fraction is rounded up. One longer than three digits can never be met.
- "Test class files" in the quality script is a count of files and not Apex coverage.

**Which org, and what to deploy**

- An org named up front is used as it is. Otherwise the script asks. `lib/org-kind.sh` holds the rule for production, and `src/lib/org-session.js` holds the same one. Both are
  compared by a test. ADR 0041 has the reasons.
- `org list` reads local sign-in files, where a scratch org is not marked as a sandbox. It is no answer to the question.
- Every `.xml` file in the release folder can be a manifest, apart from lists of deletions and no-overwrite files. `deploy/` holds work in progress, and `deployed/` holds what is done.
  With the `subpath` layout there is one more level, for the package.
- Destructive changes run after the deployment, unless `pre` is set. `only` sends an empty manifest with them.
- The job id is found by two patterns: here by the id itself, in the dashboard by the label `Validation Job ID:`. A change to one needs a look at the other.
- `sfdt rollback` deploys an older manifest from the current source. It does not restore content. Snapshots of a folder, named releases and `rl-` manifests share one folder. The time of
  the commit orders them, and `sort -V` breaks a tie. Between different forms of names a tie means nothing, so name the manifest with `--manifest` in a shallow clone.

**The dashboard**

- `SFDT_LOG:` lines are for the program that writes the log and are removed before display. Results are one line of JSON.
- In the test menu, 4 is not used. Cleaning up deletes files, so it keeps the number people know.

**Bash**

- `ops/smoke.sh` needs bash 4 for `mapfile`. `core/enhanced-test-runner.sh` no longer uses it. `install.sh` checks the bash on the path, because that one runs the scripts, and not the one that runs the installer. It never uses
  `sudo`; it prints advice when the folder for global packages cannot be written.
- `generate-release-manifest.sh`, `lib/git-utils.sh` and `lib/metadata-parser.sh` are removed. `src/lib/release-manifest.js`, `src/lib/git-utils.js` and `src/lib/metadata-mapper.js` do their work, and
  `test/lib/release-manifest-output.test.js` pins the files that both release writers gave.
- The API version is `SFDT_API_VERSION`, which the CLI sets from the project, and otherwise the default of the registry.

**The integration run**

- `scripts/integration/run-integration-tests.sh [folder]` needs the Salesforce CLI, sfdt and a signed-in Dev Hub. The scratch org is created inside the project. Its alias is written to the sfdt
  configuration before the first sfdt command, which stops without it. Tests run after the deployment, when the classes are in the org. The run ends with a rollback, which leaves the
  field of the second version in the org.

## Consequences

- A script never merges the two output streams of the Salesforce CLI.
- The integration script needs a real org, so its order is held by this record and not by a test.

## Governs

- `install.sh`
- `scripts/core/`
- `scripts/lib/`
- `scripts/ops/`
- `scripts/quality/`
- `scripts/integration/run-integration-tests.sh`
- `test/lib/shell-script-guards.test.js`
