#!/usr/bin/env bash
set -euo pipefail
: "${FLY_APP:?}" "${EXPECTED_BINDINGS:?}" "${RUNNER_TEMP:?}"
# Send only the read-only audit program. Credentials and individual rows stay on the machine.
program=$(tr '\n' ' ' < deploy/authority/ledger.ts)
[[ $program != *"'"* ]]
audit=$(flyctl ssh console --quiet -a "$FLY_APP" --user node --command "/usr/local/bin/node --input-type=module -e '$program'")
read -r marker bindings credentials <<< "$(grep '^AUTHORITY ' <<< "$audit")"
[[ $marker == AUTHORITY && $credentials =~ ^[a-f0-9]{64}$ && $bindings == "$EXPECTED_BINDINGS" ]] || {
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
