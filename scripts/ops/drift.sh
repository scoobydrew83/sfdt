#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/../utils/shared.sh"

TARGET_ORG="${SFDT_TARGET_ORG:-}"
PROJECT_NAME="${SFDT_PROJECT_NAME:-sfdt}"

print_header "Org Drift Detection: ${PROJECT_NAME}"
require_jq || exit 1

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

DIRECTION="${SFDT_DRIFT_DIRECTION:-pull}"
if [[ "$DIRECTION" == "deploy" ]]; then
    PREVIEW="deploy"
    CHANGED_KEY="toDeploy"
    FROM="local source"
    TO="org"
elif [[ "$DIRECTION" == "pull" ]]; then
    PREVIEW="retrieve"
    CHANGED_KEY="toRetrieve"
    FROM="org"
    TO="local source"
else
    print_error "Unknown drift direction '${DIRECTION}': use pull or deploy."
    exit 1
fi

print_info "Target org: ${TARGET_ORG}"
echo ""

drift_helper() {
    node --input-type=module -e \
        "import { pathToFileURL } from 'url'; const m = await import(pathToFileURL(process.argv[1]).href); await m[process.argv[2]](...process.argv.slice(3));" \
        "${SCRIPT_DIR}/../../src/lib/drift-content.js" "$@"
}

# GUARD(test: test/lib/drift-script.test.js::U024: when sf org list does not say whether the org tracks source, the preview runs and decides): an org that sf has no record for is asked, not assumed
TRACKING=$(drift_helper printTracking "$TARGET_ORG" 2>/dev/null) || TRACKING="unknown"

FILE_ENTRIES=""
IGNORED_COUNT=0

if [[ "$TRACKING" != "untracked" ]]; then
    print_step "Comparing ${FROM} against ${TO}..."
    echo ""

    # GUARD(test: test/lib/drift-script.test.js::U021: a warning sf prints on stderr does not stop the result from being read): a warning before the JSON hides the result
    PREVIEW_OUTPUT=$(mktemp)
    PREVIEW_STDERR=$(mktemp)
    cleanup_preview() { rm -f "$PREVIEW_OUTPUT" "$PREVIEW_STDERR"; }
    # GUARD(test: test/lib/drift-script.test.js::U021: a non-zero status or exit code is an error, even with result arrays): an org that was not compared would look clean
    PREVIEW_EXIT=0
    sf project "$PREVIEW" preview --target-org "$TARGET_ORG" --json > "$PREVIEW_OUTPUT" 2> "$PREVIEW_STDERR" || PREVIEW_EXIT=$?
    # GUARD(test: test/lib/drift-script.test.js::U024: an org without source tracking that sf org list calls tracked is compared by content): the error of the preview is the answer where the record was missing or wrong
    if (( PREVIEW_EXIT != 0 )) && [[ "$(jq -r '.name // empty' "$PREVIEW_OUTPUT" 2>/dev/null || true)" == "NonSourceTrackedOrgError" ]]; then
        TRACKING="untracked"
        cleanup_preview
    elif (( PREVIEW_EXIT != 0 )); then
        print_error "sf project ${PREVIEW} preview failed (exit ${PREVIEW_EXIT}); drift is unknown."
        jq -r '.message // empty' "$PREVIEW_OUTPUT" 2>/dev/null || head -c 2000 "$PREVIEW_OUTPUT" >&2 || true
        cat "$PREVIEW_STDERR" >&2
        cleanup_preview
        exit 1
    else
        TRACKING="tracked"
    fi
fi

if [[ "$TRACKING" == "tracked" ]]; then
    # GUARD(test: test/lib/drift-script.test.js::U021: a non-zero status or exit code is an error, even with result arrays): a result that cannot be read would look clean
    if ! jq -e --arg changed "$CHANGED_KEY" '.status == 0
            and (.result | type) == "object"
            and ([.result[$changed], .result.toDelete, .result.conflicts] | all(type == "array"))
            and (.result.ignored == null or (.result.ignored | type) == "array")' "$PREVIEW_OUTPUT" &>/dev/null; then
        print_error "Could not read the output of sf project ${PREVIEW} preview; drift is unknown."
        head -c 2000 "$PREVIEW_OUTPUT" >&2 || true
        cat "$PREVIEW_STDERR" >&2
        cleanup_preview
        exit 1
    fi

    if ! jq -e --arg changed "$CHANGED_KEY" '[.result[$changed][], .result.toDelete[], .result.conflicts[]]
            | all(type == "object" and (.fullName | type) == "string" and .fullName != "")' "$PREVIEW_OUTPUT" &>/dev/null; then
        print_error "The ${PREVIEW} preview lists a component without a name; drift is unknown."
        jq -c --arg changed "$CHANGED_KEY" '[.result[$changed][], .result.toDelete[], .result.conflicts[]]
            | map(select(type != "object" or (.fullName | type) != "string" or .fullName == "")) | .[:5]' \
            "$PREVIEW_OUTPUT" >&2 2>/dev/null || true
        cleanup_preview
        exit 1
    fi

    if ! FILE_ENTRIES=$(jq -r --arg changed "$CHANGED_KEY" '
        .result as $r
        | ( $r[$changed][] | [ (if $changed == "toRetrieve" and (.path | not) then "Added" else "Modified" end), (.type // "Unknown"), .fullName ] ),
          ( $r.toDelete[]   | [ "Deleted",  (.type // "Unknown"), .fullName ] ),
          ( $r.conflicts[]  | [ "Conflict", (.type // "Unknown"), .fullName ] )
        | @tsv
    ' "$PREVIEW_OUTPUT"); then
        print_error "Could not read the components in the ${PREVIEW} preview; drift is unknown."
        cleanup_preview
        exit 1
    fi
    IGNORED_COUNT=$(jq -r '(.result.ignored // []) | length' "$PREVIEW_OUTPUT")
    cleanup_preview
else
    print_info "${TARGET_ORG} has no source tracking, so the Salesforce CLI cannot say what changed."
    print_step "Retrieving what the local source holds into a temporary folder and comparing it with ${TARGET_ORG}..."
    echo "  A component that only the org has is reported where the org lists nothing but components made by its"
    echo "  users (classes, flows, custom objects and fields and the like), and a report, dashboard, document or"
    echo "  email template when its folder is in the local source. 'sfdt compare' lists everything the org holds."
    echo ""
    CONTENT_STDERR=$(mktemp)
    # GUARD(test: test/lib/drift-script.test.js::U024: when the comparison with an org without source tracking fails, drift is unknown): a comparison that failed compared nothing, so it must not look clean
    if ! FILE_ENTRIES=$(drift_helper printContentDrift "$TARGET_ORG" "$DIRECTION" 2> "$CONTENT_STDERR"); then
        print_error "The comparison with ${TARGET_ORG} failed; drift is unknown."
        cat "$CONTENT_STDERR" >&2
        rm -f "$CONTENT_STDERR"
        exit 1
    fi
    rm -f "$CONTENT_STDERR"
fi

COMPARED_BY=$( [[ "$TRACKING" == "tracked" ]] && echo "tracking" || echo "content" )
# GUARD(test: test/lib/drift-script.test.js::U024: the dashboard derives the same result from the log lines as the script writes): the dashboard builds its snapshot from these lines alone
echo "SFDT_LOG:drift:direction:${DIRECTION}"
echo "SFDT_LOG:drift:comparedBy:${COMPARED_BY}"

ADD_COUNT=0
MODIFY_COUNT=0
DELETE_COUNT=0
CONFLICT_COUNT=0
NOT_COMPARED_COUNT=0

declare -a ROWS=()
declare -a CONFLICTS=()
declare -a ADDED_LABELS=()
declare -a MODIFIED_LABELS=()
declare -a DELETED_LABELS=()
declare -a NOT_COMPARED_LABELS=()

while IFS=$'\t' read -r state mtype name reason; do
    [[ -z "$state" ]] && continue
    case "$state" in
        Added)
            ADDED_LABELS+=("${mtype} ${name}")
            ADD_COUNT=$((ADD_COUNT + 1))
            ;;
        Modified)
            MODIFIED_LABELS+=("${mtype} ${name}")
            MODIFY_COUNT=$((MODIFY_COUNT + 1))
            ;;
        Deleted)
            DELETED_LABELS+=("${mtype} ${name}")
            DELETE_COUNT=$((DELETE_COUNT + 1))
            ;;
        Conflict)
            # GUARD(test: test/lib/drift-script.test.js::U021: reports the components in toRetrieve, toDelete and conflicts as drift): the dashboard would miss changes made on both sides
            state="Modified"
            CONFLICTS+=("${mtype} ${name}")
            CONFLICT_COUNT=$((CONFLICT_COUNT + 1))
            MODIFY_COUNT=$((MODIFY_COUNT + 1))
            ;;
        "Not compared")
            NOT_COMPARED_LABELS+=("${mtype} ${name}: ${reason}")
            NOT_COMPARED_COUNT=$((NOT_COMPARED_COUNT + 1))
            ;;
        *)
            print_error "Unknown drift state '${state}' for ${mtype} ${name}; drift is unknown."
            exit 1
            ;;
    esac
    # GUARD(test: test/lib/drift-script.test.js::U022: the snapshot and the log lines carry the metadata type of each component): every surface showed the type as Unknown
    ROWS+=("${name}"$'\t'"${mtype}"$'\t'"${state}"$'\t'"${reason}")
    echo "SFDT_LOG:component:${name}:${mtype}:${state}${reason:+:${reason}}"
done <<< "$FILE_ENTRIES"

TOTAL=$((ADD_COUNT + MODIFY_COUNT + DELETE_COUNT))

_SFDT_LOG_DIR="${SFDT_LOG_DIR:-${SFDT_PROJECT_ROOT}/logs}"
mkdir -p "$_SFDT_LOG_DIR"
# GUARD(test: test/lib/drift-script.test.js::U021: an empty preview is clean): an empty last list ends the group with 1 and loses every component
_emit_components() {
    if (( ${#ROWS[@]} > 0 )); then
        printf '%s\n' "${ROWS[@]}"
    fi
}
if ! _COMPONENTS_JSON=$(_emit_components | jq -Rn '[inputs | split("\t") | {name: .[0], type: .[1], drift: .[2]} + (if (.[3] // "") != "" then {reason: .[3]} else {} end)]'); then
    print_error "Could not build the drift component list; drift is unknown."
    exit 1
fi
# GUARD(test: test/lib/drift-script.test.js::U024: with nothing different and a component that was not compared the status is incomplete, never clean): a part that was not compared is not known to be in sync
if (( TOTAL > 0 )); then
    _DRIFT_STATUS="drift"
elif (( NOT_COMPARED_COUNT > 0 )); then
    _DRIFT_STATUS="incomplete"
else
    _DRIFT_STATUS="clean"
fi
jq -n \
  --arg schemaVersion "1" \
  --arg type "drift" \
  --arg timestamp "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg org "${TARGET_ORG}" \
  --arg projectName "${PROJECT_NAME}" \
  --arg status "$_DRIFT_STATUS" \
  --arg direction "$DIRECTION" \
  --arg comparedBy "$COMPARED_BY" \
  --argjson components "$_COMPONENTS_JSON" \
  '{schemaVersion:$schemaVersion,type:$type,timestamp:$timestamp,durationMs:0,exitCode:0,org:$org,projectName:$projectName,data:{status:$status,direction:$direction,comparedBy:$comparedBy,components:$components}}' \
  > "${_SFDT_LOG_DIR}/drift-latest.json" || {
    print_error "Could not write the drift result to ${_SFDT_LOG_DIR}/drift-latest.json; drift is unknown."
    exit 1
}

if (( IGNORED_COUNT > 0 )); then
    print_info "Ignored by .forceignore: ${IGNORED_COUNT} (not counted as drift)"
fi

print_not_compared() {
    print_warning "Not compared: ${NOT_COMPARED_COUNT} component(s). Whether they differ is not known."
    for item in "${NOT_COMPARED_LABELS[@]}"; do
        echo "  ? ${item}"
    done
    echo ""
}

if (( TOTAL == 0 && NOT_COMPARED_COUNT == 0 )); then
    if [[ "$TRACKING" == "tracked" ]]; then
        print_success "No drift detected. Org and local source are in sync."
    else
        print_success "No drift detected. Everything the local source holds is the same in ${TARGET_ORG}."
    fi
    exit 0
fi

if (( TOTAL == 0 )); then
    print_warning "No drift found in what was compared, but the result is incomplete."
    echo ""
    print_not_compared
    exit 0
fi

print_warning "Drift detected: ${TOTAL} difference(s) found"
echo ""

if (( ADD_COUNT > 0 )); then
    print_info "Added (in ${FROM} only, not in ${TO}): ${ADD_COUNT}"
    for item in "${ADDED_LABELS[@]}"; do
        echo "  + ${item}"
    done
    echo ""
fi

if (( MODIFY_COUNT - CONFLICT_COUNT > 0 )); then
    if [[ "$TRACKING" != "tracked" ]]; then
        print_info "Modified (the files of ${FROM} and ${TO} differ): $((MODIFY_COUNT - CONFLICT_COUNT))"
    elif [[ "$DIRECTION" == "deploy" ]]; then
        print_info "Modified (new or changed in the local source): $((MODIFY_COUNT - CONFLICT_COUNT))"
    else
        print_info "Modified (changed in the org): $((MODIFY_COUNT - CONFLICT_COUNT))"
    fi
    for item in "${MODIFIED_LABELS[@]}"; do
        echo "  ~ ${item}"
    done
    if [[ "$TRACKING" != "tracked" ]]; then
        echo "  A file that was written by hand and deployed, and never retrieved since, also differs:"
        echo "  the org adds default values to it. Such a component stays listed until it is retrieved once."
    fi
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
    print_info "Deleted (in ${TO}, not in ${FROM}): ${DELETE_COUNT}"
    for item in "${DELETED_LABELS[@]}"; do
        echo "  - ${item}"
    done
    echo ""
fi

if (( NOT_COMPARED_COUNT > 0 )); then
    print_not_compared
fi

echo ""
print_header "Drift Summary"
echo "  Added:    ${ADD_COUNT}"
echo "  Modified: ${MODIFY_COUNT}$( (( CONFLICT_COUNT > 0 )) && echo " (${CONFLICT_COUNT} in conflict)")"
echo "  Deleted:  ${DELETE_COUNT}"
echo "  Total:    ${TOTAL}"
if (( NOT_COMPARED_COUNT > 0 )); then
    echo "  Not compared: ${NOT_COMPARED_COUNT}"
fi
echo ""

if [[ "$DIRECTION" != "pull" || "$TRACKING" != "tracked" ]]; then
    exit 0
fi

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
