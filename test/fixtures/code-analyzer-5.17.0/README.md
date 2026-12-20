# Code Analyzer 5.17.0 fixtures

`run-results.json` is the JSON results format (`sf code-analyzer run --output-file x.json`)
of `@salesforce/plugin-code-analyzer` 5.17.0, whose results writer is
`@salesforce/code-analyzer-core` 0.54.0 (`dist/output-formats/results/json-run-results-format.js`:
`runDir`, `violationCounts`, `versions`, `violations[]` with `rule`, `engine`,
`severity`, `tags`, `primaryLocationIndex`, `locations[]` relative to `runDir`, `message`,
`resources`). It was written from that source: the plugin installs on first use, which this
build does not do. Rule names and severities are real (pmd and flow rules of 5.17.0); paths
and messages are placeholders.
