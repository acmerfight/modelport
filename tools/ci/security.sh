#!/usr/bin/env bash
set -euo pipefail

install_release() {
    local binary="$1" asset="$2" checksum="$3"
    local archive="$RUNNER_TEMP/$binary.tar.gz"
    gh api "repos/$asset" -H 'Accept: application/octet-stream' > "$archive"
    printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --strict
    tar -xzf "$archive" -C "$RUNNER_TEMP" "$binary"
}

# Linux amd64 releases of actionlint 1.7.12, zizmor 1.32.0 and Gitleaks 8.30.1.
install_release actionlint rhysd/actionlint/releases/assets/384924896 8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
install_release zizmor zizmorcore/zizmor/releases/assets/703541932 bb110cc765eca9cd7efb2e284a956be5974c60027b0970f16397d86208a9957b
install_release gitleaks gitleaks/gitleaks/releases/assets/378332058 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
unset GH_TOKEN
shellcheck tools/ci/*.sh .githooks/pre-commit
"$RUNNER_TEMP/actionlint"
"$RUNNER_TEMP/zizmor" --offline --strict-collection --min-severity medium --format github .github/workflows
"$RUNNER_TEMP/gitleaks" git --no-banner --redact=100 .
