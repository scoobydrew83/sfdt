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
                # GUARD(test: test/lib/code-analyzer-script.test.js::a line break in a class file name does not start a line of the output): a line break in a file name would start a line that reads as a result
                printf '  %s\n' "${class_name//[[:cntrl:]]/?}"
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

WORK_ROOT="${SFDT_PROJECT_ROOT:-$PWD}"
SCAN_STATE="skipped"
RESULT_LINE=""

skipped_scan() {
    jq -nc --arg reason "$1" --arg detail "${2:-$1}" '{status: "skipped", reason: $reason, result: [], _sfdt_unavailable: $detail}'
}

in_work_root() {
    # GUARD(test: test/lib/code-analyzer-script.test.js::U091: a target that is a full path, also one with a drive letter, reaches sf as it is): sfdt hands over full paths, which on Windows start with a drive letter
    case "$1" in
        /*|[A-Za-z]:[\\/]*) printf '%s' "$1" ;;
        *) printf '%s' "$WORK_ROOT/$1" ;;
    esac
}

_TARGETS=()
add_target() {
    local full
    full=$(in_work_root "$1")
    # GUARD(test: test/lib/code-analyzer-script.test.js::U091: a comma in a package directory name is escaped, because sf splits --target at commas): sf would scan other paths and miss this one
    _TARGETS+=(--target "${full//,/\\,}")
}

if [[ -n "${SFDT_ANALYZER_TARGETS:-}" ]]; then
    while IFS= read -r _target; do
        [[ -n "$_target" ]] && add_target "$_target"
    done <<< "$SFDT_ANALYZER_TARGETS"
else
    while IFS= read -r _package_dir; do
        [[ -z "$_package_dir" ]] && continue
        if [[ -d "$(in_work_root "$_package_dir")" ]]; then
            add_target "$_package_dir"
        else
            log_warning "Package directory $_package_dir was not found, so it is not scanned."
        fi
    done <<< "${SFDT_SOURCE_DIRS:-}"
    if [[ -z "${_TARGETS[*]-}" ]]; then
        add_target "$SOURCE_PATH"
    fi
fi

_SELECTORS=()
_BAD_SELECTOR=""
while IFS= read -r _selector; do
    [[ -z "$_selector" ]] && continue
    # GUARD(test: test/lib/code-analyzer-script.test.js::U091: a rule selector that starts with a dash is refused and sf is not run): sf would read the value as a flag
    if [[ "$_selector" == -* ]]; then
        _BAD_SELECTOR="$_selector"
    fi
    _SELECTORS+=(--rule-selector "$_selector")
done <<< "${SFDT_ANALYZER_RULE_SELECTOR:-}"

SEVERITY_THRESHOLD=""
case "${SFDT_ANALYZER_SEVERITY_THRESHOLD:-}" in
    1|2|3|4|5) SEVERITY_THRESHOLD="$SFDT_ANALYZER_SEVERITY_THRESHOLD" ;;
esac
_THRESHOLD=()
if [[ -n "$SEVERITY_THRESHOLD" ]]; then
    _THRESHOLD=(--severity-threshold "$SEVERITY_THRESHOLD")
fi

# GUARD(test: test/lib/shell-script-guards.test.js::does not start Code Analyzer when its config is refused): the config of the repository can run its code
if [[ -n "${SFDT_ANALYZER_REFUSED:-}" && -z "${SFDT_ANALYZER_CONFIG_FILE:-}" ]]; then
    log_warning "Salesforce Code Analyzer NOT run: $SFDT_ANALYZER_REFUSED"
    RESULT_LINE=$(skipped_scan "$SFDT_ANALYZER_REFUSED")
elif [[ -n "$_BAD_SELECTOR" ]]; then
    log_warning "Salesforce Code Analyzer NOT run: the rule selector \"$_BAD_SELECTOR\" starts with a dash, so sf would read it as a flag."
    RESULT_LINE=$(skipped_scan "the rule selector \"$_BAD_SELECTOR\" starts with a dash, so sf would read it as a flag")
elif command -v sf &>/dev/null && sf code-analyzer --help &>/dev/null; then
    # GUARD(test: test/lib/shell-script-guards.test.js::runs Code Analyzer with the bash of macOS and names the files as it needs): the mktemp of macOS adds letters after the extension, and Code Analyzer reads the format from it
    _ANALYZER_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sfdt-analyzer-XXXXXX")
    _ANALYZER_TMP="$_ANALYZER_DIR/results.json"
    _CONFIG=()
    _CONFIG_READY=true
    # GUARD(test: test/lib/code-analyzer-script.test.js::U091: a config file that could run code from the repository is refused by the script itself, and sf is not run): a config file named for one run can run code as code-analyzer.yml can
    node --input-type=module -e \
        "import { pathToFileURL } from 'url'; const m = await import(pathToFileURL(process.argv[1]).href); const [root, file] = process.argv.slice(2); const refused = file ? m.refusedAnalyzerConfig(root, file) : null; if (refused) { process.stderr.write(refused); process.exit(3); } process.stdout.write(m.analyzerConfigText(root, file));" \
        "$SCRIPT_DIR/../../src/lib/code-analyzer-config.js" "$WORK_ROOT" "${SFDT_ANALYZER_CONFIG_FILE:-}" > "$_ANALYZER_DIR/code-analyzer.json" 2> "$_ANALYZER_DIR/config-error.txt" || _CONFIG_READY=false
    if [[ -s "$_ANALYZER_DIR/code-analyzer.json" ]]; then
        _CONFIG=(--config-file "$_ANALYZER_DIR/code-analyzer.json")
    elif [[ -n "${SFDT_ANALYZER_CONFIG_FILE:-}" ]]; then
        _CONFIG=(--config-file "$(in_work_root "$SFDT_ANALYZER_CONFIG_FILE")")
    fi
    if [[ "$_CONFIG_READY" != "true" ]]; then
        _CONFIG_REASON="sf code-analyzer run failed"
        if [[ -n "${SFDT_ANALYZER_CONFIG_FILE:-}" && -s "$_ANALYZER_DIR/config-error.txt" ]]; then
            _CONFIG_REASON=$(head -c 600 "$_ANALYZER_DIR/config-error.txt")
            log_warning "Salesforce Code Analyzer NOT run: $_CONFIG_REASON"
        fi
        RESULT_LINE=$(skipped_scan "$_CONFIG_REASON" "$_CONFIG_REASON — no violation data available for this run")
    else
        log_info "Running Salesforce Code Analyzer v5 (sf code-analyzer run)..."
        # GUARD(test: test/lib/code-analyzer-script.test.js::U088: a run that exits non-zero and wrote its results is a scan with violations, not a skipped scan): with a severity threshold that is met sf exits non-zero and still writes the results
        sf code-analyzer run \
            --workspace "$WORK_ROOT" \
            ${_TARGETS[@]+"${_TARGETS[@]}"} \
            ${_SELECTORS[@]+"${_SELECTORS[@]}"} \
            ${_THRESHOLD[@]+"${_THRESHOLD[@]}"} \
            ${_INCLUDE_FIXES[@]+"${_INCLUDE_FIXES[@]}"} \
            ${_EXTRA_OUT[@]+"${_EXTRA_OUT[@]}"} \
            ${_CONFIG[@]+"${_CONFIG[@]}"} \
            --output-file "$_ANALYZER_TMP" &>/dev/null || true
        if [[ ! -s "$_ANALYZER_TMP" ]]; then
            RESULT_LINE=$(skipped_scan "sf code-analyzer run failed" "sf code-analyzer run failed — no violation data available for this run")
        elif ! jq -e 'type == "object"' "$_ANALYZER_TMP" &>/dev/null; then
            RESULT_LINE=$(skipped_scan "sf code-analyzer run wrote no readable JSON" "sf code-analyzer run wrote no readable JSON — no violation data available for this run")
        # GUARD(test: test/lib/code-analyzer-script.test.js::U091: a selector that matches no rule is skipped, never clean): a run in which no engine ran exits 0 with no violations
        elif jq -e '(.versions | type) == "object" and ([.versions | keys[] | select(. != "code-analyzer")] | length) == 0 and ((.violations // []) | length) == 0' "$_ANALYZER_TMP" &>/dev/null; then
            _NO_ENGINE="no engine ran"
            if [[ -n "${_SELECTORS[*]-}" ]]; then
                _NO_ENGINE="no engine ran: the rule selector matches no rule ($(printf '%s' "$SFDT_ANALYZER_RULE_SELECTOR" | tr '\n' ' '))"
            fi
            log_warning "Salesforce Code Analyzer scanned nothing: $_NO_ENGINE"
            RESULT_LINE=$(skipped_scan "$_NO_ENGINE")
        else
            # GUARD(test: test/lib/quality-analyzer-output.test.js::U087: the dashboard parser reads the script output as FAIL with the violations): the dashboard and sfdt quality read the result as one line
            RESULT_LINE=$(jq -c . "$_ANALYZER_TMP")
            SCAN_STATE="ran"
        fi
    fi
    rm -rf "$_ANALYZER_DIR"
else
    log_warning "Salesforce Code Analyzer not available — static violation analysis SKIPPED (not run)."
    log_warning "It auto-installs with a modern sf CLI, or run:  sf plugins install code-analyzer"
    RESULT_LINE=$(skipped_scan "sf code-analyzer not installed" "sf code-analyzer not available. It auto-installs with a modern sf CLI, or run: sf plugins install code-analyzer")
fi

printf '%s\n' "$RESULT_LINE"

THRESHOLD_FAILED=0
if [[ -n "$SEVERITY_THRESHOLD" ]]; then
    if [[ "$SCAN_STATE" != "ran" ]]; then
        log_error "A severity threshold ($SEVERITY_THRESHOLD) is set and the scan did not run: failing."
        THRESHOLD_FAILED=1
    else
        _AT_THRESHOLD=$(printf '%s' "$RESULT_LINE" | jq --argjson max "$SEVERITY_THRESHOLD" '[.violations[]? | select((.severity // 3) <= $max)] | length')
        if [[ "${_AT_THRESHOLD:-0}" -gt 0 ]]; then
            log_error "$_AT_THRESHOLD violation(s) at severity $SEVERITY_THRESHOLD or worse: failing."
            THRESHOLD_FAILED=1
        fi
    fi
fi

if [ "${CONFIG_ISSUES:-0}" -gt 0 ] || [ "${CLASSES_WITHOUT_TESTS:-0}" -gt 10 ] || [ "$THRESHOLD_FAILED" -gt 0 ]; then
    exit 1
else
    exit 0
fi
