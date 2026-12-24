#!/bin/bash

# Org Kind Library
# The one rule that tells a sandbox from production in the shell scripts.
# src/lib/org-session.js (readSandboxStatus) holds the same rule for the CLI;
# test/lib/org-kind-script.test.js keeps the two in step.
#
# The org itself is asked: SELECT IsSandbox FROM Organization. A sandbox answers
# true, and so does a scratch org. Only that literal true is "sandbox".
# Everything else is production:
#
#   IsSandbox false                         -> production
#   a lookup that fails (not signed in...)  -> production, kind "unknown"
#   an empty answer, or one that is not one
#   Organization row with true or false     -> production, kind "unknown"
#   an answer that is not plain JSON, though
#   jq would read it (see
#   _sfdt_org_kind_plain_json)              -> production, kind "unknown"
#   no answer within the time limit         -> production, kind "unknown"
#   jq is not installed                     -> production, kind "unknown"
#
# `sf org display --json` is not used: it has no isSandbox field. `sf org list
# --json` is not used either: it reads the local sign-in files, where a scratch
# org is listed with isSandbox false and a sandbox signed in with an auth URL
# may carry no flag at all.

# Nothing here is taken from the environment: the scripts inherit the whole
# environment of whoever starts them, and an inherited "sandbox" must not stand
# in for the org's own answer. Each of these is set when the file is sourced.

# How long the org may take to answer, in seconds.
SFDT_ORG_KIND_TIMEOUT=30
# The answers kept so far (see sfdt_org_is_sandbox): none.
_SFDT_ORG_KIND_KEPT=""
SFDT_ORG_KIND=""
SFDT_ORG_KIND_REASON=""

# Run the query with a time limit. Prints sf's standard output; sf's standard
# error is dropped (the caller tells the user in one line instead). Returns sf's
# exit code, 124 when the time ran out, or 125 when the query could not be run.
#
# sf writes its answer to a file, not to the pipe this function's output is read
# through. sf can be a wrapper script with a child process; when sf is stopped at
# the time limit, a child that lives on would keep that pipe open, and the caller
# waiting for it, long after the limit.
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
        # No timeout program (a Mac without coreutils): a watchdog in this shell.
        sf data query --query "$soql" --target-org "$org" --json > "$file" 2>/dev/null &
        local pid=$!
        ( sleep "$secs" && kill "$pid" ) >/dev/null 2>&1 &
        local watchdog=$!
        wait "$pid" 2>/dev/null || rc=$?
        kill "$watchdog" >/dev/null 2>&1 || true
        wait "$watchdog" 2>/dev/null || true
        if [ "$rc" -gt 128 ]; then rc=124; fi
    fi

    # A NUL byte cannot be kept in a shell variable (bash drops it, with a warning
    # on the screen): it is passed on as another control character, which JSON
    # does not allow either.
    LC_ALL=C tr '\000' '\001' < "$file" 2>/dev/null
    rm -f "$file"
    return "$rc"
}

# Is this text plain JSON, as far as its tokens go? Returns 0 when it is.
#
# jq reads more than JSON has: a byte-order mark in front, NaN and Infinity,
# numbers such as 01, +1 and .5, and, depending on its version, control
# characters inside strings. The CLI's rule reads the answer with JSON.parse,
# which refuses all of these, so the two rules would disagree about an answer
# that says "true" beside one of them. In doubt it is production: such an answer
# is not believed here either. The strings are taken out of the text (a string
# holds no control character); what is left is cut at JSON's punctuation and
# white space, and every piece must then be true, false, null or a number as
# JSON writes it. A tool that is missing counts as "not plain".
_sfdt_org_kind_plain_json() {
    local odd
    odd=$(printf '%s\n' "$1" \
        | LC_ALL=C sed -E $'s/"([^"\\\\\001-\037]|\\\\.)*"//g' 2>/dev/null \
        | LC_ALL=C tr '\135\133{}:,\011\015\040' '\n\n\n\n\n\n\n\n\n' 2>/dev/null \
        | LC_ALL=C grep -c -v -x -E '(true|false|null|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?)?' 2>/dev/null) || true
    [ "$odd" = "0" ]
}

# sfdt_org_is_sandbox <org> [timeout-seconds]
#
# Returns 0 when the org says it is a sandbox (or scratch org), 1 for everything
# else. Prints nothing. Sets:
#
#   SFDT_ORG_KIND         sandbox | production | unknown
#   SFDT_ORG_KIND_REASON  one line saying why it is unknown, otherwise empty
#
# "unknown" returns 1 like production: tell the user it could not be told and
# treat the org as production. One answer per org is kept for the life of the
# script, a failed one too, so a script asks each org once. Call it in a
# condition (`if sfdt_org_is_sandbox "$org"; then`), which also keeps `set -e`
# out of it.
sfdt_org_is_sandbox() {
    local org="${1:-}"
    local secs="${2:-$SFDT_ORG_KIND_TIMEOUT}"

    # Kept answers, one per line: kind, reason, org (tab-separated).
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
        *$'\t'*|*$'\n'*) ;;  # not a name that fits on a line: ask again next time
        *) _SFDT_ORG_KIND_KEPT="${_SFDT_ORG_KIND_KEPT:-}${SFDT_ORG_KIND}"$'\t'"-${SFDT_ORG_KIND_REASON}"$'\t'"${org}"$'\n' ;;
    esac
    return "$rc"
}

# Ask the org (no kept answer). Sets SFDT_ORG_KIND and SFDT_ORG_KIND_REASON.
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
        # sf prints its error as JSON on standard output: keep its message, on one line.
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
