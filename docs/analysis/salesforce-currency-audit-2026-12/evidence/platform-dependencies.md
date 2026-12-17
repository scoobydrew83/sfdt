# Salesforce platform dependencies in sfdt (mechanical)

## API endpoints referenced (non-test code)

| Endpoint | Refs | Areas | Example |
|---|---|---|---|
| `/services/data` | 11 | extension:6 packages/flow-core:2 src/lib:3 | extension/features/api-version-audit.ts:9 |
| `/sobjects` | 10 | extension:5 gui:1 src/lib:4 | extension/features/data-import.ts:154 |
| `/services/data/${apiVersion` | 7 | src/lib:7 | src/lib/events-runner.js:133 |
| `/sobjects/${encodeURIComponent` | 6 | extension:2 src/lib:4 | extension/features/export-for-prompt.ts:139 |
| `/sobjects/{x}/{x}` | 6 | extension:5 src/lib:1 | extension/features/inspect-record.ts:788 |
| `/graphql` | 6 | extension:1 packages/trailhead-client:4 src/lib:1 | extension/features/soql-runner.ts:542 |
| `/services/data/{v}/sobjects/{x}/{x}` | 5 | extension:5 | extension/features/inspect-record.ts:788 |
| `/services/data/{v}/sobjects` | 4 | extension:4 | extension/features/data-import.ts:154 |
| `/services/data/{v}/sobjects/{x}/describe` | 4 | extension:4 | extension/features/data-import.ts:164 |
| `/connect` | 4 | packages/flow-core:3 src/lib:1 | packages/flow-core/src/streaming.ts:3 |
| `/services/data/{v}/tooling/sobjects/TraceFlag` | 3 | extension:3 | extension/features/apex-anonymous.ts:275 |
| `/services/data/{v}/tooling/sobjects/ApexLog` | 3 | extension:3 | extension/features/apex-anonymous.ts:308 |
| `/sobjects/{x}/describe` | 3 | extension:3 | extension/features/data-import.ts:164 |
| `/services/data/{v}/query` | 3 | extension:3 | extension/features/event-monitor.ts:115 |
| `/search` | 3 | extension:2 src/lib:1 | extension/features/soql-runner.ts:513 |
| `/tooling/query` | 3 | extension:3 | extension/features/soql-runner.ts:597 |
| `/limits` | 3 | extension:3 | extension/lib/salesforce-api.ts:683 |
| `/services/oauth2/userinfo` | 2 | extension:2 | extension/features/apex-anonymous.ts:229 |
| `/services/data/{v}/chatter/users/me` | 2 | extension:2 | extension/features/apex-anonymous.ts:236 |
| `/services/data/{v}/tooling/sobjects/DebugLevel` | 2 | extension:2 | extension/features/apex-anonymous.ts:251 |
| `/tooling/sobjects/DebugLevel` | 2 | extension:2 | extension/features/apex-anonymous.ts:251 |
| `/tooling/sobjects/TraceFlag` | 2 | extension:2 | extension/features/apex-anonymous.ts:282 |
| `/tooling/sobjects/ApexLog/{x}/Body` | 2 | extension:2 | extension/features/apex-anonymous.ts:308 |
| `/services/data/{v}/sobjects/${encodeURIComponent` | 2 | extension:2 | extension/features/export-for-prompt.ts:139 |
| `/sobjects/FieldPermissions` | 2 | extension:1 src/lib:1 | extension/features/field-creator.ts:820 |
| `/tooling/sobjects` | 2 | extension:2 | extension/features/soql-bulk-delete.ts:286 |
| `/services/data/{v}/tooling/query` | 2 | extension:2 | extension/features/soql-runner.ts:622 |
| `/cometd/${this.apiVersion.replace` | 2 | packages/flow-core:2 | packages/flow-core/src/streaming.ts:111 |
| `/tooling/sobjects/ApexClass` | 2 | src/lib:2 | src/lib/events-runner.js:114 |
| `/services/data/{v}/tooling/executeAnonymous` | 1 | extension:1 | extension/features/apex-anonymous.ts:214 |
| `/tooling/executeAnonymous` | 1 | extension:1 | extension/features/apex-anonymous.ts:214 |
| `/tooling/sobjects/TraceFlag/{x}` | 1 | extension:1 | extension/features/apex-anonymous.ts:275 |
| `/services/data/{v}/tooling/runTestsAsynchronous` | 1 | extension:1 | extension/features/apex-test-runner.ts:173 |
| `/tooling/runTestsAsynchronous` | 1 | extension:1 | extension/features/apex-test-runner.ts:173 |
| `/tooling/sobjects/ApexLog/{x}` | 1 | extension:1 | extension/features/debug-log-viewer.ts:31 |
| `/services/data/{v}/sobjects/FieldPermissions` | 1 | extension:1 | extension/features/field-creator.ts:820 |
| `/services/data/{v}/tooling/sobjects/CustomField` | 1 | extension:1 | extension/features/field-creator.ts:896 |
| `/tooling/sobjects/CustomField` | 1 | extension:1 | extension/features/field-creator.ts:896 |
| `/services/data/{v}/tooling/search` | 1 | extension:1 | extension/features/field-impact.ts:129 |
| `/tooling/search` | 1 | extension:1 | extension/features/field-impact.ts:129 |
| `/services/data/{v}/sobjects/{x}` | 1 | extension:1 | extension/features/inspect-record.ts:946 |
| `/sobjects/{x}` | 1 | extension:1 | extension/features/inspect-record.ts:946 |
| `/services/data/{v}` | 1 | extension:1 | extension/features/rest-explore.ts:108 |
| `/services/data/{v}/sobjects/Account/describe` | 1 | extension:1 | extension/features/rest-explore.ts:109 |
| `/sobjects/Account/describe` | 1 | extension:1 | extension/features/rest-explore.ts:109 |
| `/services/data/{v}/limits/recordCount` | 1 | extension:1 | extension/features/schema-browser.ts:65 |
| `/limits/recordCount` | 1 | extension:1 | extension/features/schema-browser.ts:65 |
| `/sobjects/{x}/describe/layouts/{x}` | 1 | extension:1 | extension/features/show-api-names.ts:335 |
| `/services/data/{v}{x}/{x}/{x}` | 1 | extension:1 | extension/features/soql-bulk-delete.ts:287 |
| `/services/data/{v}/search` | 1 | extension:1 | extension/features/soql-runner.ts:513 |
| `/services/data/{v}/graphql` | 1 | extension:1 | extension/features/soql-runner.ts:542 |
| `/services/data/{v}/tooling/sobjects` | 1 | extension:1 | extension/lib/describe-cache.ts:150 |
| `/services/data/{v}/tooling/sobjects/{x}` | 1 | extension:1 | extension/lib/describe-cache.ts:176 |
| `/tooling/sobjects/{x}/describe` | 1 | extension:1 | extension/lib/describe-cache.ts:176 |
| `/services/Soap/m/v{N}` | 1 | extension:1 | extension/lib/salesforce-api.ts:548 |
| `/services/Soap/c` | 1 | extension:1 | extension/lib/salesforce-api.ts:553 |
| `/services/Soap/u` | 1 | extension:1 | extension/lib/salesforce-api.ts:559 |
| `/services/Soap/s` | 1 | extension:1 | extension/lib/salesforce-api.ts:565 |
| `/services/Soap/m` | 1 | extension:1 | extension/lib/salesforce-api.ts:570 |
| `/services/Soap/T` | 1 | extension:1 | extension/lib/salesforce-api.ts:575 |
| `/services/data/{v}/query/01gxx-2000` | 1 | extension:1 | extension/lib/salesforce-api.ts:676 |
| `/services/data/{v}/limits` | 1 | extension:1 | extension/lib/salesforce-api.ts:683 |
| `/services/data/v{V}/apexguru/validate` | 1 | src/lib:1 | src/lib/apexguru-runner.js:16 |
| `/services/data/v{V}/apexguru/request` | 1 | src/lib:1 | src/lib/apexguru-runner.js:17 |
| `/services/data/v{V}/apexguru/request/{id}` | 1 | src/lib:1 | src/lib/apexguru-runner.js:18 |
| `/services/data/v{x}/apexguru` | 1 | src/lib:1 | src/lib/apexguru-runner.js:42 |
| `/actions/outputs` | 1 | src/lib:1 | src/lib/prompts.js:436 |
| `/services/data/v{x}/query` | 1 | src/lib:1 | src/lib/soql-runner.js:362 |

## sObjects / Tooling objects queried (FROM ...)

| Object | Refs | Areas | Example |
|---|---|---|---|
| Account | 24 | extension:4 gui:1 skills:17 src/lib:2 | extension/features/soap-explore.ts:54 |
| Flow | 12 | extension:8 packages/flow-core:1 src/lib:3 | extension/features/api-version-audit.ts:57 |
| ApexClass | 10 | extension:3 scripts:2 skills:1 src/lib:4 | extension/features/api-version-audit.ts:55 |
| MetadataComponentDependency | 10 | packages/flow-core:7 src/lib:3 | packages/flow-core/src/dependencies.ts:81 |
| FlowDefinition | 8 | extension:3 packages/flow-core:2 src/lib:3 | extension/features/scheduled-flow-explorer.ts:69 |
| User | 7 | extension:3 src/lib:4 | extension/features/org-health-checks.ts:97 |
| TraceFlag | 6 | extension:4 src/lib:2 | extension/features/apex-anonymous.ts:100 |
| DebugLevel | 5 | extension:4 src/lib:1 | extension/features/apex-anonymous.ts:90 |
| ApexCodeCoverageAggregate | 4 | extension:2 src/commands:1 src/lib:1 | extension/features/code-coverage.ts:69 |
| Organization | 4 | extension:2 scripts:1 src/lib:1 | extension/features/org-health.ts:154 |
| FieldPermissions | 4 | packages/flow-core:2 src/lib:2 | packages/flow-core/src/permissions.ts:24 |
| ApexLog | 3 | extension:3 | extension/features/apex-anonymous.ts:108 |
| ApexTrigger | 3 | extension:1 packages/flow-core:1 src/lib:1 | extension/features/api-version-audit.ts:56 |
| LightningComponentBundle | 3 | extension:1 src/lib:2 | extension/features/api-version-audit.ts:60 |
| AuraDefinitionBundle | 3 | extension:1 src/lib:2 | extension/features/api-version-audit.ts:64 |
| ApexOrgWideCoverage | 3 | extension:2 src/commands:1 | extension/features/code-coverage.ts:66 |
| DeployRequest | 3 | extension:2 src/lib:1 | extension/features/deploy-status.ts:78 |
| EntityDefinition | 3 | extension:1 packages/flow-core:2 | extension/features/export-for-prompt.ts:145 |
| PermissionSet | 3 | extension:1 src/lib:2 | extension/features/field-creator.ts:119 |
| ValidationRule | 3 | extension:1 packages/flow-core:1 src/lib:1 | extension/features/soql-templates.ts:31 |
| CustomField | 3 | packages/flow-core:2 src/lib:1 | packages/flow-core/src/field-impact.ts:391 |
| Contacts | 3 | skills:2 src/commands:1 | skills/sf-data/SKILL.md:62 |
| TwoFactorMethodsInfo | 3 | src/lib:3 | src/lib/audit-runner.js:331 |
| UserLicense | 2 | extension:1 src/lib:1 | extension/features/org-health-checks.ts:109 |
| LoginHistory | 2 | extension:1 src/lib:1 | extension/features/soql-templates.ts:37 |
| SetupAuditTrail | 2 | extension:1 src/lib:1 | extension/features/soql-templates.ts:43 |
| RecordType | 2 | extension:1 skills:1 | extension/features/soql-templates.ts:67 |
| WorkflowRule | 2 | packages/flow-core:1 src/lib:1 | packages/flow-core/src/automation.ts:150 |
| WorkflowFieldUpdate | 2 | packages/flow-core:2 | packages/flow-core/src/field-impact.ts:453 |
| ObjectPermissions | 2 | packages/flow-core:1 src/lib:1 | packages/flow-core/src/permissions.ts:104 |
| PermissionSetAssignment | 2 | packages/flow-core:1 src/lib:1 | packages/flow-core/src/permissions.ts:127 |
| PermissionSetGroupComponent | 2 | packages/flow-core:1 src/lib:1 | packages/flow-core/src/permissions.ts:141 |
| Contact | 2 | skills:2 | skills/sf-data/SKILL.md:24 |
| ApexTestRunResult | 1 | extension:1 | extension/features/apex-test-runner.ts:193 |
| ApexTestResult | 1 | extension:1 | extension/features/apex-test-runner.ts:205 |
| FlowDefinitionView | 1 | extension:1 | extension/features/flow-trigger-explorer-enhancer.ts:148 |
| CustomObject | 1 | extension:1 | extension/features/schema-browser.ts:82 |
| TenantUsageEntitlement | 1 | extension:1 | extension/features/soql-templates.ts:49 |
| THE | 1 | extension:1 | extension/scripts/ui-audit.mjs:20 |
| DuplicateRule | 1 | packages/flow-core:1 | packages/flow-core/src/automation.ts:148 |
| InstalledSubscriberPackage | 1 | packages/flow-core:1 | packages/flow-core/src/packages.ts:63 |
| PlatformEventChannel | 1 | packages/flow-core:1 | packages/flow-core/src/streaming.ts:300 |
| PlatformEventChannelMember | 1 | packages/flow-core:1 | packages/flow-core/src/streaming.ts:306 |
| VALIDATION | 1 | scripts:1 | scripts/core/deployment-assistant.sh:1633 |
| Credit__c | 1 | skills:1 | skills/sf-apex-review/SKILL.md:109 |
| Object | 1 | skills:1 | skills/sf-data/SKILL.md:171 |
| ConnectedApplication | 1 | src/lib:1 | src/lib/audit-runner.js:757 |
| Case | 1 | src/lib:1 | src/lib/mcp-server.js:953 |
| AsyncApexJob | 1 | src/lib:1 | src/lib/monitor-runner.js:116 |
| SecurityHealthCheck | 1 | src/lib:1 | src/lib/monitor-runner.js:143 |
| EventLogFile | 1 | src/lib:1 | src/lib/monitor-runner.js:257 |
| FlowInterview | 1 | src/lib:1 | src/lib/monitor-runner.js:283 |

## API version literals

| File:line | Version |
|---|---|
| packages/flow-core/src/flow-quality.ts:27 | 62.0 |
| packages/flow-core/src/flow-quality.ts:41 | 62.0 |
| scripts/core/deployment-assistant.sh:961 | 62.0 |
| scripts/core/deployment-assistant.sh:1209 | 62.0 |
| scripts/core/generate-release-manifest.sh:484 | 63.0 |
| scripts/core/generate-release-manifest.sh:486 | 63.0 |
| scripts/core/generate-release-manifest.sh:544 | 63.0 |
| scripts/core/generate-release-manifest.sh:546 | 63.0 |
| scripts/quality/generate-test-stubs.sh:99 | 65.0 |
| skills/sf-lwc/SKILL.md:38 | 66.0 |
| src/commands/compare.js:66 | 63.0 |
| src/commands/manifest.js:36 | 63.0 |
| src/lib/apexguru-runner.js:36 | 64.0 |
| src/lib/audit-runner.js:59 | 31.0 |
| src/lib/audit-runner.js:437 | 31.0 |
| src/lib/bridge/routes.js:512 | 63.0 |
| src/lib/data/api-version-registry.json:44 | 61.0 |
| src/lib/data/api-version-registry.json:53 | 61.0 |
| src/lib/data/api-version-registry.json:107 | 63.0 |
| src/lib/data/api-version-registry.json:163 | 65.0 |
| src/lib/gui-server/index.js:1703 | 63.0 |
| src/lib/gui-server/index.js:1900 | 63.0 |
| src/lib/gui-server/index.js:2711 | 63.0 |
| src/lib/gui-server/index.js:2720 | 63.0 |
| src/lib/gui-server/index.js:2751 | 63.0 |
| src/lib/gui-server/index.js:2794 | 63.0 |
| src/lib/metadata-mapper.js:178 | 63.0 |
| src/lib/metadata-mapper.js:181 | 63.0 |
| src/lib/org-session.js:159 | 62.0 |
| src/lib/smart-deploy.js:343 | 63.0 |
| src/lib/soql-runner.js:35 | 64.0 |
