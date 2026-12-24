#!/usr/bin/env bash
set -euo pipefail

# Redeploy previous manifest
# Redeploys a previously archived package.xml to a target org. This does NOT
# restore earlier content: a manifest names components, it does not carry their
# earlier versions, so whatever the org holds for those components is redeployed
# from the project's current source, and nothing deployed since is removed.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${SCRIPT_DIR}/../utils/shared.sh"
source "${SCRIPT_DIR}/../lib/git-utils.sh"

# Configuration
MANIFEST_DIR="${SFDT_MANIFEST_DIR:-manifest/release}"
TARGET_ORG="${SFDT_TARGET_ORG:-}"
PROJECT_NAME="${SFDT_PROJECT_NAME:-sfdt}"
NON_INTERACTIVE="${SFDT_NON_INTERACTIVE:-false}"
DEPLOYED_DIR="${MANIFEST_DIR}/deployed"

# Fall back to SFDT_DEFAULT_ORG when SFDT_TARGET_ORG was not set
if [[ -z "$TARGET_ORG" ]]; then
    TARGET_ORG="${SFDT_DEFAULT_ORG:-}"
fi
SELECTED_OVERRIDE="${SFDT_ROLLBACK_MANIFEST:-}"
CONFIRM_ORG="${SFDT_CONFIRM_ORG:-}"
BACKUP_BEFORE_ROLLBACK="${SFDT_BACKUP_BEFORE_ROLLBACK:-true}"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_DIR="${SFDT_LOG_DIR:-${SFDT_PROJECT_ROOT:-.}/logs}/rollback-backups"

# jq is required for manifest parsing in shared.sh / rollback logic
require_jq || exit 1

print_header "Redeploy previous manifest: ${PROJECT_NAME}"
print_warning "This redeploys a manifest. It does not restore earlier content and does not undo later deploys."
if [[ -z "$TARGET_ORG" ]]; then
    # already checked above, this if block was redundant for the guard
    :
fi

# ── Step 1: Validate manifest directory ──────────────────────────────────────
if [[ ! -d "$DEPLOYED_DIR" ]]; then
    print_error "No deployed manifests found at: ${DEPLOYED_DIR}"
    print_info "Ensure previous releases have been archived to ${DEPLOYED_DIR}/"
    exit 1
fi

# ── Step 2: List last 5 deployed manifests (newest deploy last) ──────────────
print_step "Scanning deployed manifests..."

# Match every *.xml under deployed/. Source-dir deploys archive snapshots as
# source-dir-YYYYMMDD_HHMMSS.xml (see deployment-assistant.sh), and named
# releases archive as package-<version>.xml. A narrower glob (e.g. package*.xml)
# silently skips the source-dir snapshots and aborts rollback even though
# valid manifests exist on disk.
#
# *-destructiveChanges.xml files are archived next to the manifests but are not
# manifests: redeploying one as a package.xml is wrong, so they are never
# candidates. Order is by deploy time, not by version-sorting the names (a name
# like package-1.10.xml sorts before package-1.9.xml by time but not by version,
# and source-dir snapshots do not sort with named releases at all). The deploy
# time is the commit that archived the file; a file git does not know falls back
# to its modification time.
deploy_time() {
    local file="$1" t=""
    t=$(git log -1 --format=%ct -- "$file" 2>/dev/null || true)
    if [[ -z "$t" ]]; then
        t=$(stat -c %Y "$file" 2>/dev/null || stat -f %m "$file" 2>/dev/null || echo 0)
    fi
    echo "$t"
}

# Sort "<time> <path>" lines by deploy time (oldest first). Equal times are
# common: in a depth-1 clone (the actions/checkout default) every file has the
# same commit time, so the tie-break decides which manifest is "previous".
#
# Ties are broken by `sort -V` on the path, the same version sort that
# deployment-assistant.sh already relies on to list manifests. What it guarantees:
#   - the trailing .xml is ignored, and the digit runs in a name compare as
#     numbers, field by field, with a missing field counting as lower:
#     1.9 < 1.9.1 < 1.9.1.1 < 1.9.2 < 1.10 < 2.0 < 2.0.1, for package-<version>.xml
#     and rl-<version>-package.xml alike;
#   - source-dir-YYYYMMDD_HHMMSS.xml snapshots order by their timestamp.
# What it does not: across naming forms (package-*, rl-*, source-dir-*) a tie is
# ordered by the text of the name (package- before rl- before source-dir-), which
# says nothing about which was deployed later. Name the manifest with --manifest
# when one directory mixes forms in a shallow clone.
#
# The paths are ranked once with plain `sort -V` (no key options, so the file
# suffix is handled as sort -V handles file names), then the lines are sorted
# numerically by time and rank. Output keeps the "<time> <path>" form.
sort_by_time_then_version() {
    local input ranked
    input=$(cat)
    [[ -z "$input" ]] && return 0
    ranked=$(printf '%s\n' "$input" | cut -d ' ' -f 2- | LC_ALL=C sort -V | awk '{ print NR "\t" $0 }')
    awk -F '\t' '
        NR == FNR { rank[substr($0, length($1) + 2)] = $1; next }
        { t = $0; sub(/ .*/, "", t); path = substr($0, length(t) + 2); printf "%s\t%s\t%s\n", t, rank[path], $0 }
    ' <(printf '%s\n' "$ranked") <(printf '%s\n' "$input") \
        | LC_ALL=C sort -t "$(printf '\t')" -k1,1n -k2,2n | cut -f 3-
}

MANIFESTS=()
while IFS= read -r line; do
    MANIFESTS+=("${line#* }")
done < <(
    while IFS= read -r f; do
        printf '%s %s\n' "$(deploy_time "$f")" "$f"
    done < <(find "$DEPLOYED_DIR" -maxdepth 2 -name "*.xml" ! -name "*-destructiveChanges.xml" -type f) \
        | sort_by_time_then_version | tail -5
)

if [[ -n "$SELECTED_OVERRIDE" ]]; then
    if [[ ! -f "$SELECTED_OVERRIDE" ]]; then
        print_error "Manifest not found: ${SELECTED_OVERRIDE}"
        exit 1
    fi
    case "$(basename "$SELECTED_OVERRIDE")" in
        *destructiveChanges*.xml)
            print_error "${SELECTED_OVERRIDE} is a destructiveChanges file, not a manifest. It is never redeployed as a package.xml."
            exit 1
            ;;
    esac
    MANIFESTS=("$SELECTED_OVERRIDE")
fi

if [[ ${#MANIFESTS[@]} -eq 0 ]]; then
    print_error "No deployed manifests (*.xml) found in ${DEPLOYED_DIR}/"
    exit 1
fi

echo ""
print_info "Manifests available to redeploy (last ${#MANIFESTS[@]}):"
echo ""

if [[ -n "$SELECTED_OVERRIDE" ]]; then
    SELECTED_MANIFEST="$SELECTED_OVERRIDE"
    print_info "Using the manifest named with --manifest: ${SELECTED_MANIFEST}"
elif [[ "$NON_INTERACTIVE" == "true" ]]; then
    # Prefer the second-most-recent deployed manifest as the "previous" one. Fall back to the only available one when nothing older exists.
    if [[ ${#MANIFESTS[@]} -ge 2 ]]; then
        SELECTED_MANIFEST="${MANIFESTS[-2]}"
        print_info "Non-interactive mode: auto-selected previous manifest: ${SELECTED_MANIFEST}"
    else
        SELECTED_MANIFEST="${MANIFESTS[-1]}"
        print_info "Non-interactive mode: only one manifest available, selecting: ${SELECTED_MANIFEST}"
    fi
else
    PS3=$'\nSelect manifest to redeploy (number): '
    select SELECTED_MANIFEST in "${MANIFESTS[@]}"; do
        if [[ -n "$SELECTED_MANIFEST" ]]; then
            break
        fi
        print_warning "Invalid selection. Please choose a number from the list."
    done
fi

print_info "Selected: ${SELECTED_MANIFEST}"

# ── Step 3: Confirm target org ───────────────────────────────────────────────
if [[ -z "$TARGET_ORG" ]]; then
    echo ""
    print_info "Available orgs:"
    sf org list --json 2>/dev/null | jq -r '.result.nonScratchOrgs[]?.alias // empty' 2>/dev/null || true
    sf org list --json 2>/dev/null | jq -r '.result.scratchOrgs[]?.alias // empty' 2>/dev/null || true
    echo ""
    read -rp "Enter target org alias: " TARGET_ORG
    if [[ -z "$TARGET_ORG" ]]; then
        print_error "No target org specified. Aborting."
        exit 1
    fi
fi

# ── Step 4: Show what will be deployed ───────────────────────────────────────
echo ""
print_step "Manifest contents (${SELECTED_MANIFEST}):"
echo ""

# Parse package.xml to show types and member counts
if command -v xmllint &>/dev/null; then
    xmllint --xpath '//*[local-name()="types"]' "$SELECTED_MANIFEST" 2>/dev/null | \
        sed 's/<\/types>/\n/g' | while IFS= read -r type_block; do
            type_name=$(echo "$type_block" | sed -n 's/.*<name>\(.*\)<\/name>.*/\1/p')
            if [[ -n "$type_name" ]]; then
                member_count=$(echo "$type_block" | grep -c '<members>' || true)
                echo "  ${type_name}: ${member_count} member(s)"
            fi
        done
else
    # Fallback: simple grep-based parsing
    echo "  Types in manifest:"
    grep '<name>' "$SELECTED_MANIFEST" | sed 's/.*<name>\(.*\)<\/name>/    - \1/' | sort -u
    echo ""
    member_count=$(grep -c '<members>' "$SELECTED_MANIFEST" || true)
    echo "  Total members: ${member_count}"
fi

# ── Step 4b: Production needs a named confirmation when nobody can be asked ───
# Sandbox or production is the org's own answer, by the one rule of
# lib/org-kind.sh that the deploy script uses too: only an org that says it is a
# sandbox (a scratch org says so too) is not production. An org that cannot be
# asked, or whose answer cannot be read, counts as production.
source "${SCRIPT_DIR}/../lib/org-kind.sh"
if sfdt_org_is_sandbox "$TARGET_ORG"; then
    TEST_LEVEL="NoTestRun"
else
    TEST_LEVEL="RunLocalTests"
    if [[ "$SFDT_ORG_KIND" == "unknown" ]]; then
        # On stderr: `sfdt rollback` captures stdout and shows it only for a run that fails.
        print_warning "Could not tell whether \"${TARGET_ORG}\" is a sandbox (${SFDT_ORG_KIND_REASON}). Treating it as production." >&2
    fi
    if [[ "$NON_INTERACTIVE" == "true" && "$CONFIRM_ORG" != "$TARGET_ORG" ]]; then
        if [[ "$SFDT_ORG_KIND" == "unknown" ]]; then
            print_error "\"${TARGET_ORG}\" counts as a production org: only an org that says it is a sandbox or scratch org does not."
        else
            print_error "\"${TARGET_ORG}\" is a production org (it says it is not a sandbox)."
        fi
        print_error "A non-interactive redeploy to production needs --confirm-org ${TARGET_ORG} (the org alias, repeated)."
        exit 1
    fi
fi

# ── Step 5: Confirm before proceeding ────────────────────────────────────────
echo ""
print_warning "This will deploy ${SELECTED_MANIFEST} to org: ${TARGET_ORG}"
if [[ "$NON_INTERACTIVE" == "true" ]]; then
    print_info "Non-interactive mode: auto-confirming the redeploy."
else
    read -rp "Redeploy this manifest? (y/N): " confirm
    if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
        print_info "Redeploy cancelled."
        exit 0
    fi
fi

# ── Step 5b: Backup the org's current copy of the manifest's components ────────────────────────────────────────
if [[ "$BACKUP_BEFORE_ROLLBACK" == "true" ]]; then
    print_step "Creating pre-redeploy backup of the manifest components in the org..."
    BACKUP_PATH="${BACKUP_DIR}/pre_rollback_${TIMESTAMP}"
    mkdir -p "$BACKUP_PATH"
    if sf project retrieve start \
        --manifest "$SELECTED_MANIFEST" \
        --target-org "$TARGET_ORG" \
        --output-dir "$BACKUP_PATH" 2>/dev/null; then
        print_success "Pre-redeploy backup saved to: ${BACKUP_PATH}"
    else
        print_warning "Pre-redeploy backup failed — continuing with the redeploy"
    fi
fi

# ── Step 6: Execute deployment ───────────────────────────────────────────────
echo ""
print_step "Redeploying manifest to ${TARGET_ORG}..."

if sf project deploy start \
    --manifest "$SELECTED_MANIFEST" \
    --target-org "$TARGET_ORG" \
    --test-level "$TEST_LEVEL" \
    --wait 30; then
    echo ""
    print_success "Redeploy of the previous manifest succeeded (earlier content was not restored)."
    print_info "Manifest: ${SELECTED_MANIFEST}"
    print_info "Target org: ${TARGET_ORG}"
else
    echo ""
    print_error "Redeploy of the previous manifest failed."
    print_info "Check deployment errors above and retry if needed."
    exit 1
fi
