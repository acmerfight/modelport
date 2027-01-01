#!/usr/bin/env bash
set -euo pipefail

# Manual acceptance may exercise only a green main revision already in production.
fail() {
    echo "$1" >&2
    exit 1
}

[[ $GITHUB_REF == refs/heads/main && $GITHUB_REF_PROTECTED == true ]] || fail "Run verification on protected main"
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]] || fail "Unexpected checkout"
repo="repos/$GITHUB_REPOSITORY"
gh api "$repo/actions/workflows/quality.yml/runs?branch=main&event=push&head_sha=$GITHUB_SHA&per_page=1" |
    jq -e --arg sha "$GITHUB_SHA" '.workflow_runs[0] |
        .head_sha == $sha and .status == "completed" and .conclusion == "success"' >/dev/null ||
    fail "No successful main workflow for this revision"

# A later documentation or CI change need not have deployed either service.
deployments=$(gh api graphql -F owner='{owner}' -F repo='{repo}' -F query=@tools/ci/deployments.graphql)
deployed_revision() {
    local sha
    sha=$(jq -er --arg service "$1" '.data.repository[$service].nodes[0] |
        select(.latestStatus.state == "SUCCESS") | .commitOid | select(test("^[0-9a-f]{40}$"))' <<< "$deployments") ||
        fail "Latest $1 deployment did not succeed"
    git merge-base --is-ancestor "$sha" HEAD || fail "Unknown $1 production revision"
    echo "$sha"
}

GATEWAY_BASE=$(deployed_revision gateway)
case "$1" in
    verify-tools) WEB_BASE=$GITHUB_SHA ;;
    verify-delivery|verify-reading) WEB_BASE=$(deployed_revision web) ;;
    *) exit 1 ;;
esac
export GATEWAY_BASE WEB_BASE
scope=$(PROTECTED_PUSH=true bash tools/ci/ci-scope.sh "$GITHUB_SHA")
grep -qx 'fly=false' <<< "$scope" || fail "Gateway deployment required"
grep -qx 'worker=false' <<< "$scope" || fail "Web deployment required"
test "$(gh api "$repo/commits/main" --jq .sha)" = "$GITHUB_SHA" || fail "Main has advanced"
