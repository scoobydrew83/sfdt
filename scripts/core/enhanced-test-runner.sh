#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../utils/shared.sh"

PROJECT_NAME="${SFDT_PROJECT_NAME:-Salesforce Project}"

BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${BLUE}${PROJECT_NAME} - Enhanced Test Runner v2.0${NC}"
echo -e "${YELLOW}================================================================${NC}"
require_jq || exit 1

TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
LOG_DIR="${SFDT_LOG_DIR:-${SFDT_PROJECT_ROOT:-$SCRIPT_DIR/../..}/logs}"
RESULTS_DIR="$LOG_DIR/test-results"
MIN_COVERAGE_THRESHOLD=${SFDT_TEST_COVERAGE_THRESHOLD:-75}

mkdir -p "$RESULTS_DIR"

TEST_ARGS=()
TEST_NAMES=()

refuse_dash() {
    if [[ "$2" == -* ]]; then
        log_error "The $1 \"$2\" starts with a dash, so sf would read it as a flag. Nothing was run."
        exit 1
    fi
}

add_names() {
    local flag=$1 what=$2 item
    local items=()
    IFS=',' read -r -a items <<< "$3"
    for item in ${items[@]+"${items[@]}"}; do
        item="${item#"${item%%[![:space:]]*}"}"
        item="${item%"${item##*[![:space:]]}"}"
        [[ -z "$item" ]] && continue
        refuse_dash "$what" "$item"
        TEST_ARGS+=("$flag" "$item")
        TEST_NAMES+=("$item")
    done
}

TARGET_ORG="${SFDT_TARGET_ORG:-${SFDT_DEFAULT_ORG:-}}"
WHOLE_ORG=false

if [[ "${SFDT_TEST_LEVEL:-}" == "RunLocalTests" || "${SFDT_TEST_LEVEL:-}" == "RunAllTestsInOrg" ]]; then
    WHOLE_ORG=true
    TEST_ARGS=(--test-level "${SFDT_TEST_LEVEL}")
    OUTPUT_FILE="${RESULTS_DIR}/local_${TIMESTAMP}.json"
    STDERR_FILE="${RESULTS_DIR}/local_${TIMESTAMP}_stderr.log"
else
    TEST_CLASS_LIST="${SFDT_TEST_CLASSES:-}"
    TEST_CONFIG_FILE="${SFDT_CONFIG_DIR:-${SFDT_PROJECT_ROOT:-.}/.sfdt}/test-config.json"
    if [[ -z "$TEST_CLASS_LIST" && -z "${SFDT_TEST_SUITES:-}" && -z "${SFDT_TEST_METHODS:-}" && -f "$TEST_CONFIG_FILE" ]]; then
        TEST_CLASS_LIST=$(jq -r '[.testClasses[]?] | join(",")' "$TEST_CONFIG_FILE" 2>/dev/null || echo "")
    fi

    if [[ -n "${SFDT_TEST_METHODS:-}" ]]; then
        add_names --tests "test" "$SFDT_TEST_METHODS"
        TEST_KIND="test(s)"
    elif [[ -n "$TEST_CLASS_LIST" ]]; then
        add_names --class-names "test class" "$TEST_CLASS_LIST"
        TEST_KIND="test class(es)"
    elif [[ -n "${SFDT_TEST_SUITES:-}" ]]; then
        add_names --suite-names "test suite" "$SFDT_TEST_SUITES"
        TEST_KIND="test suite(s)"
    fi

    if [ ${#TEST_ARGS[@]} -eq 0 ]; then
        log_error "No test classes found. Run 'sfdt init' or check your configuration (testConfig.testClasses or testConfig.suites)."
        exit 1
    fi

    log_info "Identified ${#TEST_NAMES[@]} ${TEST_KIND}."
    if [[ "$TEST_KIND" == "test class(es)" && -n "${SFDT_TEST_SUITES:-}" ]]; then
        log_warning "The configured suites (${SFDT_TEST_SUITES}) were not used: test classes are configured too, and sf runs classes or suites, not both."
    fi
    OUTPUT_FILE="${RESULTS_DIR}/batch_1_${TIMESTAMP}.json"
    STDERR_FILE="${RESULTS_DIR}/batch_1_${TIMESTAMP}.stderr.log"
fi

if [[ -z "$TARGET_ORG" ]]; then
    log_error "No target org set. Set SFDT_DEFAULT_ORG or SFDT_TARGET_ORG."
    exit 1
fi
refuse_dash "org" "$TARGET_ORG"

NON_INTERACTIVE="${SFDT_NON_INTERACTIVE:-false}"
OPTION="1"
if [[ "${SFDT_TEST_COVERAGE:-}" == "false" ]]; then
    OPTION="2"
fi

if [[ "$WHOLE_ORG" == "true" ]]; then
    log_info "Running sf apex run test --test-level ${SFDT_TEST_LEVEL} on ${TARGET_ORG}"
elif [[ "$NON_INTERACTIVE" != "true" ]]; then
    echo ""
    echo -e "${BLUE}Enhanced Test Execution Options:${NC}"
    echo "=============================================="
    echo "1. Run the tests with coverage (recommended)"
    echo "2. Quick run without coverage"
    echo "5. Clean up test results"

    read -p "Choose option (1, 2 or 5): " -n 1 -r OPTION
    echo ""
elif [[ "$OPTION" == "2" ]]; then
    log_info "Non-interactive mode: tests without coverage."
else
    log_info "Non-interactive mode: tests with coverage."
fi

run_tests() {
    local with_coverage=$1
    local wait_minutes=20
    if [[ "${SFDT_TEST_WAIT_MINUTES:-}" =~ ^[1-9][0-9]*$ ]]; then
        wait_minutes="$SFDT_TEST_WAIT_MINUTES"
    fi
    local args=(--target-org "$TARGET_ORG" "${TEST_ARGS[@]}" --json --wait "$wait_minutes" --output-dir "$RESULTS_DIR/run_$TIMESTAMP")
    [[ "$with_coverage" == "true" ]] && args+=(--code-coverage)

    local sf_exit=0
    # GUARD(test: test/lib/enhanced-test-runner-script.test.js::U076: a --class-names run whose classes pass exits 0 and reports them; sf's): a warning before the JSON hides the results, and sf exits with 100 when a test fails
    sf apex run test "${args[@]}" > "$OUTPUT_FILE" 2> "$STDERR_FILE" || sf_exit=$?

    local passing failing skipped
    passing=$(jq -r '.result.summary.passing // 0' "$OUTPUT_FILE" 2>/dev/null || echo 0)
    failing=$(jq -r '.result.summary.failing // 0' "$OUTPUT_FILE" 2>/dev/null || echo 0)
    skipped=$(jq -r '.result.summary.skipped // 0' "$OUTPUT_FILE" 2>/dev/null || echo 0)

    echo ""
    echo -e "${BLUE}========== Test Summary ==========${NC}"
    echo -e "  Tests Run : $(( passing + failing ))"
    echo -e "  ${GREEN}Passing   : $passing${NC}"
    if (( failing > 0 )); then
        echo -e "  ${RED}Failing   : $failing${NC}"
        echo ""
        log_error "Failing tests:"
        jq -r '.result.tests[]? | select(.Outcome == "Fail" or .Outcome == "CompileFail") | "    - \(.FullName)"' "$OUTPUT_FILE" 2>/dev/null || true
    else
        echo -e "  Failing   : 0"
    fi
    if (( skipped > 0 )); then
        echo -e "  Skipped   : $skipped"
    fi
    echo -e "${BLUE}==================================${NC}"
    echo ""
    if (( skipped > 0 )); then
        log_warning "Skipped tests (a method name the class does not have is skipped, not failed):"
        jq -r '.result.tests[]? | select(.Outcome == "Skip") | "    - \(.FullName): \(.Message // "skipped")"' "$OUTPUT_FILE" 2>/dev/null || true
    fi

    local coverage
    coverage=$(jq -r '.result.summary.testRunCoverage // empty' "$OUTPUT_FILE" 2>/dev/null || true)
    coverage="${coverage%\%}"
    if [[ "$with_coverage" == "true" && -n "$coverage" ]] && awk -v c="$coverage" -v t="$MIN_COVERAGE_THRESHOLD" 'BEGIN { exit !(c + 0 < t + 0) }'; then
        log_warning "Coverage of this run is ${coverage}%, below the ${MIN_COVERAGE_THRESHOLD}% of testConfig.coverageThreshold. This is a warning: the run does not fail on it."
    fi

    local failed=0
    if (( passing + failing == 0 )); then
        failed=1
        if (( sf_exit != 0 )); then
            log_error "No tests ran — SF CLI reported errors:"
            local sf_msg
            sf_msg=$(jq -r '.message // empty' "$OUTPUT_FILE" 2>/dev/null || true)
            [[ -n "$sf_msg" ]] && echo "  $sf_msg"
            show_stderr
            log_error "Ensure the names exist in the org and the classes have @isTest methods."
        elif (( skipped > 0 )); then
            log_error "No test passed or failed: $skipped skipped."
        else
            log_warning "No tests ran. Verify testConfig.testClasses in .sfdt/config.json."
        fi
    elif (( failing > 0 )); then
        failed=1
        log_error "Test run failed: $failing failing test(s)."
    elif (( sf_exit != 0 )); then
        failed=1
        log_error "Test run completed with errors (sf apex run test returned $sf_exit)."
        show_stderr
    else
        log_success "All $passing tests passed."
    fi

    # GUARD(test: test/lib/enhanced-test-runner-script.test.js::U077: the last line of the output is the result as one line of JSON, which the dashboard reads with its coverage): the dashboard reads the result as one line
    jq -c '.' "$OUTPUT_FILE" 2>/dev/null || true

    if (( failed == 1 )); then
        if [[ "$WHOLE_ORG" == "true" ]] && (( sf_exit != 0 )); then
            return "$sf_exit"
        fi
        return 1
    fi
    return 0
}

show_stderr() {
    if [[ -s "$STDERR_FILE" ]]; then
        echo "  sf stderr:" >&2
        sed 's/^/    /' "$STDERR_FILE" >&2
    fi
}

case $OPTION in
    1|"") run_tests true ;;
    2)    run_tests false ;;
    5)    rm -f "$RESULTS_DIR"/*.json "$RESULTS_DIR"/*.stderr.log "$RESULTS_DIR"/*_stderr.log && rm -rf "$RESULTS_DIR"/run_* && log_success "Cleanup complete." ;;
    *)    log_error "Invalid option" && exit 1 ;;
esac
