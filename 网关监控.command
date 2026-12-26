#!/bin/zsh
set -eu
cd "${0:A:h}"
if [[ ! -f .local/monitor.html ]]; then
  echo "请先启动 DSH。"
  exit 1
fi
open "$PWD/.local/monitor.html"
