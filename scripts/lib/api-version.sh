#!/bin/bash

# API Version Library
# The Salesforce API version scripts write into generated manifests when the
# project does not declare one. There is one source for that default: the
# api-version registry, read through src/lib/api-version-default.js.
#
# Precedence:
#   1. SFDT_API_VERSION: the CLI sets it (buildScriptEnv) to the project's
#      sourceApiVersion, or to the registry default when there is none.
#   2. The registry default itself, for a script run outside the CLI.

# Print the API version to use, e.g. "68.0". Returns 1 (with a message on
# stderr) when no version can be determined.
sfdt_api_version() {
    if [ -n "${SFDT_API_VERSION:-}" ]; then
        printf '%s\n' "${SFDT_API_VERSION}"
        return 0
    fi

    local lib_dir module
    lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    module="${lib_dir}/../../src/lib/api-version-default.js"
    if command -v node >/dev/null 2>&1 && [ -f "$module" ]; then
        local version
        if version=$(node --input-type=module -e \
            "import { pathToFileURL } from 'url'; const m = await import(pathToFileURL(process.argv[1]).href); console.log(m.defaultApiVersion());" \
            "$module" 2>/dev/null) && [ -n "$version" ]; then
            printf '%s\n' "$version"
            return 0
        fi
    fi

    echo "Cannot determine the Salesforce API version: set sourceApiVersion in sfdx-project.json or export SFDT_API_VERSION." >&2
    return 1
}
