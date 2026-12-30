---
name: sf-org-audit
license: Apache-2.0
description: Runs a whole-project health audit of a Salesforce DX codebase — Apex inventory, test coverage gaps, trigger patterns, flow inventory, LWC count, CI/CD status — and produces a prioritized remediation report, delegating deep dives to the review skills. Use when the user asks for a health check, audit, project analysis, technical-debt assessment, or "how bad is this org/codebase", where a whole-project view is needed. Not for reviewing a single class or flow (sf-flow-review for a flow).
triggers:
  - org audit
  - project audit
  - health check
  - code audit
  - full review
  - analyze project
  - project analysis
---

# Salesforce Project Health Audit Skill

Performs a health audit of a Salesforce DX project, phase by phase. Paths below use `force-app/main/default`; substitute the `packageDirectories` from `sfdx-project.json`.

## Fast path — native sfdt commands

For a live-org diagnosis, prefer the built-in commands (each emits `--json` and
writes a snapshot the dashboard/VS Code extension read):

```bash
sfdt audit all --org <alias> --json      # the 18 checks listed below
sfdt monitor all --org <alias> --json    # the 9 monitoring checks listed below
sfdt docs generate --ai                  # objects/Apex/flows docs + ER diagram
```

`sfdt audit all` runs 18 checks: `audittrail`, `licenses`, `mfa`, `mfa-readiness`,
`soap-logins`, `oauth-flows`, `unused-apex`, `inactive-users`, `api-versions`,
`inactive-flows`, `unused-permsets`, `connected-apps`, `field-descriptions`,
`apex-unreferenced`, `lint-access`, `inactive-validations`, `inactive-workflows`
and `lint-access-fields`. Run one with `sfdt audit <check> --org <alias> --json`.

`sfdt audit callermap --org <alias> --json` is separate from `audit all`: it lists the clients that
call the org's APIs and marks the ones an API retirement affects. Give its `conclusion` and the
`missing` list of each source with the result; it covers only the log history the org still has and
the days `sfdt audit archive` stored.

`sfdt audit archive --org <alias> --json` stores the API usage logs, Setup Audit Trail rows and Security
Health Check score of the last days in `logs/evidence-archive/` and compares them with a committed
baseline. It is meant for a daily job (`sfdt ci init --type archive`). The stored files are personal
data: do not commit or paste them.

`sfdt monitor all` runs 9 checks: `limits`, `errors`, `health`, `org-info`,
`deploy-history`, `deprecated-api`, `flow-errors`, `apex-compile` and `record-counts`
(`sfdt monitor <check>` runs one). The last two report `ok` or `warn`, never `fail`:

- `apex-compile`: the Apex classes and triggers that do not compile, or compile with warnings (`sf apex get compile-status`, API 68.0 or later).
- `record-counts`: objects of at least 10,000 records that grew 25% or more since the previous monitor snapshot of the same org (both thresholds are set under `monitoring` in `.sfdt/config.json`), plus the objects over 200,000 records; counts are approximate (`sf org list sobject record-counts`).

`sfdt monitor backup --org <alias>` retrieves the metadata the org lists into a new
folder below the backup folder (`monitoring.backupDir` in `.sfdt/config.json`,
`monitoring-backup` by default). It is not one of the checks of this audit: run it
when the user wants a copy. The copy can be partial: the command reports `warn`, and
still exits 0, when files were written but it could not confirm every component;
its findings give the reasons.
With `--commit` the backup also becomes a commit on the branch `sfdt-backup/<org>`,
with a list of the components added, changed and deleted since the last one; `--push`
pushes that branch and `--notify` sends the list. The branch holds the configuration
of the org for everyone who can read the repository: ask before you push it.

Use the source-tree phases below for static analysis when an org connection is
unavailable, or to complement the live audit.

## Phase 1: Project Structure Discovery

```bash
# Count metadata by type
echo "=== Apex Classes ===" && find force-app -name "*.cls" | wc -l
echo "=== Test Classes ===" && grep -rl "@isTest" force-app --include="*.cls" | wc -l
echo "=== Triggers ===" && find force-app -name "*.trigger" | wc -l
echo "=== Flows ===" && find force-app -name "*.flow-meta.xml" | wc -l
echo "=== LWC Components ===" && find force-app -name "*.js-meta.xml" | wc -l
echo "=== Custom Objects ===" && find force-app -name "*.object-meta.xml" | wc -l
echo "=== Permission Sets ===" && find force-app -name "*.permissionset-meta.xml" | wc -l

# Check for trigger framework
find force-app -name "TriggerHandler.cls" -o -name "*TriggerHandler*" | head -5

# Check for test data factory
find force-app -name "*TestData*" -o -name "*TestFactory*" | head -5

# Check CI/CD
ls .github/workflows/ 2>/dev/null || echo "No GitHub Actions workflows"

# Check for PMD config
find . -name "pmd-ruleset.xml" -o -name ".pmdruleset.xml" | head -3

# Flow inventory: active flows by type, and free-form canvas (vs auto-layout)
grep -rh "<processType>" force-app --include="*.flow-meta.xml" | sort | uniq -c | sort -rn
grep -rl "FREE_FORM_CANVAS" force-app --include="*.flow-meta.xml" | wc -l
# Largest flows by element count
grep -c "<name>" force-app/main/default/flows/*.flow-meta.xml 2>/dev/null | sort -t: -k2 -rn | head -10
```

## Phase 2: Anti-Pattern Detection

Salesforce Code Analyzer v5 finds these with real rules (SOQL and DML in loops,
hardcoded IDs, empty catch blocks, test classes without asserts). PMD needs Java;
see `sf-pmd-scan` for setup and selectors. In an sfdt project, `sfdt quality`
runs Code Analyzer with the project's config; `--output-file` writes the findings.

```bash
sfdt quality --output-file logs/audit-code-analyzer.json   # sfdt projects
sf code-analyzer run --workspace force-app \
  --rule-selector Recommended:Performance --rule-selector Recommended:ErrorProne \
  --rule-selector Recommended:BestPractices \
  --output-file docs/scans/audit-apex.json

# Logic in triggers (high — triggers should be 1-3 lines)
wc -l force-app/main/default/triggers/*.trigger 2>/dev/null | sort -rn | head -10
```

**Fallback without Java or Python** (no Code Analyzer engine can run): these greps
approximate the rules and miss or over-report; say so in the report.

```bash
# SOQL in loops (critical)
grep -rn "for(" force-app --include="*.cls" --include="*.trigger" -A 5 | grep -B 3 "SELECT"

# DML in loops (critical)
grep -rn "for(" force-app --include="*.cls" --include="*.trigger" -A 5 | grep -B 3 -E "(insert|update|delete|upsert) "

# Hardcoded IDs (critical)
grep -rn "'[a-zA-Z0-9]\{15,18\}'" force-app --include="*.cls" --include="*.trigger"

# Empty catch blocks (high)
grep -rn "catch.*{" force-app --include="*.cls" -A 1 | grep -B 1 "^--$\|^}"

# Test classes without assertions (medium) — covers legacy System.assert* and modern Assert class
grep -rL "System.assert\|Assert\." \
  $(grep -rl "@isTest" force-app --include="*.cls") 2>/dev/null

# Missing @testSetup (medium)
echo "Test classes:" && grep -rl "@isTest" force-app --include="*.cls" | wc -l
echo "With @testSetup:" && grep -rl "@testSetup" force-app --include="*.cls" | wc -l
```

## Phase 3: Flow Analysis

Code Analyzer's Flow engine (needs Python) has rules such as `DbInLoop`,
`HardcodedId` and `MissingFaultHandler`; `sf-flow-review` covers single flows.

```bash
sf code-analyzer run --workspace force-app --rule-selector flow \
  --output-file docs/scans/audit-flows.json
```

**Fallback without Java or Python:**

```bash
# Missing fault paths on DML elements
grep -rL "<faultConnector>" \
  $(grep -rl "<recordCreates>\|<recordUpdates>\|<recordDeletes>" \
    force-app --include="*.flow-meta.xml") 2>/dev/null | head -20
```

## Phase 4: CI/CD Assessment

Check `.github/workflows/` for:
- Automated test execution on PRs
- Code Analyzer / PMD static analysis gates
- Scratch org deployment validation
- Code coverage threshold enforcement

## Phase 5: Security Review

```bash
# CRUD/FLS, sharing and injection rules (PMD needs Java)
sf code-analyzer run --workspace force-app --rule-selector Recommended:Security \
  --output-file docs/scans/audit-security.json

```

**Fallback without Java or Python:**

```bash
# without sharing (review for security)
grep -rn "without sharing" force-app --include="*.cls" | grep -v "//"

# Classes without sharing declaration (implicit = no sharing)
grep -rL "with sharing\|without sharing\|inherited sharing" \
  force-app/main/default/classes/*.cls 2>/dev/null | grep -v Test

# Apex without CRUD/FLS / USER_MODE / SECURITY_ENFORCED
grep -rL "WITH USER_MODE\|WITH SECURITY_ENFORCED\|isAccessible\|isCreateable\|isUpdateable" \
  force-app/main/default/classes/*.cls 2>/dev/null | grep -v Test | head -20
```

## Audit Report Format

Produce this structured report after completing all phases:

```json
{
  "audit_date": "YYYY-MM-DD",
  "summary": {
    "overall_health": "GOOD | FAIR | POOR",
    "apex_classes": 0,
    "test_classes": 0,
    "test_ratio": "0%",
    "triggers": 0,
    "flows": 0,
    "lwc_components": 0,
    "has_trigger_framework": false,
    "has_test_data_factory": false,
    "has_cicd": false
  },
  "critical_findings": [],
  "high_findings": [],
  "medium_findings": [],
  "architecture_assessment": {
    "trigger_framework": "MISSING | PARTIAL | IMPLEMENTED",
    "separation_of_concerns": "POOR | FAIR | GOOD",
    "bulkification": "NEEDS_WORK | FAIR | GOOD",
    "security_checks": "MISSING | PARTIAL | GOOD",
    "test_strategy": "POOR | FAIR | GOOD",
    "cicd_maturity": "NONE | BASIC | ADVANCED"
  },
  "immediate_actions": [],
  "short_term_actions": [],
  "long_term_actions": []
}
```

**Next steps:** Work the remediation report top-down: an Apex review of flagged classes (Salesforce's Apex skills where they are installed, or `sfdt review` in an sfdt project), `sf-flow-review` for flagged flows, `sf-test` for coverage gaps, and `sf-pmd-scan` to add a CI quality gate. Skip if the user only wanted the report.
