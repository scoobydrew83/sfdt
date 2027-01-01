# sfdt CLI — Command Reference

Detailed reference for the core sfdt commands, including options, arguments, and internal behavior. Newer commands are summarized in [Additional commands](#additional-commands) — run `sfdt <command> --help` for their full, always-current option list.

## Table of Contents

- [sfdt init](#sfdt-init)
- [sfdt deploy](#sfdt-deploy)
- [sfdt test](#sfdt-test)
- [sfdt quality](#sfdt-quality)
- [sfdt release](#sfdt-release)
- [sfdt pull](#sfdt-pull)
- [sfdt preflight](#sfdt-preflight)
- [sfdt rollback](#sfdt-rollback)
- [sfdt smoke](#sfdt-smoke)
- [sfdt review](#sfdt-review)
- [sfdt drift](#sfdt-drift)
- [sfdt compare](#sfdt-compare)
- [sfdt scan](#sfdt-scan)
- [sfdt config](#sfdt-config)
- [sfdt notify](#sfdt-notify)
- [sfdt changelog](#sfdt-changelog)
- [Additional commands](#additional-commands)

---

## sfdt init

Initialize sfdt configuration for a Salesforce DX project. Creates the `.sfdt/` directory with four config files.

**Usage**: `sfdt init [--org <alias>] [--project-name <name>] [--coverage-threshold <percent>] [--ai-provider <provider> | --no-ai] [--release-notes-dir <dir>] [--yes] [--force]`

**Without a terminal**: pass `--org <alias>` (defaults for the rest) or `--yes` (also takes the target-org of `sf`). Without either it stops.

**Behavior**:
1. Detects project root by finding `sfdx-project.json`
2. If `.sfdt/` already exists, prompts to overwrite; without a terminal or with `--yes` it stops unless `--force` is given
3. Prompts for what no flag answered: projectName, defaultOrg (from the orgs `sf` is signed in to), coverageThreshold (default 75), aiEnabled
4. Auto-scans `force-app/` for `*Test*.cls` and all `.cls` files using glob
5. Creates: `config.json`, `environments.json`, `pull-config.json`, `test-config.json`

**Prerequisite**: Must be in a directory with `sfdx-project.json` (or a subdirectory of one).

---

## sfdt deploy

Deploy to a Salesforce org — interactive manifest flow by default, or a self-contained smart delta deploy.

**Usage**: `sfdt deploy [--smart] [options]`

**Options**:
| Flag | Description |
|------|-------------|
| `--smart` | Smart delta deploy: git-diff-derived metadata only, `package-no-overwrite.xml` protection, minimal safe test level. Non-interactive; the CI mode |
| `--dry-run` | Show what would run (smart mode: validate-only via `sf project deploy validate`) |
| `--org <alias>` | Target org (default: config `defaultOrg`) |
| `--source-dir <path>` | Deploy a source directory instead of a manifest |
| `--delta-base <ref>` / `--delta-head <ref>` | Git range for the smart delta (defaults: config or `main` … `HEAD`) |
| `--prod` | Treat target as production — never downgrade the test level |
| `--skip-preflight` | Skip pre-deployment preflight checks |
| `--ai-deps` / `--ai-fix` | AI dependency cleanup on the delta / AI deploy-error analysis on failure |
| `--tag` / `--create-pr` / `--notify` | Post-deploy tagging, PR creation, notifications |
| `--pr-comment` | (smart mode) decorate the current PR with the delta + outcome |

**Scripts invoked** (non-smart): `scripts/core/deployment-assistant.sh`. Smart mode is pure Node (`src/lib/smart-deploy.js`), no archive/commit side effects.

---

## sfdt test

Run Apex tests with the enhanced test runner.

**Usage**: `sfdt test [--org <alias>] [--class-names <list> | --suite-names <list> | --tests <list>] [--test-level <level>] [--json] [--logic]`

**Options**:
| Flag | Description |
|------|-------------|
| `--class-names <list>` | Run only these Apex test classes (comma-separated), overriding configured classes |
| `--suite-names <list>` | Run only these Apex test suites (comma-separated) |
| `--tests <list>` | Run only these tests (`Class.method` or a class name, comma-separated) |
| `--test-level <level>` | `RunLocalTests`, `RunAllTestsInOrg` or `RunSpecifiedTests` for this run; a whole-org level cannot be combined with the three flags above, and those three exclude each other |
| `--org <alias>` | Org to run the tests in (default: `defaultOrg`) |
| `--json` | One JSON envelope with counts, failures and coverage; an error envelope when a test failed, none ran or the results could not be read (Apex runner only) |
| `--logic` | Run Apex + Flow tests together via `sf logic run test` (beta at time of writing — check `sf logic run test --help`); pairs with `--org`, `--test-level`, `--tests`, `--category`, `--code-coverage`, `--wait` |

**Behavior**:
1. Runs the test script, which makes one `sf apex run test` call (catches errors, doesn't immediately exit on failure). A run in which no test passed or failed fails; coverage below `testConfig.coverageThreshold` is a warning
2. If tests failed AND AI is enabled: offers AI-powered failure analysis with Bash, Read, Grep tools
3. Exits with code 1 if tests failed

**Script invoked**: `scripts/core/enhanced-test-runner.sh`

---

## sfdt quality

Run code quality analysis and optionally generate an AI fix plan.

**Usage**: `sfdt quality [--all] [--severity-threshold <n>] [--rule-selector <selector>]... [--target <path>]... [--config-file <path>] [--fix-plan] [options]`

**Options**:
| Flag | Description |
|------|-------------|
| `--all` | Runs code-analyzer (same as the default) |
| `--fix-plan` | Generate AI-powered fix plan grouped by severity |
| `--include-fixes` | Ask Code Analyzer v5 for actionable fixes/suggestions (feeds the fix plan) |
| `--severity-threshold <n>` | Exit 1 on violations of this severity or worse (`1` Critical to `5` Info) and when the scan did not run. Default: `quality.severityThreshold` of the config, else none. (`--gate` has its own default, `3`) |
| `--rule-selector <selector>` | Rules to run in place of the Recommended set (`pmd:Security`, `sfge`, a rule name); repeatable. No matching rule → SKIPPED |
| `--target <path>` | Scan this path in place of the package directories; repeatable. A relative path is read from the working directory |
| `--config-file <path>` | Code Analyzer config for this run, a relative path read from the working directory; refused when it has a setting that could run code from the repository. Relative paths inside the file are read from the project root |
| `--api67` / `--test-hints` | Targeted readiness scans (user-mode API v67; `@IsTest(testFor=...)` hints, by the PMD rule of Code Analyzer when it is installed, else by sfdt's own scanner; `scanner` in the output says which); both support `--json` |
| `--apexguru` / `--skip-apexguru` / `--org <alias>` | Only, or without, the ApexGuru org-side check (`sf code-analyzer run --rule-selector apexguru --target-org`); advisory, `skipped` when it did not scan |
| `--agent` | Non-interactive agent mode (don't block on the AI fix-plan session) |

**Behavior**:
- Default (no flags): runs `quality/code-analyzer.sh` on every package directory, prints the violations per severity and stores the result in `logs/quality-latest.json` for the dashboard; then the advisory ApexGuru check
- Without a threshold the exit code does not depend on the violations; a scan that did not run is SKIPPED, never clean
- `--all`: runs code-analyzer (same as the default)
- `--fix-plan`: takes accumulated output and generates AI fix plan (requires AI enabled)

---

## sfdt release

Generate a release manifest and optionally AI-powered release notes.

**Usage**: `sfdt release [version] [--package <name|all>] [--name <label>] [--yes] [--no-commit] [--no-tag] [--json]`

**Arguments / options**:
| Flag/Arg | Required | Description |
|----------|----------|-------------|
| `version` | No | Version label for the release |
| `--package <name\|all>` | No | Package directory to generate the manifest for (default: `all`) |
| `--name <label>` | No | Release label (semver, free-form, or `today`) |
| `--yes` | No | Commit and tag without asking; never pushes or deploys |
| `--no-commit` | No | Write the files only: no commit, no tag |
| `--no-tag` | No | Do not create the git tag |
| `--json` | No | JSON envelope on stdout; asks nothing, so it needs `--yes` or `--no-commit` |

**Without a terminal** and without `--yes` or `--no-commit` the command stops and writes nothing.

**Behavior**:
1. Generates `rl-<version>` package.xml, destructiveChanges.xml (when components were removed) and README in the manifest directory with the JS release engine (`src/lib/release-manifest.js`): guards (tag exists, manifest pending or deployed, uncommitted changes), baseline (previous tag; on a work branch or with no tag it asks), components resolved through the Salesforce metadata registry, and the move of the changelog's Unreleased entries under the new version
   - A changed file with no metadata type fails the release before anything is written (add non-metadata files to `.forceignore`)
   - A removed component goes to destructiveChanges.xml only when nothing at the head ref can be that component; one that is held back is named with its reason in the output, the README and `notDeleted` of the `--json` result
   - With `--yes`, `--json` or no terminal it asks nothing: without a version it takes the next patch version, on a work branch it compares with where the branch left `main`, with no release tag it takes the whole source, an empty release is an error, and the changelog's Unreleased entries move to the new version
2. If AI enabled and the provider available: prompts user to generate release notes
3. Release notes AI prompt analyzes `git log --oneline -30`
4. Output sections: What's New, Bug Fixes, Breaking Changes, Deployment Notes

---

## sfdt pull

Pull metadata changes from the default org.

**Usage**: `sfdt pull`, or `sfdt pull --metadata <Type[:Name]>|--manifest <file> [--org <alias>] [--json]` for exactly that metadata (overwrites the local files)

**No options or arguments.**

**Script invoked**: `scripts/core/pull-org-updates.sh`

Uses `pullConfig.metadataTypes` and `pullConfig.targetDir` from `.sfdt/pull-config.json`.

---

## sfdt preflight

Run pre-deployment validation checks.

**Usage**: `sfdt preflight [--strict] [--json]`

**Options**:
| Flag | Description |
|------|-------------|
| `--strict` | Fail on any warning (sets `SFDT_PREFLIGHT_STRICT=true`) |
| `--json` | One JSON envelope with every check and its status; a NO-GO is an error envelope |

**Script invoked**: `scripts/ops/preflight.sh`

---

## sfdt rollback

Redeploy previous manifest to a target org. The command name is kept, but it only deploys an archived
`package.xml`; it does not restore earlier content and does not undo later deploys.

**Usage**: `sfdt rollback [--org <alias>] [--manifest <path>] [--confirm-org <alias>] [--json]`

**Options**:
| Flag | Description |
|------|-------------|
| `--org <alias>` | Target org alias (default: config.defaultOrg) |
| `--manifest <path>` | Redeploy this archived manifest instead of the previous one |
| `--confirm-org <alias>` | Required when the run is non-interactive and the org is production: repeat the org alias, or the command refuses. An org that does not say it is a sandbox or scratch org (including one that cannot be asked) counts as production: the org itself is asked for `Organization.IsSandbox` |
| `--json` | Emit structured JSON to stdout (CI mode) |

**Environment**: Sets `SFDT_TARGET_ORG` to specified or default org, `SFDT_ROLLBACK_MANIFEST` and `SFDT_CONFIRM_ORG`.

**Script invoked**: `scripts/ops/rollback.sh`

---

## sfdt smoke

Run post-deployment smoke tests against a target org.

**Usage**: `sfdt smoke [--org <alias>] [--dry-run]`

**Options**:
| Flag | Description |
|------|-------------|
| `--org <alias>` | Target org alias (default: config.defaultOrg) |
| `--dry-run` | Show what would run, and run nothing |

**Behavior**: runs `smokeTests.testClasses` (an exported `SFDT_SMOKE_TESTS` wins) through the test engine of `sfdt test`, prints one `[PASS]`/`[FAIL]` line per test, then checks `deployment.keyClasses` in the org. Its result file goes to `logs/smoke/test-results/`, not `logs/test-results/`, so it is never taken for the latest `sfdt test` run. With no smoke classes and no terminal the result is `SKIPPED` (exit 0), never passed; the key-class check still runs. Exit 1 when a test or key class failed.

**Script invoked**: `scripts/core/enhanced-test-runner.sh` (`scripts/ops/smoke.sh` is deprecated and no longer used)

---

## sfdt review

AI-powered Salesforce code review of current branch changes.

**Usage**: `sfdt review [--base <branch>]`

**Options**:
| Flag | Description |
|------|-------------|
| `--base <branch>` | Base branch to diff against (default: `main`) |

**Requirements**: AI must be enabled AND the configured provider available (see `ai.provider` in `references/config.md`).

**Behavior**:
1. Runs `git diff <base>...HEAD` to get branch diff
2. Fails if no diff found (nothing to review)
3. Sends diff to Claude with Salesforce-specific review rules
4. Review criteria: Governor Limits, Security, Null Safety, Test Coverage, LWC Best Practices, Bulk Patterns

---

## sfdt drift

Detect metadata drift between local source and a target org.

**Usage**: `sfdt drift [--org <alias>] [--json]`

**Options**:
| Flag | Description |
|------|-------------|
| `--org <alias>` | Target org alias (default: config.defaultOrg) |
| `--json` | Emit structured JSON to stdout (CI mode) |

**Environment**: Sets `SFDT_TARGET_ORG` to specified or default org.

**Script invoked**: `scripts/ops/drift.sh`

**Log file**: Writes `logs/drift-latest.json` after each run; the GUI Drift page reads this on load.

---

## sfdt notify

Send a notification through the configured channels (Slack, MS Teams, Google Chat, generic webhook, Grafana Loki, email).

**Usage**: `sfdt notify <event> [--version <ver>] [--org <alias>] [--message <msg>] [--json]`

**Arguments**:
| Argument | Required | Description |
|----------|----------|-------------|
| `event` | Yes | One of: `deploy-success`, `deploy-failure`, `test-failure`, `release-created`, `harness-escalation`, `snapshot` |

**Options**:
| Flag | Description |
|------|-------------|
| `--version <ver>` | Version label to include in notification |
| `--org <alias>` | Org alias to include in notification |
| `--message <msg>` | Custom message text |
| `--type audit\|monitor` | With the `snapshot` event: which latest snapshot to dispatch |
| `--json` | Print a JSON envelope only, for any event (channels attempted, sent, failed with a short classified reason that never quotes a response body or the channel's URL, header values, SMTP credentials or addresses) |

**Requirements**: `notifications.enabled` with at least one entry in `notifications.channels[]`. Channel secrets are referenced by env-var **name** (`webhookUrlEnv`, SMTP `*Env`) — never stored inline. The legacy `notifications.slack.webhookUrl` shape is still honoured for back-compat.

**Behavior**: `dispatchSnapshot` filters channels by their `events` list and `severityThreshold`; when `notifications.summary.enabled`, an AI executive summary becomes the message body.

---

## sfdt changelog

Manage project CHANGELOG.md. Has three subcommands.

### sfdt changelog generate

Use AI to generate [Unreleased] entries from git history.

**Usage**: `sfdt changelog generate [--limit <number>]`

**Options**:
| Flag | Description |
|------|-------------|
| `--limit <number>` | Number of commits to analyze (default: 20) |

**Requirements**: AI enabled + the configured provider available (`isAiAvailable`). Creates CHANGELOG.md from template if it doesn't exist.

### sfdt changelog release

Move [Unreleased] changes to a new version section.

**Usage**: `sfdt changelog release <version>`

**Arguments**:
| Argument | Required | Description |
|----------|----------|-------------|
| `version` | Yes | Version number for the release section |

**Environment**: Sets `SFDT_VERSION` for the changelog-utils.sh script.

### sfdt changelog check

Verify [Unreleased] content against git changes.

**Usage**: `sfdt changelog check`

**Behavior**: Checks `git status --porcelain` for uncommitted changes, verifies [Unreleased] has content, and reports sync status. Offers to generate entries if section is empty.

---

## sfdt compare

Compare metadata between two orgs, or between local source and an org.

**Usage**: `sfdt compare [--source <alias|local>] [--target <alias>] [--output <file>]`

**Options**:
| Flag | Description |
|------|-------------|
| `--source <alias\|local>` | Source side of the comparison (default: `local`) |
| `--target <alias>` | Target org alias (default: `config.defaultOrg`) |
| `--output <file>` | Write a `package.xml` of source-only + modified components to this path |

**Behavior**:
1. Fetches metadata member inventory from both sides (Phase 1)
2. Diffs inventories to produce statuses: `source-only`, `target-only`, `both`
3. Writes `logs/compare-latest.json`
4. If `--output` is provided, generates a `package.xml` of source-only + modified items

**Implementation**: Pure Node.js using `org-inventory.js` and `org-diff.js`. No shell script.

**GUI routes**: `POST /api/compare` (Phase 1), `GET /api/compare/stream` (Phase 2 SSE content diffs), `POST /api/compare/manifest`, `GET /api/compare/diff`.

---

## sfdt scan

Fetch a complete metadata member inventory from an org and write it as structured JSON.

**Usage**: `sfdt scan [--org <alias>] [--output <file>] [--format json|table]`

**Options**:
| Flag | Description |
|------|-------------|
| `--org <alias>` | Org alias to scan (default: `config.defaultOrg`) |
| `--output <file>` | Output file path (default: `logs/scan-latest.json`) |
| `--format <fmt>` | `json` (default, machine-readable) or `table` (grouped count summary printed to stdout) |

**Behavior**:
1. Calls `fetchOrgInventory()` from `org-inventory.js`, batching `sf org list metadata` calls in groups of 5
2. Structures result as `{ timestamp, org, inventory: { TypeName: [members] }, summary: { totalTypes, totalMembers } }`
3. Always writes JSON to the output path (regardless of `--format`)
4. If `--format table`: also prints a grouped type/count summary to stdout

**Writes**: `logs/scan-latest.json` (default); the GUI Scan page reads this on load.

---

## sfdt config

Read and write `.sfdt/config.json` values without hand-editing the file.

### sfdt config set

**Usage**: `sfdt config set <key> <value>`

**Arguments**:
| Argument | Required | Description |
|----------|----------|-------------|
| `key` | Yes | Dot-notation path to the config field (e.g. `deployment.coverageThreshold`) |
| `value` | Yes | Value to set |

**Value coercion**:
| Input string | Stored as |
|-------------|-----------|
| `"true"` / `"false"` | boolean |
| Numeric strings (`"75"`) | number |
| Anything else | string |

**Behavior**: Deep-sets the key in the loaded config object, then writes back to `.sfdt/config.json`. Unknown keys are allowed (written with a warning).

### sfdt config get

**Usage**: `sfdt config get <key>`

**Arguments**:
| Argument | Required | Description |
|----------|----------|-------------|
| `key` | Yes | Dot-notation path to the config field (e.g. `defaultOrg`) |

**Behavior**: Loads config (including sfdx-project.json enrichment) and prints the resolved value to stdout. Exits with code 1 if the key is not found.

---

## Additional commands

Compact reference for the rest of the CLI. Run `sfdt <command> --help` for the full option list; most support `--json` (sf-native `{ status, result, warnings }` envelope on stdout) and `--org <alias>`.

### Org health

| Command | Summary |
|---------|---------|
| `sfdt audit [all\|<check>] [--org] [--json] [--notify]` | Native org health audit (clean-room sfdx-hardis-style checks): audit trail, licenses, MFA, unused/unreferenced Apex, inactive users/flows/validations/workflows, API versions, permission sets, connected apps, field descriptions, object & field access. Writes `logs/audit-latest.json` + archives under `logs/audit-results/` |
| `sfdt audit callermap [--org] [--days <1-180>] [--json]` | API caller inventory (read-only): clients per API type and version from LoginHistory and the API Total Usage event logs, with the ones an announced retirement affects (SOAP `login()`, API 40.0 and below, the retiring OAuth flows). Report its `conclusion` and each source's `missing` list with the result: "none found" covers only what was read, and most orgs keep one day of these logs. `--probe` only checks which sources can be read |
| `sfdt audit archive [--org] [--days <1-180>] [--update-baseline] [--notify] [--json]` | Daily evidence archive: stores the API Total Usage and Composite API logs (reduced to callers and counts), Setup Audit Trail rows and the Security Health Check score in `<logDir>/evidence-archive/`, and compares with the committed `.sfdt/evidence-baseline.json` (totals only). Exits 1 on a regression or an unreadable source. Its output has no caller or user in it (but shows `--org` as given, so pass an alias); the stored files do and are personal data. "Not compared" is not "no regression" |
| `sfdt monitor [all\|<check>] [--org] [--json] [--notify]` | Org monitoring: limits, Apex job failures, security health-check score, org info, deployment history, legacy API usage, paused flows, metadata backup. Writes `logs/monitor-latest.json` |
| `sfdt monitor backup [--commit [--branch <name>] [--push] [--notify]] [--org] [--json]` | Retrieve the metadata the org lists; with `--commit`, record it on the branch `sfdt-backup/<org>` and list what changed since the last backup |
| `sfdt history [--type <t>] [--limit <n>] [--json]` | Queryable run history (SQLite index in `logs/history.db`) across audit/monitor/test/deploy/quality runs |
| `sfdt coverage [--org] [--threshold <pct>] [--json]` | Org-wide + per-class Apex coverage; exits non-zero below the threshold (default 75) |
| `sfdt flow scan\|map\|conflicts [--org] [--output <file>] [--json]` | Flow health analysis via `@sfdt/flow-core`, reading active versions from the org. `scan --fail-on <info\|low\|medium\|high>` and `scan --min-score <0-100>` make it a CI gate: exit 1 when any flow has an issue at or above that severity, scores below that number, or could not be read. `map` lists record-triggered flows per object and timing with their trigger order, scheduled flows with their next run, and each flow's Flow tests and coverage; what could not be read is shown as unknown. `conflicts` lists record-triggered flows that share object + timing + event, in trigger order; `flagged` groups have a flow with no trigger order, a shared one, or an order or paths that could not be read; `unplacedFlows` could not be compared |
| `sfdt field impact <Object.Field> [--org] [--links] [--json]` | "What writes this field?" — flows (parsed, not just referenced), workflow field updates, and an Apex text search. Each row is `confirmed` (the metadata states the write) or `inferred` (a lead only). A SEPARATE `references` list carries validation rules, layouts, reports and email templates — things that mention the field without writing it; never merge the two. The engine is `@sfdt/flow-core`'s `analyzeFieldImpact`, shared with the Chrome extension, so both surfaces scan to the same depth. **Read the scan-scope notes**: an empty result means no writer was found by three bounded scans, never that none exists |
| `sfdt automation list\|enable <type> <name>\|disable <type> <name> [--org] [--type] [--dry-run] [--yes] [--production] [--json]` | The on/off grid across five automation types. They are NOT written the same way: flows, validation rules and duplicate rules are a Tooling `Metadata` write (read-modify-write of the WHOLE object — a partial write discards a rule's formula); workflow rules and Apex triggers require a METADATA DEPLOY, and in production a trigger's Status cannot change any other way, so toggling one runs tests. Process Builder is a Flow, not a sixth type. Every write is guarded (`--production`, `--yes`, `--dry-run`) and recorded in the ledger |
| `sfdt permissions grant\|revoke <Object.Field...> --parent <permset> [--level read\|edit]`, `sfdt permissions assign --parent <permset> --user <username>`, `sfdt permissions fix <Object>` | The writable half. PROFILES ARE REFUSED — Salesforce does not allow direct DML on profile-owned permission entries; those need the Metadata API. `fix` is the bulk fix, applying what THIS REPO declares but the org is missing; `extra-in-org` grants are deliberately left alone, since removing access nobody asked to remove is a riskier decision. All reversible via the ledger |
| `sfdt ledger list\|show <id>\|verify\|undo <id> [--limit] [--json]` | The append-only, hash-chained record of every org change sfdt made, with the state it replaced. `verify` detects a line edited or removed and names both its recorded seq and its current line. `undo` REVERSES a change by appending a compensating entry — history is never rewritten; a second undo is refused. Status is derived: applied / failed / undone / **pending** (recorded but its outcome never was — the command may have been interrupted mid-write). Deliberate exception to golden principle #5: if the before-state cannot be recorded, the org write does NOT happen |
| `sfdt permissions matrix <Object>\|drift <Object> [--org] [--user <username>] [--offline] [--fail-on-drift] [--json]` | Object and field access. Reports what is **GRANTED**, NEVER "effective": muting permission sets subtract access, are Metadata-API only and cannot be queried, so a computed union is an upper bound — every result carries that caveat and no data field uses the word. Queries are scoped to ONE object, which is what keeps a FieldPermissions scan (100k–1M rows org-wide) bounded. `--user` walks permission set GROUPS to their member sets (two hops — skipping the second silently loses every grant a group carries). `--offline` reads profiles/permission sets from the repo. `drift` compares org vs source; `extra-in-org` is the verdict a security review wants. `--fail-on-drift` gates on field differences only, never on a parent matched on one side |
| `sfdt packages list\|compare\|note <namespace> [--org] [--source] [--target] [--fail-on-drift] [--url] [--latest] [--owner] [--json]` | Installed package inventory via `sf package installed list` (the org's `InstalledSubscriberPackage` records). **There is NO API for the latest available version of a managed package** — AppExchange has no public API and `SubscriberPackageVersion` is Dev-Hub-only for packages you own — so `update-available` means the installed version is behind one a HUMAN recorded, never that an API was checked, and `unknown` means nothing was recorded. `compare` is the update question that IS answerable: version drift between two orgs you are authenticated to, with `--fail-on-drift` as a CI gate (fires on real differences only, never on unknown). `note` writes `.sfdt/packages.json`, a COMMITTED repo file, merging additively so a colleague's fields survive |
| `sfdt events list\|tail <channel>\|publish <Event__e> [--org] [--replay new\|all\|<id>] [--timeout <s>] [--max <n>] [--expect F=V] [--out <file>] [--field F=V] [--json]` | Platform Events + CDC. `list` enumerates every subscribable channel with its Bayeux path. `tail` subscribes over CometD — ALWAYS bounded by `--timeout`; `--replay all` replays the retention window (~24h) so you can inspect what already happened. `--expect` exits 1 if no matching event arrives, so `publish` + `tail --expect` is a publish-then-assert integration test for CI. `--json` emits ONE envelope at the end (a stream and the envelope cannot both hold); without it events stream as NDJSON. **`tail` is the only command that holds a session token in memory** (CometD cannot be proxied through `sf`) — read at point of use, never persisted; see `src/lib/org-session.js` |
| `sfdt field usage <Object> [--org] [--offline] [--population] [--fail-on-unreferenced] [--json]` | Sweeps EVERY field on an object, batching the dependency lookup so N fields cost ceil(N/200) queries. Three states: unreferenced, referenced, and **unknown** (a standard field has no CustomField record; a failed batch also lands here) — unknown is never clean. `--population` counts non-null values, and only then can a field be `safeToRemove`: custom AND unreferenced AND zero values AND not required/unique. Every rejection carries a `keepReason`. `--offline` scans the repo instead (no org — CI-friendly), where layouts/profiles/permission sets count as STRUCTURAL and do not mark a field used; nothing offline is ever safe-to-remove. `--fail-on-unreferenced` exits 1, gating on `true` only and never on unknown |
| `sfdt dependencies <name> [--type <t>] [--gaps] [--org]` | Tooling-API dependency graph for a component (both directions); `--gaps` adds source-parsed inferred edges the API misses |
| `sfdt apex trace start\|list\|stop [--user] [--class] [--trigger] [--duration] [--level] [--all]` | Manage trace flags through `sf apex trace` (the Tooling API with an older Salesforce CLI); `start` defaults to the authenticated user for 60 min and creates the `SFDT_Trace` debug level on demand. `--class` or `--trigger` sets the log levels of that code only: a user flag is still needed to get a log |
| `sfdt apex logs list\|get <id>\|watch [--limit] [--output] [--duration] [--max]` | Retrieve Apex debug logs; `watch` tails only new logs and is bounded by default (300 s) so it is CI-safe |
| `sfdt apex capture [--user] [--level] [--duration] [--wait] [--max] -- <command>` | Run a command (no shell, arguments as they are) under a user trace flag and save the debug logs that user produced meanwhile, owner-readable only, under `<logDir>/apex-capture/`, with a governor-limit summary. The flag sfdt created is deleted when the command ends, also on failure and after Ctrl+C, SIGTERM, SIGHUP or SIGQUIT (when it cannot be deleted, the output says how to); an active flag of the user is used and left alone. Exit code is the command's, or 128 plus the signal number when a signal stopped sfdt itself. CLI only, no MCP tool |
| `sfdt apex run [--file <path>] [--debug-level <level>] [--category-level <Category=Level>]` | Execute Anonymous Apex from a file or stdin; reports compile/runtime diagnostics and the debug log, and exits non-zero on failure. The two level flags set what the log holds, unless the user has an active trace flag |
| `sfdt soql search\|describe\|relationships\|validate\|plan\|query\|sosl` | SOQL/SOSL toolkit: schema search/describe, relationship discovery, LIMIT-0 query validation (degrades to local checks offline), REST query plans, and bounded execution with JSON/CSV export — row cap from `--limit` / `soql.defaultLimit`, clamped to `soql.maxLimit` |

### Docs, data, scratch

| Command | Summary |
|---------|---------|
| `sfdt docs generate [--ai] [--no-ai] [--roles [list]] [--no-diagrams] [--json]` | MkDocs markdown for objects/Apex/Flows/LWC + ER diagram; `--roles` adds AI-authored per-component role guides |
| `sfdt docs diagram [--output <file>]` | Standalone ER diagram |
| `sfdt record get\|edit\|clone <id> [--org] [--sobject] [--set F=V] [--dry-run]` | Read, update, or copy ONE record. Editability comes from `@sfdt/flow-core` — the same model the Chrome extension uses — so a formula, auto-number or FLS-blocked field is refused locally with its reason instead of by a round trip. `--dry-run` prints the exact body. A timed-out write reports `unknown`, never `saved` |
| `sfdt data list\|export\|import\|delete <set> [--org]` | Named data sets over `sf data export/import tree` for sandbox & scratch seeding |
| `sfdt data export <set> [--org] [--wait <min>]` on a `bulk.json` set | One CSV per operation that has a `query`, over `sf data export bulk`. An export that does not finish within the wait is an error that names the job (`jobId`), exit 1; a file that is there is a complete one |
| `sfdt data load <set> [--org] [--wait <min>] [--async] [--line-ending LF\|CRLF]` | Load a `bulk.json` data set over Bulk API v2 (`sf data import\|upsert bulk`) — CSV field mapping and upsert by external id. Exits 1 if any operation failed |
| `sfdt scratch create\|delete\|list` | Scratch org lifecycle using the configured definition file: a convenience over `sf org create scratch`. `create [--target-dev-hub] [--edition \| --snapshot \| --source-org] [--release]` passes these to sf; each defaults to the key of that name under `scratch` in `.sfdt/config.json`, a flag wins, and one of the three shape flags leaves the config values of all three out. A snapshot name is passed through as it is |
| `sfdt scratch pool` | Maintain a pool of pre-created scratch orgs; `pool fill` takes the same five flags as `create` |

### CI, PRs, releases

| Command | Summary |
|---------|---------|
| `sfdt ci init --provider github\|gitlab\|azure\|bitbucket --type monitor\|deploy\|release\|scratch\|agent-test\|archive\|backup` | Generate a ready-to-use pipeline (scheduled monitoring, PR smart deploy, approval-gated release, scratch-org CI, an Agentforce agent test gate or a daily evidence archive) |
| `sfdt ci doctor [--auth jwt\|sfdx-url] [--cert <file>] [--no-login] [--json]` | Run as a pipeline step with the CI secrets mapped in: signs in with the stored secret (throwaway home, values redacted) and flags auth URL secrets, JWT certificate expiry, External Client App Dev Hub variables, the CLI's Node floor and unsigned-plugin installs. Exits 1 only when a check fails |
| `sfdt ci describe [--json]` | Read-only: the project's pipeline rules (target orgs, coverage, preflight and smart-deploy gates, CI auth and secret names, release settings, sfdt pipelines on disk) |
| `sfdt pr comment [--type audit\|monitor] [--body\|--file]` | Post the latest snapshot (or arbitrary content) as a PR comment via `gh` |
| `sfdt pr-description` (alias `pr-desc`) | Generate a PR description or Slack message from deployment changes |
| `sfdt retrofit --source <a> --target <b> [--execute]` | Retrieve a configured metadata set from source org → commit → smart-deploy to target (validate-only unless `--execute`) |
| `sfdt retrofit --source <a> --pull-request` | Commit the retrieved metadata on the branch `sfdt-retrofit/<a>`, push it and open a GitHub pull request into the current branch; deploys nothing |
| `sfdt agent-test --spec <apiName> [--test-runner agentforce-studio\|testing-center] [--org] [--wait <min>] [--threshold <pct>] [--scorer-threshold <type=pct>] [--resume-attempts <n>] [--reruns <n>] [--junit <dir>] [--notify] [--pr-comment] [--json]` | Run an Agentforce agent test (`sf agent test run`) as a CI gate: graded from the parsed result, exits non-zero unless the pass rate (default 100%) and every scorer threshold are met. `--resume-attempts` picks up a run still going after `--wait`; `--reruns` re-runs a failing test and passes a failed case only on a majority of runs |
| `sfdt explain [file]` | AI analysis of a deployment error log |

### Tooling & meta

| Command | Summary |
|---------|---------|
| `sfdt ui` | Local Express dashboard on port 7654 (requires the pre-built `gui/dist/`) |
| `sfdt mcp start [--toolsets <list>] [--read-only]` | Start the MCP server exposing sfdt tools to AI agents/IDEs; the options offer only some groups of tools, or none that changes an org or writes files into the project |
| `sfdt skills export --target agents\|claude\|pack [--out <dir>]` | Export the bundled agent skills, plus one generated skill per sfdt MCP toolset, as per-skill folders (`agents`: `.agents/skills/` + an `AGENTS.md` block + `llms.txt`; `claude`: `.claude/skills/`) or an `npx skills`-compatible pack. `cursor`, `codex` and `windsurf` are deprecated aliases of `agents` |
| `sfdt extension` / `sfdt feature-flags` | Chrome extension telemetry (`stats`) and removal of the native messaging host that an older sfdt installed (`status`, `uninstall-host`; the extension connects through `sfdt ui`); extension kill-switches |
| `sfdt doctor [--extension]` | Diagnose the local install (Node, sf CLI, config, bridge stack) |
| `sfdt ai` | AI utilities (provider status, prompt management) |
| `sfdt completion [shell]` | Shell completion script (bash, zsh, fish) |
| `sfdt update` | Self-update from npm |
| `sfdt version` | Print the version |
