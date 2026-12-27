# 0040. Facts about the Salesforce CLI and orgs that the tests rely on

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Tests need answers of the Salesforce CLI without an org. An invented answer proves nothing, so each fixture says where it comes from.

## Decision

**Fixtures**

- `test/fixtures/sf-2.161.16/README.md` says for each file whether it was captured, taken from the source of the installed plugin, or derived from its types. Ids,
  names and tokens are placeholders. A new version of the CLI gets a new folder.
- The VS Code tests read the same envelopes that the CLI tests compare with, so both sides agree on the shape.

**Behavior of the CLI (2.161.16)**

- A line about an update goes to standard error with every call, `--json` included. The two streams are never mixed before parsing.
- `project deploy validate` has no `NoTestRun`, and `start` does. `project retrieve preview` has few flags. Both are checked against the captured table.
- The deploy cache is global. `--use-most-recent` can return a job of another project, so advisories are read by job id, and the answer must carry that id.
  `resume` turns the dry run off, so sfdt never resumes a check. The cache keeps the path of the destructive file, which sfdt removes at the end.
- A retrieve into a folder that `.forceignore` excludes, or through a link, reports success and writes nothing, or fails. Exit code 0 is no proof: only the
  list of files is, and the files must exist.
- Parallel retrieves of one project share the store for source tracking, and one can fail as a whole. It is tried again once, alone. An unknown metadata type fails its
  whole batch, which is repeated without that type.
- A profile holds access only for components of the same request. A backup therefore ends with one request for everything, within the limits of 10,000 files and 600 MB.
- Labels, workflow alerts and rules have no file of their own. The report names the parent.
- A failed entry may have neither type nor name. Its reason is shown and no component is invented.
- `data update record` drops paired double quotes. JSON goes in single quotes.
- An HTTP error of `api request rest` still exits with 0. Color must be switched off, or the JSON does not parse.
- `org display` never says whether an org is a sandbox and may leave out the API version. The token comes from `org auth show-access-token`.
- `agent test run` exits with 1 only for cases with status ERROR. A failed assertion leaves 0. Only `PASS` passes, a latency metric always does, and
  a run without cases has no result.
- Record counts leave out objects with none, so a missing one is unknown and not zero. `SELECT COUNT()` answers in `totalSize`.

**Behavior of orgs**

- A trigger saved at API 67.0 or later runs its queries in user mode (seen on 2026-12-21). DML in the body of a trigger was not observed.
- `ApiType LIKE` is refused in a login query, so rows are grouped and filtered here. Someone who sees only their own logins never gets a complete result.
- An org may leave a field out of an answer. Missing is unknown.
- Profile-owned permission rows cannot be changed. "No access" is the absence of a row, so a change is an insert, an update or a delete.
- A metadata write replaces the whole object, so it always follows a read.

**Versions**

- The expected version follows the three releases a year. Fixed clocks test it. The registry cites a source for each claim, and a source that was wrong is not cited.

## Consequences

- When the CLI changes, capture again and compare before the code changes.
- A fact without a capture is marked as taken from the source.

## Governs

- `test/fixtures/sf-2.161.16/README.md`
- `test/helpers/fake-sf-cli.mjs`
- `test/lib/parallel-retrieve.test.js`
- `test/lib/access-retrieve.test.js`
- `test/lib/deploy-advisories.test.js`
- `test/lib/agent-test-gate.test.js`
- `test/lib/monitor-runner.test.js`
- `test/integration/named-org-retrieve.test.js`
