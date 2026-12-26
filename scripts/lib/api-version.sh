#!/bin/bash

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
