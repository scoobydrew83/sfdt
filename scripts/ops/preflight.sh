#!/bin/bash
set -euo pipefail

# Pre-release validation checklist
# Runs a series of checks to determine release readiness

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/../utils/shared.sh"
source "${SCRIPT_DIR}/../lib/git-utils.sh"
source "${SCRIPT_DIR}/../lib/changelog-utils.sh"

# Configuration
COVERAGE_THRESHOLD="${SFDT_COVERAGE_THRESHOLD:-75}"
# The org of this run: SFDT_TARGET_ORG (`sfdt deploy` sets it for the org it
# deploys to; the dashboard and the MCP deploy tools set it too) ahead of the
# project's default org. The Apex tests run there, and the output names it.
TARGET_ORG="${SFDT_TARGET_ORG:-${SFDT_DEFAULT_ORG:-}}"
STRICT_MODE="${SFDT_PREFLIGHT_STRICT:-}"
PROJECT_NAME="${SFDT_PROJECT_NAME:-sfdt}"
ENFORCE_TESTS="${SFDT_PREFLIGHT_ENFORCE_TESTS:-}"
ENFORCE_BRANCH="${SFDT_PREFLIGHT_ENFORCE_BRANCH:-}"
ENFORCE_CHANGELOG="${SFDT_PREFLIGHT_ENFORCE_CHANGELOG:-}"
ENFORCE_GIT_CLEAN="${SFDT_PREFLIGHT_ENFORCE_GIT_CLEAN:-true}"
ENFORCE_SFDX_PROJECT="${SFDT_PREFLIGHT_ENFORCE_SFDX_PROJECT:-true}"
ENFORCE_UNTRACKED="${SFDT_PREFLIGHT_ENFORCE_UNTRACKED:-}"

# Track results
PASS_COUNT=0
FAIL_COUNT=0
WARN_COUNT=0
declare -a RESULTS=()

record_result() {
    local status="$1"
    local check="$2"
    local detail="${3:-}"

    # Emit machine-readable marker for Node log-writer (stripped before display)
    echo "SFDT_LOG:check:${check}:${status}:${detail}"

    case "$status" in
        PASS) PASS_COUNT=$((PASS_COUNT + 1)); RESULTS+=("$(print_success "[PASS] ${check}${detail:+ - ${detail}}")") ;;
        FAIL) FAIL_COUNT=$((FAIL_COUNT + 1)); RESULTS+=("$(print_error "[FAIL] ${check}${detail:+ - ${detail}}")") ;;
        WARN) WARN_COUNT=$((WARN_COUNT + 1)); RESULTS+=("$(print_warning "[WARN] ${check}${detail:+ - ${detail}}")") ;;
    esac
}

print_header "Pre-Release Preflight Check: ${PROJECT_NAME}"

# ── Check 1: Git working directory is clean ──────────────────────────────────
if [[ "$ENFORCE_GIT_CLEAN" != "false" ]]; then
    print_step "Checking git working directory..."
    if git diff --quiet && git diff --cached --quiet; then
        record_result "PASS" "Git working directory is clean"
    else
        changed_count=$(git status --porcelain | wc -l | tr -d ' ')
        record_result "FAIL" "Git working directory has uncommitted changes" "${changed_count} file(s) modified"
    fi
else
    record_result "WARN" "Git working directory check skipped" "Set deployment.preflight.enforceGitClean: true to enable"
fi

# ── Check 2: Current branch matches expected pattern ─────────────────────────
print_step "Checking branch naming..."
current_branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "$current_branch" =~ ^(main|master|release/.*|develop/.*)$ ]]; then
    record_result "PASS" "Branch '${current_branch}' matches expected pattern"
elif [[ -n "$ENFORCE_BRANCH" ]]; then
    record_result "FAIL" "Branch '${current_branch}' does not match main|release/*|develop/* pattern"
else
    record_result "WARN" "Branch '${current_branch}' does not match main|release/*|develop/* pattern"
fi

# ── Check 3: CHANGELOG.md exists and has unreleased content ──────────────────
print_step "Checking CHANGELOG.md..."
if [[ -f "CHANGELOG.md" ]]; then
    if has_unreleased_content; then
        record_result "PASS" "CHANGELOG.md has unreleased content"
    elif [[ -n "$ENFORCE_CHANGELOG" ]]; then
        record_result "FAIL" "CHANGELOG.md exists but has no unreleased content"
    else
        record_result "WARN" "CHANGELOG.md exists but has no unreleased content"
    fi
elif [[ -n "$ENFORCE_CHANGELOG" ]]; then
    record_result "FAIL" "CHANGELOG.md not found"
else
    record_result "WARN" "CHANGELOG.md not found"
fi

# ── Check 4: sfdx-project.json exists ───────────────────────────────────────
if [[ "$ENFORCE_SFDX_PROJECT" != "false" ]]; then
    print_step "Checking sfdx-project.json..."
    if [[ -f "sfdx-project.json" ]]; then
        record_result "PASS" "sfdx-project.json exists"
    else
        record_result "FAIL" "sfdx-project.json not found"
    fi
else
    record_result "WARN" "sfdx-project.json check skipped" "Set deployment.preflight.enforceSfdxProject: true to enable"
fi

# ── Check 5 & 6: Apex tests + coverage (enforced only) ──────────────────────
if [[ -n "$ENFORCE_TESTS" && -n "$TARGET_ORG" ]]; then
    print_step "Checking Apex tests in ${TARGET_ORG}..."
else
    print_step "Checking Apex tests..."
fi
if [[ -z "$ENFORCE_TESTS" ]]; then
    record_result "WARN" "Apex tests skipped" "Set deployment.preflight.enforceTests in config to require"
else
    require_jq || exit 1
    if [[ -z "$TARGET_ORG" ]]; then
        record_result "WARN" "Apex tests skipped — no default org configured" "Set defaultOrg in .sfdt/config.json"
    else
        TEST_OUTPUT_FILE=$(mktemp)
        TEST_STDERR_FILE=$(mktemp)
        TEST_RUN_OK=false

        # --code-coverage: the Salesforce CLI sets summary.orgWideCoverage only when
        # coverage is requested; without it the gate below has nothing to read.
        # Only stdout is the JSON result: sf prints warnings (an update notice) on
        # stderr even with --json; stderr is shown when no result came back.
        sf apex run test --test-level RunLocalTests --code-coverage --target-org "$TARGET_ORG" --json --wait 30 \
            > "$TEST_OUTPUT_FILE" 2> "$TEST_STDERR_FILE" || true

        # Key discriminator: if .result.summary.outcome is present, tests actually ran
        # (regardless of exit code — sf v2 exits 100 on test failures, not just 1).
        # Output jq cannot parse leaves it empty and is recorded below, never an abort.
        test_status=$(jq -r '.result.summary.outcome // ""' "$TEST_OUTPUT_FILE" 2>/dev/null || true)

        if [[ -n "$test_status" ]]; then
            TEST_RUN_OK=true
            if [[ "$test_status" == "Passed" ]]; then
                record_result "PASS" "All Apex tests passed" "in ${TARGET_ORG}"
            else
                failing=$(jq -r '.result.summary.failing // "unknown"' "$TEST_OUTPUT_FILE" 2>/dev/null || echo "unknown")
                record_result "FAIL" "Apex tests failed" "${failing} test(s) failing in ${TARGET_ORG}"
                # Print individual failing test names and error messages
                echo ""
                jq -r '.result.tests[]? | select(.Outcome == "Fail") |
                    "  ❌ \(.ApexClass.Name // "?").\(.MethodName // "?"): \(.Message // "(no message)")"' \
                    "$TEST_OUTPUT_FILE" 2>/dev/null | head -10 || true
                echo ""
            fi
        else
            # Command failed before any tests ran — connectivity or org issue
            # jq 'empty' produces no output and exits 0, so use explicit "" fallback instead
            error_msg=$(jq -r '.message // .name // ""' "$TEST_OUTPUT_FILE" 2>/dev/null || true)
            if [[ -z "$error_msg" ]]; then
                error_msg=$(head -5 "$TEST_OUTPUT_FILE" 2>/dev/null | tr '\n' ' ' || true)
            fi
            if [[ -z "$error_msg" ]]; then
                error_msg=$(head -5 "$TEST_STDERR_FILE" 2>/dev/null | tr '\n' ' ' || true)
            fi
            [[ -z "$error_msg" ]] && error_msg="Test command failed"
            if [[ -s "$TEST_STDERR_FILE" ]]; then
                echo "sf apex run test wrote on stderr:" >&2
                cat "$TEST_STDERR_FILE" >&2
            fi

            if echo "$error_msg" | grep -qi \
                "cannot be found\|not found\|not authenticated\|no default\|ECONNREFUSED\|connect ETIMEDOUT\|DomainNotFoundError"; then
                record_result "WARN" "Apex tests skipped — org unreachable" "${TARGET_ORG}: $error_msg"
            else
                record_result "FAIL" "Apex test run failed" "${TARGET_ORG}: $error_msg"
                TEST_RUN_OK=true
            fi
        fi

        # ── Check 6: Coverage threshold (only when tests actually ran) ────────────
        if [[ "$TEST_RUN_OK" == "true" ]]; then
            print_step "Checking code coverage..."
            # No figure is "unknown", never 0%: a missing value must not fail the gate.
            coverage_pct=$(jq -r '.result.summary.orgWideCoverage // ""' "$TEST_OUTPUT_FILE" 2>/dev/null || echo "")
            coverage_num="${coverage_pct//%/}"
            if [[ -z "$coverage_pct" ]]; then
                record_result "WARN" "Code coverage not reported by the test run" "Check it with: sf apex run test --code-coverage"
            elif [[ "$coverage_num" =~ ^[0-9]+$ ]] && (( coverage_num >= COVERAGE_THRESHOLD )); then
                record_result "PASS" "Code coverage ${coverage_pct} meets threshold (${COVERAGE_THRESHOLD}%)"
            elif [[ "$coverage_num" =~ ^[0-9]+$ ]]; then
                record_result "FAIL" "Code coverage ${coverage_pct} below threshold (${COVERAGE_THRESHOLD}%)"
            else
                record_result "WARN" "Could not parse coverage percentage" "$coverage_pct"
            fi
        fi

        rm -f "$TEST_OUTPUT_FILE" "$TEST_STDERR_FILE"
    fi
fi

# ── Check 7: Untracked files in source path ─────────────────────────────────
if [[ -n "$ENFORCE_UNTRACKED" ]]; then
    local_source_path="${SFDT_SOURCE_PATH:-force-app/main/default}"
    source_root="${local_source_path%%/*}"
    print_step "Checking for untracked files in ${source_root}/..."
    if [[ -d "$source_root" ]]; then
        untracked=$(git ls-files --others --exclude-standard "${source_root}/" | head -20)
        if [[ -z "$untracked" ]]; then
            record_result "PASS" "No untracked files in ${source_root}/"
        else
            untracked_count=$(git ls-files --others --exclude-standard "${source_root}/" | wc -l | tr -d ' ')
            record_result "WARN" "Untracked files in ${source_root}/" "${untracked_count} file(s)"
        fi
    else
        record_result "WARN" "${source_root}/ directory not found"
    fi
fi

# ── Summary ──────────────────────────────────────────────────────────────────
echo ""
print_header "Preflight Summary"
for result in "${RESULTS[@]}"; do
    echo "$result"
done

echo ""
echo "  Passed: ${PASS_COUNT}  |  Failed: ${FAIL_COUNT}  |  Warnings: ${WARN_COUNT}"
echo ""

if (( FAIL_COUNT > 0 )); then
    print_error "PREFLIGHT: NO-GO (${FAIL_COUNT} failure(s))"
    exit 1
elif [[ -n "$STRICT_MODE" ]] && (( WARN_COUNT > 0 )); then
    print_error "PREFLIGHT: NO-GO (strict mode, ${WARN_COUNT} warning(s))"
    exit 1
elif (( WARN_COUNT > 0 )); then
    print_warning "PREFLIGHT: GO WITH CAUTION (${WARN_COUNT} warning(s))"
    exit 0
else
    print_success "PREFLIGHT: ALL CLEAR"
    exit 0
fi
