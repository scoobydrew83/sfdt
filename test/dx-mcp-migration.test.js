/**
 * docs/DX-MCP-MIGRATION.md maps the tools of the retired DX MCP server to sfdt's.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

// The generally available tools of @salesforce/mcp 0.30.15, from its tools/list.
const DX_TOOLS = `
assign_permission_set
check_devops_center_commit_status
checkout_devops_center_work_item
commit_devops_center_work_item
create_aura_blueprint_draft
create_devops_center_pull_request
create_devops_center_work_item
create_lds_graphql_mutation_query
create_lds_graphql_read_query
create_lightning_type
create_lwc_component_from_prd
create_lwc_jest_tests
create_mobile_lwc_app_review
create_mobile_lwc_ar_space_capture
create_mobile_lwc_barcode_scanner
create_mobile_lwc_biometrics
create_mobile_lwc_calendar
create_mobile_lwc_contacts
create_mobile_lwc_document_scanner
create_mobile_lwc_geofencing
create_mobile_lwc_location
create_mobile_lwc_nfc
create_mobile_lwc_payments
deploy_metadata
describe_code_analyzer_rule
detect_devops_center_merge_conflict
enhance_aura_blueprint_draft
explore_lbc_components
explore_lds_uiapi
fetch_lds_graphql_schema
get_mobile_lwc_offline_analysis
get_mobile_lwc_offline_guidance
get_username
guide_component_accessibility
guide_design_general
guide_figma_to_lwc_conversion
guide_lbc_usage
guide_lds_data_consistency
guide_lds_development
guide_lds_graphql
guide_lds_referential_integrity
guide_lo_migration
guide_lwc_best_practices
guide_lwc_development
guide_lws_security
list_all_orgs
list_code_analyzer_rules
list_devops_center_projects
list_devops_center_work_items
orchestrate_aura_migration
orchestrate_lds_data_requirements
orchestrate_lwc_component_creation
orchestrate_lwc_component_optimization
orchestrate_lwc_component_testing
promote_devops_center_work_item
query_code_analyzer_results
reference_lwc_compilation_error
resolve_devops_center_deployment_failure
resolve_devops_center_merge_conflict
resume_tool_operation
retrieve_metadata
review_lwc_jest_tests
run_agent_test
run_apex_test
run_code_analyzer
run_lwc_accessibility_jest_tests
run_soql_query
scan_apex_class_for_antipatterns
score_issues
test_lds_graphql_query
transition_prd_to_lwc
update_devops_center_work_item_status
validate_and_optimize
verify_aura_migration_completeness
`.trim().split('\n');

describe('the DX MCP migration table', () => {
  const doc = read('docs/DX-MCP-MIGRATION.md');
  const rows = [...doc.matchAll(/^\| `([a-z_]+)` \| (?:`([a-z_]+)`|None) \| (.+) \|$/gm)].map(([, dx, sfdt, note]) => ({ dx, sfdt, note }));

  it('G07: has one row for each of the 74 retired tools', () => {
    expect(DX_TOOLS).toHaveLength(74);
    expect(rows.map((r) => r.dx).sort()).toEqual(DX_TOOLS);
  });

  it('G07: names only sfdt tools that exist, and counts them right', () => {
    const tools = JSON.parse(read('generated/mcp-tools.json')).tools.map((t) => t.name);
    const mapped = rows.filter((r) => r.sfdt);
    expect(mapped.filter((r) => !tools.includes(r.sfdt))).toEqual([]);
    expect(doc).toContain(`${mapped.length} of them have one; the other ${74 - mapped.length} have none`);
    for (const name of ['sfdt_org_list', 'sfdt_retrieve', 'sfdt_permissions_assign', 'sfdt_agent_test']) {
      expect(mapped.map((r) => r.sfdt)).toContain(name);
    }
  });
});
