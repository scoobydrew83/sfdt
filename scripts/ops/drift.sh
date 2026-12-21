#!/bin/bash
set -euo pipefail

# Org drift detection
# Compares org metadata against local repo to identify configuration drift

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/../utils/shared.sh"
source "${SCRIPT_DIR}/../lib/git-utils.sh"

# Configuration
TARGET_ORG="${SFDT_TARGET_ORG:-}"
PROJECT_NAME="${SFDT_PROJECT_NAME:-sfdt}"

print_header "Org Drift Detection: ${PROJECT_NAME}"
require_jq || exit 1

# ── Resolve target org ───────────────────────────────────────────────────────
if [[ -z "$TARGET_ORG" ]]; then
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
echo ""

# ── Run retrieve preview ─────────────────────────────────────────────────────
print_step "Comparing org metadata against local source..."
echo ""

# Only stdout is the JSON result: sf prints warnings (an update notice, deprecations) on
# stderr even with --json, so stderr goes to its own file and is shown when the run fails.
PREVIEW_OUTPUT=$(mktemp)
PREVIEW_STDERR=$(mktemp)
cleanup_preview() { rm -f "$PREVIEW_OUTPUT" "$PREVIEW_STDERR"; }
# retrieve preview exits 0 when it has a result, conflicts included; any other exit code means
# it did not compare the org, so drift is unknown.
PREVIEW_EXIT=0
sf project retrieve preview --target-org "$TARGET_ORG" --json > "$PREVIEW_OUTPUT" 2> "$PREVIEW_STDERR" || PREVIEW_EXIT=$?
if (( PREVIEW_EXIT != 0 )); then
    print_error "sf project retrieve preview failed (exit ${PREVIEW_EXIT}); drift is unknown."
    jq -r '.message // empty' "$PREVIEW_OUTPUT" 2>/dev/null || head -c 2000 "$PREVIEW_OUTPUT" >&2 || true
    cat "$PREVIEW_STDERR" >&2
    cleanup_preview
    exit 1
fi

# ── Parse and categorize results ─────────────────────────────────────────────
ADD_COUNT=0
MODIFY_COUNT=0
DELETE_COUNT=0
CONFLICT_COUNT=0
IGNORED_COUNT=0

declare -a ADDED=()
declare -a MODIFIED=()
declare -a DELETED=()
declare -a CONFLICTS=()
declare -a ADDED_LABELS=()
declare -a MODIFIED_LABELS=()
declare -a DELETED_LABELS=()

# `sf project retrieve preview --json` returns an object of arrays (plugin-deploy-retrieve,
# lib/utils/previewOutput.js compileResults):
#   toRetrieve  changed or added in the org; `path` is set when a local file backs it
#   toDelete    deleted in the org, still in local source (operation deletePre)
#   conflicts   changed in both the org and local source
#   ignored     matched by .forceignore; reported, never counted as drift
# Each entry has type, fullName and operation. Anything else is an error: a parser that
# cannot read the result must never report the org as clean. So the envelope's status must
# be 0, toRetrieve, toDelete and conflicts must be arrays (ignored may be absent), and every
# entry of those three must name its component.
if ! jq -e '.status == 0
        and (.result | type) == "object"
        and ([.result.toRetrieve, .result.toDelete, .result.conflicts] | all(type == "array"))
        and (.result.ignored == null or (.result.ignored | type) == "array")' "$PREVIEW_OUTPUT" &>/dev/null; then
    print_error "Could not read the output of sf project retrieve preview; drift is unknown."
    head -c 2000 "$PREVIEW_OUTPUT" >&2 || true
    cat "$PREVIEW_STDERR" >&2
    cleanup_preview
    exit 1
fi

if ! jq -e '[.result.toRetrieve[], .result.toDelete[], .result.conflicts[]]
        | all(type == "object" and (.fullName | type) == "string" and .fullName != "")' "$PREVIEW_OUTPUT" &>/dev/null; then
    print_error "The retrieve preview lists a component without a name; drift is unknown."
    jq -c '[.result.toRetrieve[], .result.toDelete[], .result.conflicts[]]
        | map(select(type != "object" or (.fullName | type) != "string" or .fullName == "")) | .[:5]' \
        "$PREVIEW_OUTPUT" >&2 2>/dev/null || true
    cleanup_preview
    exit 1
fi

if ! FILE_ENTRIES=$(jq -r '
    .result as $r
    | ( $r.toRetrieve[] | [ (if .path then "Modified" else "Added" end), (.type // "Unknown"), .fullName ] ),
      ( $r.toDelete[]   | [ "Deleted",  (.type // "Unknown"), .fullName ] ),
      ( $r.conflicts[]  | [ "Conflict", (.type // "Unknown"), .fullName ] )
    | @tsv
' "$PREVIEW_OUTPUT"); then
    print_error "Could not read the components in the retrieve preview; drift is unknown."
    cleanup_preview
    exit 1
fi
IGNORED_COUNT=$(jq -r '(.result.ignored // []) | length' "$PREVIEW_OUTPUT")

while IFS=$'\t' read -r state mtype name; do
    [[ -z "$state" ]] && continue
    case "$state" in
        Added)
            ADDED+=("$name")
            ADDED_LABELS+=("${mtype} ${name}")
            ADD_COUNT=$((ADD_COUNT + 1))
            echo "SFDT_LOG:component:${name}:Unknown:Added"
            ;;
        Modified)
            MODIFIED+=("$name")
            MODIFIED_LABELS+=("${mtype} ${name}")
            MODIFY_COUNT=$((MODIFY_COUNT + 1))
            echo "SFDT_LOG:component:${name}:Unknown:Modified"
            ;;
        Deleted)
            DELETED+=("$name")
            DELETED_LABELS+=("${mtype} ${name}")
            DELETE_COUNT=$((DELETE_COUNT + 1))
            echo "SFDT_LOG:component:${name}:Unknown:Deleted"
            ;;
        Conflict)
            # A conflict is a modification on both sides: it stays "Modified" in the
            # snapshot (the values the GUI, MCP and bridge read) and is listed apart here.
            MODIFIED+=("$name")
            CONFLICTS+=("${mtype} ${name}")
            CONFLICT_COUNT=$((CONFLICT_COUNT + 1))
            MODIFY_COUNT=$((MODIFY_COUNT + 1))
            echo "SFDT_LOG:component:${name}:Unknown:Modified"
            ;;
    esac
done <<< "$FILE_ENTRIES"

cleanup_preview

# ── Display categorized results ──────────────────────────────────────────────
TOTAL=$((ADD_COUNT + MODIFY_COUNT + DELETE_COUNT))

# ── Persist structured log ───────────────────────────────────────────────────
_SFDT_LOG_DIR="${SFDT_LOG_DIR:-${SFDT_PROJECT_ROOT}/logs}"
mkdir -p "$_SFDT_LOG_DIR"
# Each category is an `if` block, never `[[ … ]] && for …`: under pipefail an empty last
# category made the group exit 1, and the old `|| _COMPONENTS_JSON="[]"` then dropped every
# component, so the snapshot said "drift" with nothing listed. A list that cannot be built
# is an error, never an empty list.
_emit_components() {
    if (( ${#ADDED[@]} > 0 )); then
        for item in "${ADDED[@]}"; do printf '%s\tAdded\n' "$item"; done
    fi
    if (( ${#MODIFIED[@]} > 0 )); then
        for item in "${MODIFIED[@]}"; do printf '%s\tModified\n' "$item"; done
    fi
    if (( ${#DELETED[@]} > 0 )); then
        for item in "${DELETED[@]}"; do printf '%s\tDeleted\n' "$item"; done
    fi
}
if ! _COMPONENTS_JSON=$(_emit_components | jq -Rn '[inputs | split("\t") | {name: .[0], type: "Unknown", drift: .[1]}]'); then
    print_error "Could not build the drift component list; drift is unknown."
    exit 1
fi
_DRIFT_STATUS=$( [[ "$TOTAL" -gt 0 ]] && echo "drift" || echo "clean" )
jq -n \
  --arg schemaVersion "1" \
  --arg type "drift" \
  --arg timestamp "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg org "${TARGET_ORG}" \
  --arg projectName "${PROJECT_NAME}" \
  --arg status "$_DRIFT_STATUS" \
  --argjson components "$_COMPONENTS_JSON" \
  '{schemaVersion:$schemaVersion,type:$type,timestamp:$timestamp,durationMs:0,exitCode:0,org:$org,projectName:$projectName,data:{status:$status,components:$components}}' \
  > "${_SFDT_LOG_DIR}/drift-latest.json" || true

if (( IGNORED_COUNT > 0 )); then
    print_info "Ignored by .forceignore: ${IGNORED_COUNT} (not counted as drift)"
fi

if (( TOTAL == 0 )); then
    print_success "No drift detected. Org and local source are in sync."
    exit 0
fi

print_warning "Drift detected: ${TOTAL} difference(s) found"
echo ""

if (( ADD_COUNT > 0 )); then
    print_info "Added (in org only, not in local source): ${ADD_COUNT}"
    for item in "${ADDED_LABELS[@]}"; do
        echo "  + ${item}"
    done
    echo ""
fi

if (( MODIFY_COUNT - CONFLICT_COUNT > 0 )); then
    print_info "Modified (changed in the org): $((MODIFY_COUNT - CONFLICT_COUNT))"
    for item in "${MODIFIED_LABELS[@]}"; do
        echo "  ~ ${item}"
    done
    echo ""
fi

if (( CONFLICT_COUNT > 0 )); then
    print_info "Conflicts (changed in both the org and local source): ${CONFLICT_COUNT}"
    for item in "${CONFLICTS[@]}"; do
        echo "  ! ${item}"
    done
    echo ""
fi

if (( DELETE_COUNT > 0 )); then
    print_info "Deleted (in local source, not in org): ${DELETE_COUNT}"
    for item in "${DELETED_LABELS[@]}"; do
        echo "  - ${item}"
    done
    echo ""
fi

# ── Summary ──────────────────────────────────────────────────────────────────
echo ""
print_header "Drift Summary"
echo "  Added:    ${ADD_COUNT}"
echo "  Modified: ${MODIFY_COUNT}$( (( CONFLICT_COUNT > 0 )) && echo " (${CONFLICT_COUNT} in conflict)")"
echo "  Deleted:  ${DELETE_COUNT}"
echo "  Total:    ${TOTAL}"
echo ""

# ── Offer to pull changes ────────────────────────────────────────────────────
if [[ "${SFDT_NON_INTERACTIVE:-}" == "true" ]]; then
    print_info "Non-interactive mode: skipping pull prompt. Use 'sfdt pull' to retrieve changes."
else
    read -rp "Pull changes from org to resolve drift? (y/N): " pull_changes
    if [[ "$pull_changes" =~ ^[Yy]$ ]]; then
        print_step "Retrieving metadata from ${TARGET_ORG}..."
        if sf project retrieve start --target-org "$TARGET_ORG"; then
            echo ""
            print_success "Metadata retrieved successfully."
            print_info "Review the changes with 'git diff' before committing."
        else
            echo ""
            print_error "Metadata retrieval failed."
            exit 1
        fi
    else
        print_info "No changes pulled. Review the drift report and address manually."
    fi
fi
