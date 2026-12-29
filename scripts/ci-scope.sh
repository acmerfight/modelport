#!/usr/bin/env bash
set -euo pipefail

base=${1:-}
target=${2:-check}

# The image installs with --ignore-scripts and starts Node directly.
gateway_scripts_only() {
    git show "$base:apps/gateway/package.json" |
        jq -e --slurpfile current apps/gateway/package.json 'del(.scripts) == ($current[0] | del(.scripts))' >/dev/null
}

gateway=false web=false relay=false image=false bundle=false d1=false fly=false worker=false

report() {
    if $gateway && $web; then
        echo apps=both
    elif $gateway; then
        echo apps=gateway
    elif $web; then
        echo apps=web
    else
        echo apps=none
    fi
    if $fly; then image=true; fi
    if $worker; then bundle=true; fi
    echo "relay=$relay"
    echo "image=$image"
    echo "bundle=$bundle"
    echo "d1=$d1"
    echo "fly=$fly"
    echo "worker=$worker"
}

# Unknown diffs get full verification, never an implicit release.
if [[ -z "$base" ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    case "$target" in
        gateway) gateway=true; fly=true ;;
        web) web=true; d1=true; worker=true ;;
        check) gateway=true; web=true; relay=true; image=true; bundle=true; d1=true ;;
        *) exit 1 ;;
    esac
    report
    exit 0
fi

select_checks() {
    local path
    while IFS= read -r -d '' path; do
        case "$path" in
            *.md|*.mdx|*.markdown|LICENSE) ;;
            apps/web/migrations/*|apps/web/package.json|apps/web/wrangler.jsonc|deploy/web/*)
                web=true; d1=true; worker=true ;;
            apps/web/src/*|apps/web/public/*|apps/web/index.html|apps/web/scripts/assets.mts)
                web=true; worker=true ;;
            apps/web/tests/*) web=true ;;
            apps/web/*) web=true; bundle=true ;;
            apps/gateway/package.json)
                gateway=true
                if ! gateway_scripts_only; then fly=true; fi ;;
            apps/gateway/src/*|deploy/fly/*|Dockerfile|.dockerignore|fly.toml)
                gateway=true; fly=true ;;
            apps/gateway/*|*.command|client-link.mts|codex-local.mts|direct.mts|dsh.mts|gateway.mts|media-upload.mts|monthly.mts|pi-local.mts|shared.mts) gateway=true ;;
            relay/*|go.mod|go.sum) relay=true ;;
            .github/workflows/*|scripts/ci-scope.sh|.nvmrc)
                gateway=true; web=true; bundle=true; d1=true ;;
            package.json|package-lock.json)
                gateway=true; web=true; fly=true; worker=true; d1=true ;;
            packages/contracts/*) gateway=true; web=true; fly=true; worker=true ;;
            packages/testing/*) gateway=true; web=true ;;
            *) gateway=true; web=true; bundle=true ;;
        esac
    done
    # PRs and merge groups already checked non-release changes. Recheck each
    # production target on the exact protected main revision before approval.
    if [[ ${PROTECTED_PUSH:-false} == true ]]; then
        gateway=$fly
        web=$worker
        relay=false
        bundle=false
        if ! $web; then d1=false; fi
    fi
    report
}

# Include both sides of renames and preserve arbitrary Git filenames.
git diff --no-renames --name-only -z "$base" HEAD -- | select_checks
