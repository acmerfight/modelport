#!/bin/zsh
set -eu
cd "${0:A:h}"
umask 077
node_path="$HOME/.nvm/versions/node/v22.24.0/bin/node"
if [[ ! -x "$node_path" ]]; then
  node_path="$(command -v node)"
fi
exec "$node_path" dsh.mts web "$@"
