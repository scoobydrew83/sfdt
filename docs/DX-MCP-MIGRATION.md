# From the Salesforce DX MCP server to sfdt

Salesforce's local DX MCP server reached end of life on 2 November 2026. This table lists the 74
generally available tools of its version 0.30.15 (read from the server on 16 December 2026) and the
sfdt MCP tool that does the same or part of it. 11 of them have one; the other 63 have none in sfdt.
Most of those return written guidance for building components, or work with DevOps Center.

The arguments differ: read the sfdt tool in [MCP.md](./MCP.md). Two differences hold for all of
them. sfdt works in a project with an `.sfdt/` folder (`sfdt init`), and every sfdt tool that changes
something needs `confirmExecution`, a write to an org also
[a person's agreement](./MCP.md#who-confirms-a-write).

| DX MCP tool | sfdt tool | Difference, or what the tool was for |
|---|---|---|
| `assign_permission_set` | `sfdt_permissions_assign` | One user per call, named by username. Recorded, so `sfdt_ledger_undo` can remove it |
| `check_devops_center_commit_status` | None | DevOps Center |
| `checkout_devops_center_work_item` | None | DevOps Center |
| `commit_devops_center_work_item` | None | DevOps Center |
| `create_aura_blueprint_draft` | None | Aura to LWC guidance |
| `create_devops_center_pull_request` | None | DevOps Center |
| `create_devops_center_work_item` | None | DevOps Center |
| `create_lds_graphql_mutation_query` | None | Lightning Data Service |
| `create_lds_graphql_read_query` | None | Lightning Data Service |
| `create_lightning_type` | None | Custom Lightning types |
| `create_lwc_component_from_prd` | None | LWC guidance |
| `create_lwc_jest_tests` | None | LWC guidance |
| `create_mobile_lwc_app_review` | None | LWC on mobile |
| `create_mobile_lwc_ar_space_capture` | None | LWC on mobile |
| `create_mobile_lwc_barcode_scanner` | None | LWC on mobile |
| `create_mobile_lwc_biometrics` | None | LWC on mobile |
| `create_mobile_lwc_calendar` | None | LWC on mobile |
| `create_mobile_lwc_contacts` | None | LWC on mobile |
| `create_mobile_lwc_document_scanner` | None | LWC on mobile |
| `create_mobile_lwc_geofencing` | None | LWC on mobile |
| `create_mobile_lwc_location` | None | LWC on mobile |
| `create_mobile_lwc_nfc` | None | LWC on mobile |
| `create_mobile_lwc_payments` | None | LWC on mobile |
| `deploy_metadata` | `sfdt_deploy` | Takes a manifest or the Git delta (`smart`), not a source folder. `sfdt_validate` is the check-only run |
| `describe_code_analyzer_rule` | None | Code Analyzer rules |
| `detect_devops_center_merge_conflict` | None | DevOps Center |
| `enhance_aura_blueprint_draft` | None | Aura to LWC guidance |
| `explore_lbc_components` | None | LWC guidance |
| `explore_lds_uiapi` | None | Lightning Data Service |
| `fetch_lds_graphql_schema` | None | Lightning Data Service |
| `get_mobile_lwc_offline_analysis` | None | LWC on mobile |
| `get_mobile_lwc_offline_guidance` | None | LWC on mobile |
| `get_username` | `sfdt_org_list` | Partly: marks the default org and the Dev Hubs; it does not choose one |
| `guide_component_accessibility` | None | LWC guidance |
| `guide_design_general` | None | LWC guidance |
| `guide_figma_to_lwc_conversion` | None | LWC guidance |
| `guide_lbc_usage` | None | LWC guidance |
| `guide_lds_data_consistency` | None | Lightning Data Service |
| `guide_lds_development` | None | Lightning Data Service |
| `guide_lds_graphql` | None | Lightning Data Service |
| `guide_lds_referential_integrity` | None | Lightning Data Service |
| `guide_lo_migration` | None | Lightning Out guidance |
| `guide_lwc_best_practices` | None | LWC guidance |
| `guide_lwc_development` | None | LWC guidance |
| `guide_lws_security` | None | LWC guidance |
| `list_all_orgs` | `sfdt_org_list` | Same purpose |
| `list_code_analyzer_rules` | None | Code Analyzer rules |
| `list_devops_center_projects` | None | DevOps Center |
| `list_devops_center_work_items` | None | DevOps Center |
| `orchestrate_aura_migration` | None | Aura to LWC guidance |
| `orchestrate_lds_data_requirements` | None | Lightning Data Service |
| `orchestrate_lwc_component_creation` | None | LWC guidance |
| `orchestrate_lwc_component_optimization` | None | LWC guidance |
| `orchestrate_lwc_component_testing` | None | LWC guidance |
| `promote_devops_center_work_item` | None | DevOps Center |
| `query_code_analyzer_results` | `sfdt_quality` | Partly: returns its own result of the latest run; no filter over a results file |
| `reference_lwc_compilation_error` | None | LWC guidance |
| `resolve_devops_center_deployment_failure` | None | DevOps Center |
| `resolve_devops_center_merge_conflict` | None | DevOps Center |
| `resume_tool_operation` | None | The sfdt tools wait for the result |
| `retrieve_metadata` | `sfdt_retrieve` | Takes metadata names or a manifest, not a source folder |
| `review_lwc_jest_tests` | None | LWC guidance |
| `run_agent_test` | `sfdt_agent_test` | Always waits. Needs `confirmExecution`. A failed assertion is an error |
| `run_apex_test` | `sfdt_test` | Classes or the configured set; always waits. No suite, method or run id |
| `run_code_analyzer` | `sfdt_quality` | Partly: runs Code Analyzer on the project; no target or rule selector |
| `run_lwc_accessibility_jest_tests` | None | LWC guidance |
| `run_soql_query` | `sfdt_soql_query` | Rows are limited. `tooling: true` uses the Tooling API |
| `scan_apex_class_for_antipatterns` | `sfdt_quality` | Partly: `apexGuru: true` runs ApexGuru, where the org has it, on the project and not on one class |
| `score_issues` | None | UI component checks |
| `test_lds_graphql_query` | None | Lightning Data Service |
| `transition_prd_to_lwc` | None | Aura to LWC guidance |
| `update_devops_center_work_item_status` | None | DevOps Center |
| `validate_and_optimize` | None | UI component checks |
| `verify_aura_migration_completeness` | None | Aura to LWC guidance |
