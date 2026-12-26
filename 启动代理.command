#!/bin/zsh
set -eu
cd "${0:A:h}"
umask 077
exec "$HOME/.nvm/versions/node/v22.24.0/bin/node" shared.mjs
