#!/bin/bash

# GUARD(test: test/lib/org-kind-inherited-env.test.js::I130: a kept answer that came in with the environment is not believed: the org): an inherited answer would replace the answer of the org

SFDT_ORG_KIND_TIMEOUT=30
_SFDT_ORG_KIND_KEPT=""
SFDT_ORG_KIND=""
SFDT_ORG_KIND_REASON=""

# GUARD(test: test/lib/org-kind-script.test.js::I130: the time limit holds when sf leaves a child process behind that keeps its): a child process of sf would hold the pipe open past the limit
_sfdt_org_kind_query() {
    local org="$1" secs="$2"
    local soql='SELECT IsSandbox FROM Organization LIMIT 1'
    local file rc=0
    file=$(mktemp "${TMPDIR:-/tmp}/sfdt-org-kind.XXXXXX" 2>/dev/null) || return 125

    local limiter=""
    if command -v timeout >/dev/null 2>&1; then
        limiter="timeout"
    elif command -v gtimeout >/dev/null 2>&1; then
        limiter="gtimeout"
    fi
    if [ -n "$limiter" ]; then
        "$limiter" "$secs" sf data query --query "$soql" --target-org "$org" --json > "$file" 2>/dev/null || rc=$?
    else
        # GUARD(test: test/lib/org-kind-script.test.js::I130: the time limit holds when sf leaves a child process behind that keeps its): without a timeout program an org could hang the run
        sf data query --query "$soql" --target-org "$org" --json > "$file" 2>/dev/null &
        local pid=$!
        ( sleep "$secs" && kill "$pid" ) >/dev/null 2>&1 &
        local watchdog=$!
        wait "$pid" 2>/dev/null || rc=$?
        kill "$watchdog" >/dev/null 2>&1 || true
        wait "$watchdog" 2>/dev/null || true
        if [ "$rc" -gt 128 ]; then rc=124; fi
    fi

    # GUARD(test: test/lib/org-kind-script.test.js::the script rule and the CLI rule give the same answer): bash drops the byte, so a broken answer would be believed
    LC_ALL=C tr '\000' '\001' < "$file" 2>/dev/null
    rm -f "$file"
    return "$rc"
}

# GUARD(test: test/lib/org-kind-script.test.js::the script rule and the CLI rule give the same answer): jq accepts text that JSON.parse refuses, so the two rules would disagree
_sfdt_org_kind_plain_json() {
    local odd
    odd=$(printf '%s\n' "$1" \
        | LC_ALL=C sed -E $'s/"([^"\\\\\001-\037]|\\\\.)*"//g' 2>/dev/null \
        | LC_ALL=C tr '\135\133{}:,\011\015\040' '\n\n\n\n\n\n\n\n\n' 2>/dev/null \
        | LC_ALL=C grep -c -v -x -E '(true|false|null|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?)?' 2>/dev/null) || true
    [ "$odd" = "0" ]
}

# GUARD(test: test/lib/deploy-production-paths.test.js::I130: production: warns at the org, names production above "Are you sure?", and): the org would be asked again for every check
sfdt_org_is_sandbox() {
    local org="${1:-}"
    local secs="${2:-$SFDT_ORG_KIND_TIMEOUT}"

    local kept_kind kept_reason kept_org
    while IFS=$'\t' read -r kept_kind kept_reason kept_org; do
        if [ -n "$kept_kind" ] && [ "$kept_org" = "$org" ]; then
            SFDT_ORG_KIND="$kept_kind"
            SFDT_ORG_KIND_REASON="${kept_reason#-}"
            [ "$SFDT_ORG_KIND" = "sandbox" ]
            return $?
        fi
    done <<< "${_SFDT_ORG_KIND_KEPT:-}"

    local rc=0
    _sfdt_org_kind_ask "$org" "$secs" || rc=$?
    case "$org" in
        # GUARD(test: test/lib/shell-script-guards.test.js::an org name with a line break does not answer for another org): one org could answer for another
        *$'\t'*|*$'\n'*) ;;
        *) _SFDT_ORG_KIND_KEPT="${_SFDT_ORG_KIND_KEPT:-}${SFDT_ORG_KIND}"$'\t'"-${SFDT_ORG_KIND_REASON}"$'\t'"${org}"$'\n' ;;
    esac
    return "$rc"
}

_sfdt_org_kind_ask() {
    local org="$1" secs="$2"

    SFDT_ORG_KIND="unknown"
    SFDT_ORG_KIND_REASON=""

    if [ -z "$org" ]; then
        SFDT_ORG_KIND_REASON="no org was named"
        return 1
    fi
    if ! command -v jq >/dev/null 2>&1; then
        SFDT_ORG_KIND_REASON="jq is not installed"
        return 1
    fi

    local out rc=0
    out=$(_sfdt_org_kind_query "$org" "$secs") || rc=$?

    if [ "$rc" -eq 124 ]; then
        SFDT_ORG_KIND_REASON="no answer within ${secs} seconds"
        return 1
    fi
    if [ "$rc" -eq 125 ] && [ -z "$out" ]; then
        SFDT_ORG_KIND_REASON="sf data query could not be run"
        return 1
    fi
    if [ "$rc" -ne 0 ]; then
        # GUARD(test: test/lib/deploy-production-paths.test.js::I130: sandbox: no production line; an org that cannot be asked is told once): a long error would fill the screen
        local message
        message=$(printf '%s' "$out" | jq -r '.message // empty' 2>/dev/null | tr -s '[:space:]' ' ' | cut -c1-300) || message=""
        message="${message# }"
        message="${message% }"
        SFDT_ORG_KIND_REASON="${message:-sf data query failed with exit code ${rc}}"
        return 1
    fi

    if ! _sfdt_org_kind_plain_json "$out"; then
        SFDT_ORG_KIND_REASON="sf data query printed no readable result"
        return 1
    fi

    local answer
    answer=$(printf '%s' "$out" | jq -r '
        (.result.records) as $rows |
        if ($rows | type) == "array" and ($rows | length) == 1 and ($rows[0] | type) == "object" then
            ($rows[0].IsSandbox) as $v |
            if $v == true then "sandbox" elif $v == false then "production" else "no-value" end
        else "no-row" end' 2>/dev/null) || answer=""

    case "$answer" in
        sandbox)
            SFDT_ORG_KIND="sandbox"
            return 0
            ;;
        production)
            SFDT_ORG_KIND="production"
            return 1
            ;;
        no-value)
            SFDT_ORG_KIND_REASON="the answer has no IsSandbox value of true or false"
            return 1
            ;;
        no-row)
            SFDT_ORG_KIND_REASON="the org did not answer with one Organization row"
            return 1
            ;;
        *)
            SFDT_ORG_KIND_REASON="sf data query printed no readable result"
            return 1
            ;;
    esac
}
