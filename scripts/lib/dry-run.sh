#!/bin/bash

# Dry-run Library
# The one rule for the SFDT_DRY_RUN environment variable. src/lib/dry-run-env.js
# holds the same rule for the CLI; test/lib/dry-run-env.test.js keeps the two in
# step.
#
#   unset, empty, false, 0, no  -> not a dry run
#   true, 1, yes                -> a dry run
#   anything else               -> refused: a mistyped value must stop the run,
#                                  because reading it as "not a dry run" deploys.
#
# Letter case and surrounding whitespace are ignored.

# Print "true" (a dry run) or "false". Returns 1, with a message on stderr and
# nothing on stdout, for a value the rule does not know. Read it once, before the
# script calls sf:
#
#   SFDT_DRY_RUN="$(sfdt_dry_run)" || exit 1
sfdt_dry_run() {
    local raw="${SFDT_DRY_RUN:-}"
    local value shown
    value="$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
    # Trim surrounding whitespace (bash 3.2 compatible).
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
