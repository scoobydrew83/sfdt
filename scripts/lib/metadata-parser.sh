#!/bin/bash

set -euo pipefail

get_metadata_type() {
    local file_path=$1
    local filename=$(basename "$file_path")

    # GUARD(test: test/lib/bash-twins-parity.test.js::V02: the JS mapper gives the bash mapper's type and member for every path the): test files would count as components
    if [[ "$file_path" =~ /__tests__/ ]]; then
        echo "SKIP"
        return
    fi

    if [[ "$file_path" =~ /lwc/ ]]; then
        echo "LightningComponentBundle"
        return
    fi
    if [[ "$file_path" =~ /aura/ ]]; then
        echo "AuraDefinitionBundle"
        return
    fi
    # GUARD(test: test/lib/bash-twins-parity.test.js::V02: the JS mapper gives the bash mapper's type and member for every path the): the files of an agent bundle would have no type
    if [[ "$file_path" =~ /aiAuthoringBundles/ ]]; then
        echo "AiAuthoringBundle"
        return
    fi

    case "$filename" in
        *.bot-meta.xml)
            echo "Bot"
            ;;
        *.botVersion-meta.xml)
            echo "BotVersion"
            ;;
        *.genAiPlannerBundle-meta.xml)
            echo "GenAiPlannerBundle"
            ;;
        *.genAiPlanner-meta.xml)
            echo "GenAiPlanner"
            ;;
        *.genAiPlugin-meta.xml)
            echo "GenAiPlugin"
            ;;
        *.genAiFunction-meta.xml)
            echo "GenAiFunction"
            ;;
        *.genAiPromptTemplate-meta.xml)
            echo "GenAiPromptTemplate"
            ;;
        *.aiEvaluationDefinition-meta.xml)
            echo "AiEvaluationDefinition"
            ;;
        *.cls | *.cls-meta.xml)
            echo "ApexClass"
            ;;
        *.trigger | *.trigger-meta.xml)
            echo "ApexTrigger"
            ;;
        *.flow-meta.xml)
            echo "Flow"
            ;;
        *.object-meta.xml)
            echo "CustomObject"
            ;;
        *.field-meta.xml)
            echo "CustomField"
            ;;
        *.permissionset-meta.xml)
            echo "PermissionSet"
            ;;
        *.layout-meta.xml)
            echo "Layout"
            ;;
        *.page-meta.xml)
            echo "ApexPage"
            ;;
        *.component-meta.xml)
            echo "ApexComponent"
            ;;
        *.email-meta.xml)
            echo "EmailTemplate"
            ;;
        *.app-meta.xml)
            echo "CustomApplication"
            ;;
        *.tab-meta.xml)
            echo "CustomTab"
            ;;
        *.labels-meta.xml)
            echo "CustomLabels"
            ;;
        *.lwc-meta.xml)
            echo "LightningComponentBundle"
            ;;
        *.aura)
            echo "AuraDefinitionBundle"
            ;;
        *.customMetadata-meta.xml|*.md-meta.xml)
            echo "CustomMetadata"
            ;;
        *.externalServiceRegistration-meta.xml)
            echo "ExternalServiceRegistration"
            ;;
        *)
            echo "UNKNOWN"
            ;;
    esac
}

get_member_name() {
    local file_path=$1
    local metadata_type=$2
    local filename=$(basename "$file_path")

    if [ "$metadata_type" == "CustomField" ]; then
        local object_name=$(echo "$file_path" | sed -n 's/.*objects\/\([^\/]*\)\/.*/\1/p')
        local field_name=$(echo "$filename" | sed 's/\.field-meta\.xml$//')
        echo "${object_name}.${field_name}"
        return
    fi

    if [ "$metadata_type" == "LightningComponentBundle" ] || [ "$metadata_type" == "AuraDefinitionBundle" ] || [ "$metadata_type" == "AiAuthoringBundle" ]; then
        local parent_dir=$(dirname "$file_path")
        echo "$(basename "$parent_dir")"
        return
    fi

    # GUARD(test: test/lib/shell-script-guards.test.js::names a bot version alone when its path has no bot): the name would begin with a dot
    if [ "$metadata_type" == "BotVersion" ]; then
        local bot_name=$(echo "$file_path" | sed -n 's/.*bots\/\([^\/]*\)\/.*/\1/p')
        local version_name=$(echo "$filename" | sed 's/\.botVersion-meta\.xml$//')
        if [ -n "$bot_name" ]; then
            echo "${bot_name}.${version_name}"
        else
            echo "${version_name}"
        fi
        return
    fi

    echo "$filename" | sed -E 's/\.(cls-meta\.xml|cls|trigger-meta\.xml|trigger|flow-meta\.xml|object-meta\.xml|permissionset-meta\.xml|layout-meta\.xml|page-meta\.xml|component-meta\.xml|email-meta\.xml|app-meta\.xml|tab-meta\.xml|labels-meta\.xml|lwc-meta\.xml|customMetadata-meta\.xml|md-meta\.xml|externalServiceRegistration-meta\.xml|bot-meta\.xml|genAiPlannerBundle-meta\.xml|genAiPlanner-meta\.xml|genAiPlugin-meta\.xml|genAiFunction-meta\.xml|genAiPromptTemplate-meta\.xml|aiEvaluationDefinition-meta\.xml)$//'
}
