# Research: Agentforce developer tooling

As of 2026-12-16. 55 claims. Collection status: partial. Collection was cut short by a usage limit after five sub-topics; the installed-tool captures in `../evidence/` cover the command surface in full.

Each claim carries the maturity label used by its source, a confidence rating, and how the evidence was obtained. `fetched-page`, `installed-binary` and `package-source` are strong evidence; `search-snippet-only` is weak and is never used on its own to support a remove or defer verdict.

### agentforce-dev-001: plugin-agent bundled in sf CLI: version and command count

- **Claim:** The stable Salesforce CLI (@salesforce/cli 2.161.16, December 9 2026) bundles @salesforce/plugin-agent 2.4.1 as a core plugin exposing 49 `sf agent ...` commands (activate, create, deactivate, preview + start/send/end/sessions, generate agent-spec/authoring-bundle/template/test-spec, validate and publish authoring-bundle, test create/list/run/run-eval/results/resume, trace list/read/delete, adl x10, express-context x7, mcp x9). npm latest is 2.5.3 (2026-12-11) with 50 commands.
- **Maturity:** GA (plugin-agent 2.4.1 published 2026-11-25; bundled in CLI 2.161.16 (2026-12-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** plugin-agent 2.0.0+ requires Node >= 22 (breaking change 2026-07-30). Commands need an org with Agentforce enabled.
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent test run (@salesforce/plugin-agent) - Start an agent test in your org."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent (package-registry) — ""2.5.3": "2026-12-11T08:53:00.543Z""

### agentforce-dev-002: Maturity state of each sf agent command group (installed manifest)

- **Claim:** In the oclif manifest of the installed plugin-agent 2.4.1, every `sf agent` command is state GA except `agent test run-eval` (state "beta") and all nine `agent mcp ...` commands (state "preview"). The `agent adl` and `agent express-context` commands carry no beta/preview state flag in the manifest, although the CLI release notes of June 10 2026 describe `agent adl` as Developer Preview.
- **Maturity:** GA (plugin-agent 2.4.1 (2026-11-25)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Manifest state and release-note wording disagree for `agent adl` (manifest: no state flag; release notes: Developer Preview). No later release note promoting adl to GA was found.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — ""state": "beta" ... "state": "preview""
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "The `agent adl` commands are in Developer Preview."

### agentforce-dev-003: sf agent test run: syntax and flags

- **Claim:** `sf agent test run` takes --target-org/-o (required), --api-name/-n (API name of the agent test, i.e. the AiEvaluationDefinition or AiTestingDefinition component), --wait/-w <minutes> (minimum 1, no default), --result-format <json|human|junit|tap> (default human), --output-dir/-d, --test-runner <agentforce-studio|testing-center>, --verbose, --api-version, plus global --json. With --json, --api-name is mandatory (no interactive prompt).
- **Maturity:** GA (GA with Agentforce DX testing commands (Feb 2025); --verbose Aug 27 2025; --test-runner mid-2026) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Requires an agent test already created in the org (via `sf agent test create`, Testing Center UI or metadata deploy).
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "flags: --target-org* --api-version --api-name --wait --result-format=<json|human|junit|tap> --output-dir --test-runner=<agentforce-studio|testing-center> --verbose"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (source-code) — "wait: Flags.duration({ char: 'w', unit: 'minutes', min: 1,"

### agentforce-dev-004: sf agent test run: exit codes do NOT reflect assertion failures

- **Claim:** `sf agent test run --wait` (and `agent test resume`) exits 0 when the run completes even if test cases FAIL their assertions. Exit code 1 is set only when a legacy (Testing Center) test case has status ERROR (execution error); 2 = test definition not found; 4 = API/network failure starting or polling. For Agentforce Studio (AiTestingDefinition) runs the exit code is never set to 1 by results. A CI gate that relies on the exit code alone therefore passes failing agent tests.
- **Maturity:** GA (Error codes standardized in CLI 2.130.9 (April 8, 2026); behaviour present in plugin-agent 2.4.1) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** makes-product-stale
- **Limits:** Applies to plugin-agent 2.4.1 (stable) and 2.5.3 (latest). The audited wrapper documents the exit code as "the reliable signal"; that is only true for execution errors, not test failures - pass/fail must be computed from the JSON result.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "Test assertion failures are business logic and should not affect exit code"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "'Failed (1)': 'Tests encountered execution errors (test cases with ERROR status when using --wait).'"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We standardized the error codes that `agent` commands throw when they run into issues."

### agentforce-dev-005: sf agent test run: --wait timeout returns IN_PROGRESS with exit 0

- **Claim:** When the client-side --wait elapses before the run finishes, `sf agent test run` and `sf agent test resume` do not fail: they print a resume hint and return `{ status: "IN_PROGRESS", runId }` (exit code 0). The run continues server-side and results are fetched later with `sf agent test resume --job-id <id>` or `sf agent test results --job-id <id>`.
- **Maturity:** GA (plugin-agent 2.0.4 (2026-08-19)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** makes-product-stale
- **Limits:** A wrapper that treats exit 0 as pass will report a timed-out (unfinished) run as green unless it checks result.status === "COMPLETED".
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "report in-progress status when agent test run --wait times out"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "return { status: 'IN_PROGRESS', runId: response.runId };"

### agentforce-dev-006: sf agent test run: async default and polling behaviour

- **Claim:** Without --wait the command only starts the run (returns `{status:"NEW", runId}`) and prints the `sf agent test resume --job-id` command. With --wait it polls the run status every 1000 ms by default (override with env var SF_AGENT_TEST_POLLING_FREQUENCY_MS) until the status is terminal (legacy: "completed"; Agentforce Studio: SUCCESS, FAILED or TERMINATED). Run ids are cached locally so `agent test resume --use-most-recent` works.
- **Maturity:** GA (present in @salesforce/agents 2.6.0 bundled with CLI 2.161.16) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** Agentforce Studio runner rejects a start while another run is in progress (error "a test run is already in progress").
- **Source:** https://registry.npmjs.org/@salesforce/agents/-/agents-2.6.0.tgz (installed-binary) — "const frequency = kit_1.env.getNumber('SF_AGENT_TEST_POLLING_FREQUENCY_MS', 1000);"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "By default, this command starts the agent test in your org, but it doesn't wait for the test to finish."

### agentforce-dev-007: sf agent test result formats (json, human, junit, tap)

- **Claim:** `sf agent test run|resume|results` and `agent test run-eval` render results as human tables (default), JSON, JUnit XML or TAP via --result-format; --output-dir writes the formatted results to a file instead of the terminal (only when the run completed). Since plugin-agent 2.1.0 (2026-09-01) the human format also shows per-test-case inputs, latency and token usage.
- **Maturity:** GA (junit/tap since early 2025; latency and token usage in human output since plugin-agent 2.1.0 (2026-09-01)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "options: ['json', 'human', 'junit', 'tap'], default: 'human',"
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "render latency and token usage in agent test results human format"

### agentforce-dev-008: Two agent test runners: Testing Center (AiEvaluationDefinition) vs Agentforce Studio / NGT (AiTestingDefinition)

- **Claim:** The CLI now supports two server-side test runners selected by --test-runner or auto-detected from the test definition type: "testing-center" uses AiEvaluationDefinition metadata and the /einstein/ai-evaluations/runs Connect endpoints (called "legacy" in CLI help), while "agentforce-studio" uses the next-generation-testing (NGT) AiTestingDefinition metadata and /einstein/ai-testing/runs endpoints. `agent test create` defaults to the legacy AiEvaluationDefinition unless --test-runner agentforce-studio is given.
- **Maturity:** GA (--test-runner on test create: plugin-agent 1.41.0 (2026-06-02); on generate test-spec: 1.43.0 (2026-06-25), CLI 2.142.7 (July 8, 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** makes-product-stale
- **Limits:** AiTestingDefinition is not listed in the Winter '27 (API 68) Metadata API Developer Guide table of contents; it is registered in source-deploy-retrieve (CLI 2.133.4, May 6 2026). The audited wrapper describes --spec only as an AiEvaluationDefinition name.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "'agentforce-studio' uses AiTestingDefinition metadata. 'testing-center' uses AiEvaluationDefinition metadata."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Generate a next-generation agent test spec which is based on the AiTestingDefinition metadata type with the new `--test-runner` flag"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "By default, the legacy AiEvaluationDefinition is created; use --test-runner agentforce-studio to author an AiTestingDefinition (NGT) instead."

### agentforce-dev-009: Agent test result JSON shapes (legacy vs Agentforce Studio)

- **Claim:** The two runners return different result shapes. Legacy/Testing Center: `{status, subjectName, testCases:[{status, inputs:{utterance}, generatedData, testResults:[{name, result: PASS|FAILURE, actualValue, expectedValue, score, metricLabel, metricExplainability}]}]}`. Agentforce Studio: `{status, testCases:[{testNumber, subjectResponse (JSON string), testScorerResults:[{scorerName, scorerResponse (JSON string with status, expectedValue, actualValue, reasoning)}]}]}`. Scorer status is compared case-insensitively since plugin-agent 2.2.1.
- **Maturity:** GA (Studio shape handled from mid-2026; case-insensitive comparison plugin-agent 2.2.1 (2026-09-09)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** makes-product-stale
- **Limits:** The audited wrapper compares scorer status with strict === "PASS"; the CLI itself moved to case-insensitive comparison, so mixed-case statuses would be mis-graded.
- **Source:** https://registry.npmjs.org/@salesforce/agents/-/agents-2.6.0.tgz (installed-binary) — "subjectResponse: string; testNumber: number; testScorerResults: TestScorerResult[];"
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "compare Agentforce Studio scorer status case-insensitively"

### agentforce-dev-010: sf agent test run-eval (Beta): spec-driven evaluation without a saved test

- **Claim:** `sf agent test run-eval --spec <yaml|json>` (Beta) runs evaluations directly from a local YAML test spec or JSON payload (also from stdin) against an agent via the Einstein Evaluation API, without first creating a test definition in the org. Flags: --api-name, --result-format json|human|junit|tap, --batch-size (max 5 tests per request), --no-normalize. It supports "more than 8 evaluator types" (subagent routing, action invocation, string/numeric assertions, semantic similarity, LLM quality ratings). Exit code 1 only on execution errors.
- **Maturity:** Beta (CLI 2.135.7 (May 20, 2026); briefly promoted to GA in plugin-agent 1.37.0 then reverted to beta in 1.40.0 (2026-05-12); still beta in 2.5.3) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** new-opportunity
- **Limits:** Beta. Requires the agent to have been published at least once. Max batch size 5. Test failures do not change the exit code; results are in the JSON/JUnit output.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Agentforce DX) (Beta) Run rich evaluation tests against an Agentforce agent with the new `agent test run-eval` command."
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "revert run-eval command to beta state"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "This command supports more than 8 evaluator types, including subagent routing assertions, action invocation checks, string/numeric assertions, semantic similarity scoring, and LLM-based quality ratings."

### agentforce-dev-011: sf agent test conversation ephemeral: conversation-level tests with simulated users

- **Claim:** plugin-agent 2.5.0 (2026-12-04) adds `sf agent test conversation ephemeral --spec <yaml>`, which runs conversation-level (multi-turn) tests from a local spec with `testScope: CONVERSATION_LEVEL` without saving a suite in the org. Each test case has a `conversationGoal` pursued by a simulated user persona (DEFAULT, FRUSTRATED, DISTRACTED, ACCENT) and scorers task_resolution, acceptance_criteria, topic_sequence_match, action_sequence_match. It supports JUnit output and targets either a published agent or a draft Agentforce Builder project. It is not in the stable CLI 2.161.16 (which bundles plugin-agent 2.4.1).
- **Maturity:** GA (plugin-agent 2.5.0 (2026-12-04); manifest state has no beta/preview flag; not yet in stable CLI as of 2026-12-16) · **Confidence:** high · **Evidence:** package-source
- **Bearing on sfdt:** new-opportunity
- **Limits:** Up to 10 test cases per run (org limit may be higher) and 30 turns per conversation. Only in plugin-agent >= 2.5.0 (CLI nightly / next releases), not the December 9 2026 stable CLI. Manifest marks it GA but no release-note announcement was found.
- **Source:** https://raw.githubusercontent.com/salesforcecli/plugin-agent/main/CHANGELOG.md (changelog) — "add agent test conversation ephemeral @W-24861403@"
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.5.3.tgz (source-code) — "A run can have up to 10 test cases, or more if your org has a higher limit, and up to 30 turns per conversation (`maxTurns`)."

### agentforce-dev-012: sf agent generate test-spec and sf agent test create

- **Claim:** `sf agent generate test-spec` interactively builds a YAML test spec from the agent metadata in the local DX project (not the org), or converts an existing AiEvaluationDefinition / AiTestingDefinition XML back to YAML with --from-definition. `sf agent test create --spec <yaml> --api-name <name>` deploys it as an agent test to the org and retrieves the metadata; --preview writes the metadata without deploying; --force-overwrite replaces an existing test.
- **Maturity:** GA (GA Feb 2025 (Agentforce DX testing); NGT support June-July 2026) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** `generate test-spec` is interactive only (no flags to supply test cases non-interactively); default output file specs/<AGENT>-testSpec.yaml (legacy) or specs/<AGENT>-ngtTestSpec.yaml (Agentforce Studio).
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "This command uses the metadata components in your DX project when prompting for information, such as the agent API name; it doesn't look in your org."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent test create ... flags: --api-name --spec --target-org* --api-version --preview --force-overwrite --test-runner=<agentforce-studio|testing-center>"

### agentforce-dev-013: Agent test spec YAML schema (legacy Testing Center)

- **Claim:** A legacy test spec YAML has name, description, subjectType: AGENT, subjectName, optional subjectVersion and testCases[]. Each test case has utterance, expectedTopic, expectedActions[], expectedOutcome, optional metrics (completeness, coherence, conciseness, output_latency_milliseconds), contextVariables[{name,value}], conversationHistory[{role,message,topic}] and customEvaluations (string_comparison / numeric_comparison with operator, actual as JSONPath reference, expected).
- **Maturity:** GA (custom evaluations in generate test-spec: CLI 2.100.4 (Aug 6, 2025); conversation history: CLI 2.101.5 (Aug 13, 2025)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** adoptable-dependency
- **Limits:** none found
- **Source:** https://registry.npmjs.org/@salesforce/agents/-/agents-2.6.0.tgz (installed-binary) — "exports.metric = ['completeness', 'coherence', 'conciseness', 'output_latency_milliseconds'];"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Custom evaluations test an agent response for specific strings or numbers."

### agentforce-dev-014: Agentforce Studio (NGT) scorer catalog, including prompt-template tests

- **Claim:** The next-generation test spec (AiTestingDefinition) uses named scorers: topic_sequence_match, action_sequence_match, agent_handoff_match (pass/fail); bot_response_rating and response_match (LLM pass/fail); coherence, conciseness, factuality, completeness (LLM 0-100); task_resolution (LLM 0-5, needs conversation history); output_latency_milliseconds (numeric). NGT specs can target subjectType AGENT or PROMPT, i.e. prompt templates can be tested with response_match and the quality scorers.
- **Maturity:** GA (@salesforce/agents PROMPT subject support added Aug-Sept 2026 (agents PR #353)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** new-opportunity
- **Limits:** Scorer names and grades come from the CLI library source, not from published help docs; server may accept additional scorers.
- **Source:** https://registry.npmjs.org/@salesforce/agents/-/agents-2.6.0.tgz (installed-binary) — "response_match: { needsExpected: true, grade: 'LLM_PASS_FAIL', supportedSubjects: ['AGENT', 'PROMPT'] },"
- **Source:** https://raw.githubusercontent.com/forcedotcom/agents/main/CHANGELOG.md (changelog) — "add PROMPT subject support for NGT (Agentforce Studio) test creation"

### agentforce-dev-015: sf agent preview (interactive) with simulated/live modes and Apex debug

- **Claim:** `sf agent preview` opens an interactive terminal chat with either a local Agent Script authoring bundle (--authoring-bundle; simulated mode by default, or --use-live-actions to run real Apex/Flows/prompt templates in the org) or an activated published agent (--api-name). --apex-debug enables Apex debug logging/Replay Debugger support, --output-dir saves transcripts and API responses (default ./temp/agent-preview), and --context-variables / --context-variables-json seed session variables.
- **Maturity:** GA (Agent Script preview GA Feb 18, 2026 (CLI 2.123.1); --context-variables July 8, 2026; --context-variables-json plugin-agent 2.2.0 (2026-09-08)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** A published agent must be active before it can be previewed. Since Feb 2026 a specially configured connected app is no longer required.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "This command is the CLI-equivalent of the Preview panel in your org's Agentforce Builder UI."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Pre-populate session variables on a live preview session with the new `--context-variables` flag of the `agent preview` and `agent preview start` commands."

### agentforce-dev-016: Programmatic agent preview: sf agent preview start / send / sessions / end

- **Claim:** Four non-interactive commands let scripts or coding agents drive an agent conversation: `agent preview start` (returns a session id; with --authoring-bundle one of --simulate-actions or --use-live-actions is mandatory), `agent preview send --utterance`, `agent preview sessions`, and `agent preview end` (returns trace location; --all ends every session). JSON output includes agentApiName, sessionId, timestamp and sessionType.
- **Maturity:** GA (Beta Feb 18, 2026 (CLI 2.123.1); GA April 1, 2026 (CLI 2.129.8)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Published agents always use live actions. Sessions and traces are cached under the local DX project (.sfdx/agents).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Generally Available) The commands to preview an agent programmatically, without starting an interactive session, are now generally available."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "you're now required to specify either simulated or live mode"

### agentforce-dev-017: sf agent trace list / read / delete (local preview session traces)

- **Claim:** Every agent preview conversation (interactive or programmatic) records trace files in the local DX project. `sf agent trace list` lists them (--agent, --session-id, --since), `sf agent trace read --session-id` prints a per-turn summary, a detail drill-down by --dimension actions|grounding|routing|errors (optionally --turn N), or raw JSON, and `sf agent trace delete` prunes them (--older-than, --no-prompt).
- **Maturity:** GA (CLI 2.135.7 (May 20, 2026); plugin-agent 1.38.0 (2026-05-08)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Traces cover preview sessions only (developer-initiated), not production conversations; those live in Data Cloud session tracing / Agentforce Observability.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "When you run an agent preview conversation (either interactive or programmatic), trace files are automatically recorded and saved in your local DX project."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent trace read ... flags: --session-id* --format=<summary|detail|raw> --dimension=<actions|grounding|routing|errors> --turn"

### agentforce-dev-018: Authoring-bundle lifecycle commands: generate agent-spec, generate / validate / publish authoring-bundle

- **Claim:** The recommended pro-code flow is: `sf agent generate agent-spec` (optional LLM-generated YAML spec) -> `sf agent generate authoring-bundle` (creates aiAuthoringBundles/<name>/<name>.agent + .bundle-meta.xml; --no-spec gives boilerplate; needs an org because an LLM generates the script) -> `sf agent validate authoring-bundle` (compiles the Agent Script and lists syntax errors) -> `sf agent publish authoring-bundle` (compiles, publishes, creates Bot/BotVersion/GenAi* metadata, retrieves it back unless --skip-retrieve, then deploys the AiAuthoringBundle).
- **Maturity:** GA (Beta Dec 10, 2025 (CLI 2.115.15); GA Feb 18, 2026 (CLI 2.123.1); --skip-retrieve Feb 11, 2026; --verbose/--concise May 2026; --source-type Bot plugin-agent 2.3.0 (2026-11-10)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Publishing is a server-side compile + metadata generation step, not a plain metadata deploy: a deploy tool that only pushes the .agent file does not by itself create a committed agent version unless the bundle metadata has a target (see AiAuthoringBundle claim).
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "we're happy to announce the generally availability of Agentforce DX to build hybrid reasoning Salesforce agents that use Agent Script."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "it's published to the org, which in turn creates new associated metadata (Bot, BotVersion, GenAiX), or new versions of the metadata if the agent already exists."

### agentforce-dev-019: sf agent create (spec-based, non-Agent-Script agents) is discouraged

- **Claim:** `sf agent create --spec` still exists and is GA, but its help text says it creates an agent that does not use Agent Script and that Salesforce generally does not recommend this workflow; the recommended path is the generate/validate/publish authoring-bundle commands.
- **Maturity:** GA (help text as of plugin-agent 2.4.1 (2026-11-25)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** none found
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "We generally don't recommend you use this workflow to create an agent."

### agentforce-dev-020: sf agent activate / deactivate with version selection and JSON output

- **Claim:** `sf agent activate --api-name <agent> --version <n>` activates a specific agent version (n = the vN of the BotVersion); only one version can be active at a time; with --json and no --version the latest version is activated. `sf agent deactivate --api-name` deactivates. Both support --json.
- **Maturity:** GA (commands: CLI 2.101.5 (Aug 13, 2025); --version and --json: CLI 2.128.5 (March 25, 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** new-opportunity
- **Limits:** Activation is an org state change outside Metadata API deploy; a deployment tool must call it (or the UI) after deploying an agent.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Specify the version of an agent you want to activate with the new `--version` flag of `agent activate`."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "A published agent must be active before you can preview it with the "agent preview" CLI command or VS Code."

### agentforce-dev-021: sf agent generate template (BotTemplate for 2GP packaging)

- **Claim:** `sf agent generate template --agent-file <Bot xml> --agent-version <n> --source-org <namespaced scratch org>` generates BotTemplate and GenAiPlannerBundle files so an agent template can be shipped in a second-generation managed package. Its help warns that it does not work for agents created from an Agent Script file.
- **Maturity:** GA (--source-org required and --output-dir added in CLI 2.129.8 (April 1, 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** none
- **Limits:** Agent Script agents cannot currently be packaged as agent templates with this command.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "WARNING: This command doesn't work for agents that were created from an Agent Script file."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "you must now use the new `--source-org` flag to specify the username or alias of the namespaced scratch org that contains the agent"

### agentforce-dev-022: sf agent adl (Agentforce Data Library management)

- **Claim:** Ten `sf agent adl` commands (create, delete, get, list, status, update, upload, file add/delete/list) create and manage Agentforce Data Libraries of source type SFDRIVE (file upload), KNOWLEDGE or RETRIEVER from the CLI; creating an SFDRIVE library provisions the Data Cloud pipeline (DLO, DMO, search index, retriever).
- **Maturity:** DeveloperPreview (CLI 2.138.6 (June 10, 2026); plugin-agent 1.42.0 (2026-06-03)) · **Confidence:** medium · **Evidence:** installed-binary
- **Bearing on sfdt:** none
- **Limits:** Requires Data Cloud. Release notes say Developer Preview; the installed manifest carries no preview flag, so current maturity is ambiguous.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "**NOTE**: The `agent adl` commands are in Developer Preview."
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "For SFDRIVE libraries, creation provisions the full Data Cloud pipeline (DLO → DMO → SearchIndex → Retriever)."

### agentforce-dev-023: sf agent express-context (Agentforce Express Context libraries)

- **Claim:** Seven `sf agent express-context` commands (create, delete, files, get, list, status, upload) appeared in plugin-agent 2.4.1 (2026-11-25). `create` builds an Express Context library from up to 50 files (100 MB each), waits for indexing (polls every 2 s up to 10 min) and adds a retriever action to a subagent in a local Agent Script authoring bundle.
- **Maturity:** GA (plugin-agent 2.4.1 (2026-11-25), first stable CLI carrying it: 2.160/2.161 (December 2026); no release-note announcement found) · **Confidence:** medium · **Evidence:** installed-binary
- **Bearing on sfdt:** none
- **Limits:** Manifest shows no beta/preview state but there is no CLI release note or help article confirming GA; treat the maturity label as unconfirmed. Max 50 files, 100 MB each.
- **Source:** https://registry.npmjs.org/@salesforce/plugin-agent/-/plugin-agent-2.4.1.tgz (installed-binary) — "Creates an Express Context (AEC) library for one subagent of a local authoring bundle"
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent express-context create (@salesforce/plugin-agent) - Create an Agentforce Express Context library from files"

### agentforce-dev-024: sf agent mcp (register external MCP servers in the API Catalog)

- **Claim:** Nine `sf agent mcp` commands (create, delete, fetch, get, list, update, asset list, asset replace, asset afscript) register external MCP servers in the org API Catalog (auth type OAUTH or NO_AUTH), discover/allowlist their tools, prompts and resources, and (asset afscript, added in plugin-agent 2.4.0 on 2026-11-16) print or insert the Agent Script action blocks for MCP tools into a subagent of a local authoring bundle.
- **Maturity:** DeveloperPreview (CLI 2.142.7 (July 8, 2026); asset afscript plugin-agent 2.4.0 (2026-11-16); still state "preview" in 2.5.3) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** new-opportunity
- **Limits:** Developer preview. `asset afscript` is not read-only: it also assigns MCP runtime permissions.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "**NOTE**: The `agent mcp` CLI commands are in developer preview."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "sf agent mcp create [PREVIEW] (@salesforce/plugin-agent) - Create an MCP server in the API Catalog."

### agentforce-dev-025: Supporting commands outside plugin-agent: org create agent-user, org open agent, template generate project --template agent

- **Claim:** Agentforce DX also relies on `sf org create agent-user` (creates the default agent user with required profile/permission sets), `sf org open agent --api-name|--authoring-bundle [--version]` (opens Agentforce Builder; `org open authoring-bundle` was deprecated in May 2026), and `sf template generate project --template agent` (scaffolds a DX project with a sample Agent Script agent, Apex, Flow, prompt template and permission sets).
- **Maturity:** GA (org create agent-user and --template agent: CLI 2.129.8 (April 1, 2026); org open agent --authoring-bundle: CLI 2.133.4 (May 6, 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** none found
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Easily create the default Salesforce user that is used to run an agent in your org with the new `org create agent-user` CLI command."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "We also deprecated the `org open authoring-bundle` command."

### agentforce-dev-026: sf project retrieve start --root-type-with-dependencies (Bot | AiAgentDefinitionVersion)

- **Claim:** `sf project retrieve start` has a --root-type-with-dependencies flag that, for retrieved components of type Bot or AiAgentDefinitionVersion (the only accepted values), also retrieves all dependent components such as GenAiPlannerBundle, GenAiPlugin and GenAiFunction. Deploy/retrieve also correctly handles AiAgentDefinitionVersion full names with "#" version separators (e.g. MyAgent#1) since CLI 2.151.7.
- **Maturity:** GA (CLI 2.149.9 (Aug 26, 2026); "#" fix CLI 2.151.7 (Sept 23, 2026)) · **Confidence:** high · **Evidence:** installed-binary
- **Bearing on sfdt:** overlap
- **Limits:** Retrieve-side only; there is no equivalent dependency-expansion flag on `project deploy start`.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "Currently the flag accepts only `Bot` and `AiAgentDefinitionVersion` as valid values."
- **Source:** ../evidence/installed-sf-commands.md (installed-binary) — "--root-type-with-dependencies=<Bot|AiAgentDefinitionVersion>"
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "now correctly handle `AiAgentDefinitionVersion` metadata, which uses `#` as a version separator in its fullName (such as `MyAgent#1`)"

### agentforce-dev-027: Agent Script terminology change: topics renamed to subagents

- **Claim:** As of April 2026 agent "topics" in Agent Script files are called "subagents" (`subagent <name>:` blocks, `@subagent.<name>` references); the Agent Script compiler used by plugin-agent and the VS Code extension moved to 2.0.0 (backward compatible), and generated samples, templates and skills were updated.
- **Maturity:** GA (CLI 2.131.7 (April 22, 2026) and 2.133.4 (May 6, 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Legacy test spec fields still use expectedTopic / topic_sequence_match; the v2.0.0 compiler accepts older `topic` syntax.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "All references to `topic` in Agent Script files have been changed to `subagent` to align with industry standards."
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "As of April 2026, agent `topics` in Agent Script files are now called `subagents`."

### agentforce-dev-028: AiAgentDefinition and AiAgentDefinitionVersion (new agent metadata types, API 68)

- **Claim:** Winter '27 (API 68.0) introduces two metadata types that represent Agentforce agents: AiAgentDefinition (agent-level settings; suffix .aiAgentDefinition in folder aiAgents) and AiAgentDefinitionVersion (one component per agent version, full name <Agent>#<n>, stored as a bundle folder under aiAgentDefinitionVersions with plannerActions/, localActions/, agentGraph/ and agentScript/ subfolders). The agentScript/ subfolder holds a compiled copy of the script, not the Agent Script source.
- **Maturity:** GA (API version 68.0 (Winter '27)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Available only if Agents is enabled in the org. If the `type` field is omitted when creating an agent it becomes a Bot and is retrieved as Bot, not AiAgentDefinition.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_aiagentdefinition.htm (official-docs) — "AiAgentDefinition components are available in API version 68.0 and later."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_aiagentdefinitionversion.htm (official-docs) — "agentScript/—contains a compiled copy of the script, not the Agent Script source"

### agentforce-dev-029: API 68 retires Bot/BotVersion/GenAiPlannerBundle as the representation of Agentforce agents

- **Claim:** The Agentforce Developer Guide states that in API v68 and later Bot and BotVersion are used only by Einstein Bots (not Agentforce agents) and that GenAiPlannerBundle "doesn't exist in v68 and later releases"; agents are represented by AiAuthoringBundle, AiAgentDefinition, AiAgentDefinitionVersion, GenAiFunction and GenAiPlugin. The Winter '27 Metadata API Developer Guide nevertheless still documents GenAiPlannerBundle as "available in API version 64.0 and later", so the two official sources are not fully aligned.
- **Maturity:** GA (API version 68.0 (Winter '27)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-product-stale
- **Limits:** Which representation applies depends on the API version of the request/org: a project pinned to sourceApiVersion <= 67 keeps the Bot/BotVersion/GenAiPlannerBundle shape. The CLI library gates the new retrieval on org API version >= 68.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/references/agents-metadata-tooling/agents-metadata.html (official-docs) — "GenAiPlannerBundle: Doesn't exist in v68 and later releases."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/references/agents-metadata-tooling/agents-metadata.html (official-docs) — "Bot and BotVersion: Used only by Einstein Bots, not by Agentforce agents."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_genaiplannerbundle.htm (official-docs) — "GenAiPlannerBundle components are available in API version 64.0 and later."

### agentforce-dev-030: Moving an agent between orgs with API 68 metadata: manifest shape and rules

- **Claim:** With API 68 an agent is moved with a manifest listing AiAgentDefinition (e.g. MyServiceAgent), AiAgentDefinitionVersion (MyServiceAgent#2, MyServiceAgent#* for all versions, * for all agents) and, for Agent Script agents, AiAuthoringBundle. Rules: the AiAgentDefinition must exist in the target or be in the same deploy; a deploy of AiAgentDefinition must include at least one AiAgentDefinitionVersion; a version cannot be deployed in the same package as the matching legacy BotVersion; Agent Script agents must include their AiAuthoringBundle.
- **Maturity:** GA (API version 68.0 (Winter '27)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Both source and target orgs must be on API v68; while a sandbox is on Winter '27 and production still on Summer '26 (v67) the earlier metadata types must be used.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "A version can't be deployed in the same package as the matching legacy BotVersion."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "When deploying AiAgentDefinition, use AiAgentDefinitionVersion to include at least one agent version."

### agentforce-dev-031: API 68 agent metadata auto-includes Flow/Apex/prompt-template dependencies

- **Claim:** In API v68 agent metadata "automatically includes the correct versions of all flow, Apex, and prompt template metadata that your specified agent uses"; Salesforce tells developers not to list those action implementations in the manifest and to run retrieve/deploy with `--root-type-with-dependencies AiAgentDefinitionVersion`. Other dependencies (custom objects, fields, Data 360 assets) must still be listed explicitly.
- **Maturity:** GA (API version 68.0 (Winter '27); CLI flag since 2.149.9 (Aug 26, 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** The guide says to use the flag "when you run the retrieve or deploy command", but the installed CLI 2.161.16 exposes --root-type-with-dependencies only on `project retrieve start`, not on `project deploy start`.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "Agent metadata is updated in API v68 and automatically includes the correct versions of all flow, Apex, and prompt template metadata that your specified agent uses."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "Don't define the metadata for your agent's flow, Apex, and prompt template actions. Instead, use the --root-type-with-dependencies AiAgentDefinitionVersion flag"

### agentforce-dev-032: Agent deployment gotchas: agent user, committed versions, source/target parity

- **Claim:** Retrieved agent metadata embeds the source org's agent username; Salesforce recommends sfdx-project.json string replacement (e.g. env var TARGET_AGENT_USER applied to *-meta.xml and *.agent files) for draft agents, because committed agents cannot be edited. After deployment the agent user must be assigned and permissioned, a committed agent can only be changed by creating a new version, and "the agents in both your source and target orgs must match, or future deployments are blocked". Salesforce also warns that deploying hand-edited agent metadata "can corrupt your org".
- **Maturity:** GA (documented for Winter '27 (API 68)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** The two pages disagree on whether string replacement can update a committed agent's username ("can't" on the Move page vs "works with committed and uncommitted agents" on the example page).
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "the agents in both your source and target orgs must match, or future deployments are blocked."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-deploy-metadata.html (official-docs) — "Don't modify any other agent metadata that you retrieved. Deploying edited metadata can corrupt your org."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/string-replace-example.html (official-docs) — "This method works with committed and uncommitted agents."

### agentforce-dev-033: Agent metadata for API 67 and earlier (Bot, BotVersion, GenAiPlannerBundle, GenAiPlugin, GenAiFunction)

- **Claim:** For API v67 and earlier a draft agent is represented only by AiAuthoringBundle; a committed Agent Script agent by AiAuthoringBundle + Bot + BotVersion; a legacy (non-script) agent by Bot + BotVersion. A full manifest lists Bot, BotVersion, GenAiPlannerBundle, AiAuthoringBundle, GenAiPlugin, GenAiFunction, GenAiPromptTemplate, ApexClass and Flow. Before deploying a single agent version (BotVersion) the full agent must already have been deployed, and AiAuthoringBundle version numbers can differ from Bot/BotVersion numbers when more versions were saved than committed.
- **Maturity:** GA (API 64-67 (Summer '25 - Summer '26); still valid for orgs/projects on <= v67) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Using * wildcards for ApexClass, Flow and GenAiPromptTemplate in these manifests "can pull excessive data, leading to very long deployments or timeouts".
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-api-v67-earlier.html (official-docs) — "Before deploying a single agent version into an org (using BotVersion), you must have deployed the full agent to the org."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-api-v67-earlier.html (official-docs) — "If you save more versions than you commit, the version of your AiAuthoringBundle won't match the version of your Bot/BotVersion."

### agentforce-dev-034: AiAuthoringBundle metadata type (Agent Script container)

- **Claim:** AiAuthoringBundle (API 65.0+) is a bundle folder aiAuthoringBundles/<name>/ containing <name>.agent (the Agent Script source) and <name>.bundle-meta.xml with bundleType (currently must be AGENT), target ({Bot}.{BotVersion}, e.g. Agentforce_Service_Agent.v2), versionDescription and versionTag. A folder suffix _<n> denotes an agent version; a bundle without <target> is a draft, and deploying a bundle with <target> is equivalent to "Commit Version" in Agentforce Builder. The type supports the * wildcard.
- **Maturity:** GA (API version 65.0 (Winter '26); Agent Script + Agentforce DX authoring GA Feb 18, 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Only draft (unversioned) bundles can be published with `sf agent publish authoring-bundle`; versioned bundles error. Retrieving without a wildcard returns only the draft bundle.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_aiauthoringbundle.htm (official-docs) — "AiAuthoringBundle is available in API version 65.0 and later."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_aiauthoringbundle.htm (official-docs) — "If you want to deploy an agent to your org in draft state, omit this field."

### agentforce-dev-035: Agent Script language: maturity and editing surfaces

- **Claim:** Agent Script is the language for building agents in Agentforce Builder and Agentforce DX: an indentation-scoped DSL in a .agent file with blocks such as config, variables, start_agent and subagent, combining natural-language instructions with deterministic expressions (if/else, transitions, variable set/compare, action sequencing). It was Beta on Dec 10 2025 and GA with Agentforce DX on Feb 18 2026. Individual constructs can still be beta (the "Ask For" reference page is labelled Beta).
- **Maturity:** GA (Beta Dec 10, 2025 (CLI 2.115.15); GA Feb 18, 2026 (CLI 2.123.1); compiler 2.0.0 April 22, 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Validation/compilation is done by a server-side compiler: `sf agent validate authoring-bundle` requires a target org.
- **Source:** https://raw.githubusercontent.com/forcedotcom/cli/main/releasenotes/README.md (release-notes) — "(Generally Available) Build Enterprise-Ready Agents with Agentforce DX and Agent Script"
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-script.html (official-docs) — "Use Agent Script to build predictable, context-aware agent workflows that don't rely solely on interpretation by an LLM."

### agentforce-dev-036: Publishing vs deploying an Agent Script agent

- **Claim:** Publishing (CLI `agent publish authoring-bundle`, VS Code "AFDX: Publish This Agent", or "Commit Version" in Agentforce Builder) compiles the Agent Script, generates the agent metadata, retrieves it, fills <target> in the bundle-meta.xml and deploys the AiAuthoringBundle; it creates a new authoring-bundle version in the org that is not retrieved automatically. Publishing does not deploy Apex classes or flows - they must be deployed first.
- **Maturity:** GA (GA Feb 18, 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Required permissions to publish: Modify All Data and Manage AI Agents; to preview: Agent Platform Builder (system administrators have them).
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-nga-publish.html (official-docs) — "Publishing an agent is the pro-code equivalent of using the Commit Version button in your org's Agentforce Builder UI."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-troubleshooting.html (official-docs) — "Publishing an authoring bundle doesn't deploy Apex classes or flows, which are separate metadata types."

### agentforce-dev-037: "Agent" pseudo metadata type for retrieve/deploy/delete

- **Claim:** The CLI accepts a pseudo metadata type `Agent:<Agent_API_Name>` with --metadata on project retrieve/deploy/delete: retrieve pulls Bot, BotVersion, GenAi* plus the Apex classes and flows implementing the actions; deploy pushes only the agent metadata (not the Apex/flows); delete removes only the agent metadata. Deleting an AiAuthoringBundle also deletes the associated Bot, BotVersion and GenAiPlannerBundle.
- **Maturity:** GA (documented in Agentforce Developer Guide (2025-2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** The asymmetry (retrieve includes Apex/Flow, deploy does not) is a documented behaviour that a wrapper must account for.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-synch.html (official-docs) — "Agent isn't a real metadata type, it's just a shorthand way to tell the relevant CLI commands to work on all the metadata components that make up the agent."

### agentforce-dev-038: GenAi* metadata types and their API versions

- **Claim:** Per the Winter '27 Metadata API Developer Guide: GenAiFunction (agent action) API 60.0+; GenAiPlanner API 60.0 to 63.0 only; GenAiPlannerBundle API 64.0+ (replaces GenAiPlanner); GenAiPlugin (topic/subagent) API 62.0+; GenAiPluginInstructionDef API 62.0+; GenAiPromptTemplate and GenAiPromptTemplateActv API 60.0+ (require Prompt Builder and the Prompt Template Manager permission); AiPlannerVoiceDef API 63.0+ (requires Agentforce Voice); Bot and BotVersion API 43.0+; BotTemplate API 55.0+.
- **Maturity:** GA (API 60.0 (Spring '24) through 64.0 (Summer '25)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Bot metadata deployment and retrieval are not supported for Lead Nurturing and Sales Coach agents.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_genaiplannerbundle.htm (official-docs) — "GenAiPlannerBundle replaces GenAiPlanner, which is available in API version 63.0 and earlier."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_genaiplugin.htm (official-docs) — "GenAiPlugin components are available in API version 62.0 and later."
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_genaiprompttemplate.htm (official-docs) — "GenAiPromptTemplate is available only if Prompt Builder is enabled in your org and you have the Prompt Template Manager permission."

### agentforce-dev-039: Agent test and scorer metadata types: AiEvaluationDefinition, AiTestingDefinition, AiAgentScorerDefinition

- **Claim:** Three metadata types carry agent tests: AiEvaluationDefinition (API 63.0+, folder aiEvaluationDefinitions, legacy Testing Center tests), AiTestingDefinition (API 66.0+, suffix .aiTestingDefinition in folder aiTestingDefinitions, successor type for agents and prompt templates) and AiAgentScorerDefinition (custom scorers, folder aiAgentScorerDefinitions, package.xml example at version 66.0). AiTestingDefinition and AiAgentScorerDefinition are documented in the Agentforce Developer Guide but are absent from the Winter '27 Metadata API Developer Guide table of contents.
- **Maturity:** GA (AiEvaluationDefinition API 63.0 (Spring '25); AiTestingDefinition API 66.0 (Spring '26); CLI registry support April 29 - May 6, 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** The Testing Center UI surface that uses AiTestingDefinition ("New Testing Center in Agentforce Studio") is labelled Beta in the docs even though the metadata type and CLI flag carry no beta label.
- **Source:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/meta_aievaluationdefinition.htm (official-docs) — "AiEvaluationDefinition is available in API version 63.0 and later."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/references/testing-api/testing-agentforce-metadata-reference.html (official-docs) — "AiTestingDefinition components are available in API version 66.0 and later. Deploying with an earlier version in package.xml fails."
- **Source:** https://raw.githubusercontent.com/forcedotcom/source-deploy-retrieve/main/src/registry/metadataRegistry.json (source-code) — ""directoryName": "aiAgentScorerDefinitions", "id": "aiagentscorerdefinition", "name": "AiAgentScorerDefinition", "suffix": "aiAgentScorerDefinition""

### agentforce-dev-040: Other AI metadata types registered in the CLI (AiSurface, AiResponseFormat, McpServerDefinition, ...)

- **Claim:** The source-deploy-retrieve registry shipped with the current CLI (13.17.0) also registers AiSurface, AiResponseFormat, AIApplication, AIApplicationConfig, AIAssistantTemplate, AIUsecaseDefinition, AIScoringModelDefinition and McpServerDefinition alongside the agent types, and stores GenAiFunction, GenAiPlannerBundle, AiAuthoringBundle and AiAgentDefinitionVersion as bundle (folder) types with strict directory names.
- **Maturity:** GA (source-deploy-retrieve 13.17.0 (December 2026)) · **Confidence:** medium · **Evidence:** package-source
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Registry presence means the CLI can convert/deploy the type, not that the type is GA or documented; AiSurface, AiResponseFormat and McpServerDefinition have no page in the Winter '27 Metadata API guide TOC that was checked.
- **Source:** https://raw.githubusercontent.com/forcedotcom/source-deploy-retrieve/main/src/registry/metadataRegistry.json (source-code) — ""name": "AiAgentDefinitionVersion", "directoryName": "aiAgentDefinitionVersions", "inFolder": false, "strictDirectoryName": true, "versionSeparator": "#""

### agentforce-dev-041: Scratch org definition for Agentforce development

- **Claim:** An Agentforce-ready scratch org needs the Einstein1AIPlatform feature (supported in Developer and Enterprise editions) plus settings agentPlatformSettings.enableAgentPlatform and einsteinGptSettings.enableEinsteinGptPlatform; the `--template agent` DX project ships a config/project-scratch-def.json with these. Salesforce recommends a sandbox (Developer/Developer Pro) instead when the agent needs Agentforce Data Libraries or other Data 360 features, and also allows a Developer Edition org with Agentforce and Data 360.
- **Maturity:** GA (AgentPlatformSettings metadata API 64.0+; guidance current for Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Dev Hub must hold the Data 360 licenses. Sandboxes need manual enablement of Einstein and Agentforce (and optionally Data 360, up to 60 minutes) after creation.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/scratch-org.html (official-docs) — "To use an Einstein Generative AI scratch org, add the Einstein1AIPlatform feature, which is supported in Developer and Enterprise editions."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-set-up-env.html (official-docs) — "No Data Libraries Required: Use scratch orgs configured for Agentforce development."

### agentforce-dev-042: Two generations of agent testing: legacy Testing API vs Agentforce Testing API

- **Claim:** Salesforce now documents two agent-testing stacks side by side. Legacy: AiEvaluationDefinition (v63.0+), "expectations", Connect resource /einstein/ai-evaluations/runs, statuses NEW/IN_PROGRESS/COMPLETED/ERROR/TERMINATED, results in testCases[].testResults[], CLI `--test-runner testing-center`. New "Agentforce Testing API": AiTestingDefinition (v66.0+), "scorers", /einstein/ai-testing/runs, statuses CREATED/IN_PROGRESS/SUCCESS/FAILED/TERMINATED, results in testCases[].testScorerResults[], CLI `--test-runner agentforce-studio`. Salesforce says the legacy API "continues to work, but new tests should use Agentforce Testing API".
- **Maturity:** GA (Legacy: API 63.0 (Spring '25). New: API 66.0 (Spring '26); CLI --test-runner agentforce-studio wired into agent test create in plugin-agent 1.41.0 (2026-06-02) and agent generate test-spec in 1.43.0 (2026-06-25; CLI 2.142.7, July 8, 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** makes-product-stale
- **Limits:** No retirement date for the legacy AiEvaluationDefinition API was found. The audited wrapper describes its --spec only as an AiEvaluationDefinition name and never passes --test-runner, so it relies on the CLI auto-detecting the runner.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-get-started.html (official-docs) — "For new tests, use Agentforce Testing API, which uses the AiTestingDefinition metadata type and the /einstein/ai-testing resources."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-legacy.html (official-docs) — "It continues to work, but new tests should use Agentforce Testing API."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-get-started.html (official-docs) — "CLI | --test-runner testing-center | --test-runner agentforce-studio"

### agentforce-dev-043: Agentforce Testing API: turn-level vs conversation-level tests, prompt-template tests, multi-agent handoff, voice

- **Claim:** The Agentforce Testing API tests agents and prompt templates at two levels: turn-level (one utterance/response; test cases live in a deployed AiTestingDefinition; run via /einstein/ai-testing/runs; subjects are agents and prompt templates) and conversation-level (a simulated caller drives a multi-turn exchange toward a goal with a turn limit; test cases are sent in the request body to /einstein/ai-testing/conversational-test/run; agents only). It also covers multi-agent handoff, voice-agent quality metrics (pacing_and_gaps, interruption_quality) and custom scorers.
- **Maturity:** GA (Turn-level API 66.0; conversation-level tests require API 67.0 or later) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Requires an org with Agentforce enabled, at least one active agent, and a user with the AI Testing User and AI Workbench User permissions; Connect API calls need an external client app and access token. Conversation-level test definitions are not metadata - "There's no metadata to deploy" - so they are not versioned in source unless a tool stores the request/spec.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-get-started.html (official-docs) — "The new resources also cover multi-agent handoff scenarios, prompt template testing, voice agent quality, and custom scorers."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-conversational.html (official-docs) — "Conversational tests also require API version 67.0 or later. The examples in this topic use version 68.0."

### agentforce-dev-044: New Testing Center in Agentforce Studio is Beta; pro-code docs for it are incomplete

- **Claim:** The UI for the new testing stack is documented as "Set Up and Run Tests in Agentforce Studio (Beta)" / "New Testing Center in Agentforce Studio (Beta)", distinct from the "Legacy Agentforce Testing Center in Setup". The Agentforce DX "Run Agent Tests" guide still describes only the legacy process and says the pro-code documentation for the new process "will be released soon", even though the CLI already ships `--test-runner agentforce-studio`.
- **Maturity:** Beta (Beta label present in Agentforce Developer Guide as fetched Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** The Beta label applies to the Studio UI; the developer guide does not label the AiTestingDefinition metadata type or /einstein/ai-testing resources as beta.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-test-run.html (official-docs) — "It doesn't apply to the new agent testing process, or the pro-code equivalent to the New Testing Center in Agentforce Studio (Beta). That documentation will be released soon."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-get-started.html (official-docs) — "To create and run tests in the Salesforce UI, see Set Up and Run Tests in Agentforce Studio (Beta) in Salesforce Help."

### agentforce-dev-045: Built-in scorers and fixed pass thresholds (AiTestingDefinition)

- **Claim:** AiTestingDefinition built-in scorers: topic_sequence_match, action_sequence_match, agent_handoff_match (pass/fail); bot_response_rating (LLM judge, 0-5, passes at 3.0+); response_match (embedding cosine similarity 0-1, passes at 0.6+); coherence, conciseness, factuality, completeness (0-5, pass at 3.0+); task_resolution (0-5, needs conversationHistory); output_latency_milliseconds. Pass thresholds for built-in scorers are fixed - a custom scorer is required to configure a threshold - and legacy string_comparison/numeric_comparison are not valid in AiTestingDefinition.
- **Maturity:** GA (API 66.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** agent_handoff_match may only be used with multi-agent orchestrators; using it on a single agent causes the deployment to be rejected, and on an orchestrator every test case must include it.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-build-tests.html (official-docs) — "No, the pass thresholds for built-in scorers are fixed. If you want to configure pass thresholds, use a custom scorer."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/references/testing-api/testing-agentforce-metadata-reference.html (official-docs) — "Score from 0 to 1, based on embedding cosine similarity. Passes at 0.6 or higher."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-build-tests.html (official-docs) — "string_comparison and numeric_comparison are legacy expectations from AiEvaluationDefinition and aren't valid in AiTestingDefinition."

### agentforce-dev-046: Result parsing: scorerName is a display name, use evaluationType

- **Claim:** In Agentforce Testing API results each testScorerResults entry has a scorerName and a scorerResponse; scorerName is a display name (e.g. "Task Resolution Evaluation"), not the scorer API name, and Salesforce tells integrators to identify the scorer programmatically through evaluationType inside scorerResponse (e.g. evaluator.task_resolution). scorerResponse is a JSON string.
- **Maturity:** GA (API 66.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** The audited wrapper parses scorerResponse JSON and compares status strictly to "PASS"; plugin-agent 2.x fixed its own renderer to treat scorer status case-insensitively (PR 492), implying mixed-case statuses occur.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-agentforce-connect.html (official-docs) — "To identify the scorer programmatically, use evaluationType in the scorerResponse, such as evaluator.task_resolution."

### agentforce-dev-047: Custom scorers (AiAgentScorerDefinition)

- **Claim:** Custom scorers are defined with the AiAgentScorerDefinition metadata type (folder aiAgentScorerDefinitions): an engine (PromptTemplate, i.e. LLM-judged, or Manual for human-reviewed scores), output mappings to Pass/Fail/NotApplicable, optional min/max/step/threshold, up to 100 sequential versions with Draft -> Available -> Archived lifecycle, and an agentAssociation with isActive and samplingRate. They are referenced by developer name from AiTestingDefinition test cases.
- **Maturity:** GA (package.xml example uses API 66.0; CLI registry support since CLI 2.132.14 (April 29, 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** The custom-scorer page says custom scorers are "supported for turn-level tests only" and that conversation-level tests "don't support custom scorers yet", while the Get Started comparison table lists Custom scorers as "Supported" for both levels - the two official pages conflict. Versions cannot be deleted; an Available version cannot go back to Draft.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-custom-scorers.html (official-docs) — "Use the AiAgentScorerDefinition Metadata API type to define custom scorers and deploy them to your org."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-custom-scorers.html (official-docs) — "Version numbers must be sequential starting from 1, and each scorer supports a maximum of 100 versions."

### agentforce-dev-048: Deploy-order gotcha: GenAiPromptTemplate before AiAgentScorerDefinition in package.xml

- **Claim:** When a custom scorer and its prompt template are deployed together, Salesforce documents that the GenAiPromptTemplate type must appear before AiAgentScorerDefinition in package.xml because "Metadata API deploys types in the order that they appear" and the template must exist before the scorer that references it.
- **Maturity:** GA (API 66.0) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** A manifest generator that sorts <types> alphabetically would place AiAgentScorerDefinition before GenAiPromptTemplate and hit this failure mode.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-custom-scorers.html (official-docs) — "In package.xml, the GenAiPromptTemplate type must appear before AiAgentScorerDefinition. Metadata API deploys types in the order that they appear"

### agentforce-dev-049: Custom scorers also score production traffic (bulk scoring, manual annotation)

- **Claim:** Deployed custom scorers are not test-only: the standard invocable action triggerAgentBulkScoring (REST, Flow, Apex) asynchronously runs up to 10 scorers over up to 500 session or intent IDs per call (lookback 1-180 days, default 90), and ingestManualAgentScores (REST only) records human-reviewer scores for Manual-engine scorers. getSession and getLastInteraction feed Session Tracing (STDM) data into a scorer's prompt template.
- **Maturity:** GA (documented in Agentforce Developer Guide as fetched Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** getSession/getLastInteraction require Agentforce Session Tracing to be turned on and are only usable as data providers inside a scorer prompt template in Prompt Builder. No maturity label is printed on the page.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-scorer-actions.html (official-docs) — "There is no status-polling endpoint yet — read the resulting scores from the target reporting objects once the pipeline completes."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-scorer-actions.html (official-docs) — "Use these actions to backfill scores over historical traffic, wire scoring into a review workflow, feed a downstream reporting pipeline"

### agentforce-dev-050: Legacy custom evaluations (string_comparison / numeric_comparison with JSONPath)

- **Claim:** The legacy AiEvaluationDefinition format supports two custom evaluation types - string_comparison (equals, contains, startswith, endswith; case sensitive) and numeric_comparison - whose "actual" parameter can be a JSONPath into the run data (e.g. $.generatedData.invokedActions[*]...) so tests can assert on action inputs/outputs or latency. The Testing Center UI (CSV-based) does not support custom evaluations; Agentforce DX (YAML) and the Testing API (XML) do.
- **Maturity:** GA (CLI test-spec support for custom evaluations announced Aug 6, 2025) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Legacy only: these two evaluation types fail to deploy in AiTestingDefinition ("not a valid evaluation type").
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-custom-evaluation-criteria.html (official-docs) — "Currently, there are two different types of custom evaluations that you can add to your test metadata."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-get-started.html (official-docs) — "Testing Center | UI | CSV | No | User interface in Salesforce org for creating and running tests."

### agentforce-dev-051: Testing limits: 10 in-progress runs, 1,000 test cases, non-deterministic results

- **Claim:** Documented Testing API limits: at most 10 IN-PROGRESS runs at any time; an AiEvaluationDefinition component can hold at most 1,000 test cases; and "because of continuous improvements to the testing service, sometimes test results may change". The CLI library additionally throws "a test run is already in progress" when the new Studio endpoint returns no runId.
- **Maturity:** GA (Considerations page as of Winter '27) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** The 10-run cap is org-wide, so parallel CI jobs against one sandbox can collide. Result variability means a single-run hard gate will flake; no built-in retry/quorum or baseline-diff facility was found in the CLI.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-considerations.html (official-docs) — "You can have up to 10 IN-PROGRESS runs at any time."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-considerations.html (official-docs) — "In an AiEvaluationDefinition component in Metadata API, the maximum number of test cases is 1,000."

### agentforce-dev-052: Credit consumption of agent tests

- **Claim:** Salesforce states that as of Summer '26 the Testing API "doesn't consume Einstein Requests or Flex Credits" - for all test types, all agent types, agent actions executed during tests, test creation and result evaluation - but Data 360 queries run during testing (from Testing Center or the Testing API) still consume Data 360 credits, and tests can modify org data.
- **Maturity:** GA (Summer '26 (API 67)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Applies to the Testing API/Testing Center. Whether `sf agent preview` sessions or `agent test run-eval` consume credits is not stated on this page. Earlier (pre-Summer '26) documentation that tests consume credits is superseded.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-considerations.html (official-docs) — "As of Summer '26, the Testing API doesn't consume Einstein Requests or Flex Credits, so you can test your agents as often as you need."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-considerations.html (official-docs) — "Data 360 queries that run during testing, whether from Testing Center or Testing API, still consume Data 360 credits."

### agentforce-dev-053: Org types where agent tests can run

- **Claim:** The Agentforce Developer Guide states "Agent testing is available only in sandboxes." The same guide's Agentforce DX setup pages nonetheless describe developing (and, in the CLI walkthroughs, testing) against scratch orgs and Developer Edition orgs, so the sandbox-only statement and the DX workflow are not reconciled in the developer documentation.
- **Maturity:** GA (Winter '27 docs) · **Confidence:** medium · **Evidence:** fetched-page
- **Bearing on sfdt:** constraint-or-breaking-change
- **Limits:** Not verified against a live org which org types the Testing API actually rejects. A CI gate that runs agent tests against production would contradict the documented restriction.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/testing-api-get-started.html (official-docs) — "Agent testing is available only in sandboxes."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-set-up-env.html (official-docs) — "No Data Libraries Required: Use scratch orgs configured for Agentforce development."

### agentforce-dev-054: CI/CD guidance for agent tests: official docs confirm exit code does not signal assertion failures

- **Claim:** Salesforce's own CI troubleshooting guidance for agent tests is: authenticate with a JWT-based flow, add an `agent activate` step before running tests, poll asynchronous runs with `agent test resume --job-id`, and "note that exit code 1 means test cases had execution errors, not that assertions failed. Check the result output to distinguish the two." The docs position CLI commands as the method for "headless continuous integration (CI) environments"; no Salesforce-published GitHub Action or CI template for agent tests is referenced in the Agentforce Developer Guide pages fetched.
- **Maturity:** GA (Error-code standardisation April 8, 2026 (CLI 2.130.9); troubleshooting page as fetched Dec 2026) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** new-opportunity
- **Limits:** Absence of an official GitHub Action is based on the developer-guide pages and sf-skills content read this session, not an exhaustive marketplace search.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-troubleshooting.html (official-docs) — "Note that exit code 1 means test cases had execution errors, not that assertions failed. Check the result output to distinguish the two."
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-test-run.html (official-docs) — "Use CLI commands. This method is particularly useful in headless continuous integration (CI) environments."

### agentforce-dev-055: VS Code Agent Tests panel

- **Claim:** The Agentforce DX VS Code extension shows agent tests in the Test view ("Agent Tests" panel, beaker icon) where a test or test case can be run and detailed results viewed, "similar to how you run Apex and LWC tests". It requires the AiEvaluationDefinition metadata component for the test to be present in a package directory of the DX project, i.e. the documented panel covers the legacy test type.
- **Maturity:** GA (Agentforce DX VS Code extension (GA Feb 2026)) · **Confidence:** high · **Evidence:** fetched-page
- **Bearing on sfdt:** overlap
- **Limits:** Whether the panel also lists AiTestingDefinition (new) tests is not stated in the guide.
- **Source:** https://developer.salesforce.com/docs/ai/agentforce/guide/agent-dx-test-run.html (official-docs) — "VS Code also requires that your DX project contains the metadata component associated with the agent test (AiEvaluationDefinition) in a package directory."
