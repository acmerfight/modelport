#!/bin/sh
set -eu
umask 077
cd /app
if [ "$(id -u)" = 0 ]; then
    mkdir -p /data/modelport
    chown node:node /data/modelport
    chmod 700 /data/modelport
    export HOME=/home/node
    exec su-exec node:node /bin/sh "$0"
fi

# Allow the first login over SSH without publishing the OAuth callback.
if ! node --input-type=module -e '
    import { codexProfile } from "./src/gateway.mts";
    process.exitCode = ["connected", "refresh_due"].includes(codexProfile.status().state) ? 0 : 1;
'; then
    echo "Waiting for private Codex login and restart"
    export MODE=bootstrap
    exec caddy run --config /app/deploy/fly/Caddyfile
fi
caddy start --config /app/deploy/fly/Caddyfile
exec node src/gateway.mts --codex-oauth
