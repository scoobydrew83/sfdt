#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../utils/shared.sh"

PROJECT_NAME="${SFDT_PROJECT_NAME:-Salesforce Project}"
SOURCE_PATH="${SFDT_SOURCE_PATH:-force-app/main/default}"
LOG_DIR="${SFDT_LOG_DIR:-${SFDT_PROJECT_ROOT:-$(cd "$SCRIPT_DIR/../.." && pwd)}/logs}"
PROJECT_CONFIG_DIR="${SFDT_CONFIG_DIR:-${SFDT_PROJECT_ROOT:-.}/.sfdt}"
PROJECT_CONFIG_FILE="${PROJECT_CONFIG_DIR}/config.json"
ENVIRONMENT_CONFIG_FILE="${PROJECT_CONFIG_DIR}/environments.json"
PULL_CONFIG_FILE="${PROJECT_CONFIG_DIR}/pull-config.json"
TEST_CONFIG_FILE="${PROJECT_CONFIG_DIR}/test-config.json"

echo -e "${BLUE}${PROJECT_NAME} - Code Quality Analyzer${NC}"
echo -e "${YELLOW}====================================================${NC}"
require_jq || exit 1

log_info "Checking project structure..."

FORCE_APP_DIR="$SOURCE_PATH"
if [ ! -d "$FORCE_APP_DIR" ]; then
    FORCE_APP_DIR="../../${SOURCE_PATH}"
fi
if [ ! -d "$FORCE_APP_DIR" ]; then
    log_error "Source directory not found: $SOURCE_PATH"
    exit 1
fi

APEX_CLASSES=$(find "$FORCE_APP_DIR/classes" -name "*.cls" 2>/dev/null | wc -l || true)
APEX_TESTS=$(find "$FORCE_APP_DIR/classes" -name "*Test.cls" 2>/dev/null | wc -l || true)
LWC_COMPONENTS=$(find "$FORCE_APP_DIR/lwc" -maxdepth 1 -type d 2>/dev/null | tail -n +2 | wc -l || true)
FLOWS=$(find "$FORCE_APP_DIR/flows" -name "*.flow-meta.xml" 2>/dev/null | wc -l || true)
OBJECTS=$(find "$FORCE_APP_DIR/objects" -name "*.object-meta.xml" 2>/dev/null | wc -l || true)

log_info "Project Statistics:"
echo "  Apex Classes: $APEX_CLASSES"
echo "  Test Classes: $APEX_TESTS"
echo "  LWC Components: $LWC_COMPONENTS"
echo "  Flows: $FLOWS"
echo "  Custom Objects: $OBJECTS"

if [ "$APEX_CLASSES" -gt 0 ]; then
    TEST_RATIO=$((APEX_TESTS * 100 / APEX_CLASSES))
    log_info "Test class files: ${TEST_RATIO}% of .cls files (file count, not Apex code coverage; run sfdt test for coverage)"
else
    log_warning "No Apex classes found for analysis"
fi

log_info "Checking for quality issues..."

CLASSES_WITHOUT_TESTS=0
if [ -d "$FORCE_APP_DIR/classes" ]; then
    while IFS= read -r -d '' class_file; do
        class_name=$(basename "$class_file" .cls)
        if [[ ! "$class_name" =~ Test$ ]]; then
            if [ ! -f "$FORCE_APP_DIR/classes/${class_name}Test.cls" ] && [ ! -f "$FORCE_APP_DIR/classes/${class_name}_Test.cls" ]; then
                if [ "$CLASSES_WITHOUT_TESTS" -eq 0 ]; then
                    log_warning "Classes without tests found:"
                fi
                echo "  $class_name"
                CLASSES_WITHOUT_TESTS=$((CLASSES_WITHOUT_TESTS + 1))
            fi
        fi
    done < <(find "$FORCE_APP_DIR/classes" -name "*.cls" -print0)

    if [ "$CLASSES_WITHOUT_TESTS" -eq 0 ]; then
        log_success "All non-test classes have corresponding test classes"
    fi
fi

log_info "Validating configuration files..."

CONFIG_ISSUES=0

if ! jq empty "$PROJECT_CONFIG_FILE" 2>/dev/null; then
    log_error "Invalid JSON in project.json"
    CONFIG_ISSUES=$((CONFIG_ISSUES + 1))
else
    log_success "project.json is valid JSON"
fi

if ! jq empty "$ENVIRONMENT_CONFIG_FILE" 2>/dev/null; then
    log_error "Invalid JSON in environments.json"
    CONFIG_ISSUES=$((CONFIG_ISSUES + 1))
else
    log_success "environments.json is valid JSON"
fi

if ! jq empty "$PULL_CONFIG_FILE" 2>/dev/null; then
    log_error "Invalid JSON in pull-config.json"
    CONFIG_ISSUES=$((CONFIG_ISSUES + 1))
else
    log_success "pull-config.json is valid JSON"
fi

if ! jq empty "$TEST_CONFIG_FILE" 2>/dev/null; then
    log_error "Invalid JSON in test-config.json"
    CONFIG_ISSUES=$((CONFIG_ISSUES + 1))
else
    log_success "test-config.json is valid JSON"
fi

echo ""
log_info "Quality Analysis Summary:"
echo "=========================="

if [ "$CONFIG_ISSUES" -eq 0 ] && [ "$CLASSES_WITHOUT_TESTS" -eq 0 ] && [ "${TEST_RATIO:-0}" -ge 70 ]; then
    log_success "Overall quality: GOOD"
    echo "  All configurations are valid"
    echo "  Most classes have a matching test class file"
    echo "  No major quality issues found"
elif [ "$CONFIG_ISSUES" -eq 0 ] && [ "$CLASSES_WITHOUT_TESTS" -le 5 ]; then
    log_warning "Overall quality: FAIR"
    echo "  Minor issues found that should be addressed"
else
    log_error "Overall quality: NEEDS IMPROVEMENT"
    echo "  Significant quality issues found"
fi

# GUARD(test: test/lib/shell-script-guards.test.js::reports a scan that did not run as skipped): a scan that did not run would look like a clean one
_INCLUDE_FIXES=()
if [[ "${SFDT_ANALYZER_INCLUDE_FIXES:-}" == "true" ]]; then
    _INCLUDE_FIXES=(--include-fixes --include-suggestions)
fi

# GUARD(test: test/lib/shell-script-guards.test.js::also writes the file that was asked for): the file that CI uploads would be missing
_EXTRA_OUT=()
if [[ -n "${SFDT_ANALYZER_OUTPUT_FILE:-}" ]]; then
    _EXTRA_OUT=(--output-file "$SFDT_ANALYZER_OUTPUT_FILE")
fi

# GUARD(test: test/lib/shell-script-guards.test.js::does not start Code Analyzer when its config is refused): the config of the repository can run its code
if [[ -n "${SFDT_ANALYZER_REFUSED:-}" ]]; then
    log_warning "Salesforce Code Analyzer NOT run: $SFDT_ANALYZER_REFUSED"
    jq -nc --arg reason "$SFDT_ANALYZER_REFUSED" '{status: "skipped", reason: $reason, result: [], _sfdt_unavailable: $reason}'
elif command -v sf &>/dev/null && sf code-analyzer --help &>/dev/null; then
    log_info "Running Salesforce Code Analyzer v5 (sf code-analyzer run)..."
    # GUARD(test: test/lib/shell-script-guards.test.js::runs Code Analyzer with the bash of macOS and names the files as it needs): the mktemp of macOS adds letters after the extension, and Code Analyzer reads the format from it
    _ANALYZER_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sfdt-analyzer-XXXXXX")
    _ANALYZER_TMP="$_ANALYZER_DIR/results.json"
    _CONFIG=()
    _CONFIG_READY=true
    node --input-type=module -e \
        "import { pathToFileURL } from 'url'; const m = await import(pathToFileURL(process.argv[1]).href); process.stdout.write(m.analyzerConfigText(process.argv[2]));" \
        "$SCRIPT_DIR/../../src/lib/code-analyzer-config.js" "${SFDT_PROJECT_ROOT:-$PWD}" > "$_ANALYZER_DIR/code-analyzer.json" || _CONFIG_READY=false
    if [[ -s "$_ANALYZER_DIR/code-analyzer.json" ]]; then
        _CONFIG=(--config-file "$_ANALYZER_DIR/code-analyzer.json")
    fi
    # GUARD(test: test/lib/quality-analyzer-output.test.js::U087: the dashboard parser reads the script output as FAIL with the violations): the dashboard and sfdt quality read the result as one line
    if [[ "$_CONFIG_READY" == "true" ]] && sf code-analyzer run \
        --workspace "$FORCE_APP_DIR" \
        ${_INCLUDE_FIXES[@]+"${_INCLUDE_FIXES[@]}"} \
        ${_EXTRA_OUT[@]+"${_EXTRA_OUT[@]}"} \
        ${_CONFIG[@]+"${_CONFIG[@]}"} \
        --output-file "$_ANALYZER_TMP" &>/dev/null && [[ -s "$_ANALYZER_TMP" ]]; then
        if ! jq -c . "$_ANALYZER_TMP" 2>/dev/null; then
            printf '{"status":"skipped","reason":"sf code-analyzer run wrote no readable JSON","result":[],"_sfdt_unavailable":"sf code-analyzer run wrote no readable JSON — no violation data available for this run"}\n'
        fi
    else
        printf '{"status":"skipped","reason":"sf code-analyzer run failed","result":[],"_sfdt_unavailable":"sf code-analyzer run failed — no violation data available for this run"}\n'
    fi
    rm -rf "$_ANALYZER_DIR"
else
    log_warning "Salesforce Code Analyzer not available — static violation analysis SKIPPED (not run)."
    log_warning "It auto-installs with a modern sf CLI, or run:  sf plugins install code-analyzer"
    printf '{"status":"skipped","reason":"sf code-analyzer not installed","result":[],"_sfdt_unavailable":"sf code-analyzer not available. It auto-installs with a modern sf CLI, or run: sf plugins install code-analyzer"}\n'
fi

if [ "${CONFIG_ISSUES:-0}" -gt 0 ] || [ "${CLASSES_WITHOUT_TESTS:-0}" -gt 10 ]; then
    exit 1
else
    exit 0
fi
