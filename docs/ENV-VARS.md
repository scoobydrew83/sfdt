# SFDT_ Environment Variables

`script-runner.js` flattens config into `SFDT_`-prefixed env vars before invoking shell scripts. The current mapping:

| Variable | Source |
|----------|--------|
| `SFDT_PROJECT_ROOT` | `config._projectRoot` |
| `SFDT_CONFIG_DIR` | `config._configDir` |
| `SFDT_PROJECT_NAME` | `config.projectName` (default: `"Salesforce Project"`) |
| `SFDT_DEFAULT_ORG` | `config.defaultOrg` |
| `SFDT_SOURCE_PATH` | `config.defaultSourcePath` (default: `"force-app/main/default"`) |
| `SFDT_MANIFEST_DIR` | `config.manifestDir` (default: `"manifest/release"`) |
| `SFDT_RELEASE_NOTES_DIR` | `config.releaseNotesDir` (default: `"release-notes"`) |
| `SFDT_API_VERSION` | `config.sourceApiVersion` (default: the newest API-version registry version that is GA today, from `src/lib/api-version-default.js`; a script run outside the CLI gets the same value from `scripts/lib/api-version.sh`) |
| `SFDT_COVERAGE_THRESHOLD` | `config.deployment.coverageThreshold` (default: `75`) |
| `SFDT_LOG_DIR` | `config.logDir` (optional; scripts fall back to `${SFDT_PROJECT_ROOT}/logs`) |
| `SFDT_TARGET_ORG` | The org named for this run; scripts read it ahead of `SFDT_DEFAULT_ORG`. Set from `--org` by `sfdt deploy` (standard and `--source-dir` paths; left as exported when `--org` is absent), `sfdt rollback`, `sfdt smoke` and `sfdt drift`, from `targetOrg` by the MCP deploy tools, and by `gui-server.js` when running drift/preflight from the GUI. When it is set, `deployment-assistant.sh` does not ask which org to use |
| `SFDT_BACKUP_BEFORE_ROLLBACK` | `config.deployment.backupBeforeRollback` (default: `true`) |
| `SFDT_PREFLIGHT_ENFORCE_TESTS` | `"true"` when `config.deployment.preflight.enforceTests` is set; gates Apex test check in preflight. `ops/preflight.sh` runs the tests in the org of `SFDT_TARGET_ORG` when that is set, otherwise in `SFDT_DEFAULT_ORG`, and names the org. `sfdt deploy` gives its preflight the org of the deploy that follows: with `--smart` it sets `SFDT_TARGET_ORG` to `--org` or else `defaultOrg`; without `--smart` the preflight gets the same `SFDT_TARGET_ORG` as the deploy script, or none as the deploy script does (an exported value then reaches both) |
| `SFDT_PREFLIGHT_ENFORCE_BRANCH` | `"true"` when `config.deployment.preflight.enforceBranchNaming` is set; promotes branch WARN to FAIL |
| `SFDT_PREFLIGHT_ENFORCE_CHANGELOG` | `"true"` when `config.deployment.preflight.enforceChangelog` is set; promotes CHANGELOG WARN to FAIL |
| `SFDT_PREFLIGHT_ENFORCE_GIT_CLEAN` | `"true"` (default) unless `config.deployment.preflight.enforceGitClean` is `false`; gates git-clean check |
| `SFDT_PREFLIGHT_ENFORCE_SFDX_PROJECT` | `"true"` (default) unless `config.deployment.preflight.enforceSfdxProject` is `false`; gates sfdx-project.json check |
| `SFDT_PREFLIGHT_ENFORCE_UNTRACKED` | `"true"` when `config.deployment.preflight.enforceUntrackedFiles` is set; gates untracked-files check in force-app/ |
| `SFDT_PREFLIGHT_STRICT` | `"true"` when `config.deployment.preflight.strict` is set; promotes all WARNs to FAILs (**overrides the per-check flags** — a check left as a WARN by `enforceX: false` is still promoted to a failure under strict) |
| `SFDT_FEATURE_*` | Flattened from `config.features` |
| `SFDT_DEFAULT_ENV` | `config.environments.default` |
| `SFDT_ENV_ORGS` | Comma-joined org aliases from `config.environments.orgs` |
| `SFDT_TEST_*` | Flattened from `config.testConfig` |
| `SFDT_TEST_CLASSES` | Comma-joined test class names from `config.testConfig.testClasses`; `sfdt test --class-names` sets it for one run |
| `SFDT_TEST_SUITES` | Comma-joined test suite names from `config.testConfig.suites`; `sfdt test --suite-names` sets it for one run. `enhanced-test-runner.sh` runs the suites when no classes are set |
| `SFDT_TEST_METHODS` | Per-invocation: the tests of `sfdt test --tests` (`Class.method` or a class name, comma-separated). `enhanced-test-runner.sh` runs them in place of the classes and suites |
| `SFDT_TEST_LEVEL` | `config.testConfig.testLevel`; `sfdt test --test-level` sets it for one run, and `--class-names`, `--suite-names` and `--tests` set it to `RunSpecifiedTests` |
| `SFDT_TEST_COVERAGE_THRESHOLD` | `config.testConfig.coverageThreshold` (script default `75`). `enhanced-test-runner.sh` warns when the coverage of the run is below it; the run does not fail on it |
| `SFDT_APEX_CLASSES` | Comma-joined Apex class names from `config.testConfig.apexClasses` |
| `SFDT_NON_INTERACTIVE` | `"true"` when stdin is not a TTY or `options.interactive === false` |
| `SFDT_PARALLEL_DELAY` | Not used any more. It was the pause between the parallel batches of `enhanced-test-runner.sh`, which now makes one `sf apex run test` call. Still set from `config.testConfig.parallelDelay`, so an existing config keeps loading; no script reads it |
| `SFDT_DEFAULT_BRANCH` | `config.defaultBranch` (default: `"main"`); a user-exported env value wins. Used by `deployment-assistant.sh` for PR base branch |
| `SFDT_SOURCE_DIRS` | The package directories of `sfdx-project.json`, project-relative, one per line (the default source path when there are none). `quality/code-analyzer.sh` scans each one that exists |
| `SFDT_ANALYZER_SEVERITY_THRESHOLD` | `config.quality.severityThreshold` when it is 1 to 5, else empty; `sfdt quality --severity-threshold` sets it for one run. `quality/code-analyzer.sh` hands it to `sf code-analyzer run` and exits 1 when a violation is at that severity or worse, or when the scan did not run |
| `SFDT_ANALYZER_RULE_SELECTOR` | Per-invocation: the selectors of `sfdt quality --rule-selector`, one per line. Blank otherwise, so an exported value does not change a run |
| `SFDT_ANALYZER_TARGETS` | Per-invocation: the paths of `sfdt quality --target`, one per line, scanned in place of the package directories. `sfdt quality` hands them over as full paths, read from the working directory; the script reads a relative one from the project root. Blank otherwise |
| `SFDT_ANALYZER_CONFIG_FILE` | Per-invocation: the file of `sfdt quality --config-file`, as a full path read from the working directory. `quality/code-analyzer.sh` refuses it when it has a setting that is not known to be safe. Blank otherwise |
| `SFDT_SMOKE_TESTS` | The smoke test classes of one `sfdt smoke` run, comma-separated, when exported by the user: it wins over `config.smokeTests.testClasses`. `sfdt smoke` hands the classes to `enhanced-test-runner.sh` as `SFDT_TEST_CLASSES`; only the deprecated `ops/smoke.sh` still reads `SFDT_SMOKE_TESTS` itself |
| `SFDT_TEST_COVERAGE` | Per-invocation: `false` makes `enhanced-test-runner.sh` run without `--code-coverage` when it does not ask (no terminal, or a whole-org level). `sfdt smoke` sets it |
| `SFDT_TEST_WAIT_MINUTES` | Per-invocation: how many minutes `enhanced-test-runner.sh` lets `sf apex run test` wait for the tests (`--wait`). A whole number above 0; anything else, or nothing, means 20. Not set from the config, so an exported value reaches every run of the script but a smoke run. `sfdt smoke` always sets it to 30, and hands the script `<logDir>/smoke` as `SFDT_LOG_DIR`, so that its results land in `<logDir>/smoke/test-results/` |
| `SFDT_ANALYZER_INCLUDE_FIXES` | Per-invocation: `"true"` from `quality --include-fixes`; `scripts/quality/code-analyzer.sh` adds `--include-fixes --include-suggestions` to the Code Analyzer v5 run |
| `SFDT_ANALYZER_OUTPUT_FILE` | Per-invocation: from `quality --output-file <path>`; `scripts/quality/code-analyzer.sh` adds a second `--output-file` to the Code Analyzer v5 run (format inferred from the extension, e.g. `.sarif`) |
| `SFDT_ANALYZER_REFUSED` | Why the project's `code-analyzer.yml` is refused (a setting not known to be safe), else empty; `scripts/quality/code-analyzer.sh` then reports the scan as skipped with that reason |
| `SFDT_TAG_RELEASE` / `SFDT_CREATE_PR` / `SFDT_NOTIFY_SLACK` | Per-invocation: `"true"` from `deploy --tag/--create-pr/--notify` (or the GUI Release Hub toggles); drive post-deploy tagging, PR creation, and notifications in `deployment-assistant.sh` |
| `SFDT_MANIFEST_LAYOUT` | `config.manifestLayout` (`"flat"` or `"subpath"`); default `"flat"` |
| `SFDT_CHANGELOG_DIR` | `config.changelogDir` (default: `"changelogs"`); directory for per-package changelog files |
| `SFDT_CHANGELOG_FILE` | Per-invocation: resolved changelog file path (e.g., `changelogs/marketing.md` or `CHANGELOG.md`); set by `changelog.js` |
| `SFDT_DEPLOY_OUTPUT_FILE` | Per-invocation (blank in `buildScriptEnv()`, so an ambient value is ignored): temporary file to which `core/deployment-assistant.sh` copies what `sf project deploy start` or `quick` prints. Set by `sfdt deploy` without `--json`, which saves the text in the deploy history and deletes the file. The exit code of `sf` and the org go to `<file>.result`. Without it `sf` keeps the terminal to itself |
| `SFDT_DEPLOY_SOURCE_DIR` | Per-invocation: source directory path for folder-mode deploys; empty string for manifest-mode; passed via `env:` option. Blank in the MCP `sfdt_validate` run and in `sfdt_deploy` and `sfdt_quick_deploy`, so an ambient value cannot redirect them. With `SFDT_DRY_RUN` on (see its row) the folder is validated (`sf project deploy validate --source-dir`), not deployed |
| `SFDT_DRY_RUN` | Per-invocation, or exported by the user (not set by `buildScriptEnv()`, so an exported value reaches the scripts). **Read only by** `sfdt deploy` and the script it runs, `core/deployment-assistant.sh` (the deploy step of `sfdt release`, the dashboard's deploy and the MCP deploy tools run that script too). Nothing else reads it: `sfdt rollback` (`ops/rollback.sh`) acts the same whatever its value, so it is not a general "deploy nothing" switch. **Values** (letter case and surrounding whitespace ignored): `true`, `1` or `yes` is a dry run; unset, empty, `false`, `0` or `no` is a real run; any other value stops `sfdt deploy` and the script with a message before they run `sf` or write a file, so a mistyped value never deploys. One rule, in `src/lib/dry-run-env.js` and `scripts/lib/dry-run.sh`. **In a dry run:** `core/deployment-assistant.sh` runs `sf project deploy validate` (non-interactive manifest flow, and a `SFDT_DEPLOY_SOURCE_DIR` folder) and its interactive menu refuses to run; `sfdt deploy --smart` validates as with `--dry-run`. **Set by:** the MCP `sfdt_validate` tool (`true`), MCP `sfdt_deploy` (`true` with `dryRun: true`, otherwise `false`), `sfdt_quick_deploy` (`false`), and the dashboard's validate and deploy |
| `SFDT_DESTRUCTIVE_TIMING` | Per-invocation: one of `"pre"`, `"post"`, `"none"`, `"only"`; controls when destructive changes are applied during deploy (default: `"post"`). `none` skips destructiveChanges, `only` runs ONLY destructive operations |
| `SFDT_ROLLBACK_MANIFEST` | Per-invocation (blank in `buildScriptEnv()`, so an ambient value is ignored): from `rollback --manifest <path>`; `ops/rollback.sh` redeploys that archived manifest instead of the previous one |
| `SFDT_CONFIRM_ORG` | Per-invocation (blank in `buildScriptEnv()`, so an ambient value is ignored): from `rollback --confirm-org <alias>`; a non-interactive `ops/rollback.sh` run against production (an org that does not say it is a sandbox or scratch org counts as production) refuses unless it equals the target org alias |
| `SFDT_DRIFT_DIRECTION` | Per-invocation (blank in `buildScriptEnv()`, so an ambient value is ignored): `pull` or `deploy`, from `sfdt drift --direction`. Blank means `pull`: `ops/drift.sh` then reads `sf project retrieve preview`, with `deploy` it reads `sf project deploy preview` |
| `SFDT_VALIDATION_JOB_ID` | Per-invocation: a Salesforce deploy validation Id (`0Af…`) for Quick Deploy; when set, `core/deployment-assistant.sh` calls `sf project deploy quick` to promote the prior validation instead of running a full deploy. A dry run (`SFDT_DRY_RUN`, see its row) wins (the manifest is validated), and the MCP `sfdt_validate` run and `sfdt_deploy` blank it |
| (removed) | `pullConfig` is consumed directly by `pull.js`; no longer flattened to env vars |

> Note: for the opt-in enforce flags (`enforceTests`, `enforceBranchNaming`, `enforceChangelog`, `enforceUntrackedFiles`), "is set" means **truthy** — `false` is indistinguishable from omitting the key, and both leave the check as a non-fatal WARN (they never actively suppress it). Only `enforceGitClean`/`enforceSfdxProject` are default-on (`!== false`). All preflight flags are editable from the GUI Settings page (an inline caution is shown; they are no longer API-locked).

When adding a new env var, update both `buildScriptEnv()` in `script-runner.js` and this table.

## Env vars read directly (not flattened into scripts)

These are read by the CLI itself rather than passed to shell scripts, so they are not in
`buildScriptEnv()`.

| Variable | Effect |
|----------|--------|
| `SFDT_ALLOW_UNSAFE_CONFIG` | Set to exactly `1` to load the `.sfdt/config.json` settings that are otherwise refused, and to honour `.sfdt/prompts.json` overrides, and to run Code Analyzer with a `code-analyzer.yml` whose settings are not all known to be safe. The refused set is a **capability classification**, not a key list: the privilege keys (`ai.agent.enabled`/`allowWrite`), destination keys (a non-loopback `ai.baseURL`, a notification channel's literal `webhookUrl`/`url`), and every path key in `PROJECT_PATH_CONFIG_KEYS` whose value escapes the project root. See [ARCHITECTURE §18](./ARCHITECTURE.md#18-threat-boundaries) |
| `SFDT_ALLOW_AI_WRITE` | Set to exactly `1` to allow `sfdt deploy --smart --ai-fix` to run the **write-capable** auto-fix loop (`src/lib/agent-loop.js`), which grants the AI provider `Edit` in your checkout. Deliberately separate from `SFDT_ALLOW_UNSAFE_CONFIG`: trusting a repo's unsafe config settings is a much smaller decision than handing a model write access, and neither implies the other. Nothing in `.sfdt/config.json` can substitute for it — `ai.agent.enabled` and `ai.agent.allowWrite` are accepted for backward compatibility and ignored |
| `SFDT_MCP_PROJECT_ROOTS` | Optional allowlist pinning which projects an MCP server will serve, colon-separated absolute paths (`path.delimiter`). **Since 0.26.0 the default is set by how the server was launched:** one started *inside* a project serves that project only; a *neutral* server (started outside any project) routes freely, which is its purpose. This variable widens a project-bound server to a named set. Every MCP tool accepts a `projectRoot`, and that value is chosen by the *model* — which this CLI feeds untrusted org content — so a call the operator reads as "the current project" can name a different checkout and run against that org. Cross-project routing is a real feature (one server, several checkouts), so this is opt-in rather than default-deny. Set it on any machine holding more than one customer's checkout. The VS Code extension sets it to the one project its MCP server serves (see [MCP.md](./MCP.md#vs-code-sfdt-extension)). See [ARCHITECTURE §18](./ARCHITECTURE.md#18-threat-boundaries) |
| `SFDT_MCP_TOOLSETS` | Read by `sfdt mcp start`: offer only the tools of these groups, comma-separated (`config-utils`, `core`, `metadata`, `org-health`, `testing-quality`, or `all`). `--toolsets` wins over it. Set but empty stops the start; unset means all. See [MCP.md](./MCP.md#offering-fewer-tools) |
| `SFDT_MCP_READ_ONLY` | Read by `sfdt mcp start`: `true` offers no tool that changes an org or writes files into the project (sfdt's own logs and caches aside), as `--read-only` does. Any value other than true or false (also `1`/`0`, `yes`/`no`), an empty one included, stops the start |
| `SFDT_GITLAB_TOKEN` | GitLab project or group access token (`api` scope) that `sfdt pr comment`, `deploy --smart --pr-comment` and `agent-test --pr-comment` use to post merge request notes from a GitLab CI job. `CI_JOB_TOKEN` cannot write notes. Store it as a masked CI/CD variable |
| `SFDT_BITBUCKET_TOKEN` | Bitbucket Cloud repository access token (pull request write scope) for the same PR comments from a Bitbucket Pipelines step. Store it as a secured repository variable. The pipeline of `sfdt ci init --provider bitbucket --type archive` uses it too, to keep the archive in the repository's Downloads (repository write scope) |
| `SFDT_ARCHIVE_FIRST_RUN` | Read only by the pipeline that `sfdt ci init --provider azure --type archive` writes, never by the CLI. `true` lets the job start without restoring an archive. Set it for the first run and delete it afterwards |
| `SYSTEM_ACCESSTOKEN` | Not an sfdt variable: Azure Pipelines' job token, which a step must map in (`SYSTEM_ACCESSTOKEN: $(System.AccessToken)`) for sfdt to post pull request threads |
| `SFDT_HARNESS_TELEMETRY` | Path to a JSONL file that `agent-loop.js` mirrors `agent-fix` rows into, on top of the machine-local run-history db. Unset in normal use — this exists for the sfdt source checkout, where the tracked `.harness/telemetry.jsonl` is what the weekly `harness-improver` workflow mines in CI. `org` is never mirrored, since that file is committed to a public repo. `tools/record-verdict.mjs` writes the same file via `--telemetry`, but redacts verdict criterion text into a `criteriaCount` on the way — the verbatim text goes to `--private-telemetry` (default `.work/telemetry.jsonl`, written only when that directory already exists) |

`config.json` is committed by convention (`sfdt init` gitignores only `*.local.json`), so it
arrives with whatever repository was cloned. The settings above escalate privilege,
choose where env-var-named secrets are sent, or redirect filesystem reads and writes, so they are
stripped at load time with a message naming what was refused. **The opt-in has to be an environment
variable**: a flag inside `config.json` would be set by the same attacker who set the dangerous key.
Anything else in the config loads normally.

`.sfdt/prompts.json` ships with the clone for the same reason, and a prompt is not inert data — it
is the instruction text handed to your AI provider, including the write-capable auto-fix loop. So
repo-supplied prompt overrides are ignored under the same opt-in, and `sfdt init` now recommends
gitignoring that file too. The dashboard's prompt editor still reads and writes it either way.
