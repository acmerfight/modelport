#!/usr/bin/env bash
set -euo pipefail
: "${FLY_APP:?}" "${EXPECTED_BINDINGS:?}" "${RUNNER_TEMP:?}"
# Each optional marker commits to a disabled Web binding without disclosing the member ID or Web digest.
disabled=${DISABLED_BINDINGS:-}
[[ -z $disabled || $disabled =~ ^[a-f0-9]{64}(,[a-f0-9]{64})*$ ]]
audit=$(flyctl ssh console --quiet -a "$FLY_APP" --user node \
    --command "/usr/local/bin/node --input-type=module - $disabled" < deploy/authority/ledger.ts)
read -r marker bindings credentials extra <<< "$(tr -d '\r' <<< "$audit" | grep '^AUTHORITY ')"
[[ $marker == AUTHORITY && $bindings =~ ^[a-f0-9]{64}$ && $credentials =~ ^[a-f0-9]{64}$ && -z $extra ]] || {
    echo "Invalid ledger audit response"
    exit 1
}
[[ $bindings == "$EXPECTED_BINDINGS" ]] || {
    echo "Membership state differs between the ledger and D1. Stop and reconcile."
    exit 1
}
case "$1" in
    before)
        echo "$credentials" > "$RUNNER_TEMP/credentials.sha256"
        echo "Gateway and Web bindings and access states match"
        volume=$(flyctl volumes list -a "$FLY_APP" --json | jq -er '[.[]|select(.name=="gateway_data")]|if length==1 then .[0].id else error("Expected one ledger volume") end')
        flyctl volumes snapshots create "$volume" -a "$FLY_APP" --json >/dev/null
        echo "Requested pre-cutover volume snapshot"
        ;;
    after)
        test "$credentials" = "$(cat "$RUNNER_TEMP/credentials.sha256")"
        echo "Verified preserved credentials, expirations, policies, periods and membership states"
        ;;
    *) exit 1 ;;
esac
