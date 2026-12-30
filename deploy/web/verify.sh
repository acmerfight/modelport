#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../../apps/web/dist"
: "${WEB_HOST:?}"
[[ "$WEB_HOST" =~ ^[a-z0-9.-]+$ ]]
entry=$(grep -Eo '/assets/index-[A-Za-z0-9_-]+\.js' index.html)
test -f ".${entry}"
origin="https://$WEB_HOST"
# A 200 from the previous release or the SPA fallback is not a successful rollout.
curl -fsS --retry 5 --retry-all-errors --max-time 15 "$origin/" | grep -F "src=\"$entry\"" >/dev/null
curl -fsS --retry 5 --max-time 15 "$origin$entry" | cmp - ".${entry}"
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$origin/api/me")" = 401
echo "Verified $entry and unauthenticated API denial"
