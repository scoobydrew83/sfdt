# Coverage: every catalogued feature and its verdict

One row per feature in the script-built catalog (426 features). "Verdict" is the final verdict after the independent checks.

| Feature id | Group | Family | Verdict |
|---|---|---|---|
| `cli:deploy` | deploy-core | sfdt deploy: smart delta deploy and guided manifest deploy | Upgrade |
| `script:core/deployment-assistant.sh` | deploy-core | sfdt deploy: smart delta deploy and guided manifest deploy | Upgrade |
| `script:core/deploy-manager.sh` | deploy-core | Environment-menu deployment manager (sfdt deploy --managed) | Remove |
| `cli:manifest` | deploy-core | package.xml from a git diff, manifest GUI pages and the shared type mapper | Upgrade |
| `gui:manifest-builder` | deploy-core | package.xml from a git diff, manifest GUI pages and the shared type mapper | Upgrade |
| `gui:manifests` | deploy-core | package.xml from a git diff, manifest GUI pages and the shared type mapper | Upgrade |
| `script:lib/metadata-parser.sh` | deploy-core | Bash twins of the JS mapper and git helpers | Merge |
| `script:lib/git-utils.sh` | deploy-core | Bash twins of the JS mapper and git helpers | Merge |
| `cli:pull` | deploy-core | sfdt pull: cache-based delta retrieve and pull menu | Upgrade |
| `gui:pull` | deploy-core | sfdt pull: cache-based delta retrieve and pull menu | Upgrade |
| `cli:drift` | deploy-core | Org drift detection (CLI, script, GUI page, Chrome tool) | Upgrade |
| `script:ops/drift.sh` | deploy-core | Org drift detection (CLI, script, GUI page, Chrome tool) | Upgrade |
| `gui:drift` | deploy-core | Org drift detection (CLI, script, GUI page, Chrome tool) | Upgrade |
| `chrome:drift-check` | deploy-core | Org drift detection (CLI, script, GUI page, Chrome tool) | Upgrade |
| `cli:compare` | deploy-core | Org-to-org and local-to-org metadata compare | Upgrade |
| `gui:compare` | deploy-core | Org-to-org and local-to-org metadata compare | Upgrade |
| `chrome:org-compare` | deploy-core | Org-to-org and local-to-org metadata compare | Upgrade |
| `cli:rollback` | deploy-core | sfdt rollback (redeploy an archived manifest) | Upgrade |
| `script:ops/rollback.sh` | deploy-core | sfdt rollback (redeploy an archived manifest) | Upgrade |
| `cli:ledger` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:ledger list` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:ledger show` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:ledger verify` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:ledger undo` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:history` | deploy-core | Change ledger (list, show, verify, undo) and run history | Keep |
| `cli:preflight` | deploy-core | Pre-deployment preflight checks | Upgrade |
| `script:ops/preflight.sh` | deploy-core | Pre-deployment preflight checks | Upgrade |
| `gui:preflight` | deploy-core | Pre-deployment preflight checks | Upgrade |
| `cli:smoke` | deploy-core | Post-deployment smoke tests | Merge |
| `script:ops/smoke.sh` | deploy-core | Post-deployment smoke tests | Merge |
| `cli:retrofit` | deploy-core | Retrofit: back-promote org changes to source and a target org | Upgrade |
| `gui:retrofit` | deploy-core | Retrofit: back-promote org changes to source and a target org | Upgrade |
| `chrome:flow-deploy` | deploy-core | Chrome: Flow deploy or rollback, and in-browser metadata retrieve and deploy | Upgrade |
| `chrome:metadata-retrieve` | deploy-core | Chrome: Flow deploy or rollback, and in-browser metadata retrieve and deploy | Upgrade |
| `chrome:deploy-status` | deploy-core | Chrome: Deployment Status panel and Flow comparison exporter | Keep |
| `chrome:comparison-exporter` | deploy-core | Chrome: Deployment Status panel and Flow comparison exporter | Keep |
| `skill:sf-deploy` | deploy-core | sf-deploy agent skill | Thin-wrap |
| `cli:release` | release-ci | Release command and GUI Release Hub | Upgrade |
| `gui:release` | release-ci | Release command and GUI Release Hub | Upgrade |
| `script:core/generate-release-manifest.sh` | release-ci | Bash release manifest generator | Merge |
| `cli:changelog` | release-ci | Changelog management | Keep |
| `cli:changelog generate` | release-ci | Changelog management | Keep |
| `cli:changelog release` | release-ci | Changelog management | Keep |
| `cli:changelog check` | release-ci | Changelog management | Keep |
| `script:lib/changelog-utils.sh` | release-ci | Changelog management | Keep |
| `cli:pr-description` | release-ci | AI pull-request description and Slack summary | Upgrade |
| `cli:pr` | release-ci | Pull-request comment helper | Upgrade |
| `cli:pr comment` | release-ci | Pull-request comment helper | Upgrade |
| `cli:review` | release-ci | AI review of the branch diff | Upgrade |
| `gui:review` | release-ci | AI review of the branch diff | Upgrade |
| `cli:explain` | release-ci | Deployment error explanation | Upgrade |
| `gui:explain` | release-ci | Deployment error explanation | Upgrade |
| `cli:notify` | release-ci | Notification dispatcher | Keep |
| `gui:notifications` | release-ci | Notification dispatcher | Keep |
| `cli:ci` | release-ci | CI pipeline generator and templates | Upgrade |
| `cli:ci init` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:azure-deploy.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:azure-monitor.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:azure-release.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:azure-scratch.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:bitbucket-deploy.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:bitbucket-monitor.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:bitbucket-release.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:bitbucket-scratch.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-deploy.action.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-deploy.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-monitor.action.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-monitor.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-release.action.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-release.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:github-scratch.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:gitlab-deploy.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:gitlab-monitor.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:gitlab-release.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `ci:gitlab-scratch.yml` | release-ci | CI pipeline generator and templates | Upgrade |
| `dist:action.yml` | release-ci | Composite GitHub Action | Keep |
| `dist:Dockerfile` | release-ci | sfdt Docker image | Upgrade |
| `dist:install.sh` | release-ci | Shell installer | Keep |
| `cli:test` | test-quality | Apex test run (sfdt test, enhanced runner, GUI Test Runs) | Thin-wrap |
| `script:core/enhanced-test-runner.sh` | test-quality | Apex test run (sfdt test, enhanced runner, GUI Test Runs) | Thin-wrap |
| `gui:tests` | test-quality | Apex test run (sfdt test, enhanced runner, GUI Test Runs) | Thin-wrap |
| `script:core/run-tests.sh` | test-quality | Legacy runner, grep test analyzer and placeholder test stubs | Remove |
| `script:quality/test-analyzer.sh` | test-quality | Legacy runner, grep test analyzer and placeholder test stubs | Remove |
| `script:quality/generate-test-stubs.sh` | test-quality | Legacy runner, grep test analyzer and placeholder test stubs | Remove |
| `cli:agent-test` | test-quality | Agentforce agent test CI gate (sfdt agent-test) | Upgrade |
| `gui:agent-test` | test-quality | Agentforce agent test CI gate (sfdt agent-test) | Upgrade |
| `cli:quality` | test-quality | Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans) | Thin-wrap |
| `script:quality/code-analyzer.sh` | test-quality | Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans) | Thin-wrap |
| `gui:quality` | test-quality | Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans) | Thin-wrap |
| `chrome:quality-results` | test-quality | Static analysis (sfdt quality, Code Analyzer wrapper, ApexGuru, readiness scans) | Thin-wrap |
| `cli:coverage` | test-quality | Apex coverage report and threshold gate | Keep |
| `gui:coverage` | test-quality | Apex coverage report and threshold gate | Keep |
| `chrome:apex-coverage` | test-quality | Apex coverage report and threshold gate | Keep |
| `flow-core:coverage` | test-quality | Apex coverage report and threshold gate | Keep |
| `chrome:apex-test-runner` | test-quality | Chrome extension Apex Test Runner | Defer |
| `cli:flow` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `cli:flow scan` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `cli:flow conflicts` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `chrome:flow-quality` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `chrome:flow-health-check` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `chrome:missing-descriptions` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `gui:flows` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:flow-quality` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:normalize` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:rules` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:scorer` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:types` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `flow-core:metadata-cleaner` | test-quality | Flow quality engine, org Flow scan, trigger conflicts and Flow Builder checks | Upgrade |
| `cli:scan` | test-quality | Org metadata inventory (sfdt scan) | Upgrade |
| `gui:scan` | test-quality | Org metadata inventory (sfdt scan) | Upgrade |
| `chrome:metadata-scan` | test-quality | Org metadata inventory (sfdt scan) | Upgrade |
| `cli:dependencies` | test-quality | Metadata dependency lookup and graph | Keep |
| `gui:dependency` | test-quality | Metadata dependency lookup and graph | Keep |
| `flow-core:dependencies` | test-quality | Metadata dependency lookup and graph | Keep |
| `flow-core:dependency-parsers` | test-quality | Metadata dependency lookup and graph | Keep |
| `cli:docs` | test-quality | Project documentation generator and ER diagram | Keep |
| `cli:docs generate` | test-quality | Project documentation generator and ER diagram | Keep |
| `cli:docs diagram` | test-quality | Project documentation generator and ER diagram | Keep |
| `gui:docs` | test-quality | Project documentation generator and ER diagram | Keep |
| `cli:versions` | test-quality | API version audit, upgrade advisor and version registry | Upgrade |
| `chrome:api-version-audit` | test-quality | API version audit, upgrade advisor and version registry | Upgrade |
| `skill:sf-test` | test-quality | sf-test, sf-pmd-scan and sf-flow-review agent skills | Thin-wrap |
| `skill:sf-pmd-scan` | test-quality | sf-test, sf-pmd-scan and sf-flow-review agent skills | Thin-wrap |
| `skill:sf-flow-review` | test-quality | sf-test, sf-pmd-scan and sf-flow-review agent skills | Thin-wrap |
| `skill:sf-lwc` | test-quality | sf-lwc and sf-apex-review agent skills | Keep |
| `skill:sf-apex-review` | test-quality | sf-lwc and sf-apex-review agent skills | Keep |
| `script:integration/run-integration-tests.sh` | test-quality | Scratch-org integration smoke script (maintainer tooling) | Keep |
| `cli:audit` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit all` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit audittrail` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit licenses` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit mfa` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit mfa-readiness` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit soap-logins` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit unused-apex` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit inactive-users` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit api-versions` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit inactive-flows` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit unused-permsets` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit connected-apps` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit field-descriptions` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit apex-unreferenced` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit lint-access` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit inactive-validations` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit inactive-workflows` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit lint-access-fields` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `gui:audit` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `flow-core:readiness-index` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `flow-core:health-findings` | org-health | Org audit: security, licence and hygiene checks | Upgrade |
| `cli:audit callermap` | org-health | Caller inventory probe (audit callermap) | Upgrade |
| `cli:monitor` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor all` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor limits` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor errors` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor health` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor org-info` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor deploy-history` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor deprecated-api` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor flow-errors` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor schedule` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `gui:monitor` | org-health | Org monitor: limits, failures, security score, deployments | Upgrade |
| `cli:monitor backup` | org-health | Full metadata backup (monitor backup) | Upgrade |
| `cli:field` | org-health | Field impact and field usage analysis | Keep |
| `cli:field impact` | org-health | Field impact and field usage analysis | Keep |
| `cli:field usage` | org-health | Field impact and field usage analysis | Keep |
| `chrome:field-impact` | org-health | Field impact and field usage analysis | Keep |
| `flow-core:field-impact` | org-health | Field impact and field usage analysis | Keep |
| `flow-core:field-usage-offline` | org-health | Field impact and field usage analysis | Keep |
| `flow-core:field-usage` | org-health | Field impact and field usage analysis | Keep |
| `flow-core:field-writes` | org-health | Field impact and field usage analysis | Keep |
| `cli:packages` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `cli:packages list` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `cli:packages compare` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `cli:packages note` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `gui:installed-packages` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `flow-core:packages` | org-health | Installed packages: inventory, notes and cross-org drift | Thin-wrap |
| `cli:permissions` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:permissions matrix` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:permissions drift` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:permissions grant` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:permissions revoke` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:permissions fix` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `flow-core:permissions` | org-health | Permissions: access matrix, repo drift and field grants | Keep |
| `cli:automation` | org-health | Automation state and on/off switches | Keep |
| `cli:automation list` | org-health | Automation state and on/off switches | Keep |
| `cli:automation enable` | org-health | Automation state and on/off switches | Keep |
| `cli:automation disable` | org-health | Automation state and on/off switches | Keep |
| `flow-core:automation` | org-health | Automation state and on/off switches | Keep |
| `chrome:org-health` | org-health | Chrome Org Health panel | Keep |
| `flow-core:org-health-checks` | org-health | Chrome Org Health panel | Keep |
| `chrome:org-limits` | org-health | Chrome Org Limits panel | Keep |
| `chrome:org-release-badge` | org-health | Org release and preview detection (badge and org-info) | Upgrade |
| `flow-core:org-release` | org-health | Org release and preview detection (badge and org-info) | Upgrade |
| `chrome:dependency-explorer` | org-health | Chrome Dependency Explorer | Keep |
| `skill:sf-org-audit` | org-health | Agent skill: project and org health audit | Upgrade |
| `cli:apex` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex trace` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex trace start` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex trace list` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex trace stop` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex logs` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex logs list` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex logs get` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex logs watch` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `cli:apex run` | data-dev | Apex trace flags, debug logs and Anonymous Apex (CLI) | Thin-wrap |
| `chrome:apex-anonymous` | data-dev | Chrome: Anonymous Apex, trace flags and debug log analyzer | Keep |
| `chrome:debug-log-viewer` | data-dev | Chrome: Anonymous Apex, trace flags and debug log analyzer | Keep |
| `chrome:trace-flags` | data-dev | Chrome: Anonymous Apex, trace flags and debug log analyzer | Keep |
| `cli:data` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:data list` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:data export` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:data import` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:data load` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:data delete` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `gui:data` | data-dev | Data sets: tree export and import, bulk load, bulk delete | Upgrade |
| `cli:scratch` | data-dev | Scratch org create, delete and list | Thin-wrap |
| `cli:scratch create` | data-dev | Scratch org create, delete and list | Thin-wrap |
| `cli:scratch delete` | data-dev | Scratch org create, delete and list | Thin-wrap |
| `cli:scratch list` | data-dev | Scratch org create, delete and list | Thin-wrap |
| `gui:scratch` | data-dev | Scratch org create, delete and list | Thin-wrap |
| `cli:scratch pool` | data-dev | Scratch org pool (fill and status) | Upgrade |
| `cli:scratch pool status` | data-dev | Scratch org pool (fill and status) | Upgrade |
| `cli:scratch pool fill` | data-dev | Scratch org pool (fill and status) | Upgrade |
| `cli:soql` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql search` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql describe` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql relationships` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql validate` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql plan` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql query` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `cli:soql sosl` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `gui:soql` | data-dev | SOQL and SOSL toolkit (CLI and GUI console) | Upgrade |
| `chrome:soql-runner` | data-dev | Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation | Upgrade |
| `chrome:saved-soql` | data-dev | Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation | Upgrade |
| `chrome:soql-nl-generate` | data-dev | Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation | Upgrade |
| `chrome:soql-bulk-delete` | data-dev | Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation | Upgrade |
| `chrome:schema-browser` | data-dev | Chrome: SOQL runner, saved queries, schema browser, bulk delete, AI query generation | Upgrade |
| `cli:record` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `cli:record get` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `cli:record edit` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `cli:record clone` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `flow-core:record-edit` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `chrome:inspect-record` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `chrome:context-menu-inspect` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `chrome:record-delete` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `chrome:show-api-names` | data-dev | Single-record read, edit and clone (CLI, shared model, Chrome inspector) | Upgrade |
| `cli:events` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `cli:events list` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `cli:events tail` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `cli:events publish` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `flow-core:streaming` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `chrome:event-monitor` | data-dev | Platform Events and Change Data Capture: list, tail, publish | Upgrade |
| `chrome:rest-explore` | data-dev | Chrome: REST and SOAP API explorers | Keep |
| `chrome:soap-explore` | data-dev | Chrome: REST and SOAP API explorers | Keep |
| `chrome:data-import` | data-dev | Chrome: paste-and-load data import | Keep |
| `chrome:field-creator` | data-dev | Chrome: bulk custom field creator | Keep |
| `chrome:api-name-generator` | data-dev | Flow Builder API name generator | Keep |
| `flow-core:api-name` | data-dev | Flow Builder API name generator | Keep |
| `flow-core:api-name-defaults` | data-dev | Flow Builder API name generator | Keep |
| `skill:sf-data` | data-dev | Agent skills: sf-data and sf-scratch-org | Thin-wrap |
| `skill:sf-scratch-org` | data-dev | Agent skills: sf-data and sf-scratch-org | Thin-wrap |
| `chrome:org-switcher` | browser-platform | Extension platform: MV3 shell, session-cookie auth, org switcher | Upgrade |
| `flow-core:storage` | browser-platform | Extension platform: MV3 shell, session-cookie auth, org switcher | Upgrade |
| `chrome:command-palette` | browser-platform | Command palette and Setup tabs | Keep |
| `chrome:setup-tabs` | browser-platform | Command palette and Setup tabs | Keep |
| `chrome:canvas-search` | browser-platform | Flow Builder canvas search and Flows list search | Keep |
| `chrome:flow-list-search` | browser-platform | Flow Builder canvas search and Flows list search | Keep |
| `chrome:flow-version-manager` | browser-platform | Flow Version Manager (bulk delete of versions) | Keep |
| `chrome:ai-assistant` | browser-platform | Flow AI assistant, prompt export and bridge AI passthrough | Keep |
| `chrome:export-for-prompt` | browser-platform | Flow AI assistant, prompt export and bridge AI passthrough | Keep |
| `bridge:ai` | browser-platform | Flow AI assistant, prompt export and bridge AI passthrough | Keep |
| `chrome:trigger-conflicts` | browser-platform | Trigger Conflicts panel and detector | Upgrade |
| `flow-core:trigger-conflicts` | browser-platform | Trigger Conflicts panel and detector | Upgrade |
| `chrome:flow-trigger-explorer-enhancer` | browser-platform | Flow Trigger Explorer Enhancer (cross-object triggered-flow list) | Merge |
| `chrome:scheduled-flow-explorer` | browser-platform | Scheduled Flow Explorer and Subflow Caller Graph | Keep |
| `flow-core:scheduled-calc` | browser-platform | Scheduled Flow Explorer and Subflow Caller Graph | Keep |
| `chrome:subflow-graph` | browser-platform | Scheduled Flow Explorer and Subflow Caller Graph | Keep |
| `flow-core:subflow-graph` | browser-platform | Scheduled Flow Explorer and Subflow Caller Graph | Keep |
| `flow-core:bridge-contract` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `bridge:ping` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `bridge:version` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `bridge:telemetry.snapshot` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `cli:extension` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `cli:extension stats` | browser-platform | Bridge contract, localhost transport, kill switch and local telemetry | Keep |
| `cli:extension install-host` | browser-platform | Native messaging host installer and fallback transport | Merge |
| `cli:extension uninstall-host` | browser-platform | Native messaging host installer and fallback transport | Merge |
| `cli:extension status` | browser-platform | Native messaging host installer and fallback transport | Merge |
| `bridge:deploy` | browser-platform | Bridge deploy and rollback (flow deploy and version activation) | Upgrade |
| `bridge:rollback` | browser-platform | Bridge deploy and rollback (flow deploy and version activation) | Upgrade |
| `bridge:quality` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:quality.results` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:drift` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:scan` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:compare` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:org-health` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:manifest.discover` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `bridge:manifest.render` | browser-platform | Bridge read-only passthroughs (quality, drift, scan, compare, org health, manifest) | Upgrade |
| `cli:mcp` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `cli:mcp start` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `cli:mcp cleanup` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `mcp:sfdt_get_parked_result` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `mcp:sfdt_logs` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `mcp:sfdt_history` | agent-surface | MCP server runtime, result parking, logs and history | Upgrade |
| `mcp:sfdt_preflight` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_manifest_from_git` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_validate` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_deploy` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_quick_deploy` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_rollback` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_retrofit` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_release` | agent-surface | MCP deploy, validate, rollback and release tools | Upgrade |
| `mcp:sfdt_drift` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_compare` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_scan` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_dependencies` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_field_impact` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_field_usage` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_packages_list` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_packages_compare` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_packages_note` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_api_versions` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_docs` | agent-surface | MCP metadata inventory, drift, impact and package tools | Keep |
| `mcp:sfdt_audit` | agent-surface | MCP org audit, monitor, notify and PR comment tools | Upgrade |
| `mcp:sfdt_monitor` | agent-surface | MCP org audit, monitor, notify and PR comment tools | Upgrade |
| `mcp:sfdt_notify` | agent-surface | MCP org audit, monitor, notify and PR comment tools | Upgrade |
| `mcp:sfdt_pr_comment` | agent-surface | MCP org audit, monitor, notify and PR comment tools | Upgrade |
| `mcp:sfdt_permissions_matrix` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_permissions_drift` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_permissions_grant` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_permissions_fix` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_automation_list` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_automation_set` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_ledger_list` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_ledger_undo` | agent-surface | MCP permissions, automation switch and undo ledger tools | Keep |
| `mcp:sfdt_events_list` | agent-surface | MCP platform event list, tail and publish tools | Upgrade |
| `mcp:sfdt_events_tail` | agent-surface | MCP platform event list, tail and publish tools | Upgrade |
| `mcp:sfdt_events_publish` | agent-surface | MCP platform event list, tail and publish tools | Upgrade |
| `mcp:sfdt_soql_search` | agent-surface | MCP SOQL search, describe, validate, plan and query tools | Keep |
| `mcp:sfdt_soql_describe` | agent-surface | MCP SOQL search, describe, validate, plan and query tools | Keep |
| `mcp:sfdt_soql_validate` | agent-surface | MCP SOQL search, describe, validate, plan and query tools | Keep |
| `mcp:sfdt_soql_plan` | agent-surface | MCP SOQL search, describe, validate, plan and query tools | Keep |
| `mcp:sfdt_soql_query` | agent-surface | MCP SOQL search, describe, validate, plan and query tools | Keep |
| `mcp:sfdt_record_get` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_record_edit` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_record_clone` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_data_export` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_data_import` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_data_load` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_data_delete` | agent-surface | MCP record get, edit, clone and data set tools | Upgrade |
| `mcp:sfdt_apex_logs` | agent-surface | MCP Apex logs, trace flags and anonymous Apex tools | Thin-wrap |
| `mcp:sfdt_apex_trace` | agent-surface | MCP Apex logs, trace flags and anonymous Apex tools | Thin-wrap |
| `mcp:sfdt_apex_run` | agent-surface | MCP Apex logs, trace flags and anonymous Apex tools | Thin-wrap |
| `mcp:sfdt_scratch_create` | agent-surface | MCP scratch org create, delete and pool tools | Keep |
| `mcp:sfdt_scratch_delete` | agent-surface | MCP scratch org create, delete and pool tools | Keep |
| `mcp:sfdt_scratch_pool` | agent-surface | MCP scratch org create, delete and pool tools | Keep |
| `mcp:sfdt_test` | agent-surface | MCP Apex test, coverage, quality and Flow scan tools | Upgrade |
| `mcp:sfdt_coverage` | agent-surface | MCP Apex test, coverage, quality and Flow scan tools | Upgrade |
| `mcp:sfdt_quality` | agent-surface | MCP Apex test, coverage, quality and Flow scan tools | Upgrade |
| `mcp:sfdt_flow_scan` | agent-surface | MCP Apex test, coverage, quality and Flow scan tools | Upgrade |
| `cli:ai` | agent-surface | sfdt ai prompt command | Keep |
| `cli:ai prompt` | agent-surface | sfdt ai prompt command | Keep |
| `flow-core:default-prompts` | agent-surface | Flow AI prompt library (flow-core) | Keep |
| `flow-core:prompts` | agent-surface | Flow AI prompt library (flow-core) | Keep |
| `cli:skills` | agent-surface | Skills export command and the sfdt-cli skill | Upgrade |
| `cli:skills export` | agent-surface | Skills export command and the sfdt-cli skill | Upgrade |
| `skill:sfdt-cli` | agent-surface | Skills export command and the sfdt-cli skill | Upgrade |
| `package:sfdt-devtools` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.refresh` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.searchCommands` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.runEntry` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.runArgs` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.copyCommand` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.openCommandDocs` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.pickOrg` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.setOrg` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.audit` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.monitor` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.backup` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.preflight` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.quality` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.docs` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.review` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.pr-description` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.manifest` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.changelog` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.notifySnapshot` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.clearDiagnostics` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.toggleCoverage` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.agentTest` | ide-platform | VS Code extension: command center, status views, native result rendering | Upgrade |
| `vscode:sfdt.runTestClass` | ide-platform | VS Code 'Run test class' CodeLens | Upgrade |
| `vscode:sfdt.deploy` | ide-platform | VS Code Smart Deploy (validate and review) and Quick Deploy | Upgrade |
| `vscode:sfdt.smartDeployPreview` | ide-platform | VS Code Smart Deploy (validate and review) and Quick Deploy | Upgrade |
| `vscode:sfdt.quickDeploy` | ide-platform | VS Code Smart Deploy (validate and review) and Quick Deploy | Upgrade |
| `cli:ui` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `gui:dashboard` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `gui:logs` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `gui:settings` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `package:@sfdt/gui` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `vscode:sfdt.openDashboard` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `vscode:sfdt.manifestBuilder` | ide-platform | Local dashboard shell (sfdt ui, GUI home, logs, settings, VS Code embed) | Upgrade |
| `cli:init` | ide-platform | sfdt init (project setup wizard) | Upgrade |
| `vscode:sfdt.init` | ide-platform | sfdt init (project setup wizard) | Upgrade |
| `cli:config` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:config set` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:config get` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:feature-flags` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:feature-flags list` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:feature-flags disable` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:feature-flags enable` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:feature-flags clear` | ide-platform | sfdt config get/set and the feature-flags kill switch | Keep |
| `cli:doctor` | ide-platform | sfdt doctor (environment and extension-stack diagnosis) | Upgrade |
| `vscode:sfdt.doctor` | ide-platform | sfdt doctor (environment and extension-stack diagnosis) | Upgrade |
| `vscode:sfdt.checkCli` | ide-platform | sfdt doctor (environment and extension-stack diagnosis) | Upgrade |
| `cli:version` | ide-platform | CLI binary, version, update, shell completion and shared shell library | Upgrade |
| `cli:update` | ide-platform | CLI binary, version, update, shell completion and shared shell library | Upgrade |
| `cli:completion` | ide-platform | CLI binary, version, update, shell completion and shared shell library | Upgrade |
| `package:@sfdt/cli` | ide-platform | CLI binary, version, update, shell completion and shared shell library | Upgrade |
| `script:utils/shared.sh` | ide-platform | CLI binary, version, update, shell completion and shared shell library | Upgrade |
| `package:@sfdt/plugin` | ide-platform | @sfdt/plugin (sf sfdt <command>) | Keep |
| `cli:plugin` | ide-platform | Bespoke sfdt plugin system (plugin create and loader) | Defer |
| `cli:plugin create` | ide-platform | Bespoke sfdt plugin system (plugin create and loader) | Defer |
| `flow-core:index` | ide-platform | @sfdt/flow-core (shared pure-TypeScript core, public npm package) | Upgrade |
| `package:@sfdt/flow-core` | ide-platform | @sfdt/flow-core (shared pure-TypeScript core, public npm package) | Upgrade |
| `package:@sfdt/extension` | ide-platform | @sfdt/extension workspace (Chrome MV3 build) | Upgrade |
| `package:@sfdt/host` | ide-platform | @sfdt/host workspace (native messaging host) | Merge |
| `package:@sfdt/trailhead-client` | ide-platform | @sfdt/trailhead-client workspace (public Trailhead profile client) | Keep |

Covered: 426 of 426. Missing: none. In more than one verdict: none.
