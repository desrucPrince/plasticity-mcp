#!/bin/sh
# The round proof: 20000 seeds per family in chunks of 2000; a chunk with a summary is skipped.
# usage: sh discovery/clearance-proof-2026-11/run-round.sh FAMILY[,FAMILY...]
cd "$(dirname "$0")/../.." || exit 1
for chunk in 0 1 2 3 4 5 6 7 8 9; do
  node scripts/clearance-proof/round-run.ts --out discovery/clearance-proof-2026-11/round-1 --families "$1" --count 2000 --start $((chunk * 2000 + 1)) --segments 256
done
