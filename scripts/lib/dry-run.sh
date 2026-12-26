#!/bin/bash

# GUARD(test: test/lib/deploy-dry-run-script.test.js::U002: an unrecognised SFDT_DRY_RUN value stops before any sf call, in every flow): a mistyped dry-run value would deploy

sfdt_dry_run() {
    local raw="${SFDT_DRY_RUN:-}"
    local value shown
    value="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
    # GUARD(test: test/lib/deploy-dry-run-script.test.js::U002: SFDT_DRY_RUN=TRUE, 1 or yes is a dry run too: the folder is validated): a value with a space would be refused
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    case "$value" in
        true|1|yes)
            printf 'true\n'
            ;;
        ""|false|0|no)
            printf 'false\n'
            ;;
        *)
            shown="$raw"
            if [ "${#shown}" -gt 40 ]; then shown="${shown:0:40}…"; fi
            printf 'SFDT_DRY_RUN="%s" is not recognised. Use true, 1 or yes for a dry run, or false, 0 or no (or leave it unset) for a real run. Stopped before anything was run.\n' "$shown" >&2
            return 1
            ;;
    esac
}
