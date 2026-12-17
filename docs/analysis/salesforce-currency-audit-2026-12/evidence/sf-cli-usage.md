# sf CLI usage in sfdt vs installed @salesforce/cli 2.161.16 (mechanical)

Refs scanned (excluding tests and changelogs): 422. Distinct commands: 76.

## Unresolved (command text not found in the installed CLI, including aliases)

| Used | Count | Where (first refs) | Kinds |
|---|---|---|---|
| `sf data tree` | 5 | README.md:138, ROADMAP.md:79, docs/reviews/sfdevtools-competitive-analysis.md:118, docs/reviews/sfdevtools-competitive-analysis.md:169, skills/sfdt-cli/SKILL.md:76 | docs:4 skill:1 |
| `sf project deploy` | 5 | packages/flow-core/src/bridge-contract.ts:197, skills/sf-deploy/SKILL.md:8, src/lib/smart-deploy.js:11, src/lib/smart-deploy.js:144, vscode/src/lib/smart-deploy-output.ts:158 | code:4 skill:1 |
| `sf apex test run` | 5 | skills/sf-deploy/SKILL.md:180, skills/sf-test/SKILL.md:33, skills/sf-test/SKILL.md:42, skills/sf-test/SKILL.md:52, skills/sf-test/SKILL.md:61 | skill:5 |
| `sf scanner run` | 3 | FEATURES.json:10, ROADMAP.md:25, vscode/src/lib/render-summary.ts:247 | data:1 docs:1 code:1 |
| `sf scanner` | 3 | skills/sf-pmd-scan/SKILL.md:12, src/commands/quality.js:23, src/lib/gui-server/parsers.js:60 | skill:1 code:2 |
| `sf data import` | 3 | skills/sfdt-cli/references/commands.md:433, src/commands/data.js:314, src/lib/data-runner.js:456 | skill:1 code:2 |
| `sf apex` | 2 | docs/USAGE.md:454, src/lib/apex-runner.js:56 | docs:1 code:1 |
| `sf code-analyzer` | 2 | scripts/quality/code-analyzer.sh:170, skills/sf-pmd-scan/SKILL.md:30 | script:1 skill:1 |
| `sf flow scan` | 2 | skills/sf-flow-review/SKILL.md:116, skills/sf-flow-review/SKILL.md:119 | skill:2 |
| `sf org create` | 2 | skills/sf-scratch-org/SKILL.md:11, src/lib/scratch-pool.js:9 | skill:1 code:1 |
| `sf api request` | 2 | src/lib/apexguru-runner.js:56, src/lib/org-release.js:16 | code:2 |
| `sf scanner run is never` | 1 | FEATURES.json:17 | data:1 |
| `sf apex command returned non-zero` | 1 | scripts/core/enhanced-test-runner.sh:243 | script:1 |
| `sf apex list` | 1 | scripts/ops/smoke.sh:147 | script:1 |
| `sf data export` | 1 | skills/sfdt-cli/references/commands.md:432 | skill:1 |
| `sf apex test` | 1 | src/commands/test.js:46 | code:1 |
| `sf data create` | 1 | src/lib/apex-runner.js:18 | code:1 |
| `sf data update failure` | 1 | src/lib/flow-rollback-runner.js:233 | code:1 |
| `sf sobject` | 1 | src/lib/soql-runner.js:12 | code:1 |
| `sf project` | 1 | src/lib/source-dirs.js:2 | code:1 |

## Resolved only through an alias (old spelling still works)

| Alias used | Current command | Count | Where |
|---|---|---|---|
| `deploy metadata` | `sf project deploy start` | 34 | docs/USAGE.md:216, docs/USAGE.md:804, docs/USAGE.md:2235, docs/USAGE.md:2249 |
| `limits api display` | `sf org list limits` | 3 | skills/sf-scratch-org/SKILL.md:185, skills/sf-scratch-org/evals/evals.json:13, src/lib/monitor-runner.js:55 |
| `project generate` | `sf template generate project` | 1 | src/commands/init.js:91 |

## Flags used that the installed command does not define

| Command | Flag | Where |
|---|---|---|
| `sf data delete bulk` | `--query` | src/lib/data-runner.js:173 |
| `sf project deploy validate` | `--smart` | skills/sf-deploy/SKILL.md:53 |
| `sf project deploy validate` | `--dry-run` | skills/sf-deploy/SKILL.md:53 |
| `sf project deploy start` | `--smart` | skills/sf-deploy/evals/evals.json:7 |

## Deprecated flags used

| Command | Flag | Where |
|---|---|---|

## Non-GA or just-in-time commands sfdt depends on

| Command | State | Plugin | Type | Count | Where |
|---|---|---|---|---|---|
| `sf logic run test` | beta | @salesforce/plugin-apex | core | 11 | docs/USAGE.md:363, docs/USAGE.md:372, skills/sfdt-cli/references/commands.md:83 |
| `sf code-analyzer run` | ga | @salesforce/plugin-code-analyzer | jit | 11 | docs/USAGE.md:420, scripts/quality/code-analyzer.sh:148, scripts/quality/code-analyzer.sh:171 |
| `sf code-analyzer rules` | ga | @salesforce/plugin-code-analyzer | jit | 5 | skills/sf-pmd-scan/SKILL.md:33, skills/sf-pmd-scan/SKILL.md:34, skills/sf-pmd-scan/SKILL.md:35 |
| `sf flow run test` | ga | @salesforce/plugin-flow | jit | 1 | src/lib/data/api-version-registry.json:170 |

## All resolved commands by use

| Command | State | Count (code/script/ci/skill/docs) | Flags used |
|---|---|---|---|
| `sf project deploy start` | ga | 34 (9/7/4/10/4) | --ignore-conflicts --json --manifest --metadata --post-destructive-changes --smart --source-dir --target-org --test-level --wait |
| `sf data query` | ga | 27 (16/3/0/5/3) | --json --output-file --query --result-format --target-org --use-tooling-api |
| `sf apex run test` | ga | 21 (6/10/4/0/1) | --class-names --code-coverage --json --result-format --target-org --test-level --wait |
| `sf org list` | ga | 21 (7/9/0/4/1) | --json --verbose |
| `sf project retrieve start` | ga | 21 (12/3/0/6/0) | --ignore-conflicts --json --manifest --metadata --output-dir --source-dir --target-org --verbose |
| `sf org display` | ga | 20 (13/2/0/3/2) | --json --target-org --verbose |
| `sf plugins install` | ga | 18 (5/2/0/3/8) |  |
| `sf api request rest` | ga | 13 (12/0/0/0/1) | --target-org |
| `sf apex run` | ga | 12 (7/0/0/5/0) | --file --json --target-org |
| `sf logic run test` | beta | 11 (7/0/0/1/2) | --help --target-org --wait |
| `sf code-analyzer run` | ga | 11 (0/3/0/7/1) | --config-file --output-file --rule-selector --target --workspace |
| `sf project deploy quick` | ga | 10 (2/3/0/4/1) | --job-id --target-org |
| `sf project deploy validate` | ga | 10 (1/3/0/3/3) | --dry-run --manifest --smart --source-dir --target-org --test-level --wait |
| `sf agent test run` | ga | 10 (7/0/0/1/2) | --api-name --json --target-org --wait |
| `sf org create scratch` | ga | 10 (2/1/4/3/0) | --alias --definition-file --duration-days --json --set-default --target-dev-hub --wait |
| `sf data export tree` | ga | 8 (5/0/0/2/1) | --json --output-dir --plan --query --target-org |
| `sf org delete scratch` | ga | 8 (1/1/4/2/0) | --json --no-prompt --target-org |
| `sf data import bulk` | ga | 7 (4/0/0/1/2) | --file --json --sobject --target-org --wait |
| `sf data import tree` | ga | 7 (4/0/0/3/0) | --json --plan --target-org |
| `sf org login sfdx-url` | ga | 6 (0/0/6/0/0) | --alias --set-default --set-default-dev-hub --sfdx-url-file --sfdx-url-stdin |
| `sf org login jwt` | ga | 6 (0/1/5/0/0) | --alias --client-id --instance-url --jwt-key-file --set-default --username |
| `sf org list metadata` | ga | 6 (4/0/0/1/1) | --json --metadata-type --target-org |
| `sf data update record` | ga | 6 (5/0/0/1/0) | --json --record-id --sobject --target-org --use-tooling-api --values |
| `sf data upsert bulk` | ga | 5 (3/0/0/1/1) | --external-id --file --json --sobject --target-org --wait |
| `sf data search` | ga | 5 (5/0/0/0/0) | --json --query --target-org |
| `sf project retrieve preview` | ga | 5 (2/1/0/2/0) | --json --target-org |
| `sf code-analyzer rules` | ga | 5 (0/0/0/5/0) | --rule-selector |
| `sf org list metadata-types` | ga | 4 (4/0/0/0/0) | --json --target-org |
| `sf project deploy report` | ga | 4 (0/3/0/1/0) | --job-id --json --target-org |
| `sf data delete bulk` | ga | 3 (1/0/0/1/1) | --file --json --query --sobject --target-org |
| `sf org login web` | ga | 3 (1/1/0/1/0) | --alias |
| `sf data create record` | ga | 3 (2/0/0/1/0) | --json --sobject --target-org --use-tooling-api --values |
| `sf org open` | ga | 3 (0/0/0/3/0) | --path --target-org |
| `sf org list limits` | ga | 3 (1/0/0/2/0) | --json --target-org |
| `sf org auth show-sfdx-auth-url` | ga | 3 (3/0/0/0/0) |  |
| `sf sobject list` | ga | 2 (1/0/0/0/1) | --json --sobject --target-org |
| `sf project generate manifest` | ga | 2 (0/2/0/0/0) | --name --output-dir --source-dir |
| `sf config get` | ga | 2 (1/1/0/0/0) | --json |
| `sf project deploy cancel` | ga | 2 (0/0/0/2/0) | --job-id --target-org |
| `sf project deploy preview` | ga | 2 (0/0/0/2/0) | --target-org |
| `sf org assign permset` | ga | 2 (0/0/0/2/0) | --name --on-behalf-of --target-org |
| `sf apex list log` | ga | 2 (2/0/0/0/0) | --json --target-org |
| `sf apex get log` | ga | 2 (2/0/0/0/0) | --json --log-id --target-org |
| `sf sobject describe` | ga | 2 (2/0/0/0/0) | --json --sobject --target-org |
| `sf version` | ga | 1 (0/0/0/1/0) |  |
| `sf org create user` | ga | 1 (0/0/0/1/0) | --definition-file --set-alias --target-org |
| `sf org generate password` | ga | 1 (0/0/0/1/0) | --target-org |
| `sf apex get test` | ga | 1 (0/0/0/1/0) | --code-coverage --result-format --target-org --test-run-id |
| `sf commands` | ga | 1 (1/0/0/0/0) |  |
| `sf template generate project` | ga | 1 (1/0/0/0/0) | --name |
| `sf project reset tracking` | ga | 1 (1/0/0/0/0) | --no-prompt --target-org |
| `sf data delete record` | ga | 1 (1/0/0/0/0) | --json --record-id --sobject --target-org --use-tooling-api |
| `sf flow run test` | ga | 1 (0/0/0/0/0) |  |
| `sf data bulk results` | ga | 1 (1/0/0/0/0) | --job-id |
| `sf apex trace list` | ga | 1 (1/0/0/0/0) |  |
| `sf config set` | ga | 1 (1/0/0/0/0) |  |

## Installed sf commands sfdt never references (by topic)

- **agent** (48): agent activate; agent adl create; agent adl delete; agent adl file add; agent adl file delete; agent adl file list; agent adl get; agent adl list; agent adl status; agent adl update; agent adl upload; agent create; agent deactivate; agent express-context create; agent express-context delete; agent express-context files; agent express-context get; agent express-context list; agent express-context status; agent express-context upload; agent generate agent-spec; agent generate authoring-bundle; agent generate template; agent generate test-spec; agent mcp asset afscript [preview]; agent mcp asset list [preview]; agent mcp asset replace [preview]; agent mcp create [preview]; agent mcp delete [preview]; agent mcp fetch [preview]; agent mcp get [preview]; agent mcp list [preview]; agent mcp update [preview]; agent preview; agent preview end; agent preview send; agent preview sessions; agent preview start; agent publish authoring-bundle; agent test create; agent test list; agent test results; agent test resume; agent test run-eval [beta]; agent trace delete; agent trace list; agent trace read; agent validate authoring-bundle
- **alias** (3): alias list; alias set; alias unset
- **apex** (4): apex get compile-status; apex tail log; apex trace create; apex trace delete
- **api** (1): api request graphql
- **autocomplete** (1): autocomplete
- **cmdt** (5): cmdt generate field; cmdt generate fromorg; cmdt generate object; cmdt generate record; cmdt generate records
- **code-analyzer** (2): code-analyzer ast-dump; code-analyzer config
- **community** (3): community create; community list template; community publish
- **config** (2): config list; config unset
- **data** (10): data create file; data delete resume; data export bulk; data export resume; data get record; data import resume; data resume; data update bulk; data update resume; data upsert resume
- **dev** (6): dev audit messages; dev convert messages; dev convert script; dev generate command; dev generate flag; dev generate plugin
- **devops** (26): devops pipeline create; devops pipeline get; devops pipeline list; devops pipeline project add; devops pipeline project delete; devops pipeline stage add; devops pipeline stage delete; devops pipeline stage update; devops pipeline update; devops project create; devops project list; devops project update; devops promote; devops promotion complete; devops promotion validate; devops request status; devops review create; devops stage branch add; devops stage branch delete; devops stage environment add; devops stage environment delete; devops work-item combine; devops work-item create; devops work-item list; devops work-item prepare; devops work-item update
- **doctor** (1): doctor
- **flow** (1): flow get test
- **force** (7): force data bulk delete; force data bulk status; force data bulk upsert; force lightning lwc test create; force lightning lwc test run; force lightning lwc test setup; force package push-upgrade list
- **help** (1): help
- **info** (1): info releasenotes display
- **lightning** (3): lightning dev app; lightning dev component; lightning dev site
- **logic** (1): logic get test [beta]
- **org** (25): org assign permsetlicense; org auth show-access-token; org auth show-user-password; org create agent-user; org create sandbox; org create shape; org create snapshot; org delete sandbox; org delete shape; org delete snapshot; org disable tracking; org display user; org enable tracking; org get snapshot; org list auth; org list shape; org list snapshot; org list sobject record-counts; org list users; org login access-token; org logout; org open agent; org refresh sandbox; org resume sandbox; org resume scratch
- **package** (25): package convert; package create; package delete; package install; package install report; package installed list; package list; package push-upgrade abort; package push-upgrade list; package push-upgrade report; package push-upgrade schedule; package uninstall; package uninstall report; package update; package version create; package version create list; package version create report; package version delete; package version displayancestry; package version displaydependencies; package version list; package version promote; package version report; package version retrieve; package version update
- **package1** (4): package1 version create; package1 version create get; package1 version display; package1 version list
- **plugins** (14): plugins; plugins add; plugins discover; plugins inspect; plugins link; plugins remove; plugins reset; plugins trust allowlist add; plugins trust allowlist list; plugins trust allowlist remove; plugins trust verify; plugins uninstall; plugins unlink; plugins update
- **project** (12): project convert mdapi; project convert source; project convert source-behavior [beta]; project delete source; project delete tracking; project deploy pipeline quick [beta]; project deploy pipeline report [beta]; project deploy pipeline resume [beta]; project deploy pipeline start [beta]; project deploy pipeline validate [beta]; project deploy resume; project list ignored
- **schema** (4): schema generate field; schema generate platformevent; schema generate sobject; schema generate tab
- **search** (1): search
- **template** (16): template generate analytics template; template generate apex class; template generate apex trigger; template generate digital-experience site [preview]; template generate flexipage [beta]; template generate lightning app; template generate lightning component; template generate lightning event; template generate lightning interface; template generate lightning test; template generate lightning-out; template generate static-resource; template generate ui-bundle; template generate ui-embedding; template generate visualforce component; template generate visualforce page
- **ui-bundle** (1): ui-bundle dev
- **update** (1): update
- **whatsnew** (1): whatsnew
- **which** (1): which
