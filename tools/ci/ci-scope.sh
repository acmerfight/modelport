#!/usr/bin/env bash
set -euo pipefail

base=${1:-}
target=${2:-check}
gateway=false web=false styles=false relay=false client=false image=false bundle=false d1=false fly=false worker=false
client_release=false

report() {
    if $styles && ! $web; then
        echo styles=true
        web=true
    fi
    if $gateway && $web; then
        echo apps=both
    elif $gateway; then
        echo apps=gateway
    elif $web; then
        echo apps=web
    else
        echo apps=none
    fi
    # A production rollout builds and validates its own image once with flyctl.
    if $fly && [[ ${PROTECTED_PUSH:-false} != true && $target != gateway ]]; then image=true; fi
    if $worker; then bundle=true; fi
    case "${GITHUB_EVENT_NAME:-}" in
        pull_request|merge_group) echo "client=$client"; echo "client_release=$client_release" ;;
        *) echo "client=false" ;;
    esac
    echo "relay=$relay"
    echo "image=$image"
    echo "bundle=$bundle"
    echo "d1=$d1"
    echo "fly=$fly"
    echo "worker=$worker"
}

# Manual runs have no diff. An unknown PR base must never omit required checks.
if [[ -z "$base" ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    case "$target" in
        gateway) gateway=true; fly=true ;;
        web) web=true; d1=true; worker=true ;;
        check|client) gateway=true; web=true; relay=true; client=true; client_release=true; image=true; bundle=true; d1=true ;;
        *) exit 1 ;;
    esac
    report
    exit 0
fi

# Scripts and tooling are checked but do not change the installed runtime.
same_runtime() {
    local filter='del(.scripts, .devDependencies)'
    if [[ $1 == apps/web/package.json ]]; then
        filter='.build = [.scripts.build, .scripts["setup:voice"]] | del(.scripts, .devDependencies)'
    fi
    git show "$2:$1" | jq -e --slurpfile current "$1" \
        "($filter) == (\$current[0] | $filter)" >/dev/null
}

changes=$(mktemp)
trap 'rm -f "$changes"' EXIT

select_checks() {
    local from=$1 scope=$2 path lock=false impact
    git diff --no-renames --name-only -z "$from" HEAD -- > "$changes"
    while IFS= read -r -d '' path; do
        case "$path" in
            apps/codex/src/*) client=true; continue ;;
            apps/codex/*|.github/workflows/client.yml|.github/workflows/client-build.yml)
                client=true; client_release=true; continue ;;
        esac
        if [[ $target == client ]]; then continue; fi
        case "$path" in
            *.md|*.mdx|*.markdown|LICENSE) ;;
            apps/web/package.json)
                web=true
                if ! same_runtime "$path" "$from"; then worker=true; fi ;;
            deploy/web/verify-delivery.ts) web=true ;;
            apps/web/migrations/*|apps/web/wrangler.jsonc|deploy/web/*)
                web=true; d1=true; worker=true ;;
            apps/web/public/style.css) styles=true ;;
            apps/web/src/*|apps/web/public/*|apps/web/index.html|apps/web/scripts/assets.ts)
                web=true; worker=true ;;
            apps/web/tests/*) web=true ;;
            apps/web/*) web=true; bundle=true ;;
            apps/gateway/package.json)
                gateway=true
                if ! same_runtime "$path" "$from"; then fly=true; fi ;;
            apps/gateway/src/*|deploy/fly/*|Dockerfile|.dockerignore|fly.toml)
                gateway=true; fly=true ;;
            apps/gateway/*) gateway=true ;;
            apps/relay/*) relay=true ;;
            .github/workflows/*|tools/ci/ci-*.sh)
                gateway=true; web=true; bundle=true; d1=true ;;
            .nvmrc) gateway=true; web=true; worker=true; d1=true ;;
            package-lock.json) lock=true ;;
            package.json) gateway=true; web=true; lock=true ;;
            packages/contracts/*) gateway=true; web=true; fly=true; worker=true ;;
            packages/testing/*) gateway=true; web=true ;;
            *) gateway=true; web=true; bundle=true ;;
        esac
    done < "$changes"
    if $lock; then
        if [[ $scope != web && $fly == false ]]; then
            impact=$(bash tools/ci/ci-dependencies.sh "$from" gateway)
            if [[ $impact != unchanged ]]; then gateway=true; fi
            if [[ $impact == production ]]; then fly=true; fi
        fi
        if [[ $scope != gateway && $worker == false ]]; then
            impact=$(bash tools/ci/ci-dependencies.sh "$from" web)
            if [[ $impact != unchanged ]]; then web=true; fi
            if [[ $impact == production ]]; then worker=true; d1=true; fi
        fi
    fi
    # Resolve dependencies before a stylesheet can mark the Worker for release.
    if $styles; then worker=true; fi
}

if [[ ${PROTECTED_PUSH:-false} == true ]]; then
    # Each service may be several commits behind after a skipped or failed rollout.
    select_checks "${GATEWAY_BASE:-$base}" gateway
    deploy_fly=$fly
    # Compare both authorities once, when replacing the callback-based gateway.
    if $fly && git cat-file -e "${GATEWAY_BASE:-$base}:apps/gateway/src/provider/web-access.ts" 2>/dev/null; then
        echo cutover=true
    fi
    web=false
    styles=false
    worker=false
    d1=false
    select_checks "${WEB_BASE:-$base}" web
    fly=$deploy_fly
    gateway=$fly
    relay=false
    bundle=false
    if ! $worker; then web=false; d1=false; fi
else
    select_checks "$base" both
fi
report
