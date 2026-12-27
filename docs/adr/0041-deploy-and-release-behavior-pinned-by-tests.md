# 0041. Deploy, manifest and report behavior that the tests pin

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

Many tests state a choice that the code alone does not explain. They are collected here.

## Decision

**Which org, and is it production**

- One question decides: `Organization.IsSandbox`, asked once per run. The local sign-in files are not read. An org that cannot be asked counts as
  production, and the run says so on standard error. A Developer Edition org is not a sandbox either, so sfdt leaves the test level to the org.
- An answer that comes in through the environment is not believed. Only plain JSON is believed, in bash and in JavaScript.
- The bridge looks the org up once, compares the id with the org of the browser, and then uses the username. An alias can be moved between the two steps.
- Preflight tests the org that the deploy uses. The inventory and the retrieve name the same org.

**Asking**

- The production check runs before the question. Nobody is asked to confirm what will be refused.
- Without a terminal a change is refused, not confirmed silently. `load` follows the same rule as `delete`, because an upsert overwrites.
- An undo passes the same two brakes as the change. An entry without an org can still be undone.

**What a run reports**

- Text from the Salesforce CLI is cleaned before it reaches a terminal or an AI command line. A control character is shown in visible form, and later lines are indented deeper than any
  line of sfdt, so a forged "Validation job:" cannot pass as ours. A NUL would make the AI call fail. The JSON envelope keeps the original text.
- A failed AI step never changes the exit code of the deploy, and its error does not quote the prompt. A failed comment on a pull request does not fail the run.
- `SFDT_DRY_RUN` knows true, 1, yes and false, 0, no. Any other value stops the script.
- Coverage is read only from whole counts from 0 up. A figure over 100, too long, or from a class with impossible counts is no figure. The threshold is rounded up.
- A snapshot is written in `--json` mode too, because the dashboard reads it. It has no envelope. A failed write does not change the exit code.
- A comment on a pull request is updated and not repeated. It is found by the marker at its start and by the account that wrote it.

**What is deleted from an org**

- A member is deleted only when no component of that name is left at the head, whatever its case or folder. The Salesforce library reads the source again,
  with and without `.forceignore`. Everything held back is reported with a reason.
- `.forceignore` stops a deployment and orders no deletion. A test file left in a bundle folder is no proof that the bundle exists. An emptied archive folder excuses only the bundle of that name.
- git is asked for NUL-separated paths. Quoted paths match nothing. A labels file is compared label by label, and an unreadable one is refused.
- Rollback goes to the second newest manifest by time of deployment, and by version when the times are equal.

**Bulk data, backup and history**

- `delete` runs every query of a set. Two filters on one object both count, and one that cannot be read is named.
- A partial backup is a warning, an empty one leaves no folder, and a backup into a package folder is refused under its real path.
- Record counts are compared only with a snapshot of the same org id.
- An archive that could not be restored is not published. Its report holds counts and no names.

**Results that would mislead**

- A failed count is not zero, a refused query is not "none", and a skipped scan is not clean.
- Nothing is called "only in source" when the query of the org failed. An offline matrix leaves out files that name other objects.
- A profile and a file can be matched only by label, and the result says so. Drift only offers to grant what the source declares.
- `latestKnown` of a package must be a version, or it would never match. Fields an older CLI does not know are kept.
- An event tail that sees nothing in time has failed. A subscription always ends.
- A failed ledger write stops the change. A failed outcome write does not, because the change is done. Entries after a broken link are not listed as problems.
- The ledger lock matters: two writers would claim the same link, which looks like tampering.

**Text and layout**

- The sfdt block in `AGENTS.md` and `llms.txt` never swallows text of the user. Where Markdown and the raw text differ on what is code, the export is refused. Invisible
  characters and line separators do not change the reading. Generated files are compared with a real Markdown parser.
- Golden pipelines must keep every line in order. New steps are allowed.
- Skills are checked against the real CLI: names match folders, descriptions stay below 1,024 characters, commands exist, and file lists are sorted.
- An older legacy channel gets only its four events. A missing header variable is an error and not a request without the header.

## Consequences

- A change to one of these is a change of behavior and needs a changelog entry.
- The test and this record change together.

## Governs

- `test/commands/deploy.test.js`
- `test/commands/data.test.js`
- `test/commands/ledger.test.js`
- `test/commands/ci.test.js`
- `test/lib/metadata-delta.test.js`
- `test/lib/deletion-safeguard.test.js`
- `test/lib/org-kind.test.js`
- `test/lib/smart-deploy-result.test.js`
- `test/lib/managed-block.test.js`
- `test/lib/ledger.test.js`
- `test/lib/rollback-redeploy.test.js`
