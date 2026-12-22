# Salesforce currency build: playbook

This file is the rulebook for the session that builds the roadmap from the [Salesforce currency audit](../../salesforce-currency-audit-2026-12.md). The session that reads it is the **orchestrator**. It starts builder and verifier agents, opens one pull request per work item, and keeps the tracking up to date. The repository owner merges.

Read this file in full before the first action, and again after any restart or context summary.

## 1. Where the truth lives

| What | Where | Who changes it |
|---|---|---|
| The work: 39 items, 243 ids, tiers, dependencies, decisions | [`roadmap.json`](roadmap.json), read through `print-plan.mjs` (section 10) | Planner commit only |
| Why each id exists, with evidence | The audit report and its appendices | Nobody during the build |
| Status of each work item | Its GitHub issue (labels, checklist, linked pull request) | Orchestrator |
| Open decisions and org checks | The issue titled `[Build] Decisions and org checks` | Orchestrator, from the owner's answers |
| Overview and what is waiting for the owner | The issue titled `[Build] Tracker` | `update-tracker.mjs` |
| The same overview as a page | The private progress page; its address is the "Progress page:" line of the tracker issue | Orchestrator, from `progress-data.mjs` |
| What each release must mirror | The issue titled `[Build] Release checklist` | Orchestrator |
| Acceptance checks the repo itself grades | `FEATURES.json` | Entries: planner pull request. `passes` and `evidence`: checker step |

If two of these disagree, the audit report wins on what to build and the GitHub issues win on status.

This build branches from `develop` and opens its pull requests against `develop`. `CONTRIBUTING.md` tells outside contributors to branch from `main`; that does not apply here.

## 2. Roles

- **Orchestrator.** Picks the next item, writes its spec, briefs agents, judges verifier reports, opens pull requests, updates tracking, creates and deletes scratch orgs and checkouts. It does not write product code except to resolve merge conflicts.
- **Builder.** Implements one work item in its own git worktree, test first. It never touches `FEATURES.json`, never changes a `version` field, and never grades its own work as final.
- **Verifier.** Starts with a fresh context and gets the issue, the spec, the diff and the audit evidence, not the builder's account of the work. It has a shell and no edit or write tools; if the session offers a verifier agent type with a shell and no edit tools, use it. It works only in the throwaway checkouts the orchestrator made for it (section 6.3). It never pushes, never writes to GitHub and never writes to the item branch, the issue or `FEATURES.json`. It reports pass or fail per id.

**There are two agent slots in total.** Builders and verifiers count alike. One item uses one slot at a time: its builder and its verifier never run together. So at most two items are in progress.

Each item in `roadmap.json` has a builder `tier`: 1 is the strongest builder, 3 the lightest. The kickoff prompt says which model and effort each tier and the verifier use. The verifier's reduced effort applies only to an item of size S with low risk and no `risk_if_left`.

## 3. Preflight

Run once at the start of a session, from the repository root:

```bash
node --version
git fetch origin
git status --short
git checkout --detach origin/develop
git branch -f develop origin/develop
npm ci
sf --version 2>/dev/null | grep -q '@salesforce/cli/2\.161\.16' || npm install --global @salesforce/cli@2.161.16
sf --version
env -u SFDX_AUTH_URL npm test
npm run check:all-contracts
```

- **The root checkout holds `origin/develop`, detached.** `git status --short` must print nothing before the checkout. A cloud session can start on `main` or on a branch of its own, where this playbook and the scripts are missing or out of date. The session's own branch stays unused, except in the fallback of section 13. Repeat the `git` lines after every merge, and run `npm ci` again when `package-lock.json` changed.
- **Local `develop` must equal `origin/develop`.** The feature-file checker measures a branch against the local `develop`; a stale one makes it report other entries as yours. Repeat `git fetch origin` and `git branch -f develop origin/develop` before every contract check.
- **Salesforce CLI 2.161.16** is the version the audit was checked against. Use a newer one only if the owner says so, or if an item cannot be built or checked on it; then note the version in every pull request that depends on it.
- If `npm test` or the contract checks fail on a clean `develop`, stop and report it. Do not build on a red tree.

Then sign in to the Dev Hub. The auth URL is in the environment variable `SFDX_AUTH_URL`. Never print it, log it, commit it or pass it to an agent.

```bash
if [ -n "$SFDX_AUTH_URL" ]; then
  umask 077
  f="$(mktemp)"
  printf '%s' "$SFDX_AUTH_URL" > "$f"
  sf org login sfdx-url --sfdx-url-file "$f" --alias devhub
  rm -f "$f"
fi
```

Never make the Dev Hub a default, neither the default Dev Hub nor the default target org. The orchestrator names it with `--target-dev-hub devhub`; nobody else names it at all (section 8). If the variable is missing or the sign-in fails, say so to the owner and carry on. Items that need an org can still be built; section 6.5 says how their pull requests are handled.

## 4. Decisions come first

`roadmap.json` lists every open product decision (`decisions`) and every question that needs an org or a hands-on session (`org_checks`). The same list, with tick boxes, is the `[Build] Decisions and org checks` issue.

1. Before building anything, ask the owner every open decision up front, in one batch, grouped by wave: Now, Next, Later. If your question tool takes only a few questions at a time, send the rounds one after another and build nothing in between. Give the options as written. Say which option is recommended and why, or say that there is no recommendation.
2. The owner may answer:
   - "use the recommended answers": that settles every decision that has a recommendation. A decision with no recommendation still needs an explicit choice.
   - "decide later": the decision stays open. Ask again when its wave starts; for a wave that has already started, when the item or id it holds is the next thing to build.
   - "after the check", for a decision that names an org check (`after_check`): ask again when that check has a result.
3. Record each answer in the decisions issue: tick its box and replace `Answer: open` with the answer and the date.
4. What an open decision stops:
   - `blocks` lists whole items. Such an item keeps the label `status:blocked-decision` and is not started. Remove the label when every decision that blocks the item is answered.
   - `gates` lists single ids, written `ITEM:ID`. Build the rest of the item and leave those boxes open (section 6.8).
   - `applies_to` lists items the answer shapes without blocking them. Until it is answered, build to the recommended option; if there is none, ask before you reach that part.
5. If an answer removes work (for example "keep it" or "none"), close the affected ids or items as not planned (section 6.9).
6. When DEC-01 is answered, ask the owner which release carries the notices and which carries the removals, for the CLI, the Chrome extension and the VS Code extension. Record the version numbers in the decisions issue. Notice text names the replacement. It names the removal version only if the owner has recorded one; otherwise it says "a future release". Never invent a version number. List each notice that still lacks a version in the release checklist issue.
7. Org checks have a `who`:
   - `session`: yours. Run it in a scratch org, or read the Salesforce documentation it names, **before you write the spec** of the item it decides (section 6.1).
   - `owner`: needs a sandbox, a Developer Edition org, a production-type org or a browser session. Ask once, record the answer, and do not guess.
   - `both`: do your part, then ask the owner for theirs.

   Record each result in the decisions issue: tick the box and replace `Result: open`.
8. What an open org check stops:
   - It holds only the ids whose `Waits:` line names it (V10 in X5 waits for CHK-08, G26 in L7 for CHK-09), even when their decision is answered, and any decision the owner answered "after the check".
   - It does not stop the item, and an owner's check that is still open does not make the item's pull request a draft. Build to the default the check's `Decides` line gives (CHK-02: N9 warns and does not fail); where it gives none, build to what your own part of the check showed. Say in the pull request that the check is open.
   - A `session` check that cannot run (no Dev Hub, or a scratch org cannot do it) passes to the owner: ask, and handle the item's pull request by section 6.5.
   - CHK-10 decides no item. Do the session's part of it during the Now wave and record the result.

## 5. Order of work

1. Waves are a priority order: Now, then Next, then Later. An item of a later wave may start when nothing in an earlier wave is unblocked.
2. Inside a wave: items with a `due` date first, then roadmap order. `after` names items that are better built first; follow it when you can, but it never blocks.
3. **Before the first item of a wave starts, open that wave's planner pull request** (section 7).
4. Skip an item whose `depends_on` items are not met, whose blocking decisions are open, or whose `waits_for_salesforce` is set and still true. A dependency is met once a pull request of it has merged, and it stays met whatever label the issue carries later: its issue is closed, or labelled `status:partly-merged`, or has a ticked box that is not marked not planned. An item closed as not planned releases its dependents. Never stack one item's branch on another unmerged branch.
5. If five pull requests are ready for the owner (not drafts, CI green, label `status:in-review`), start no new item: finish and open the ones in progress, and say so. Drafts and planner pull requests do not count.
6. When nothing is unblocked, update the tracker, tell the owner what you are waiting for, and end the turn.

`waits_for_salesforce` items depend on features that were Beta or only announced when the audit ran. Re-check maturity in Salesforce's own documentation at the start of each wave. Build only the parts that are GA. Never make a Beta feature a default.

## 6. The loop for one work item

### 6.1 Spec

1. Run the session's org checks that decide this item (section 4.7), if any are open.
2. Set the issue label `status:building`.
3. Create the item's worktree and branch (the branch name is in `roadmap.json`), in a directory outside the repository checkout:

   ```bash
   git fetch origin
   git worktree add --no-track -b claude/build-<id>-<slug> <dir> origin/develop
   (cd <dir> && npm ci)
   ```

   Every worktree and every verifier checkout gets its own real `node_modules` from `npm ci`. Never link or copy one from another checkout: the workspace packages inside it would point at the other checkout's code. Check with `realpath node_modules/@sfdt/flow-core`, which must be inside the same checkout.

   Do not use the agent tool's own worktree isolation for builders. This repository's settings (`.claude/settings.json`, `worktree.symlinkDirectories`) link `node_modules` into the worktrees that tool creates. Create the worktree yourself as above and give the builder its directory.

   A branch that already exists on `origin` is never created this way; section 13 says how to pick it up.
4. Post a short spec as an issue comment: the ids in scope; the ids left out and why (section 6.8); the files each id touches; the test that will prove each id, whose title starts with the id (section 7); the item's live org checks (section 6.5); and anything the audit's risk note requires.

### 6.2 Build

Brief the builder with: the issue body, the spec, this section and sections 6.7, 6.8, 8 and 12, the recorded answers of the decisions that touch the item, and the relevant audit pages. The builder:

1. Reproduces each defect before fixing it. Where the defect is in how the Salesforce CLI's output or flags are read, the test uses a fixture captured from the installed Salesforce CLI, not a hand-written guess. Where it depends on how an org behaves, it is reproduced in the scratch org the orchestrator names (section 8).
2. **Scrubs every captured fixture before committing it.** Replace usernames, email addresses, org ids, record ids, instance and login URLs, tokens, session ids and auth URLs with obvious placeholders.
3. Writes the test first and sees it fail, then makes the change, then sees it pass. The title of every test that proves an id starts with that id, for example `U183: …`.
4. Commits one id, or one small group of ids, at a time, with the id in the commit message, and pushes after every commit with exactly `git push -u origin <branch>:<branch>` (section 12).
5. Follows the repository rules in `CLAUDE.md` and `docs/golden-principles.md`, with two exceptions: a builder does not pick an item from `FEATURES.json`, and it does not write `VERDICT.md` or run `tools/record-verdict.mjs` (the orchestrator records verdicts, section 9). The rules that bite most often:
   - commands stay thin; logic goes in `src/lib/`
   - a config key changes in three places together: template, schema, consumer
   - a new environment variable goes in `buildScriptEnv()` and `docs/ENV-VARS.md`
   - never hand-edit `generated/*`: run `npm run generate:catalogs` and commit the result
   - a mutating MCP tool declares `confirmExecution`
   - ported third-party code needs a `THIRD_PARTY_NOTICES.md` entry and a header comment
6. Updates the user documentation the change touches (`docs/USAGE.md`, `docs/MCP.md`, the README of the surface) and adds a `CHANGELOG.md` entry under Unreleased.
7. Runs, and reports the output of:

   ```bash
   env -u SFDX_AUTH_URL npm test
   npm run lint
   npm run generate:catalogs && npm run check:all-contracts
   ```

   Plus what CI runs and the root `npm test` does not, when the change touches it:

   | When the change touches | Also run |
   |---|---|
   | a command, a flag or the command tree | `npm run build:plugin` |
   | `web/` or `packages/flow-core` | `npm run test:web && npm run typecheck -w @sfdt/web && npm run build:web` |
   | `gui/` | `npm test --workspace=gui && npm run build --workspace=gui` |
   | `vscode/`, `host/`, `packages/*` | that workspace's test script (`npm run test:vscode`, `test:host`, `test:plugin`, `test:flow-core`) |
   | `extension/` or `packages/flow-core` | `npm run lint --workspace=@sfdt/extension && npm run compile --workspace=@sfdt/extension && npm run test:extension && npm run package:ext` (the Extension CI workflow) |
   | `skills/` | `d=$(mktemp -d) && npm install --prefix "$d" @anthropic-ai/claude-code@<the version pinned in ci.yml> && "$d/node_modules/.bin/claude" plugin validate ./skills --strict`, then delete `$d`. Never run that CI step's own `npm i -g` line: it would replace the CLI this session runs on |
   | `action.yml` | nothing more locally: `test/action.test.js` is part of `npm test`, and the Action self-test workflow runs in CI |
   | a dependency | `npm audit --audit-level=high --omit=dev` |
   | what a package ships (`files`, entry points) | `npm run build:plugin && npm publish --dry-run && npm publish --dry-run --workspace=@sfdt/plugin` |

When a builder returns, the orchestrator checks that the branch on `origin` ends at the builder's last commit and posts an issue comment that starts `Build round <n> finished at <hash>`. Section 13 relies on that comment.

Notes on single ids in `roadmap.json` and in the issue:

- `check: "review"` marks an id that removes nothing user-facing. No failing-first test applies. The verifier passes it by confirming that the commands, flags and outputs the feature offers still exist.
- `note` carries an audit correction or a guard rail. It overrides the id's one-line text where they differ.
- An id that offers alternatives ("do X, or Y"): take the smaller change that removes nothing users have today, and name the choice in the spec and the pull request. If every alternative removes something, ask the owner first.
- A box such as `N10-a` or `L4-b` is part of the roadmap row that has no audit id. It gets a spec line, a test and a `FEATURES.json` step like any id.

### 6.3 Verify

The orchestrator makes two throwaway checkouts for the verifier, outside the repository, and deletes them afterwards:

```bash
git clone --branch claude/build-<id>-<slug> <repository root> <dir>/branch
git -C <dir>/branch branch develop origin/develop
git clone --branch develop <repository root> <dir>/base
(cd <dir>/branch && npm ci) && (cd <dir>/base && npm ci)
```

Both are cloned from the local repository, so nothing done in them can reach GitHub. Bring the local `develop` up to date first (section 3). The verifier:

1. In `branch`, re-runs `env -u SFDX_AUTH_URL npm test`, `npm run lint`, `npm run check:all-contracts` and the extra commands of section 6.2 that apply. The contract checks include the catalog drift check, so the verifier does not regenerate anything.
2. For each id checked by test: finds its tests by title (they start with the id), copies the test file into `base` and runs it there. It must fail on `develop` for the reason the audit names, and pass in `branch`. Where the test cannot load on `develop` (it imports a module the item adds), the verifier reads the test instead and says so.
3. Compares each change with the audit evidence for that id: does the code now do what the audit said it must, and nothing the audit warned against?
4. Fails the item if the diff changes `FEATURES.json` (`git diff origin/develop...HEAD -- FEATURES.json` must be empty before the checker step), changes any `version` field, hand-edits `generated/*`, contains unscrubbed fixture data, or holds unrelated changes; and if documentation or the changelog entry is missing. Rows the orchestrator added to `.harness/telemetry.jsonl` (section 9) and merges from `develop` are expected; they are not unrelated changes.
5. Reports pass or fail per id and per extra box, with the command output that supports it.

After **every** verifier run the orchestrator:

- posts an issue comment that starts `Verify round <n> at <hash>: pass` or `Verify round <n> at <hash>: fail`, followed by the builder tier and pass or fail per id
- records a verdict (section 9)

### 6.4 Fix rounds

A failed item goes back to a builder with the verifier's report.

- First failure: a new builder of the same tier.
- Second failure: a new builder one tier up.
- Third failure, or the second failure of a tier 1 item: stop the item. Set `status:needs-human`, write what failed in an issue comment, tell the owner, and move to the next item.

A live org check that fails (section 6.5) counts as a verifier failure. A CI failure or a review comment on an open pull request goes to a builder of the item's tier, and the verifier re-checks; it is not a fix round unless the verifier then fails the item. A CI step that also fails on `develop` is not the item's: open an issue, tell the owner, and do not spend a fix round on it.

When the owner answers a `status:needs-human` item: record the answer in the issue, remove the label, and either start again at 6.1 with the round count at zero or close the item as directed.

### 6.5 Org checks

For an item marked `needs_org`, the live checks are what its `needs_org_why` asks to be shown against a real org; the spec lists them. "The org checks have run" in an issue's "Done when" line means these checks, not the CHK questions of section 4. After the verifier passes the item, the orchestrator runs them in a scratch org (section 8) and adds the results to the pull request.

Where `needs_org_why` only names a CHK question, the live check is the session's own part of that question: for N13 the readiness run in a preview scratch org, for X10 the agent test in a scratch org, for X4 nothing. The owner's part follows after the merge and is recorded in the decisions issue.

If a live check cannot run (there is no Dev Hub, a scratch org cannot do it, or `needs_org_why` says the check is the owner's):

1. Leave `passes` false in `FEATURES.json`.
2. Open the pull request as a **draft**, and list in it the checks that did not run.
3. Set the label `status:needs-org-check` instead of `status:in-review`.
4. When the check has run, add the result, do the checker step, mark the pull request ready and set `status:in-review`.
5. If the owner merges the draft before the check has run: keep the issue open with `status:needs-org-check`, and when the check has run, flip `passes` and `evidence` on a new branch with the next free suffix (`claude/build-<id>-<slug>-2`, then `-3`).

### 6.6 Checker step and pull request

1. Do not tick boxes yet. A ticked box means merged (section 11); until then the verifier's result per id is in the issue comments and in the pull request.
2. If the verifier passed every id and extra box of the item, none is held, and its org checks have run, do the checker step:
   - The item's `FEATURES.json` entry must be on `develop` (section 7). Merge `develop` into the item branch.
   - Make one commit that changes only `passes` and `evidence` of that entry. The evidence is dated, names the branch and the hash of the commit the verifier passed, and lists each step with its result.
   - If the entry is not on `develop` yet, open the pull request without this commit and say so in it. Add the commit once the planner pull request has merged. If the item's pull request merged first, add it on a new branch with the next free suffix (`-2`, then `-3`).
3. Push the branch and open a pull request to `develop`:
   - title in the repository's commit style, with the item id, for example `fix(deploy): act on the org the user named (N2)`
   - body: what changed per id, how it was verified (commands and results), what was not verified and why, which ids were left out and why, what the release must mirror, and the line `Part of #<issue>`. The tracking scripts find the pull request by that line.
   - the repository has no pull request template
4. Subscribe to the pull request's activity. Keep `status:building` until CI is green, then set `status:in-review`. Never skip or disable a test to get a green run.

**Never merge a pull request. Never push to `develop` or `main`.**

### 6.7 Removals

The audit's deprecation paths have two steps: a notice in one release, the removal in a later one. The item builds the first step; a follow-up builds the second.

| Item | Ids with a later removal | In the item itself | In the follow-up |
|---|---|---|---|
| N12 | V01, V08 | The notices | `[N12-R]`: the removals |
| X1 | V02, V06 | The port to the JS engine, with a parity test | `[X1-R]`: delete the bash sources |
| X2 | V04 | `sfdt smoke` becomes an alias of the test engine | `[X2-R]`: delete the smoke script |
| X5 | V17, V18, V22, V10 | The merged view, the notices | `[X5-R]`: the removals |
| X13 | V21 | The deprecation notice | `[X13-R]`: remove loader, scaffolder and docs |

- An id listed in two items is removed only in the later one: `[N12-R]` covers V01 and V08, not V10; V10 belongs to X5.
- V20 (X6) has no notice step: the item does what DEC-23 says. V12 (X7) keeps its skills; dropping them is not part of this build unless DEC-11 says so.
- If DEC-01 is answered "notices only", no follow-up is opened.

For each row:

1. When the pull request that carries an id's first step (its notice, port or alias) merges, open the follow-up issue if it does not exist yet; search for its title first. Title `[<item id>-R] Remove <feature>`, the milestone of the following wave (the Later milestone for Later items), labels `currency-build` and `status:hold-notice`. Add one box for that id. An id whose first step is held or not planned gets no box until that step has merged (X2: V04 waits for DEC-21; X5: V18 and V22 wait for DEC-09, V10 for DEC-10 and CHK-08).
2. Build the removal on the branch `claude/remove-<item id>-<slug>`, through the same loop (spec, builder, verifier, fix rounds), and open it as a **draft** pull request with `Part of #<follow-up issue>`. List it in the release checklist issue. A follow-up has no `FEATURES.json` entry: skip the checker step of section 6.6, and close its issue when its pull request has merged and every box is ticked.
3. It stays a draft with `status:hold-notice` until the owner says the notice has shipped in a release. Then merge `develop` into it, re-verify, mark it ready and set `status:in-review`.
4. Follow the audit's deprecation path for that id exactly, on the schedule the owner chose in DEC-01. Several paths name code that must move first, or the CLI stops loading.

### 6.8 Ids that cannot be built yet

An id may be held back while the rest of its item is built:

- `gated_by` names owner decisions the id waits for. It is held only while one of them is unanswered in the decisions issue.
- `waits` names a Salesforce release, a confirmation or an org check it waits for. Re-check it when you build the item; if it has arrived, build the id.

For such an item:

1. Build, verify and open the pull request for the other ids. Say in the pull request which ids were left out.
2. After the merge, tick the boxes of the merged ids and keep the issue open with the remaining boxes unticked. Replace the status label with `status:partly-merged`. Dependents of the item may start.
3. `passes` stays false until the remaining ids are done or closed as not planned.
4. When a decision is answered, change the id's sub-line in the issue to `Decided: DEC-nn, <answer>, <date>`. When an id is released, build it on a new branch with the next free suffix (`claude/build-<id>-<slug>-2`, then `-3`), with its own pull request. That pull request moves the issue through `status:building` and `status:in-review` like the first one; after its merge, section 11 sets `status:partly-merged` again or closes the issue.

### 6.9 Not planned

When a decision or the owner removes work:

- **A whole item:** close its issue with the reason "not planned" and a comment that names the decision. Remove its status label. Its dependents are released.
- **A single id:** tick its box and write `not planned (DEC-nn):` right after the bold id, so the line reads `- [x] **V10** not planned (DEC-10): …`. The tracking scripts count it apart from done.
- If the wave's planner pull request has already merged, drop the entry or the step in a further planner pull request.

## 7. `FEATURES.json`

The repository's checker (`tools/check-features-edits.mjs`) lets a branch change only `passes` and `evidence`. New entries arrive only in a planner change. So:

1. **One planner pull request per wave, opened before the wave's first item starts.** Branch `claude/build-plan-<wave>` (`now`, `next`, `later`). It adds one entry per work item of the wave to the `features` list and changes nothing else. Include every item that is not closed as not planned, with the ids that are held. Name the pull request to the owner and in a comment on the tracker issue: items cannot record `passes` until it merges.
2. An entry has `id` (`F-<item id>`, for example `F-N2`), `category`, `description` (the outcome), `source` (the audit section and item id), `steps`, `passes: false` and `evidence: ""`. A step names one id (or extra box) and a check a person can run again. For an id checked by test, that is the command that runs the tests whose titles start with the id, for example `U183: npx vitest run -t "U183:" passes`; in a workspace, `npm run test -w <workspace> -- -t "<id>:"`. For an id checked by review, it is what the verifier confirms. Do not name a test file in a step: steps are locked and the file is the builder's choice. The file goes into `evidence`.
3. On the planner branch, `npm run check:features` exits 1 when a local `develop` or `main` branch exists. That is by design: it reports every planner change and asks that it land alone. Check that its output lists only the added entries. In CI the checkout has no local base branch, so only the structure is checked and the run passes. Say this in the planner pull request.
4. Builders may start before the planner pull request merges. The checker step waits for it (section 6.6).
5. Locked fields (`id`, `category`, `description`, `steps`, `source`) change only in another planner pull request. That includes dropping an entry or a step for work closed as not planned later.

## 8. Scratch orgs

- **The orchestrator creates and deletes scratch orgs.** A builder or verifier gets the alias of a scratch org, never the Dev Hub alias, and never runs `sf org create scratch`, `sf org delete scratch` or a command with `--target-dev-hub`. Code that does such a thing is tested against a stubbed CLI; its live run is the orchestrator's (section 6.5).
- Use only scratch orgs this session created. Never deploy to, delete from or change the Dev Hub org itself, and never sign in to any other org.
- One scratch org serves one item at a time. N2 needs two scratch orgs, one of them set as the default target org, to show that a command acts on the org the user named. Set that default only in the local config of a throwaway project directory (`sf config set target-org <alias>`, without `--global`): the other item in progress shares the machine.
- A Developer Edition Dev Hub allows very few scratch orgs. Before creating one, read the Dev Hub's active and daily scratch org limits. Create scratch orgs with a one-day duration, so that one lost in a restart expires by itself. Delete each one when its checks are done.
- Always delete what you create, including after a failed run. After a restart, delete any scratch org that is still signed in locally (`sf org list`). If the active limit is used up by orgs lost in a restart, tell the owner; do not delete records in the Dev Hub.
- **No test or tool may reach the Dev Hub.** Every builder and verifier command that runs tests, `sfdt` or `sf` starts with `env -u SFDX_AUTH_URL`. The Dev Hub is never a default (section 3): only the orchestrator names it, with `--target-dev-hub devhub`.
- The live check of N9 needs a stored sign-in secret. Use a scratch org's own auth URL, never the Dev Hub's: write the output of `sf org auth show-sfdx-auth-url --target-org <scratch alias>` to a temporary file created under `umask 077`, use it, and delete it. Never print it.
- The CI smoke job uses a separate fixture repository. If it is not attached to the session, generate a throwaway project with the Salesforce CLI's project generator and use that.
- For the Spring '27 readiness run (N13), create the scratch org on the preview release while the preview window is open. The check in a preview sandbox with a browser is the owner's (CHK-04).
- Record which checks ran, against which org type and API version, in the pull request. Never record usernames, org ids or instance URLs.

## 9. Harness duties

After every verifier run, pass or fail, the orchestrator records a verdict. In the item's worktree:

1. Write `VERDICT.md` from the verifier's report, with `VERDICT:`, `PHASE:` and `CRITERIA:` lines, as `tools/record-verdict.mjs` expects. Use the same `PHASE:` text for every round of an item: the item id and title.
2. Run `node tools/record-verdict.mjs --file VERDICT.md --log-dir <dir>` with that worktree's copy of the tool. `<dir>` is one directory outside all worktrees, the same for the whole build.
3. Delete `VERDICT.md`. A Stop hook records and deletes any `VERDICT.md` it finds; deleting it now stops the same verdict from being recorded twice.
4. Commit `.harness/telemetry.jsonl` on the item branch.

One feature per builder session, and a clean tree at every hand-off.

## 10. Tracking duties

Status labels, at most one per issue; no status label means not started:

| Label | Meaning |
|---|---|
| `status:blocked-decision` | The whole item waits for an owner decision |
| `status:waits-for-salesforce` | Waiting for a Salesforce feature to reach GA |
| `status:building` | A builder or verifier is on it, or its pull request is not green yet |
| `status:needs-org-check` | Draft pull request, waiting for an org check |
| `status:in-review` | Pull request ready and green, waiting for the owner |
| `status:partly-merged` | A pull request of the item has merged; work remains (held ids, or the `passes` commit) |
| `status:hold-notice` | Removal held until its notice has shipped |
| `status:needs-human` | The fix rounds are used up, or something only the owner can settle |

The label `needs-org` is not a status. It marks every item whose acceptance needs an org check, and stays.

The scripts live in `docs/analysis/salesforce-currency-audit-2026-12/build/`. Each prints its options with `--help`.

| Script | What it does | Changes |
|---|---|---|
| `print-plan.mjs` | Prints the plan from `roadmap.json`: one line per item, held ids, org checks. `--item <id>` prints one item in full; `--decisions` and `--checks` print those lists | Nothing |
| `update-tracker.mjs` | Rewrites the tracker issue from issue and pull request state. `--dry-run` prints it instead | The tracker issue's body |
| `progress-data.mjs --out <dir>` | Writes `<dir>/progress.json` for the progress page. `<dir>` must be outside the repository | One local file |
| `progress-page.mjs --data <file> --out <dir>` | Writes `<dir>/index.html`, the progress page, from `progress.json`. `<dir>` must be outside any repository | One local file |
| `seed-tracking.mjs` | Created the milestones, labels and issues. Without `--apply` it only reports. It creates only what is missing and never overwrites an issue | Nothing, unless `--apply` |

After every merge, and whenever status changes in a way the owner should see, run `update-tracker.mjs`, then `progress-data.mjs`, then refresh the progress page (section 10.1).

An issue's boxes are the per-id record of what is merged. Tick a box only after the pull request that delivers the id has merged (section 11). The tracker counts ticked boxes as ids merged, and ticked defect ids as defects fixed.

Text written to GitHub from a cloud session can get a one-line "Generated by Claude Code" footer added at its end. Leave it there. When you add a table row or a line to an issue, put it above the footer.

### 10.1 Refreshing the progress page

The page is private to the owner. Its address is the "Progress page:" line of the tracker issue. Keep the address and `progress.json` out of the repository.

1. Run `node docs/analysis/salesforce-currency-audit-2026-12/build/progress-data.mjs --out <dir>`, with a directory outside the repository. It writes `<dir>/progress.json` and prints how many items are merged.
2. Run `node docs/analysis/salesforce-currency-audit-2026-12/build/progress-page.mjs --data <dir>/progress.json --out <dir>/page`. It writes `<dir>/page/index.html` and prints the merged count and the number of item rows. The two merged counts must agree. Never edit the page by hand.
3. Load the page tools of the `claude-artifacts` server: `get_artifact`, `list_files`, `publish_files` and `read_artifact`. Call `get_artifact` with the page address from the tracker issue and note the `slug`, the `version` and the `read` value it returns. Call `list_files` with the slug; it lists only `index.html`.
4. Call `publish_files` with that `slug`, `base_version` set to that `version`, and one file: `as` is `index.html`, `path` is the absolute path of `<dir>/page/index.html`. Leave out the title and the icon. If `read` is not `owner`, pass its value as `shared_live`.
5. If the call reports a version conflict, repeat steps 3 and 4 once. On any other refusal, stop and tell the owner what it said. Do not create a second page, delete the page, or change who can see it.
6. Check with `read_artifact`: the "Last updated" time matches `generated_at` in `progress.json`, and the headline figures match its `totals`.
7. Tell the owner the page was updated.

If the tracker issue has no page address, or the session has no page tools, skip the page and say so. The tracker issue carries the same figures.

## 11. After the owner merges a pull request

Every step looks before it acts, so this section can be run again after a restart without doing anything twice. The issue itself is updated last, on purpose: until then section 13 still sees the merge as unhandled.

1. Bring the root checkout and the local `develop` up to date (section 3).
2. If the pull request carried the first step of a removal, open the follow-up issue or add the id's box to it (section 6.7). Search for the title `[<item id>-R]` first.
3. Add a row for the pull request to the release checklist issue, unless it has one: the item, the pull request, what users will notice, and what must be mirrored to the docs site and the skills mirror.
4. Remove the item's worktree and delete its scratch org if one is still alive.
5. Bring every open branch of this build up to date by merging `develop` into it. Do not rebase or force-push a branch that has an open pull request. In `generated/*`, regenerate instead of merging by hand. In `CHANGELOG.md` and `.harness/telemetry.jsonl`, keep both sides.
6. Only now update the issue. Tick the boxes of the ids the merged pull request delivered. Then:
   - If every box is ticked and the item's `FEATURES.json` entry has `passes: true` on `develop`: close the issue as completed, with a comment naming the merge commit, and remove the status label. GitHub will not close it: pull requests here merge into `develop`, which is not the default branch. A follow-up issue has no entry; close it when every box is ticked.
   - If an org check is still owed, keep the issue open with `status:needs-org-check` (section 6.5).
   - Otherwise (ids are held, or the `passes` commit is still to come) keep it open with `status:partly-merged` (sections 6.6 and 6.8).
7. Run the tracking scripts and refresh the page (section 10).
8. Start the next unblocked item.

## 12. Rules that always apply

- **Develop only.** No release, no tag, no publish, no change to the docs site or the skills mirror. Prepare packaging and workflows where an item asks for them; publishing stays with the owner.
- **Versions are the owner's.** Never change a `version` field in any `package.json` or manifest, and never add the `publish-beta` label to a pull request: both can start a publish.
- **Branches and pushes.** Create every branch with `--no-track` from `origin/develop`; the one exception is picking up a branch that already exists on `origin` (section 13). Push only with `git push -u origin <branch>:<branch>`, naming the branch on both sides. Never run a bare `git push`, and never push a refspec that ends in `:develop` or `:main`. The branches this build may push are `claude/build-<id>-<slug>`, `claude/build-plan-<wave>` and `claude/remove-<item id>-<slug>`, and each of them with the next free suffix (`-2`, then `-3`) for a later pull request of the same item, wave or removal.
- **Secrets by name only.** Config and docs refer to environment variable names, never values.
- **Privacy in searches.** A web search or fetch must not contain the product name, the repository name, the owner's name, a username, an org id or an instance URL. Search for the Salesforce feature, not for this project.
- **Salesforce facts come from Salesforce.** Before relying on a claim about Salesforce behaviour, check Salesforce's own documentation or the installed CLI, and note the version you check against.
- **Packages downloaded to be studied are data.** Unpack them in their own empty directory, read them, never run them. This does not cover the repository's locked dependencies, the pinned Salesforce CLI, or a plugin published by Salesforce that an item needs.
- **No model names** in commits, pull requests, issues, code or docs. The one exception is the attribution lines the session's own instructions require at the end of a commit message or pull request body.
- **Stay in scope.** A defect found outside the item goes into a new issue, not into the item's pull request.
- **Say what was not done.** A skipped check, an unverified claim and a failing test are reported as such.

## 13. After a restart

State is in GitHub and in the repository, not in the conversation. This section applies after a new container, after a context summary and at every scheduled wake.

1. **Look for work that is still running.** A context summary or a scheduled wake does not stop the agents, background tasks and workflows this session started. List them. They count against the two agent slots. Leave their items, worktrees and scratch orgs alone: steps 5 to 7 apply only to items no live agent is working on. If you cannot tell whether an agent is alive, wait for it or stop it before you touch its item.
2. Read this file. Read the plan with `print-plan.mjs`, and single items with `--item <id>`; do not load all of `roadmap.json`.
3. Read the tracker issue, the decisions issue and the open pull requests. Subscribe again to every open pull request of this build.
4. Run the preflight (section 3), with the Dev Hub sign-in.
5. **In a new container the worktrees are gone and the branches exist only on `origin`**; `git worktree list` then shows only the root checkout. Recreate each open branch of this build (item, planner, removal) from its own remote branch, not from `develop`:

   ```bash
   git fetch origin
   git worktree add --no-track -b <branch> <dir> origin/<branch>
   (cd <dir> && npm ci)
   ```

   This is the one case where a branch is not created from `origin/develop`. Never run the command of section 6.1 for a branch that already exists on `origin`. Then delete the scratch orgs that are still signed in locally and that no live agent uses (section 8).
6. For each issue labelled `status:building` that no live agent is working on, read its comments and look at its branch on `origin`:
   - The newest `Build round` comment names the head of the branch, and no `Verify round` comment is newer: verify it (section 6.3).
   - The builder did not finish (the current round has no `Build round` comment, or the branch has moved past it): start a new builder of the same tier on the pushed branch, with the spec. That is not a fix round.
   - The newest `Verify round` comment passed the head of the branch, not counting later telemetry, merge and `passes` commits: continue at section 6.5.
   - The branch is missing or holds no commit of its own: start the item again at section 6.1.
7. Find the pull requests that merged while you were away: `gh api "repos/<owner>/<repo>/pulls?state=closed&sort=updated&direction=desc&per_page=100"`, keeping those of this build's branches that have a `merged_at`. A merged pull request is fully handled when its issue is closed, or is open with the delivered ids' boxes ticked and the label `status:partly-merged` or `status:needs-org-check`. For any other one, do section 11 from the top. If a pull request of this build was closed without merging, ask the owner.
8. Continue with section 5.

### If pushing item branches is refused

Fall back to one item at a time on the session's own branch, and say so to the owner. The root checkout is then on that branch, not detached:

1. Open the wave's planner pull request first and wait for it to merge.
2. Build one item, open its pull request, name it to the owner, and wait for the merge.
3. After the merge, and only while the branch has no open pull request, reset the branch to `origin/develop` and force-push it. This is the only force-push this build permits.
