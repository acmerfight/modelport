#!/bin/bash
# Runs real clients. Requires the local installations used by the two benchmarks.
set -eu
umask 077
dir=.local/mm2
if [ "${1:-}" = --review ]; then
  dir=.local/fullreview/agents
  shift
fi
mkdir -p "$dir"
if [ "$#" -eq 0 ]; then set -- dsh pi claude cli desktop omp opencode vscode openclaw; fi
for c in "$@"; do
  case "$c" in
    opencode|vscode|openclaw) args=(tools/acceptance/agent-acceptance.ts "$c");;
    claude) args=(tools/benchmarks/client-bench.ts claude regular);;
    dsh|pi|cli|desktop|omp) args=(tools/benchmarks/client-bench.ts "$c");;
    *) echo "Unknown client $c" >&2; exit 2;;
  esac
  log=$(mktemp "$dir/$c.log.XXXXXX")
  if node --no-warnings "${args[@]}" media-v2 >"$log" 2>&1; then
    mv "$log" "$dir/$c.log"
    echo "$c complete"
  else
    echo "$c failed. See $log" >&2; exit 1
  fi
done
