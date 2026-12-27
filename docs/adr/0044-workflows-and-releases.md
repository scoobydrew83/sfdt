# 0044. GitHub workflows, releases and the composite action

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

The workflows in `.github`, the Dependabot settings and `action.yml` held their reasons in comments. Several rules come from releases that went wrong.

## Decision

**When jobs run**

- Drafts are skipped. A new push to a pull request stops the older run. Every other run has a group of its own, so nothing that can publish is stopped.
- `develop` is pushed to more than one remote. Only `scoobydrew83/sfdt` tests pushes and publishes. Elsewhere only pull requests are tested.
- The integration job makes a scratch org, runs deploy, test, audit, versions, drift and rollback, and always deletes the org. It runs at night or on request, since a scratch org
  per push used up the daily limit of the Dev Hub. Without the secret it does nothing. Pull requests from forks never see the secret.
- `npm audit` blocks on high advisories in packages that ship. The weekly audit reports the build tools too.
- Weekly jobs do not overlap: CodeQL on Monday 08:00, the audit at 09:00 after Dependabot, the harness improver at 11:00, all UTC. CodeQL uses `security-extended`.
  The Docker image is rebuilt on Thursday, the day after Salesforce usually promotes a stable CLI. The stale job handles 100 items per run to stay under the rate limit.
- The license check has no path filter for pull requests, because `main` requires it.
- The skills check covers `skills/`, which is published to `sfdt-skills`. `.work/skills` is private and does not exist on a runner. The version of Claude Code is fixed; change it on purpose.

**Dependabot**

- Major versions of the main packages are held for a review by hand. `vitest`, `@vitest/*` and jest-dom move together. `inquirer` moves with `engines.node`, and
  `@types/vscode` with `engines.vscode`. Two contract checks enforce the last two.

**A CLI release (`ci.yml`, job `publish`)**

- npm is used without a token (trusted publishing with provenance), which needs npm 11.5.1 or later. `npm@latest` was the broken 12.0.0, so the version is fixed at a tested 11.
- The order is flow-core, CLI, plugin. Each one goes on when its version is already on npm.
- The GitHub Release is made last. A published release for the version therefore means "done". No release, or a draft, means that everything runs again, and every step can be repeated.
  npm is not asked for `latest`, since it serves the old version for minutes. A failed call to the API fails the step. A guess would publish twice or skip a release.
- GitHub sent one merge as two pushes for v0.27.1. The second run made the tag again, which turned the release into a draft without a tag. So releases wait in a queue, a tag that a
  release uses is never moved, and the release is made with `--verify-tag` and checked afterwards.
- `v0` (later `v1`) is moved to the newest stable release, for users of the action. A beta never moves it.
- Tap, skills pack and Docker image are checked one by one for the version, and repeated when missing. When a check fails, the channel counts as missing. The image is looked up in
  GHCR with an anonymous token, the tap by its formula, and the skills pack by the "Synced from" line in its README.
- The tap and the skills pack live in other repositories, so each needs its own token (`HOMEBREW_TAP_TOKEN`, `SKILLS_PACK_TOKEN`, write access to contents). Without a token the step is skipped.
  Neither may fail a finished release. A missed sync opens one issue per version, which Claude answers in this repository.
- The export of the skills replaces only `skills/`, the manifest and the "Synced from" line. The README and the license of that repository are written by hand.
- For v0.27.1 the tap got the checksum of an empty download. The file is now downloaded with retries for 15 minutes, must not be empty, and is compared with the integrity value of npm.

**The Docker image**

- It has its own workflow so that a build can be repeated without a new version. By hand it builds the current branch. For a release event it builds the tag. The CLI release calls it directly,
  because a release made with `GITHUB_TOKEN` starts no workflow. Tags of the two extensions are ignored.
- The weekly build uses the latest published CLI, the current Salesforce CLI and a fresh base image. The version of the Salesforce CLI is a build argument, so the cached layer is replaced when it changes.
- Before the build, a dry-run install in an empty folder waits up to 15 minutes until npm serves the package and all its dependencies. `npm view` answers too early. v0.24.0 failed on
  a dependency, and v0.27.1 took four to six minutes. The job has 45 minutes for the wait and the build.

**The extensions**

- The browser extension is published with the secrets of the `extension-release` environment. The job `cws-verify` uploads a draft by hand to prove that they work. Nothing goes live.
- The VS Code extension goes to the Marketplace and to Open VSX, where Cursor, Windsurf and other forks look. Both tokens (`VSCE_PAT`, scope Marketplace Manage, and `OVSX_PAT`) are checked before
  anything is published. The workflow watches `vscode/` only. A change of flow-core ships with a new version of the extension.

**Workflows in which a model runs**

- The review runs once, on a pull request to `main`. It is a check before a release and no comment bot. Its list of tools was complete in a full log of pull request 176. When reviews
  go silent, set `show_full_output: true` for one run before you add a tool.
- The harness improver reads recorded verdicts once a week and opens pull requests. It never merges. Its instructions live in the `skills` repository under `agents/`. That checkout follows the
  default branch, so a move there breaks the job, as it did in August 2026.
- Its data is `.harness/telemetry.jsonl`, since `logs/history.db` never leaves the machine that wrote it.
- It writes a temporary `.sfdt/config.json`, because sfdt needs one to send notifications. All events go to one webhook, and n8n routes them by `kind`. Both secrets are named and never written.
  A missing header token fails loudly.
- Pull requests made with `GITHUB_TOKEN` start no workflow. With `HARNESS_PR_TOKEN` they get a review. Without it somebody must ask for one.
- `git push` is not limited to a branch, because the names are made up during the run. Branch protection stops a push to the default branch.

**The composite action (`action.yml`)**

- `args-json` is the preferred input: a JSON list that never passes through a shell. `command` is deprecated. It accepts harmless characters only, and is split into words without a shell. With
  `allow-shell-command: true` it is evaluated as before, so never give it text from outside.
- `cli-version: auto` installs the version of the checkout that the action came from. The path of the action is empty or wrong for `uses: ./`, so there are three places to look.
- The signing key goes to a file made with `mktemp`. A plain redirect made it readable for everybody on the runner.
- The self test covers both ways to pass arguments and every refusal. It uses no org, and installs the latest version, because the version of a release pull request is not on npm.

## Consequences

- The rules are held by `test/workflow-guards.test.js`, `test/ci-cost.test.js` and `test/action.test.js`, which read the files. Whether GitHub, npm or GHCR still behave this way is not tested.

## Governs

- `.github/dependabot.yml`
- `.github/workflows/`
- `action.yml`
