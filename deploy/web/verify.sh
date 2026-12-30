#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../apps/web/dist"
: "${WEB_HOST:?}"
[[ "$WEB_HOST" =~ ^[a-z0-9.-]+$ ]]
entry=$(grep -Eo '/assets/index-[A-Za-z0-9_-]+\.js' index.html)
test -f ".${entry}"
origin="https://$WEB_HOST"
verify_assets() {
    local path
    for path in / /admin; do
        if ! curl -fsS --max-time 15 "$origin$path" | grep -F "src=\"$entry\"" >/dev/null; then
            echo "$path does not reference $entry" >&2
            return 1
        fi
    done
    curl -fsS --max-time 15 "$origin$entry" | cmp - ".${entry}"
}

# An edge can serve the previous release with HTTP 200 during propagation.
for delay in 1 2 4 8 16 0; do
    if verify_assets; then break; fi
    if (( delay == 0 )); then exit 1; fi
    echo "Retrying asset verification in ${delay}s" >&2
    sleep "$delay"
done
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$origin/api/me")" = 401
echo "Verified $entry and unauthenticated API denial"
