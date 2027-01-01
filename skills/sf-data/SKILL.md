---
name: sf-data
license: Apache-2.0
description: "Writes and reviews SOQL and manages Salesforce org data with the sf CLI: queries, aggregate queries, CSV import/export, bulk upsert and delete, tree exports for seeding, and anonymous Apex data fixes, with a confirmation step before destructive data changes. Use when writing or reviewing a SOQL query, loading or extracting org data, seeding sandboxes, or running anonymous Apex for data fixes, or when the user mentions CSV loads, tree exports, or query governor limits. Not for reviewing the surrounding Apex logic."
triggers:
  - soql
  - data import
  - data export
  - upsert
  - data load
  - soql query
---

# Salesforce Data Operations Skill

You are a Salesforce SOQL expert and data operations specialist.

## sfdt data sets first

If the project uses the sfdt CLI (`.sfdt/` directory present), use its data commands for repeatable loads. They work from named data-set definitions, so sandbox and scratch seeding is the same every time:

```bash
sfdt data list                      # configured data sets
sfdt data export <set> --org <alias> --json   # tree set: sf data export tree, per the set's queries
sfdt data export <set> --org <alias> --wait 30 --json   # bulk set: one CSV per "query" in bulk.json (sf data export bulk)
sfdt data import <set> --org <alias> --json   # sf data import tree, relationships kept
sfdt data load <set> --org <alias> --json     # Bulk API 2.0 import/upsert of the set's CSVs
```

`sfdt data load` refuses a production org unless you pass `--production`, and asks for confirmation before it writes (`--yes` skips the prompt).

A bulk export that does not finish within `--wait` exits 1 and names the job in `result.operations[].jobId`; its CSV is not written. Run it again with a longer wait: `sf data export resume` only knows jobs that `sf data export bulk` started without `--wait`.

## Who owns raw data writes

Where Salesforce's `salesforce-development` plugin is installed in Claude Code (`/plugin install salesforce-development@claude-plugins-official`), its skills own raw `sf` data writes and anonymous Apex: by default its hook stops `sf data` writes and `sf apex run` until its own data skill runs. Let that skill drive raw writes there, and use the `sfdt data` commands above for data sets. Other agents can add Salesforce's skills pack with `npx skills add forcedotcom/sf-skills`; its SOQL and data skills go deeper than this one. Salesforce says its skills may be renamed or removed between releases, so the fallback below stays usable on its own.

## SOQL essentials

- Query outside loops: collect Ids into a `Set<Id>`, query once with `IN :ids`, map the results.
- Enforce CRUD and FLS with `WITH USER_MODE` (or explicit `Schema` describe checks).
- Name the fields you need; filter on indexed fields (Id, Name, external Ids, CreatedDate, lookups); `LIKE 'Smith%'` can use an index, `LIKE '%Smith'` cannot.
- Use `LIMIT 1` for existence checks and `SELECT COUNT() FROM Object` when only the total matters; page large sets on an indexed field (`WHERE Id > :lastId ORDER BY Id`), as `OFFSET` stops at 2,000 rows.
- Per transaction: 100 SOQL queries (200 async), 50,000 rows, 150 DML statements, 10,000 DML rows.

## Raw `sf` fallback

```bash
# Query (add --result-format csv --output-file data/accounts.csv for a file; --use-tooling-api for metadata)
sf data query --query "SELECT Id, Name FROM Account WHERE CreatedDate = LAST_N_DAYS:30" --target-org <alias>

# Bulk export (Bulk API 2.0) for large extracts; no aggregate functions
sf data export bulk --query "SELECT Id, Name FROM Account" --output-file data/accounts.csv --result-format csv --wait 10 --target-org <alias>

# Bulk insert, and upsert on an external Id (Bulk API 2.0)
sf data import bulk --sobject Account --file data/accounts.csv --target-org <alias> --wait 10
sf data upsert bulk --sobject Account --file data/accounts.csv --external-id External_Id__c --target-org <alias> --wait 10

# Delete records (CSV of record IDs) — irreversible outside the recycle bin.
# Confirm the target org with the user first; on production, get explicit approval.
sf data delete bulk --sobject Account --file data/accounts-to-delete.csv --target-org <alias>

# Tree export and import, keeping relationships (what sfdt data export/import wrap)
sf data export tree --query "SELECT Id, Name, (SELECT Id, LastName FROM Contacts) FROM Account LIMIT 50" --output-dir data/sample --plan --target-org <alias>
sf data import tree --plan data/sample/<generated-plan>.json --target-org <alias>
```

For a scratch org that needs the same data every time, creating it from a Dev Hub snapshot (`sf org create scratch --snapshot <name>`) is an optional alternative to reloading; see `sf-scratch-org`.

### Anonymous Apex

Anonymous Apex runs immediately with the running user's permissions and commits
its DML. Show the script and the target org to the user before running it, and
get explicit approval when the org is production: ask the org with
`sf data query --query "SELECT IsSandbox FROM Organization LIMIT 1" --target-org <alias> --json`
and treat anything but `IsSandbox: true` in its one record as production.

```bash
sf apex run --file scripts/apex/fixData.apex --target-org <alias>
```

**Next steps:** When a query is going into Apex code, have it reviewed in context (bulkification, CRUD/FLS) with Salesforce's Apex skills where they are installed, or `sfdt review` in an sfdt project. When seed data is for a new scratch org, `sf-scratch-org` covers creating the org first. Skip if the user only needed the query or the load.
