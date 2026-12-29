#!/bin/sh
set -eu
umask 077
cd /app/apps/gateway
if [ "$(id -u)" = 0 ]; then
    mkdir -p /data/modelport
    chown node:node /data/modelport
    chmod 700 /data/modelport
    export HOME=/home/node
    exec su-exec node:node /bin/sh "$0"
fi

# An import or credential-store failure must fail startup, even before login.
state=$(node --input-type=module -e '
    import { codexProfile } from "./src/gateway.mts";
    process.stdout.write(codexProfile.status().state);
')
case "$state" in
    connected|refresh_due)
        export MODE=gateway
        ;;
    unconfigured|signed_out|consent_required)
        echo "Waiting for private Codex login and restart"
        export MODE=bootstrap
        exec caddy run --config /app/deploy/fly/Caddyfile
        ;;
    *) exit 1 ;;
esac
caddy start --config /app/deploy/fly/Caddyfile
exec node src/gateway.mts --codex-oauth
