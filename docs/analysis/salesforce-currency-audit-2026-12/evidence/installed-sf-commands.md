# Installed Salesforce CLI command surface (sf @salesforce/cli/2.161.16, captured 2026-12-16)

Source: `sf commands --json` from a fresh npm install of @salesforce/cli@latest. state: ga unless marked. Flags listed without --json/--flags-dir.


## agent

- **sf agent activate** (@salesforce/plugin-agent) - Activate an agent in an org.
  - flags: --target-org* --api-version --api-name --version
- **sf agent adl create** (@salesforce/plugin-agent) - Create an Agentforce Data Library.
  - flags: --target-org* --api-version --name* --developer-name* --source-type=<sfdrive|knowledge|retriever>* --description --index-mode=<basic|enhanced> --retriever-id --primary-index-field1 --primary-index-field2 --content-fields --data-category-ids --data-category-names --wait
- **sf agent adl delete** (@salesforce/plugin-agent) - Delete an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id*
- **sf agent adl file add** (@salesforce/plugin-agent) - Add files to an existing Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --path*
- **sf agent adl file delete** (@salesforce/plugin-agent) - Delete a file from an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --file-id*
- **sf agent adl file list** (@salesforce/plugin-agent) - List files in an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --page-size --offset --status=<uploaded|indexing|indexed|index_failed|deleting|delete_failed>
- **sf agent adl get** (@salesforce/plugin-agent) - Get details of an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id*
- **sf agent adl list** (@salesforce/plugin-agent) - List Agentforce Data Libraries in an org.
  - flags: --target-org* --api-version --source-type=<sfdrive|knowledge|retriever>
- **sf agent adl status** (@salesforce/plugin-agent) - Get indexing status of an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --include-artifacts
- **sf agent adl update** (@salesforce/plugin-agent) - Update an Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --name --description --content-fields --restrict-to-public-articles --data-category-rule --retriever-id
- **sf agent adl upload** (@salesforce/plugin-agent) - Upload a file to an SFDRIVE Agentforce Data Library.
  - flags: --target-org* --api-version --library-id* --file* --wait
- **sf agent create** (@salesforce/plugin-agent) - Create an agent in your org using a local agent spec file.
  - flags: --target-org* --api-version --name --api-name --spec --preview
- **sf agent deactivate** (@salesforce/plugin-agent) - Deactivate an agent in an org.
  - flags: --target-org* --api-version --api-name
- **sf agent express-context create** (@salesforce/plugin-agent) - Create an Agentforce Express Context library from files and add its retriever action to a subagent of a local authoring bundle.
  - flags: --target-org* --api-version --file* --authoring-bundle --subagent --action-label --action-description
- **sf agent express-context delete** (@salesforce/plugin-agent) - Delete an Agentforce Express Context library.
  - flags: --target-org* --api-version --library-id* --no-prompt
- **sf agent express-context files** (@salesforce/plugin-agent) - List the files indexed into an Agentforce Express Context library.
  - flags: --target-org* --api-version --library-id* --page-size --offset
- **sf agent express-context get** (@salesforce/plugin-agent) - Get details for a single Agentforce Express Context library.
  - flags: --target-org* --api-version --library-id*
- **sf agent express-context list** (@salesforce/plugin-agent) - List the Agentforce Express Context libraries in an org.
  - flags: --target-org* --api-version
- **sf agent express-context status** (@salesforce/plugin-agent) - Show the indexing status of an Agentforce Express Context library.
  - flags: --target-org* --api-version --library-id*
- **sf agent express-context upload** (@salesforce/plugin-agent) - Upload one or more files to an existing Agentforce Express Context library and wait for them to be indexed.
  - flags: --target-org* --api-version --library-id* --file*
- **sf agent generate agent-spec** (@salesforce/plugin-agent) - Generate an agent spec, which is a YAML file that captures what an agent can do.
  - flags: --target-org* --api-version --type=<customer|internal> --role --company-name --company-description --company-website --max-topics --agent-user --enrich-logs=<true|false> --tone=<formal|casual|neutral> --spec --output-file --full-interview --prompt-template --grounding-context --force-overwrite
- **sf agent generate authoring-bundle** (@salesforce/plugin-agent) - Generate an authoring bundle from an existing agent spec YAML file.
  - flags: --target-org* --api-name --api-version --spec --no-spec --output-dir --name --force-overwrite
- **sf agent generate template** (@salesforce/plugin-agent) - Generate an agent template from an existing agent in your DX project so you can then package the template in a second-generation managed package.
  - flags: --api-version --source-org* --agent-version* --agent-file* --output-dir
- **sf agent generate test-spec** (@salesforce/plugin-agent) - Generate an agent test spec, which is a YAML file that lists the test cases for testing a specific agent.
  - flags: --from-definition --force-overwrite --output-file --test-runner=<agentforce-studio|testing-center>
- **sf agent mcp asset afscript** [PREVIEW] (@salesforce/plugin-agent) - Print or add the Agent Script action blocks and reasoning actions for MCP tools of a server.
  - flags: --target-org* --api-version --mcp-server-id* --tool --asset-id --authoring-bundle --subagent
- **sf agent mcp asset list** [PREVIEW] (@salesforce/plugin-agent) - List the assets (tools, prompts, and resources) for an MCP server in the catalog.
  - flags: --target-org* --api-version --mcp-server-id*
- **sf agent mcp asset replace** [PREVIEW] (@salesforce/plugin-agent) - Replace the asset set of an MCP server in the API Catalog.
  - flags: --target-org* --api-version --mcp-server-id* --assets --assets-file
- **sf agent mcp create** [PREVIEW] (@salesforce/plugin-agent) - Create an MCP server in the API Catalog.
  - flags: --target-org* --api-version --name* --label --description --server-url* --auth-type=<OAUTH|NO_AUTH> --identity-provider --client-id --client-secret --scope
- **sf agent mcp delete** [PREVIEW] (@salesforce/plugin-agent) - Delete an MCP server from the API Catalog.
  - flags: --target-org* --api-version --mcp-server-id* --no-prompt
- **sf agent mcp fetch** [PREVIEW] (@salesforce/plugin-agent) - Fetch the live assets (tools, prompts, resources) advertised by an MCP server.
  - flags: --target-org* --api-version --mcp-server-id*
- **sf agent mcp get** [PREVIEW] (@salesforce/plugin-agent) - Get a single MCP server registered in the API Catalog.
  - flags: --target-org* --api-version --mcp-server-id*
- **sf agent mcp list** [PREVIEW] (@salesforce/plugin-agent) - List the MCP servers registered in the API Catalog.
  - flags: --target-org* --api-version --label --type=<EXTERNAL> --status=<ACTIVE|DISCONNECTED>
- **sf agent mcp update** [PREVIEW] (@salesforce/plugin-agent) - Update an MCP server registered in the API Catalog.
  - flags: --target-org* --api-version --mcp-server-id* --label --description --server-url --auth-type=<OAUTH|NO_AUTH> --identity-provider --client-id --client-secret --scope
- **sf agent preview** (@salesforce/plugin-agent) - Interact with an agent to preview how it responds to your statements, questions, and commands (utterances).
  - flags: --target-org* --api-version --api-name --authoring-bundle --output-dir --apex-debug --use-live-actions --context-variables --context-variables-json
- **sf agent preview end** (@salesforce/plugin-agent) - End an existing programmatic agent preview session and get trace location.
  - flags: --target-org* --api-version --session-id --api-name --authoring-bundle --all --no-prompt
- **sf agent preview send** (@salesforce/plugin-agent) - Send a message to an existing agent preview session.
  - flags: --target-org* --api-version --session-id --utterance* --api-name --authoring-bundle
- **sf agent preview sessions** (@salesforce/plugin-agent) - List all known programmatic agent preview sessions.
- **sf agent preview start** (@salesforce/plugin-agent) - Start a programmatic agent preview session.
  - flags: --target-org* --api-version --api-name --authoring-bundle --use-live-actions --simulate-actions --context-variables --context-variables-json
- **sf agent publish authoring-bundle** (@salesforce/plugin-agent) - Publish an authoring bundle to your org, which results in a new agent or a new version of an existing agent.
  - flags: --target-org* --api-version --api-name --skip-retrieve --source-type=<Bot> --verbose --concise
- **sf agent test create** (@salesforce/plugin-agent) - Create an agent test in your org using a local test spec YAML file.
  - flags: --api-name --spec --target-org* --api-version --preview --force-overwrite --test-runner=<agentforce-studio|testing-center>
- **sf agent test list** (@salesforce/plugin-agent) - List the available agent tests in your org.
  - flags: --target-org* --api-version
- **sf agent test results** (@salesforce/plugin-agent) - Get the results of a completed agent test run.
  - flags: --target-org* --api-version --job-id* --result-format=<json|human|junit|tap> --output-dir --test-runner=<agentforce-studio|testing-center> --verbose
- **sf agent test resume** (@salesforce/plugin-agent) - Resume an agent test that you previously started in your org so you can view the test results.
  - flags: --target-org* --api-version --job-id --use-most-recent --wait --result-format=<json|human|junit|tap> --output-dir --test-runner=<agentforce-studio|testing-center> --verbose
- **sf agent test run** (@salesforce/plugin-agent) - Start an agent test in your org.
  - flags: --target-org* --api-version --api-name --wait --result-format=<json|human|junit|tap> --output-dir --test-runner=<agentforce-studio|testing-center> --verbose
- **sf agent test run-eval** [BETA] (@salesforce/plugin-agent) - Run rich evaluation tests against an Agentforce agent.
  - flags: --target-org* --api-version --spec* --api-name --result-format=<json|human|junit|tap> --batch-size --no-normalize
- **sf agent trace delete** (@salesforce/plugin-agent) - Delete trace files from an agent preview session.
  - flags: --agent --session-id --older-than --no-prompt
- **sf agent trace list** (@salesforce/plugin-agent) - List the available trace files that were recorded during all agent preview sessions.
  - flags: --session-id --agent --since
- **sf agent trace read** (@salesforce/plugin-agent) - Read trace files from an agent preview session.
  - flags: --session-id* --format=<summary|detail|raw> --dimension=<actions|grounding|routing|errors> --turn
- **sf agent validate authoring-bundle** (@salesforce/plugin-agent) - Validate an authoring bundle to ensure its Agent Script file compiles successfully and can be used to publish an agent.
  - flags: --target-org* --api-version --api-name

## alias

- **sf alias list** (@salesforce/plugin-settings) - List all aliases currently set on your local computer.
  - aliases: force alias list (aliases deprecated)
- **sf alias set** (@salesforce/plugin-settings) - Set one or more aliases on your local computer.
  - aliases: force alias set (aliases deprecated)
- **sf alias unset** (@salesforce/plugin-settings) - Unset one or more aliases that are currently set on your local computer.
  - aliases: force alias unset (aliases deprecated)
  - flags: --all --no-prompt

## apex

- **sf apex get compile-status** (@salesforce/plugin-apex) - Fetches the compilation status for Apex classes that are currently invalid or have compilation warnings.
  - flags: --target-org* --api-version
- **sf apex get log** (@salesforce/plugin-apex) - Fetch the specified log or given number of most recent logs from the org.
  - aliases: force apex log get (aliases deprecated)
  - flags: --target-org* --api-version --log-id --number --output-dir
- **sf apex get test** (@salesforce/plugin-apex) - Display test results for a specific asynchronous test run.
  - aliases: force apex test report (aliases deprecated)
  - flags: --target-org* --api-version --test-run-id* --code-coverage --detailed-coverage --output-dir --result-format=<human|tap|junit|json> --concise
- **sf apex list log** (@salesforce/plugin-apex) - Display a list of IDs and general information about debug logs.
  - aliases: force apex log list (aliases deprecated)
  - flags: --target-org* --api-version
- **sf apex run** (@salesforce/plugin-apex) - Execute anonymous Apex code entered on the command line or from a local file.
  - aliases: force apex execute (aliases deprecated)
  - flags: --target-org* --api-version --file --debug-level=<NONE|DEBUGONLY|DB|PROFILING|CALLOUT|DETAIL> --category-level
- **sf apex run test** (@salesforce/plugin-apex) - Invoke Apex tests in an org.
  - aliases: force apex test run (aliases deprecated)
  - flags: --target-org* --api-version --code-coverage --output-dir --test-level=<RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests> --class-names --result-format=<human|tap|junit|json> --suite-names --tests --poll-interval --wait --synchronous --detailed-coverage --concise
- **sf apex tail log** (@salesforce/plugin-apex) - Activate debug logging and display logs in the terminal.
  - aliases: force apex log tail (aliases deprecated)
  - flags: --target-org* --api-version --color --debug-level --skip-trace-flag
- **sf apex trace create** (@salesforce/plugin-apex) - Create a trace flag for a user, Apex class, or Apex trigger.
  - flags: --target-org* --api-version --traced-entity-id* --debug-level* --log-type=<DEVELOPER_LOG|USER_DEBUG> --duration
- **sf apex trace delete** (@salesforce/plugin-apex) - Delete a trace flag in your org.
  - flags: --target-org* --api-version --trace-flag-id*
- **sf apex trace list** (@salesforce/plugin-apex) - List trace flags in your org.
  - flags: --target-org* --api-version

## api

- **sf api request graphql** (@salesforce/plugin-api) - Execute a GraphQL statement.
  - flags: --target-org* --api-version --stream-to-file --include --body*
- **sf api request rest** (@salesforce/plugin-api) - Make an authenticated HTTP request using the Salesforce REST API.
  - flags: --target-org* --include --method=<GET|POST|PUT|PATCH|HEAD|DELETE|OPTIONS|TRACE> --header --file --stream-to-file --body

## autocomplete

- **sf autocomplete** (@oclif/plugin-autocomplete) - 
  - flags: --refresh-cache

## cmdt

- **sf cmdt generate field** (@salesforce/plugin-custom-metadata, JIT) - Generate a field for a custom metadata type based on the provided field type.
  - aliases: force cmdt field create, cmdt field create (aliases deprecated)
  - flags: --name* --type=<Checkbox|Date|DateTime|Email|Number|Percent|Phone|Picklist|Text|TextArea|LongTextArea|Url>* --picklist-values --decimal-places --label --output-directory
- **sf cmdt generate fromorg** (@salesforce/plugin-custom-metadata, JIT) - Generate a custom metadata type and all its records from a Salesforce object.
  - aliases: force cmdt generate (aliases deprecated)
  - flags: --target-org* --api-version --dev-name* --label --plural-label --visibility=<PackageProtected|Protected|Public> --sobject* --ignore-unsupported --type-output-directory --records-output-dir
- **sf cmdt generate object** (@salesforce/plugin-custom-metadata, JIT) - Generate a new custom metadata type in the current project.
  - aliases: force cmdt create, cmdt create (aliases deprecated)
  - flags: --type-name* --label --plural-label --visibility=<PackageProtected|Protected|Public> --output-directory
- **sf cmdt generate record** (@salesforce/plugin-custom-metadata, JIT) - Generate a new record for a given custom metadata type in the current project.
  - aliases: force cmdt record create, cmdt record create (aliases deprecated)
  - flags: --type-name* --record-name* --label --protected=<true|false> --input-directory --output-directory
- **sf cmdt generate records** (@salesforce/plugin-custom-metadata, JIT) - Generate new custom metadata type records from a CSV file.
  - aliases: force cmdt record insert, cmdt record insert (aliases deprecated)
  - flags: --csv* --type-name* --input-directory --output-directory --name-column

## code-analyzer

- **sf code-analyzer ast-dump** (@salesforce/plugin-code-analyzer, JIT) - Dump the Abstract Syntax Tree (AST) for a given source file.
  - flags: --file* --language=<apex|visualforce|html|xml|javascript> --format=<json|xml> --output-file
- **sf code-analyzer config** (@salesforce/plugin-code-analyzer, JIT) - Output the current state of configuration for Code Analyzer.
  - flags: --workspace --target --rule-selector --config-file --output-file --include-unmodified-rules --no-suppressions
- **sf code-analyzer rules** (@salesforce/plugin-code-analyzer, JIT) - List the rules that are available to analyze your code.
  - flags: --workspace --target --rule-selector --config-file --output-file --view=<detail|table>
- **sf code-analyzer run** (@salesforce/plugin-code-analyzer, JIT) - Analyze your code with a selection of rules to ensure good coding practices.
  - flags: --workspace --target --target-org --rule-selector --severity-threshold --view=<detail|table> --output-file --config-file --include-fixes --include-suggestions --no-suppressions

## commands

- **sf commands** (@oclif/plugin-commands) - 
  - flags: --columns=<id|plugin|summary|type> --deprecated --extended --hidden --no-truncate --sort=<id|plugin|summary|type> --tree

## community

- **sf community create** (@salesforce/plugin-community, JIT) - Create an Experience Cloud site using a template.
  - aliases: force community create (aliases deprecated)
  - flags: --name* --template-name* --url-path-prefix --description --target-org* --api-version
- **sf community list template** (@salesforce/plugin-community, JIT) - Retrieve the list of templates available in your org.
  - aliases: force community template list (aliases deprecated)
  - flags: --target-org* --api-version
- **sf community publish** (@salesforce/plugin-community, JIT) - Publish an Experience Builder site to make it live.
  - aliases: force community publish (aliases deprecated)
  - flags: --name* --target-org* --api-version

## config

- **sf config get** (@salesforce/plugin-settings) - Get the value of a configuration variable.
  - aliases: force config get (aliases deprecated)
  - flags: --verbose
- **sf config list** (@salesforce/plugin-settings) - List the configuration variables that you've previously set.
  - aliases: force config list (aliases deprecated)
- **sf config set** (@salesforce/plugin-settings) - Set one or more configuration variables, such as your default org.
  - aliases: force config set (aliases deprecated)
  - flags: --global
- **sf config unset** (@salesforce/plugin-settings) - Unset local or global configuration variables.
  - aliases: force config unset (aliases deprecated)
  - flags: --global

## data

- **sf data bulk results** (@salesforce/plugin-data) - Get the results of a bulk ingest job that you previously ran.
  - flags: --job-id* --target-org* --api-version
- **sf data create file** (@salesforce/plugin-data) - Upload a local file to an org.
  - flags: --target-org* --api-version --title --file* --parent-id
- **sf data create record** (@salesforce/plugin-data) - Create and insert a record into a Salesforce or Tooling API object.
  - aliases: force data record create (aliases deprecated)
  - flags: --target-org* --api-version --sobject* --values* --use-tooling-api --skip-assignment-rules
- **sf data delete bulk** (@salesforce/plugin-data) - Bulk delete records from an org using a CSV file. Uses Bulk API 2.0.
  - flags: --target-org* --api-version --file* --sobject* --wait --line-ending=<CRLF|LF> --hard-delete
- **sf data delete record** (@salesforce/plugin-data) - Deletes a single record from a Salesforce or Tooling API object.
  - aliases: force data record delete (aliases deprecated)
  - flags: --target-org* --api-version --sobject* --record-id --where --use-tooling-api
- **sf data delete resume** (@salesforce/plugin-data) - Resume a bulk delete job that you previously started. Uses Bulk API 2.0.
  - flags: --target-org --job-id --use-most-recent --wait --api-version
- **sf data export bulk** (@salesforce/plugin-data) - Bulk export records from an org into a file using a SOQL query. Uses Bulk API 2.0.
  - flags: --target-org* --api-version --wait --query --query-file --all-rows --output-file* --result-format=<csv|json>* --column-delimiter=<BACKQUOTE|CARET|COMMA|PIPE|SEMICOLON|TAB> --line-ending=<LF|CRLF>
- **sf data export resume** (@salesforce/plugin-data) - Resume a bulk export job that you previously started. Uses Bulk API 2.0.
  - flags: --job-id --use-most-recent --api-version
- **sf data export tree** (@salesforce/plugin-data) - Export data from an org into one or more JSON files.
  - aliases: force data tree export (aliases deprecated)
  - flags: --target-org* --api-version --query* --plan --prefix --output-dir
- **sf data get record** (@salesforce/plugin-data) - Retrieve and display a single record of a Salesforce or Tooling API object.
  - aliases: force data record get (aliases deprecated)
  - flags: --target-org* --api-version --sobject* --record-id --where --use-tooling-api
- **sf data import bulk** (@salesforce/plugin-data) - Bulk import records into a Salesforce object from a CSV file. Uses Bulk API 2.0.
  - flags: --file* --sobject* --api-version --wait --target-org* --line-ending=<CRLF|LF> --column-delimiter=<BACKQUOTE|CARET|COMMA|PIPE|SEMICOLON|TAB>
- **sf data import resume** (@salesforce/plugin-data) - Resume a bulk import job that you previously started. Uses Bulk API 2.0.
  - flags: --use-most-recent --job-id --wait
- **sf data import tree** (@salesforce/plugin-data) - Import data from one or more JSON files into an org.
  - aliases: force data tree import (aliases deprecated)
  - flags: --target-org* --api-version --files --plan
- **sf data query** (@salesforce/plugin-data) - Execute a SOQL query.
  - aliases: force data soql query (aliases deprecated)
  - flags: --target-org* --api-version --query --file --use-tooling-api --all-rows --result-format=<human|csv|json> --output-file
- **sf data resume** (@salesforce/plugin-data) - View the status of a bulk data load job or batch.
  - flags: --target-org* --api-version --batch-id --job-id*
- **sf data search** (@salesforce/plugin-data) - Execute a SOSL text-based search query.
  - flags: --target-org* --api-version --query --file --result-format=<human|csv|json>
- **sf data update bulk** (@salesforce/plugin-data) - Bulk update records to an org from a CSV file. Uses Bulk API 2.0.
  - flags: --wait --file* --sobject* --api-version --target-org* --line-ending=<CRLF|LF> --column-delimiter=<BACKQUOTE|CARET|COMMA|PIPE|SEMICOLON|TAB>
- **sf data update record** (@salesforce/plugin-data) - Updates a single record of a Salesforce or Tooling API object.
  - aliases: force data record update (aliases deprecated)
  - flags: --target-org* --api-version --sobject* --record-id --where --values* --use-tooling-api --skip-assignment-rules
- **sf data update resume** (@salesforce/plugin-data) - Resume a bulk update job that you previously started. Uses Bulk API 2.0.
  - flags: --use-most-recent --job-id --wait
- **sf data upsert bulk** (@salesforce/plugin-data) - Bulk upsert records to an org from a CSV file. Uses Bulk API 2.0.
  - flags: --target-org* --api-version --file* --sobject* --wait --line-ending=<CRLF|LF> --column-delimiter=<BACKQUOTE|CARET|COMMA|PIPE|SEMICOLON|TAB> --external-id*
- **sf data upsert resume** (@salesforce/plugin-data) - Resume a bulk upsert job that you previously started. Uses Bulk API 2.0.
  - flags: --target-org --job-id --use-most-recent --wait --api-version

## dev

- **sf dev audit messages** (@salesforce/plugin-dev, JIT) - Audit messages in a plugin's messages directory to locate unused messages and missing messages that have references in source code.
  - flags: --project-dir --messages-dir --source-dir
- **sf dev convert messages** (@salesforce/plugin-dev, JIT) - Convert a .json messages file into Markdown.
  - flags: --project-dir --file-name*
- **sf dev convert script** (@salesforce/plugin-dev, JIT) - Convert a script file that contains deprecated sfdx-style commands to use the new sf-style commands instead.
  - flags: --script*
- **sf dev generate command** (@salesforce/plugin-dev, JIT) - Generate a new sf command.
  - flags: --name* --force --dry-run --nuts --unit
- **sf dev generate flag** (@salesforce/plugin-dev, JIT) - Generate a flag for an existing command.
  - flags: --dry-run
- **sf dev generate plugin** (@salesforce/plugin-dev, JIT) - Generate a new sf plugin.
  - aliases: plugins generate (aliases deprecated)
  - flags: --dry-run

## devops

- **sf devops pipeline create** (@salesforce/plugin-devops-center, JIT) - Create a DevOps Center pipeline.
  - flags: --target-org* --api-version --name* --repo* --repo-type=<github|bitbucket> --create-repo --repo-owner --bitbucket-workspace --bitbucket-project-key --stage --project-id
- **sf devops pipeline get** (@salesforce/plugin-devops-center, JIT) - Get details of a DevOps Center pipeline including its stages, repositories, and connected projects.
  - flags: --target-org* --api-version --pipeline-id*
- **sf devops pipeline list** (@salesforce/plugin-devops-center, JIT) - List DevOps Center pipelines with their stages, repositories, and connected projects.
  - flags: --target-org* --api-version
- **sf devops pipeline project add** (@salesforce/plugin-devops-center, JIT) - Attach a DevOps Center project to a pipeline.
  - flags: --target-org* --api-version --pipeline-id* --project-id*
- **sf devops pipeline project delete** (@salesforce/plugin-devops-center, JIT) - Remove a DevOps Center project's connection to a pipeline.
  - flags: --target-org* --api-version --pipeline-id* --project-id*
- **sf devops pipeline stage add** (@salesforce/plugin-devops-center, JIT) - Add a stage to a DevOps Center pipeline.
  - flags: --target-org* --api-version --pipeline-id* --name* --next-stage-id*
- **sf devops pipeline stage delete** (@salesforce/plugin-devops-center, JIT) - Delete a stage from a DevOps Center pipeline.
  - flags: --target-org* --api-version --pipeline-id* --stage-id*
- **sf devops pipeline stage update** (@salesforce/plugin-devops-center, JIT) - Update a DevOps Center pipeline stage.
  - flags: --target-org* --api-version --stage-id* --name*
- **sf devops pipeline update** (@salesforce/plugin-devops-center, JIT) - Update a DevOps Center pipeline.
  - flags: --target-org* --api-version --pipeline-id* --activate --deactivate --name
- **sf devops project create** (@salesforce/plugin-devops-center, JIT) - Create a DevOps Center project in a DevOps Center org.
  - flags: --target-org* --api-version --name* --description
- **sf devops project list** (@salesforce/plugin-devops-center, JIT) - List all DevOps Center projects in a Salesforce org.
  - flags: --target-org* --api-version
- **sf devops project update** (@salesforce/plugin-devops-center, JIT) - Update a DevOps Center project.
  - flags: --target-org* --api-version --project-id* --name --description --is-active
- **sf devops promote** (@salesforce/plugin-devops-center, JIT) - Promote work items or a pipeline stage to a target pipeline stage.
  - flags: --target-org* --api-version --target-stage-id* --work-item-id --stage-id --deploy-all --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg> --tests --skip-validation --force
- **sf devops promotion complete** (@salesforce/plugin-devops-center, JIT) - Deploy undeployed work items to a pipeline stage org.
  - flags: --target-org* --api-version --target-stage-id* --work-item-id --deploy-all --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg> --tests
- **sf devops promotion validate** (@salesforce/plugin-devops-center, JIT) - Validate work item promotion for a pipeline stage.
  - flags: --target-org* --api-version --target-stage-id* --work-item-id*
- **sf devops request status** (@salesforce/plugin-devops-center, JIT) - Get the status of a request.
  - flags: --target-org* --api-version --request-token*
- **sf devops review create** (@salesforce/plugin-devops-center, JIT) - Create a pull request for a work item branch.
  - flags: --target-org* --api-version --work-item-name --work-item-id
- **sf devops stage branch add** (@salesforce/plugin-devops-center, JIT) - Add a source code repository branch to a pipeline stage.
  - flags: --target-org* --api-version --pipeline-id* --stage-id* --branch-name* --create-vcs-branch --force
- **sf devops stage branch delete** (@salesforce/plugin-devops-center, JIT) - Delete the source code repository branch associated with a pipeline stage.
  - flags: --target-org* --api-version --pipeline-id* --stage-id*
- **sf devops stage environment add** (@salesforce/plugin-devops-center, JIT) - Add a Salesforce environment to a pipeline stage.
  - flags: --target-org* --api-version --pipeline-id* --stage-id* --environment-name* --org-type=<Production|Sandbox>* --no-browser --force
- **sf devops stage environment delete** (@salesforce/plugin-devops-center, JIT) - Delete an environment from a DevOps Center pipeline stage.
  - flags: --target-org* --api-version --pipeline-id* --environment-id*
- **sf devops work-item combine** (@salesforce/plugin-devops-center, JIT) - Prepare work items to be combined for custom promotion.
  - flags: --target-org* --api-version --parent-work-item-id* --child-work-item-id* --target-stage-id*
- **sf devops work-item create** (@salesforce/plugin-devops-center, JIT) - Create a new work item in a DevOps Center project.
  - flags: --target-org* --api-version --project-id* --subject* --description
- **sf devops work-item list** (@salesforce/plugin-devops-center, JIT) - List all work items for a DevOps Center project.
  - flags: --target-org* --api-version --project-id*
- **sf devops work-item prepare** (@salesforce/plugin-devops-center, JIT) - Prepare a work item for one-off promotion between pipeline stages.
  - flags: --target-org* --api-version --work-item-id* --target-stage-id*
- **sf devops work-item update** (@salesforce/plugin-devops-center, JIT) - Update a work item in DevOps Center.
  - flags: --target-org* --api-version --work-item-name --work-item-id --subject --description --status=<In Progress|Ready to Promote>

## doctor

- **sf doctor** (@salesforce/plugin-info) - Gather CLI configuration data and run diagnostic tests to discover and report potential problems in your environment.
  - flags: --command --plugin --output-dir --create-issue

## flow

- **sf flow get test** (@salesforce/plugin-flow, JIT) - Display test results for a specific asynchronous test run.
  - flags: --target-org* --api-version --test-run-id* --code-coverage --detailed-coverage --output-dir --result-format=<human|tap|junit|json> --concise
- **sf flow run test** (@salesforce/plugin-flow, JIT) - Invoke flow tests in an org.
  - flags: --target-org* --api-version --result-format=<human|tap|junit|json> --concise --output-dir --code-coverage --synchronous --test-level=<RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests> --class-names --suite-names --tests

## force

- **sf force data bulk delete** (@salesforce/plugin-data) - Bulk delete records from an org using a CSV file. Uses Bulk API 1.0.
  - flags: --target-org* --api-version --file* --sobject* --wait
- **sf force data bulk status** (@salesforce/plugin-data) - View the status of a bulk data load job or batch. Uses Bulk API 1.0.
  - flags: --target-org* --api-version --batch-id --job-id*
- **sf force data bulk upsert** (@salesforce/plugin-data) - Bulk upsert records to an org from a CSV file. Uses Bulk API 1.0.
  - flags: --target-org* --api-version --external-id* --file* --sobject* --wait --serial
- **sf force lightning lwc test create** (@salesforce/sfdx-plugin-lwc-test, JIT) - 
  - flags: --filepath*
- **sf force lightning lwc test run** (@salesforce/sfdx-plugin-lwc-test, JIT) - 
  - flags: --debug --watch
- **sf force lightning lwc test setup** (@salesforce/sfdx-plugin-lwc-test, JIT) - 
- **sf force package push-upgrade list** (@salesforce/plugin-packaging) - Lists the status of push upgrade requests for a given package.
  - aliases: force package push-upgrade list
  - flags: --target-dev-hub* --api-version --package* --scheduled-last-days --status=<Created|Cancelled|Pending|In Progress|Failed|Succeeded> --show-push-migrations-only

## help

- **sf help** (@oclif/plugin-help) - 
  - flags: --nested-commands

## info

- **sf info releasenotes display** (@salesforce/plugin-info) - Display Salesforce CLI release notes on the command line.
  - aliases: whatsnew
  - flags: --version

## lightning

- **sf lightning dev app** (@salesforce/plugin-lightning-dev, JIT) - Preview a Lightning Experience app locally and in real-time, without deploying it.
  - flags: --name --target-org* --device-type=<desktop|ios|android> --device-id --api-version
- **sf lightning dev component** (@salesforce/plugin-lightning-dev, JIT) - Preview LWC components in isolation.
  - flags: --name --api-version --client-select --target-org*
- **sf lightning dev site** (@salesforce/plugin-lightning-dev, JIT) - Preview an Experience Builder site locally and in real-time, without deploying it.
  - flags: --name --target-org* --api-version

## logic

- **sf logic get test** [BETA] (@salesforce/plugin-apex) - Get the results of a test run.
  - flags: --target-org* --api-version --test-run-id* --code-coverage --detailed-coverage --output-dir --result-format=<human|tap|junit|json> --concise
- **sf logic run test** [BETA] (@salesforce/plugin-apex) - Invoke tests for Apex and Flows in an org.
  - flags: --target-org* --api-version --code-coverage --output-dir --test-level=<RunLocalTests|RunAllTestsInOrg|RunSpecifiedTests> --class-names --result-format=<human|tap|junit|json> --suite-names --tests --wait --synchronous --detailed-coverage --concise --test-category=<Apex|Flow>

## org

- **sf org assign permset** (@salesforce/plugin-user) - Assign a permission set to one or more org users.
  - flags: --name* --on-behalf-of --target-org* --api-version
- **sf org assign permsetlicense** (@salesforce/plugin-user) - Assign a permission set license to one or more org users.
  - flags: --name* --on-behalf-of --target-org* --api-version
- **sf org auth show-access-token** (@salesforce/plugin-org) - Show the current access token for an org.
  - flags: --target-org* --no-prompt
- **sf org auth show-sfdx-auth-url** (@salesforce/plugin-org) - Show the SFDX Auth URL for an org.
  - flags: --target-org* --no-prompt
- **sf org auth show-user-password** (@salesforce/plugin-org) - Show the stored password for an org's user.
  - flags: --target-org* --no-prompt
- **sf org create agent-user** (@salesforce/plugin-org) - Create the default Salesforce user that is used to run an agent.
  - flags: --target-org* --api-version --base-username --first-name --last-name
- **sf org create sandbox** (@salesforce/plugin-org) - Create a sandbox org.
  - aliases: env create sandbox (aliases deprecated)
  - flags: --definition-file --set-default --alias --wait --poll-interval --async --name --source-sandbox-name --source-id --license-type=<Developer|Developer_Pro|Partial|Full> --target-org* --no-prompt --no-track-source
- **sf org create scratch** (@salesforce/plugin-org) - Create a scratch org.
  - aliases: env create scratch (aliases deprecated)
  - flags: --alias --async --set-default --definition-file --target-dev-hub* --no-ancestors --edition=<developer|enterprise|group|professional|partner-developer|partner-enterprise|partner-group|partner-professional> --snapshot --no-namespace --duration-days --wait --api-version --client-id --track-source --username --description --name --release=<preview|previous> --admin-email --source-org
- **sf org create shape** (@salesforce/plugin-signups, JIT) - Create a scratch org configuration (shape) based on the specified source org.
  - aliases: force org shape create (aliases deprecated)
  - flags: --target-org* --api-version
- **sf org create snapshot** (@salesforce/plugin-signups, JIT) - Create a snapshot of a scratch org.
  - aliases: force org snapshot create (aliases deprecated)
  - flags: --target-dev-hub* --api-version --source-org* --name* --description
- **sf org create user** (@salesforce/plugin-user) - Create a user for a scratch org.
  - aliases: force user create (aliases deprecated)
  - flags: --set-alias --definition-file --set-unique-username --target-org* --api-version
- **sf org delete sandbox** (@salesforce/plugin-org) - Delete a sandbox.
  - aliases: env delete sandbox (aliases deprecated)
  - flags: --target-org* --no-prompt
- **sf org delete scratch** (@salesforce/plugin-org) - Delete a scratch org.
  - aliases: env delete scratch (aliases deprecated)
  - flags: --target-org* --no-prompt
- **sf org delete shape** (@salesforce/plugin-signups, JIT) - Delete all org shapes for a target org.
  - aliases: force org shape delete (aliases deprecated)
  - flags: --target-org* --api-version --no-prompt
- **sf org delete snapshot** (@salesforce/plugin-signups, JIT) - Delete a scratch org snapshot.
  - aliases: force org snapshot delete (aliases deprecated)
  - flags: --target-dev-hub* --api-version --snapshot* --no-prompt
- **sf org disable tracking** (@salesforce/plugin-org) - Prevent Salesforce CLI from tracking changes in your source files between your project and an org.
  - flags: --target-org*
- **sf org display** (@salesforce/plugin-org) - Display information about an org.
  - aliases: force org display (aliases deprecated)
  - flags: --target-org* --api-version --verbose
- **sf org display user** (@salesforce/plugin-user) - Display information about a Salesforce user.
  - aliases: force user display (aliases deprecated)
  - flags: --target-org* --api-version
- **sf org enable tracking** (@salesforce/plugin-org) - Allow Salesforce CLI to track changes in your source files between your project and an org.
  - flags: --target-org*
- **sf org generate password** (@salesforce/plugin-user) - Generate a random password for scratch org users.
  - flags: --on-behalf-of --length --complexity --target-org* --api-version
- **sf org get snapshot** (@salesforce/plugin-signups, JIT) - Get details about a scratch org snapshot.
  - aliases: force org snapshot get (aliases deprecated)
  - flags: --target-dev-hub* --api-version --snapshot*
- **sf org list** (@salesforce/plugin-org) - List all orgs you’ve created or authenticated to.
  - aliases: force org list (aliases deprecated)
  - flags: --verbose --all --clean --no-prompt --skip-connection-status
- **sf org list auth** (@salesforce/plugin-auth) - List authorization information about the orgs you created or logged into.
  - aliases: force auth list, auth list (aliases deprecated)
- **sf org list limits** (@salesforce/plugin-limits) - Display information about limits in your org.
  - aliases: force limits api display, limits api display (aliases deprecated)
  - flags: --target-org* --api-version
- **sf org list metadata** (@salesforce/plugin-org) - List the metadata components and properties of a specified type.
  - aliases: force mdapi listmetadata (aliases deprecated)
  - flags: --api-version --target-org* --output-file --metadata-type* --folder
- **sf org list metadata-types** (@salesforce/plugin-org) - Display details about the metadata types that are enabled for your org.
  - aliases: force mdapi describemetadata (aliases deprecated)
  - flags: --api-version --target-org* --output-file
- **sf org list shape** (@salesforce/plugin-signups, JIT) - List all org shapes you’ve created.
  - aliases: force org shape list (aliases deprecated)
- **sf org list snapshot** (@salesforce/plugin-signups, JIT) - List scratch org snapshots.
  - aliases: force org snapshot list (aliases deprecated)
  - flags: --target-dev-hub* --api-version
- **sf org list sobject record-counts** (@salesforce/plugin-limits) - Display record counts for the specified standard or custom objects.
  - aliases: force limits recordcounts display, limits recordcounts display (aliases deprecated)
  - flags: --sobject --target-org* --api-version
- **sf org list users** (@salesforce/plugin-user) - List all locally-authenticated users of an org.
  - aliases: force user list (aliases deprecated)
  - flags: --target-org* --api-version
- **sf org login access-token** (@salesforce/plugin-auth) - Authorize an org using an existing Salesforce access token.
  - aliases: force auth accesstoken store, auth accesstoken store (aliases deprecated)
  - flags: --instance-url* --set-default-dev-hub --set-default --alias --no-prompt
- **sf org login jwt** (@salesforce/plugin-auth) - Log in to a Salesforce org using a JSON web token (JWT).
  - aliases: force auth jwt grant, auth jwt grant (aliases deprecated)
  - flags: --username* --jwt-key-file* --client-id* --instance-url --set-default-dev-hub --set-default --alias
- **sf org login sfdx-url** (@salesforce/plugin-auth) - Authorize an org using a Salesforce DX authorization URL stored in a file or through standard input (stdin).
  - aliases: force auth sfdxurl store, auth sfdxurl store (aliases deprecated)
  - flags: --sfdx-url-file --sfdx-url-stdin --set-default-dev-hub --set-default --alias
- **sf org login web** (@salesforce/plugin-auth) - Log in to a Salesforce org using the web server flow.
  - aliases: force auth web login, auth web login (aliases deprecated)
  - flags: --browser=<chrome|edge|firefox> --client-id --instance-url --set-default-dev-hub --set-default --alias --client-app --username --scopes
- **sf org logout** (@salesforce/plugin-auth) - Log out of a Salesforce org.
  - aliases: force auth logout, auth logout (aliases deprecated)
  - flags: --target-org --client-app --all --no-prompt
- **sf org open** (@salesforce/plugin-org) - Open your default scratch org, or another specified org, in a browser.
  - aliases: force org open, force source open (aliases deprecated)
  - flags: --target-org* --api-version --private --browser=<chrome|edge|firefox> --path --url-only --source-file
- **sf org open agent** (@salesforce/plugin-org) - Open an agent in your org's Agentforce Builder UI in a browser.
  - flags: --target-org* --api-version --api-name --private --browser=<chrome|edge|firefox> --url-only --authoring-bundle --version
- **sf org refresh sandbox** (@salesforce/plugin-org) - Refresh a sandbox org using the sandbox name.
  - flags: --no-auto-activate --wait --poll-interval --source-sandbox-name --source-id --async --name --definition-file --target-org* --no-prompt
- **sf org resume sandbox** (@salesforce/plugin-org) - Check the status of a sandbox creation, and log in to it if it's ready.
  - aliases: env resume sandbox (aliases deprecated)
  - flags: --wait --name --job-id --use-most-recent --target-org
- **sf org resume scratch** (@salesforce/plugin-org) - Resume the creation of an incomplete scratch org.
  - aliases: env resume scratch (aliases deprecated)
  - flags: --job-id --use-most-recent --wait

## package

- **sf package convert** (@salesforce/plugin-packaging) - Convert a managed-released first-generation managed package into a second-generation managed package.
  - aliases: force package convert (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --installation-key --definition-file --installation-key-bypass --wait --seed-metadata --verbose --patch-version --code-coverage
- **sf package create** (@salesforce/plugin-packaging) - Create a package.
  - aliases: force package create (aliases deprecated)
  - flags: --target-dev-hub* --api-version --name* --package-type=<Managed|Unlocked>* --description --no-namespace --path* --org-dependent --error-notification-username
- **sf package delete** (@salesforce/plugin-packaging) - Delete a package.
  - aliases: force package delete (aliases deprecated)
  - flags: --target-dev-hub* --api-version --no-prompt --package*
- **sf package install** (@salesforce/plugin-packaging) - Install or upgrade a version of a package in the target org.
  - aliases: force package install (aliases deprecated)
  - flags: --target-org* --api-version --wait --installation-key --publish-wait --no-prompt --package* --apex-compile=<all|package> --security-type=<AllUsers|AdminsOnly> --upgrade-type=<DeprecateOnly|Mixed|Delete>
- **sf package install report** (@salesforce/plugin-packaging) - Retrieve the status of a package installation request.
  - aliases: force package install report (aliases deprecated)
  - flags: --target-org* --api-version --request-id*
- **sf package installed list** (@salesforce/plugin-packaging) - List the org’s installed packages.
  - aliases: force package installed list (aliases deprecated)
  - flags: --target-org* --api-version
- **sf package list** (@salesforce/plugin-packaging) - List all packages in the Dev Hub org.
  - aliases: force package list (aliases deprecated)
  - flags: --target-dev-hub* --api-version --verbose
- **sf package push-upgrade abort** (@salesforce/plugin-packaging) - Abort a package push upgrade that has been scheduled. Only push upgrade requests with a status of Created or Pending can be aborted.
  - flags: --target-dev-hub* --api-version --push-request-id*
- **sf package push-upgrade list** (@salesforce/plugin-packaging) - Lists the status of push upgrade requests for a given package.
  - aliases: force package push-upgrade list
  - flags: --target-dev-hub* --api-version --package* --scheduled-last-days --status=<Created|Cancelled|Pending|In Progress|Failed|Succeeded> --show-push-migrations-only
- **sf package push-upgrade report** (@salesforce/plugin-packaging) - Retrieve the status of a package push upgrade.
  - aliases: force package push-upgrade report (aliases deprecated)
  - flags: --target-dev-hub* --api-version --push-request-id*
- **sf package push-upgrade schedule** (@salesforce/plugin-packaging) - Schedule a package push upgrade.
  - flags: --target-dev-hub* --api-version --package* --start-time --org-list --org-file --migrate-to-2gp
- **sf package uninstall** (@salesforce/plugin-packaging) - Uninstall a second-generation package from the target org.
  - aliases: force package uninstall (aliases deprecated)
  - flags: --target-org* --api-version --wait --package*
- **sf package uninstall report** (@salesforce/plugin-packaging) - Retrieve the status of a package uninstall request.
  - aliases: force package uninstall report (aliases deprecated)
  - flags: --target-org* --api-version --request-id*
- **sf package update** (@salesforce/plugin-packaging) - Update package details.
  - aliases: force package update (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --name --description --error-notification-username --enable-app-analytics --recommended-version-id --skip-ancestor-check
- **sf package version create** (@salesforce/plugin-packaging) - Create a package version in the Dev Hub org.
  - aliases: force package version create (aliases deprecated)
  - flags: --target-dev-hub* --api-version --branch --code-coverage --definition-file --installation-key --installation-key-bypass --package --path --post-install-script --post-install-url --releasenotes-url --skip-ancestor-check --skip-validation --async-validation --generate-pkg-zip --tag --uninstall-script --version-description --version-name --version-number --wait --language --verbose
- **sf package version create list** (@salesforce/plugin-packaging) - List package version creation requests.
  - aliases: force package version create list (aliases deprecated)
  - flags: --target-dev-hub* --api-version --created-last-days --status=<Queued|InProgress|Success|Error> --show-conversions-only --verbose
- **sf package version create report** (@salesforce/plugin-packaging) - Retrieve details about a package version creation request.
  - aliases: force package version create report (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package-create-request-id*
- **sf package version delete** (@salesforce/plugin-packaging) - Delete a package version.
  - aliases: force package version delete (aliases deprecated)
  - flags: --target-dev-hub* --api-version --no-prompt --package*
- **sf package version displayancestry** (@salesforce/plugin-packaging) - Display the ancestry tree for a 2GP managed package version.
  - aliases: force package version displayancestry (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --dot-code --verbose
- **sf package version displaydependencies** (@salesforce/plugin-packaging) - Display the dependency graph for an unlocked or 2GP managed package version.
  - flags: --target-dev-hub* --api-version --package* --installation-key --edge-direction=<root-first|root-last> --verbose
- **sf package version list** (@salesforce/plugin-packaging) - List all package versions in the Dev Hub org.
  - aliases: force package version list (aliases deprecated)
  - flags: --target-dev-hub* --api-version --created-last-days --concise --show-conversions-only --modified-last-days --packages --released --branch --order-by --verbose
- **sf package version promote** (@salesforce/plugin-packaging) - Promote a package version to released.
  - aliases: force package version promote (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --no-prompt
- **sf package version report** (@salesforce/plugin-packaging) - Retrieve details about a package version in the Dev Hub org.
  - aliases: force package version report (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --verbose
- **sf package version retrieve** (@salesforce/plugin-packaging) - Retrieve package metadata for a specified package version. Package metadata can be retrieved for only second-generation managed package versions or unlocked packages.
  - flags: --api-version --target-dev-hub* --package* --output-dir
- **sf package version update** (@salesforce/plugin-packaging) - Update a package version.
  - aliases: force package version update (aliases deprecated)
  - flags: --target-dev-hub* --api-version --package* --version-name --version-description --branch --tag --installation-key

## package1

- **sf package1 version create** (@salesforce/plugin-packaging) - Create a first-generation package version in the release org.
  - aliases: force package1 version create (aliases deprecated)
  - flags: --target-org* --api-version --package-id* --name* --description --version --managed-released --release-notes-url --post-install-url --installation-key --wait
- **sf package1 version create get** (@salesforce/plugin-packaging) - Retrieve the status of a package version creation request.
  - aliases: force package1 version create get (aliases deprecated)
  - flags: --target-org* --api-version --request-id*
- **sf package1 version display** (@salesforce/plugin-packaging) - Display details about a first-generation package version.
  - aliases: force package1 version display (aliases deprecated)
  - flags: --target-org* --api-version --package-version-id*
- **sf package1 version list** (@salesforce/plugin-packaging) - List package versions for the specified first-generation package or for the org.
  - aliases: force package1 version list (aliases deprecated)
  - flags: --target-org* --api-version --package-id

## plugins

- **sf plugins** (@oclif/plugin-plugins) - 
  - flags: --core
- **sf plugins add** (@oclif/plugin-plugins) - Installs a plugin into sf.
  - aliases: plugins add
  - flags: --force --help --silent --verbose
- **sf plugins discover** (@salesforce/plugin-marketplace) - See a list of 3rd-party sf plugins you can install.
- **sf plugins inspect** (@oclif/plugin-plugins) - 
  - flags: --help --verbose
- **sf plugins install** (@oclif/plugin-plugins) - Installs a plugin into sf.
  - aliases: plugins add
  - flags: --force --help --silent --verbose
- **sf plugins link** (@oclif/plugin-plugins) - Links a plugin into the CLI for development.
  - flags: --help --install --verbose
- **sf plugins remove** (@oclif/plugin-plugins) - 
  - aliases: plugins unlink, plugins remove
  - flags: --help --verbose
- **sf plugins reset** (@oclif/plugin-plugins) - Remove all user-installed and linked plugins.
  - flags: --hard --reinstall
- **sf plugins trust allowlist add** (@salesforce/plugin-trust) - Add plugins to the plugin allowlist.
  - flags: --name*
- **sf plugins trust allowlist list** (@salesforce/plugin-trust) - List the plugins on the plugin allowlist.
- **sf plugins trust allowlist remove** (@salesforce/plugin-trust) - Remove plugins from the plugin allowlist.
  - flags: --name*
- **sf plugins trust verify** (@salesforce/plugin-trust) - Validate a digital signature.
  - flags: --npm* --registry
- **sf plugins uninstall** (@oclif/plugin-plugins) - 
  - aliases: plugins unlink, plugins remove
  - flags: --help --verbose
- **sf plugins unlink** (@oclif/plugin-plugins) - 
  - aliases: plugins unlink, plugins remove
  - flags: --help --verbose
- **sf plugins update** (@oclif/plugin-plugins) - 
  - flags: --help --verbose

## project

- **sf project convert mdapi** (@salesforce/plugin-deploy-retrieve) - Convert metadata retrieved via Metadata API into the source format used in Salesforce DX projects.
  - aliases: force mdapi convert (aliases deprecated)
  - flags: --api-version --root-dir* --output-dir --manifest --metadata-dir --metadata
- **sf project convert source** (@salesforce/plugin-deploy-retrieve) - Convert source-formatted files into metadata that you can deploy using Metadata API.
  - aliases: force source convert (aliases deprecated)
  - flags: --api-version --root-dir --output-dir --package-name --manifest --source-dir --metadata
- **sf project convert source-behavior** [BETA] (@salesforce/plugin-deploy-retrieve) - Enable a behavior of your project source files, and then update your Salesforce DX project to implement the behavior.
  - flags: --behavior=<decomposeCustomLabelsBeta2|decomposeCustomLabelsBeta|decomposePermissionSetBeta|decomposePermissionSetBeta2|decomposeSharingRulesBeta|decomposeWorkflowBeta|decomposeExternalServiceRegistrationBeta>* --dry-run --preserve-temp-dir --target-org
- **sf project delete source** (@salesforce/plugin-deploy-retrieve) - Delete source from your project and from a non-source-tracked org.
  - aliases: force source delete (aliases deprecated)
  - flags: --api-version --target-org* --check-only --wait --tests --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg|RunRelevantTests> --no-prompt --metadata --source-dir --track-source --force-overwrite --verbose
- **sf project delete tracking** (@salesforce/plugin-deploy-retrieve) - Delete all local source tracking information.
  - aliases: force source tracking clear (aliases deprecated)
  - flags: --api-version --target-org* --no-prompt
- **sf project deploy cancel** (@salesforce/plugin-deploy-retrieve) - Cancel a deploy operation.
  - aliases: deploy metadata cancel (aliases deprecated)
  - flags: --target-org --async --job-id --use-most-recent --wait
- **sf project deploy pipeline quick** [BETA] (@salesforce/plugin-devops-center, JIT) - Quickly deploy a validated deployment to an org.
  - flags: --async --concise --verbose --wait --devops-center-username* --job-id --use-most-recent
- **sf project deploy pipeline report** [BETA] (@salesforce/plugin-devops-center, JIT) - Check the status of a pipeline deploy operation.
  - flags: --devops-center-username* --job-id --use-most-recent
- **sf project deploy pipeline resume** [BETA] (@salesforce/plugin-devops-center, JIT) - Resume watching a pipeline deploy operation.
  - flags: --devops-center-username* --job-id --use-most-recent --concise --verbose --wait
- **sf project deploy pipeline start** [BETA] (@salesforce/plugin-devops-center, JIT) - Deploy changes from a branch to the pipeline stage’s org.
  - flags: --branch-name* --bundle-version-name --deploy-all --devops-center-project-name* --devops-center-username* --tests --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg> --async --wait --verbose --concise
- **sf project deploy pipeline validate** [BETA] (@salesforce/plugin-devops-center, JIT) - Perform a validate-only deployment from a branch to the pipeline stage’s org.
  - flags: --branch-name* --bundle-version-name --deploy-all --devops-center-project-name* --devops-center-username* --tests --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg> --async --wait --verbose --concise
- **sf project deploy preview** (@salesforce/plugin-deploy-retrieve) - Preview a deployment to see what will deploy to the org, the potential conflicts, and the ignored files.
  - aliases: deploy metadata preview (aliases deprecated)
  - flags: --ignore-conflicts --manifest --metadata --source-dir --target-org* --concise
- **sf project deploy quick** (@salesforce/plugin-deploy-retrieve) - Quickly deploy a validated deployment to an org.
  - aliases: deploy metadata quick (aliases deprecated)
  - flags: --async --concise --job-id --target-org --use-most-recent --verbose --wait --api-version
- **sf project deploy report** (@salesforce/plugin-deploy-retrieve) - Check or poll for the status of a deploy operation.
  - aliases: deploy metadata report (aliases deprecated)
  - flags: --target-org --job-id --use-most-recent --coverage-formatters=<clover|cobertura|html-spa|html|json|json-summary|lcovonly|none|teamcity|text|text-summary> --junit --results-dir --wait
- **sf project deploy resume** (@salesforce/plugin-deploy-retrieve) - Resume watching a deploy operation and update source tracking when the deploy completes.
  - aliases: deploy metadata resume (aliases deprecated)
  - flags: --concise --job-id --use-most-recent --verbose --wait --coverage-formatters=<clover|cobertura|html-spa|html|json|json-summary|lcovonly|none|teamcity|text|text-summary> --junit --results-dir
- **sf project deploy start** (@salesforce/plugin-deploy-retrieve) - Deploy metadata to an org from your local project.
  - aliases: deploy metadata (aliases deprecated)
  - flags: --api-version --async --concise --dry-run --ignore-conflicts --ignore-errors --ignore-warnings --manifest --metadata --metadata-dir --single-package --source-dir --target-org* --tests --test-level=<NoTestRun|RunSpecifiedTests|RunLocalTests|RunAllTestsInOrg|RunRelevantTests> --verbose --wait --purge-on-delete --pre-destructive-changes --post-destructive-changes --coverage-formatters=<clover|cobertura|html-spa|html|json|json-summary|lcovonly|none|teamcity|text|text-summary> --junit --results-dir
- **sf project deploy validate** (@salesforce/plugin-deploy-retrieve) - Validate a metadata deployment without actually executing it.
  - aliases: deploy metadata validate (aliases deprecated)
  - flags: --api-version --async --concise --manifest --metadata --source-dir --metadata-dir --single-package --target-org* --tests --test-level=<RunAllTestsInOrg|RunLocalTests|RunSpecifiedTests|RunRelevantTests> --verbose --wait --ignore-warnings --coverage-formatters=<clover|cobertura|html-spa|html|json|json-summary|lcovonly|none|teamcity|text|text-summary> --junit --results-dir --purge-on-delete --pre-destructive-changes --post-destructive-changes
- **sf project generate manifest** (@salesforce/plugin-deploy-retrieve) - Create a project manifest that lists the metadata components you want to deploy or retrieve.
  - aliases: force source manifest create (aliases deprecated)
  - flags: --api-version --metadata --source-dir --name --type=<pre|post|destroy|package> --include-packages=<managed|unlocked> --excluded-metadata --from-org --output-dir
- **sf project list ignored** (@salesforce/plugin-deploy-retrieve) - Check your local project package directories for forceignored files.
  - aliases: force source ignored list (aliases deprecated)
  - flags: --source-dir
- **sf project reset tracking** (@salesforce/plugin-deploy-retrieve) - Reset local and remote source tracking.
  - aliases: force source tracking reset (aliases deprecated)
  - flags: --target-org* --api-version --revision --no-prompt
- **sf project retrieve preview** (@salesforce/plugin-deploy-retrieve) - Preview a retrieval to see what will be retrieved from the org, the potential conflicts, and the ignored files.
  - aliases: retrieve metadata preview (aliases deprecated)
  - flags: --ignore-conflicts --target-org* --concise
- **sf project retrieve start** (@salesforce/plugin-deploy-retrieve) - Retrieve metadata from an org to your local project.
  - aliases: retrieve metadata (aliases deprecated)
  - flags: --api-version --ignore-conflicts --manifest --metadata --package-name --root-type-with-dependencies=<Bot|AiAgentDefinitionVersion> --output-dir --single-package --source-dir --target-metadata-dir --target-org* --wait --unzip --zip-file-name

## schema

- **sf schema generate field** (@salesforce/plugin-sobject) - Generate metadata source files for a new custom field on a specified object.
  - aliases: generate metadata field (aliases deprecated)
  - flags: --label* --object
- **sf schema generate platformevent** (@salesforce/plugin-sobject) - Generate metadata source files for a new platform event.
  - aliases: generate metadata platformevent (aliases deprecated)
  - flags: --label*
- **sf schema generate sobject** (@salesforce/plugin-sobject) - Generate metadata source files for a new custom object.
  - aliases: generate metadata sobject (aliases deprecated)
  - flags: --label* --use-default-features
- **sf schema generate tab** (@salesforce/plugin-sobject) - Generate the metadata source files for a new custom tab on a custom object.
  - aliases: generate metadata tab (aliases deprecated)
  - flags: --object* --directory* --icon*

## search

- **sf search** (@oclif/plugin-search) - Search for a command.

## sobject

- **sf sobject describe** (@salesforce/plugin-schema) - Display the metadata for a standard or custom object or a Tooling API object.
  - aliases: force schema sobject describe (aliases deprecated)
  - flags: --target-org* --api-version --sobject* --use-tooling-api
- **sf sobject list** (@salesforce/plugin-schema) - List all Salesforce objects of a specified category.
  - aliases: force schema sobject list (aliases deprecated)
  - flags: --target-org* --api-version --sobject

## template

- **sf template generate analytics template** (@salesforce/plugin-templates) - Generate a simple Analytics template.
  - aliases: force analytics template create, analytics generate template (aliases deprecated)
  - flags: --output-dir --api-version --name*
- **sf template generate apex class** (@salesforce/plugin-templates) - Generate an Apex class.
  - aliases: force apex class create, apex generate class (aliases deprecated)
  - flags: --name* --template=<ApexException|ApexUnitTest|BasicUnitTest|Batchable|DefaultApexClass|InboundEmailService|Queueable> --output-dir --api-version
- **sf template generate apex trigger** (@salesforce/plugin-templates) - Generate an Apex trigger.
  - aliases: force apex trigger create, apex generate trigger (aliases deprecated)
  - flags: --name* --template=<ApexTrigger> --output-dir --api-version --sobject --event=<before insert|before update|before delete|after insert|after update|after delete|after undelete>
- **sf template generate digital-experience site** [PREVIEW] (@salesforce/plugin-templates) - Generate an Experience Cloud site.
  - flags: --target-org --name* --template-name=<Build Your Own (LWR)>* --url-path-prefix --admin-email --output-dir
- **sf template generate flexipage** [BETA] (@salesforce/plugin-templates) - Generate a FlexiPage, also known as a Lightning page.
  - flags: --name* --template=<RecordPage|AppPage|HomePage>* --output-dir --api-version --label --description --sobject --primary-field --secondary-fields --detail-fields
- **sf template generate lightning app** (@salesforce/plugin-templates) - Generate a Lightning App.
  - aliases: force lightning app create, lightning generate app (aliases deprecated)
  - flags: --name* --template=<DefaultLightningApp> --output-dir --api-version
- **sf template generate lightning component** (@salesforce/plugin-templates) - Generate a bundle for an Aura component or a Lightning web component.
  - aliases: force lightning component create, lightning generate component (aliases deprecated)
  - flags: --name* --template=<default|analyticsDashboard|analyticsDashboardWithStep|typescript> --output-dir --api-version --type=<aura|lwc>
- **sf template generate lightning event** (@salesforce/plugin-templates) - Generate a Lightning Event.
  - aliases: force lightning event create, lightning generate event (aliases deprecated)
  - flags: --name* --template=<DefaultLightningEvt> --output-dir --api-version
- **sf template generate lightning interface** (@salesforce/plugin-templates) - Generate a Lightning Interface.
  - aliases: force lightning interface create, lightning generate interface (aliases deprecated)
  - flags: --name* --template=<DefaultLightningIntf> --output-dir --api-version
- **sf template generate lightning test** (@salesforce/plugin-templates) - Generate a Lightning test.
  - aliases: force lightning test create, lightning generate test (aliases deprecated)
  - flags: --name* --template=<DefaultLightningTest> --output-dir --api-version
- **sf template generate lightning-out** (@salesforce/plugin-templates) - Generate the required metadata to scaffold a Lightning Out 2.0 app.
  - flags: --app-name --eca-name --runtime=<LWR_CORE|CLWR> --host-domains --components --eca-contact-email --eca-callback-url --site --access=<guest|authenticated> --definition-file --output-dir
- **sf template generate project** (@salesforce/plugin-templates) - Generate a Salesforce DX project.
  - aliases: force project create, project generate (aliases deprecated)
  - flags: --name* --template=<standard|empty|analytics|reactinternalapp|reactexternalapp|angularinternalapp|angularexternalapp|vueinternalapp|vueexternalapp|agent> --output-dir --namespace --default-package-dir --manifest --lwc-language=<javascript|typescript> --api-version
- **sf template generate static-resource** (@salesforce/plugin-templates) - Generate a static resource.
  - aliases: force staticresource create, static-resource generate (aliases deprecated)
  - flags: --name* --type --output-dir --api-version
- **sf template generate ui-bundle** (@salesforce/plugin-templates) - Generate a UI bundle, which contains the code and metadata to build a UI experience that uses non-native Salesforce frameworks, such as React or Angular.
  - flags: --name* --template=<default|reactbasic|angularbasic|vuebasic> --label --output-dir --api-version
- **sf template generate ui-embedding** (@salesforce/plugin-templates) - Generate a Lightning Web Component (LWC) bundle that wraps the <lightning-ui-embedding> base component.
  - flags: --name* --src* --sandbox=<allow-forms|allow-modals|allow-orientation-lock|allow-pointer-lock|allow-popups|allow-popups-to-escape-sandbox|allow-presentation|allow-same-origin|allow-scripts|allow-storage-access-by-user-activation|allow-top-navigation|allow-top-navigation-by-user-activation>* --title* --output-dir --api-version
- **sf template generate visualforce component** (@salesforce/plugin-templates) - Generate a Visualforce Component.
  - aliases: force visualforce component create, visualforce generate component (aliases deprecated)
  - flags: --name* --template=<DefaultVFComponent> --output-dir --api-version --label*
- **sf template generate visualforce page** (@salesforce/plugin-templates) - Generate a Visualforce Page.
  - aliases: force visualforce page create, visualforce generate page (aliases deprecated)
  - flags: --name* --output-dir --api-version --label*

## ui-bundle

- **sf ui-bundle dev** (@salesforce/plugin-ui-bundle-dev, JIT) - Preview a UI bundle locally and in real-time, without deploying it to your org.
  - flags: --name --url --port --target-org* --open

## update

- **sf update** (@oclif/plugin-update) - 
  - flags: --available --force --interactive --verbose --version

## version

- **sf version** (@oclif/plugin-version) - 
  - flags: --verbose

## whatsnew

- **sf whatsnew** (@salesforce/plugin-info) - Display Salesforce CLI release notes on the command line.
  - aliases: whatsnew
  - flags: --version

## which

- **sf which** (@oclif/plugin-which) - 
