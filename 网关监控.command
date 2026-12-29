#!/bin/zsh
set -eu
cd "${0:A:h}"
if [[ ! -f apps/gateway/.local/monitor.html ]]; then
  echo "请先启动 DSH。"
  exit 1
fi
open "$PWD/apps/gateway/.local/monitor.html"
