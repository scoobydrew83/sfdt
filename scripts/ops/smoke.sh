#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/../utils/shared.sh"

SMOKE_TESTS="${SFDT_SMOKE_TESTS:-}"
TARGET_ORG="${SFDT_TARGET_ORG:-}"
PROJECT_NAME="${SFDT_PROJECT_NAME:-sfdt}"
CONFIG_DIR="${SFDT_CONFIG_DIR:-.sfdt}"

PASS_COUNT=0
FAIL_COUNT=0
declare -a RESULTS=()

record_result() {
    local status="$1"
    local check="$2"
    local detail="${3:-}"

    case "$status" in
        PASS) PASS_COUNT=$((PASS_COUNT + 1)); RESULTS+=("$(print_success "[PASS] ${check}${detail:+ - ${detail}}")") ;;
        FAIL) FAIL_COUNT=$((FAIL_COUNT + 1)); RESULTS+=("$(print_error "[FAIL] ${check}${detail:+ - ${detail}}")") ;;
    esac
}

print_warning "scripts/ops/smoke.sh is deprecated: sfdt smoke no longer runs it. sfdt smoke now runs the Apex test engine of sfdt test with smokeTests.testClasses and then checks deployment.keyClasses. This script will be removed in a later release; call sfdt smoke instead." >&2

print_header "Post-Deployment Smoke Tests: ${PROJECT_NAME}"
require_jq || exit 1

if [[ -z "$TARGET_ORG" ]]; then
    if [[ "${SFDT_NON_INTERACTIVE:-}" == "true" ]]; then
        print_error "No target org specified (SFDT_TARGET_ORG empty in non-interactive mode)."
        exit 1
    fi
    echo ""
    print_info "No SFDT_TARGET_ORG set. Available orgs:"
    sf org list --json 2>/dev/null | jq -r '.result.nonScratchOrgs[]?.alias // empty' 2>/dev/null || true
    sf org list --json 2>/dev/null | jq -r '.result.scratchOrgs[]?.alias // empty' 2>/dev/null || true
    echo ""
    read -rp "Enter target org alias: " TARGET_ORG
    if [[ -z "$TARGET_ORG" ]]; then
        print_error "No target org specified. Aborting."
        exit 1
    fi
fi

print_info "Target org: ${TARGET_ORG}"

SMOKE_TEST_CLASSES=()

if [[ -n "$SMOKE_TESTS" ]]; then
    IFS=',' read -ra SMOKE_TEST_CLASSES <<< "$SMOKE_TESTS"
elif [[ -f "${CONFIG_DIR}/config.json" ]]; then
    mapfile -t SMOKE_TEST_CLASSES < <(
        jq -r '.smokeTests.testClasses[]? // empty' "${CONFIG_DIR}/config.json" 2>/dev/null
    )
fi

SMOKE_TEST_CLASSES=("${SMOKE_TEST_CLASSES[@]/#/}")
SMOKE_TEST_CLASSES=("${SMOKE_TEST_CLASSES[@]/%/}")
SMOKE_TEST_CLASSES=("${SMOKE_TEST_CLASSES[@]}")

if [[ ${#SMOKE_TEST_CLASSES[@]} -eq 0 ]] || [[ -z "${SMOKE_TEST_CLASSES[0]}" ]]; then
    print_warning "No smoke test classes configured."
    print_info "Set SFDT_SMOKE_TESTS env var or add testClasses to smokeTests in config."
    echo ""
    if [[ "${SFDT_NON_INTERACTIVE:-}" == "true" ]]; then
        print_info "Non-interactive mode: skipping smoke tests."
        exit 0
    fi
    read -rp "Run RunLocalTests as fallback? (y/N): " run_fallback
    if [[ "$run_fallback" =~ ^[Yy]$ ]]; then
        print_step "Running RunLocalTests on ${TARGET_ORG}..."
        TEST_OUTPUT=$(mktemp)
        TEST_STDERR=$(mktemp)
        # GUARD(test: test/lib/shell-script-guards.test.js::records the result of the fallback tests although sf exits with 100): sf exits with 100 on a failed test, which would end the script
        sf apex run test --test-level RunLocalTests --target-org "$TARGET_ORG" --json --wait 30 \
            > "$TEST_OUTPUT" 2> "$TEST_STDERR" || true
        outcome=$(jq -r '.result.summary.outcome // empty' "$TEST_OUTPUT" 2>/dev/null || true)
        if [[ -n "$outcome" ]]; then
            passing=$(jq -r '.result.summary.passing // "0"' "$TEST_OUTPUT" 2>/dev/null || echo "0")
            failing=$(jq -r '.result.summary.failing // "0"' "$TEST_OUTPUT" 2>/dev/null || echo "0")
            if [[ "$outcome" == "Passed" ]]; then
                record_result "PASS" "RunLocalTests" "${passing} passed, ${failing} failed"
            else
                record_result "FAIL" "RunLocalTests" "outcome: ${outcome}, ${passing} passed, ${failing} failed"
            fi
        else
            error_msg=$(jq -r '.message // empty' "$TEST_OUTPUT" 2>/dev/null || true)
            record_result "FAIL" "RunLocalTests" "Test run command failed${error_msg:+: ${error_msg}}"
            cat "$TEST_STDERR" >&2
        fi
        rm -f "$TEST_OUTPUT" "$TEST_STDERR"
    else
        print_info "Smoke tests skipped."
        exit 0
    fi
else
    CLASS_LIST=$(IFS=','; echo "${SMOKE_TEST_CLASSES[*]}")
    print_step "Running smoke tests: ${CLASS_LIST}"
    echo ""

    TEST_OUTPUT=$(mktemp)
    TEST_STDERR=$(mktemp)
    # GUARD(test: test/lib/smoke-script.test.js::U037: a warning sf prints on stderr does not stop the test results from being): sf exits with 100 on a failed test and warns on standard error
    sf apex run test \
        --class-names "$CLASS_LIST" \
        --target-org "$TARGET_ORG" \
        --json \
        --wait 30 > "$TEST_OUTPUT" 2> "$TEST_STDERR" || true

    # GUARD(test: test/lib/smoke-script.test.js::U037: passing tests are recorded as PASS under their names): every test would have an unknown outcome
    if jq -e '.result.tests | type == "array" and length > 0' "$TEST_OUTPUT" &>/dev/null; then
        while IFS=$'\t' read -r test_outcome test_name test_message; do
            if [[ "$test_outcome" == "Pass" ]]; then
                record_result "PASS" "$test_name"
            else
                record_result "FAIL" "$test_name" "${test_message:-Outcome ${test_outcome}}"
            fi
        done < <(jq -r '.result.tests[] | [
                (.Outcome // "Unknown"),
                (.FullName // ((.ApexClass.Name // "?") + "." + (.MethodName // "?"))),
                ((.Message // "") | gsub("[\t\n\r]+"; " "))
            ] | @tsv' "$TEST_OUTPUT")
    else
        error_msg=$(jq -r '.message // empty' "$TEST_OUTPUT" 2>/dev/null || true)
        record_result "FAIL" "Smoke test execution" "sf apex run test returned no test results${error_msg:+: ${error_msg}}"
        cat "$TEST_STDERR" >&2
    fi
    rm -f "$TEST_OUTPUT" "$TEST_STDERR"
fi

KEY_CLASSES=()
if [[ -f "${CONFIG_DIR}/config.json" ]]; then
    mapfile -t KEY_CLASSES < <(
        jq -r '.deployment.keyClasses[]? // empty' "${CONFIG_DIR}/config.json" 2>/dev/null
    )
fi

if [[ ${#KEY_CLASSES[@]} -gt 0 ]] && [[ -n "${KEY_CLASSES[0]}" ]]; then
    print_step "Verifying key classes exist in org..."
    # GUARD(test: test/lib/smoke-script.test.js::U038: key classes are checked with sf org list metadata, a command the): the Salesforce CLI has no command sf apex list
    ORG_CLASSES_FILE=$(mktemp)
    ORG_CLASSES_STDERR=$(mktemp)
    if sf org list metadata --metadata-type ApexClass --target-org "$TARGET_ORG" --json > "$ORG_CLASSES_FILE" 2> "$ORG_CLASSES_STDERR" \
        && jq -e '.result | type == "array" or type == "object"' "$ORG_CLASSES_FILE" &>/dev/null; then
        ORG_CLASS_NAMES=$(jq -r '.result | if type == "array" then .[] else . end | .fullName // empty' "$ORG_CLASSES_FILE")
        for key_class in "${KEY_CLASSES[@]}"; do
            [[ -z "$key_class" ]] && continue
            if grep -qxF "$key_class" <<< "$ORG_CLASS_NAMES"; then
                record_result "PASS" "Key class exists: ${key_class}"
            else
                record_result "FAIL" "Key class missing: ${key_class}"
            fi
        done
    else
        error_msg=$(jq -r '.message // empty' "$ORG_CLASSES_FILE" 2>/dev/null || true)
        record_result "FAIL" "Key class check" "could not list Apex classes in ${TARGET_ORG}${error_msg:+: ${error_msg}}"
        cat "$ORG_CLASSES_STDERR" >&2
    fi
    rm -f "$ORG_CLASSES_FILE" "$ORG_CLASSES_STDERR"
fi

echo ""
print_header "Smoke Test Summary"
for result in "${RESULTS[@]}"; do
    echo "$result"
done

echo ""
echo "  Passed: ${PASS_COUNT}  |  Failed: ${FAIL_COUNT}"
echo ""

if (( FAIL_COUNT > 0 )); then
    print_error "SMOKE TESTS: FAILED (${FAIL_COUNT} failure(s))"
    exit 1
else
    print_success "SMOKE TESTS: ALL PASSED"
    exit 0
fi
