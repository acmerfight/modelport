#!/bin/zsh
set -eu
cd "${0:A:h}"
umask 077
exec "$HOME/.nvm/versions/node/v26.13.1/bin/node" shared.mts
