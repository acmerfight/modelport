#!/usr/bin/env bash
set -euo pipefail
umask 077

cd "$(dirname "$0")/../../apps/web"
wrangler=../../node_modules/.bin/wrangler
case "${1:---dry-run}" in
    --dry-run)
        WEB_HOST=chat.example.com
        MODELPORT_URL=https://api.example.com/v1
        D1_DATABASE_ID=00000000-0000-0000-0000-000000000000
        ;;
    --publish)
        : "${CLOUDFLARE_ACCOUNT_ID:?}" "${CLOUDFLARE_API_TOKEN:?}" "${D1_DATABASE_ID:?}"
        : "${MODELPORT_MANAGEMENT_KEY:?}" "${API_KEY_ENCRYPTION_KEY:?}" "${ADMIN_PASSWORD:?}"
        [[ "$D1_DATABASE_ID" =~ ^[0-9a-f-]{36}$ && "$D1_DATABASE_ID" != 00000000-0000-0000-0000-000000000000 ]]
        [[ "$WEB_HOST" =~ ^[a-z0-9.-]+$ && "$MODELPORT_URL" =~ ^https://[a-z0-9.-]+/v1$ ]]
        ;;
    *) exit 1 ;;
esac

# Resolve source paths relative to the same directory as the local Wrangler config.
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/wrangler.XXXXXXXX")
config="./${work##*/}.json"
secrets="$work/secrets.json"
trap 'rm -f "$config" "$secrets"; rmdir "$work"' EXIT
jq --arg id "$D1_DATABASE_ID" --arg host "$WEB_HOST" --arg url "$MODELPORT_URL" '
    .d1_databases[0].database_id = $id |
    .routes = [{pattern: $host, custom_domain: true}] |
    .vars.MODELPORT_URL = $url
' wrangler.jsonc > "$config"
"$wrangler" deploy --config "$config" --dry-run
if [[ "${1:-}" == --publish ]]; then
    jq -n '{ADMIN_PASSWORD: env.ADMIN_PASSWORD, API_KEY_ENCRYPTION_KEY: env.API_KEY_ENCRYPTION_KEY,
            MODELPORT_MANAGEMENT_KEY: env.MODELPORT_MANAGEMENT_KEY}' > "$secrets"
    unset ADMIN_PASSWORD API_KEY_ENCRYPTION_KEY MODELPORT_MANAGEMENT_KEY
    "$wrangler" d1 migrations apply DB --remote --config "$config"
    "$wrangler" deploy --config "$config" --secrets-file "$secrets"
fi
