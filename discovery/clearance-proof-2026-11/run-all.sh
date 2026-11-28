#!/bin/sh
# The full proof: 12 families x 100000 seeds, in chunks of 10000 so that an interrupted run continues where it stopped.
# usage: sh discovery/clearance-proof-2026-11/run-all.sh GROUP   (GROUP is a comma-separated family list)
cd "$(dirname "$0")/../.." || exit 1
for chunk in 0 1 2 3 4 5 6 7 8 9; do
  node scripts/clearance-proof/run.ts --out discovery/clearance-proof-2026-11/run-1 --families "$1" --count 10000 --start $((chunk * 10000 + 1))
done
