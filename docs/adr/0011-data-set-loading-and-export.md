# 0011. How data sets are loaded, and why export is not gated

## Status

Accepted. Recorded on 2026-12-24 from comments in the code.

## Context

`sfdt data` works on data sets: folders below `data.dir`. `sf data import tree` tops out in the low thousands of records and
cannot upsert. `sf data import bulk` has no mapping flag and matches CSV headers to field API names verbatim.

## Decision

**Bulk loads.** A data set that needs more records or an upsert has a `bulk.json`:

```json
{ "operations": [
  { "sobject": "Account", "file": "accounts.csv", "operation": "insert" },
  { "sobject": "Contact", "file": "contacts.csv", "operation": "upsert", "externalId": "External_Id__c",
    "fieldMap": { "Company Name": "Name", "email": "Email" } }
] }
```

`fieldMap` rewrites only the header row, into a copy below `.mapped/`, and that copy is loaded. Users do not edit exported CSVs.

**Export.** The MCP tool `sfdt_data_export` needs no `confirmExecution`: it runs SOQL and writes files below the data folder, and
changes nothing in the org. The set name is validated where it enters and again in `dataSetDir()`. A committed `data.dir` that leads
outside the project is refused by `config-trust.js`.

**Bulk export.** An operation of `bulk.json` may carry a `query`; `sfdt data export` writes its records to the operation's `file`
with `sf data export bulk`. sf opens the output path itself and follows links, so the file, its `.partial` and the folders on the
way are checked before sf gets the path, and sf writes to `<file>.partial`, which replaces the file only after sf reported a record
count. A wait that ends before the job does makes sf fail with the job id in its message, and without a wait sf exits 0 with a job
id and no file: both are an error that names the job, never a success, and sfdt always passes a wait of at least a minute.

## Consequences

- Deleting stays with `sfdt data delete`, which has its own confirmation; `bulk.json` does not accept it.
- If export ever writes outside the data folder or to the org, it must be gated.

## Governs

- `src/lib/data-runner.js`
- `src/lib/command-policy.js`
- `src/lib/config-trust.js`
