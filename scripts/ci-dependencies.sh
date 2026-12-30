#!/usr/bin/env bash
set -euo pipefail

# Resolve both revisions from committed manifests only. No install, network or lifecycle scripts.
base=$1
app=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for rev in "$base" HEAD; do
    dir="$work/$rev"
    mkdir -p "$dir"
    git archive "$rev" -- package.json package-lock.json 'apps/*/package.json' \
        'packages/*/package.json' scripts/package.json | tar -x -C "$dir"
    (
        cd "$dir"
        manifest="apps/$app/package.json"
        workspace=$(jq -er '"[name=" + (.name | @json) + "]"' "$manifest")
        # Web ships a bundle built by Vite and Wrangler. Gateway omits devDependencies.
        roots=$(jq -er --arg app "$app" '
            [(.dependencies, .optionalDependencies, .peerDependencies) // {} | keys[]] +
            (if $app == "web" then ["vite","wrangler"] else [] end)
            | unique | map("[name=" + (. | @json) + "]") | join(",")
        ' "$manifest")
        direct="$workspace > :is($roots)"
        graph() {
            npm query "$1" --package-lock-only --offline --ignore-scripts |
                jq -ceS 'if length == 0 then error("Missing workspace dependencies") else
                    map({location, version, resolved, integrity, to: (.to | sort)}) | sort_by(.location) end'
        }
        graph "$direct, $direct *" > production
        if [[ ${PROTECTED_PUSH:-false} != true ]]; then
            graph "$workspace *" > checks
        fi
    )
done

if ! cmp -s "$work/$base/production" "$work/HEAD/production"; then
    echo production
elif [[ ${PROTECTED_PUSH:-false} != true ]] && ! cmp -s "$work/$base/checks" "$work/HEAD/checks"; then
    echo checks
else
    echo unchanged
fi
