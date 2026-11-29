#!/bin/zsh
# usage: down.sh LABEL -> stops only this label's daemon and its own isolated profile's processes
LABEL=$1; G=$(cd $(dirname $0)/.. && pwd); W=$G/runs/_w-$LABEL
if [[ -f $W/daemon.pid ]]; then D=$(cat $W/daemon.pid); C=$(pgrep -P $D); kill $D $C 2>/dev/null; rm -f $W/daemon.pid; fi
PROF=$(cat $W/profile 2>/dev/null)
if [[ "$PROF" == plasticity-mcp-isolated-profile-?????? ]]; then
  pgrep -f -- "$PROF" | xargs kill 2>/dev/null; sleep 3; pgrep -f -- "$PROF" | xargs kill -9 2>/dev/null
  rm -f $W/profile; echo "down $LABEL $PROF"
else echo "no valid profile recorded for $LABEL; nothing killed"; fi
