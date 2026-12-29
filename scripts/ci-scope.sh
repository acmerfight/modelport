#!/usr/bin/env bash
set -euo pipefail

# An unknown diff needs full checks. Only a known change or an explicit selection can release.
base=${1:-}
target=${2:-check}
if [[ -z "$base" ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
    case "$target" in
        gateway) printf 'apps=gateway\nrelay=false\nimage=true\nfly=true\nworker=false\n' ;;
        web) printf 'apps=web\nrelay=false\nimage=false\nfly=false\nworker=true\n' ;;
        check) printf 'apps=both\nrelay=true\nimage=true\nfly=false\nworker=false\n' ;;
        *) exit 1 ;;
    esac
    exit 0
fi

select_checks() {
    local gateway=false web=false relay=false image=false fly=false worker=false path
    while IFS= read -r -d '' path; do
        case "$path" in
            *.md|*.mdx|*.markdown|LICENSE) ;;
            apps/web/src/*|apps/web/public/*|apps/web/migrations/*|apps/web/index.html|apps/web/package.json|apps/web/wrangler.jsonc|apps/web/scripts/assets.mts|deploy/web/*)
                web=true; worker=true ;;
            apps/web/*) web=true ;;
            apps/gateway/src/*|apps/gateway/package.json|deploy/fly/*|Dockerfile|.dockerignore|fly.toml)
                gateway=true; image=true; fly=true ;;
            apps/gateway/*|*.command|client-link.mts|codex-local.mts|direct.mts|dsh.mts|gateway.mts|media-upload.mts|monthly.mts|pi-local.mts|shared.mts) gateway=true ;;
            relay/*|go.mod|go.sum) relay=true ;;
            .github/workflows/*|scripts/ci-scope.sh) gateway=true; web=true; relay=true; image=true ;;
            package.json|package-lock.json|packages/contracts/*) gateway=true; web=true; image=true; fly=true; worker=true ;;
            *) gateway=true; web=true ;;
        esac
    done
    if $gateway && $web; then
        echo apps=both
    elif $gateway; then
        echo apps=gateway
    elif $web; then
        echo apps=web
    else
        echo apps=none
    fi
    echo "relay=$relay"
    echo "image=$image"
    echo "fly=$fly"
    echo "worker=$worker"
}

# Include both sides of a rename. NUL separators preserve arbitrary Git filenames.
git diff --no-renames --name-only -z "$base" HEAD -- | select_checks
