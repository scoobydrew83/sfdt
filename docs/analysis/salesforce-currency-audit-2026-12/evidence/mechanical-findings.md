# Mechanical findings (script-derived, each checked by hand against source and the installed tools)

Baseline tools installed for the check on 2026-12-16: `@salesforce/cli` 2.161.16 (287 commands), `@salesforce/plugin-code-analyzer` 5.17.0, `@salesforce/source-deploy-retrieve` 13.14.5, `@salesforce/mcp` 0.30.15.
Scope scanned: 995 repo files, 422 live `sf` references (tests and changelogs excluded), 76 distinct `sf` commands.

## A. Commands or flags that do not exist in the installed CLI (verified defects)

| # | Where | What the code does | Installed CLI says | Effect |
|---|---|---|---|---|
| M1 | `src/lib/data-runner.js:173` | `sf data delete bulk --sobject X --query <soql> --target-org … --json` | `sf data delete bulk` defines only `--file --sobject --wait --line-ending --hard-delete --target-org --api-version`. There is no `--query`. | The bulk delete call is rejected by the CLI for every query, so `sfdt data delete` records each object as failed. Fails closed (nothing is deleted). |
| M2 | `scripts/ops/smoke.sh:147` | `sf apex list --target-org … --json`, falling back to `{"result":[]}` on error | No `sf apex list` command exists (only `sf apex list log`). | The key-class existence check in `sfdt smoke` always runs against an empty list. |
| M3 | `skills/sf-test/SKILL.md:33,42,52,61`, `skills/sf-deploy/SKILL.md:180` | Tells agents to run `sf apex test run …` | The command is `sf apex run test`. The only alias is the legacy `force apex test run`. | Agents following the skill get "command not found". |
| M4 | `skills/sf-flow-review/SKILL.md:116,119` | `sf flow scan …` | Not a Salesforce command. It comes from the community `lightning-flow-scanner` plugin. The first-party equivalent is `sf code-analyzer run --rule-selector flow`. | Works only if the community plugin is installed. |
| M5 | `skills/sf-pmd-scan/SKILL.md:12` | Lists `sf scanner` as a trigger phrase | `sf scanner` (Code Analyzer v4) is not in the installed CLI. | Stale wording. |
| M6 | `src/lib/org-session.js:142-159`, used by `src/lib/events-runner.js:208` | Reads `accessToken` from `sf org display --json` and uses it as the bearer token for the CometD connection | The installed `sf org display` (plugin-org 7.0.20) always returns `accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view"` (`lib/commands/org/display.js:51,72`). The token is only available from `sf org auth show-access-token --json`. | `sfdt events tail` sends the redaction text as its token and cannot authenticate on the current CLI. Highest-severity item in this list. |

## B. Old spellings that still resolve through an alias

| Where | Used | Current name |
|---|---|---|
| `skills/sf-scratch-org/SKILL.md:185` | `sf limits api display` | `sf org list limits` |
| `src/commands/init.js:91` (help text) | `sf project generate` | `sf template generate project` (`project generate` is now an alias) |
| `docs/USAGE.md:804` | `sf deploy metadata` | `sf project deploy start` |

Correction, 17 December 2026: an earlier version of this table also listed `src/lib/monitor-runner.js:55` for the old limits spelling. That was wrong. The line already calls `sf org list limits`.

## C. Legacy Code Analyzer v4 remnants still in code (v4 removal is recorded as done in FEATURES.json F-001)

- `src/lib/gui-server/parsers.js:60` and `vscode/src/lib/render-summary.ts:247` still parse the v4 `sf scanner run` JSON shape.
- `src/commands/quality.js:23` comment still names `sf scanner`.

## D. Non-GA or just-in-time Salesforce commands sfdt depends on

| Command | State | Notes |
|---|---|---|
| `sf logic run test` | Beta | used by `sfdt test --logic` (`src/lib/logic-test.js`) |
| `sf code-analyzer run` / `rules` | GA, just-in-time plugin | installs on first use |
| `sf flow run test` | GA, just-in-time plugin | referenced in the API-version registry only |

## E. Installed sf capabilities sfdt never calls (leads, not verdicts)

`sf project deploy start --test-level RunRelevantTests` is used; the following are never referenced: `sf apex trace create|list|delete`, `sf apex tail log`, `sf agent *` except `agent test run` (49 commands: activate, preview, publish authoring-bundle, trace, generate …), `sf devops *` (26 commands), `sf project deploy pipeline *` (beta), `sf data export bulk`, `sf data search`, `sf api request graphql`, `sf org create agent-user`, `sf org create|refresh sandbox`, `sf org list sobject record-counts`, `sf template generate ui-bundle`, `sf ui-bundle dev`, `sf lightning dev *`, `sf project convert source-behavior`. Full list: `sf-cli-usage.md`.

## F. API version currency

- Current GA: API 68.0 (Winter '27). `src/lib/data/api-version-registry.json` has `maxVersion: 68`, updated 2026-10.
- Hard-coded fallback literals lag: `extension/lib/salesforce-api.ts:548,676` (v62.0), `src/lib/org-session.js:159` (62.0), `packages/flow-core/src/flow-quality.ts:27,41` (62.0), `scripts/core/deployment-assistant.sh:961,1209` (62.0), `src/lib/metadata-mapper.js:178,181` (63.0), `src/commands/compare.js:66` and `src/commands/manifest.js:36` (63.0), `src/lib/smart-deploy.js:343` (63.0), `src/lib/gui-server/index.js` six places (63.0), `scripts/core/generate-release-manifest.sh` (63.0), `src/lib/soql-runner.js:35` and `src/lib/apexguru-runner.js:36` (64.0).

## G. Metadata type coverage

- The installed deploy library registers 544 metadata types, 70 more than the June 2025 release (12.20.1 → 13.14.5). New ones include `AiAgentDefinition`, `AiAgentDefinitionVersion`, `AiAuthoringBundle`, `AiTestingDefinition`, `AiAgentScorerDefinition`, `ApiNamedQuery`, `McpServerDefinition`, `UIBundle`, `UiWidgetBundle`, `LightningOutApp`, `DebugLevel`, `FlowValueMap`, `ExtlClntApp*` settings, `OmniscriptDefinition`, `FlexcardDefinition`. Full list: `metadata-types-added.json`.
- sfdt source mentions 2 of the 70 (`AiAuthoringBundle` in `src/lib/metadata-mapper.js` and `scripts/lib/metadata-parser.sh`; `DebugLevel` in trace-flag code).
- sfdt keeps its own hand-written type lists in `src/lib/metadata-mapper.js`, `scripts/lib/metadata-parser.sh`, `gui/src/pages/Manifests.jsx`, `gui/src/pages/ManifestBuilder.jsx`, `gui/src/components/CompareTable.jsx`, `src/templates/pull-config.json`. None references the CLI's registry.

## H. Platform floor facts

- VS Code extension: `engines.vscode` is `^1.80.0` (`vscode/package.json:21`), a July 2023 floor.
- Chrome extension: Manifest V3 via WXT; permissions `storage, clipboardWrite, cookies, contextMenus, sidePanel`; host permissions on `*.salesforce.com`, `*.salesforce-setup.com`, `*.my.salesforce.com`, `*.lightning.force.com` (`extension/wxt.config.ts:25,77`). API calls reuse the browser session cookie.
- `@salesforce/mcp` (Salesforce DX MCP Server) is marked deprecated on npm at 0.30.15.
