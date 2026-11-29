#!/bin/zsh
# usage: up.sh LABEL  -> starts an isolated Plasticity 26.1.3 + MCP daemon; writes runs/_w-LABEL/{isolated.json,daemon.json,pids}
LABEL=$1; G=$(cd $(dirname $0)/.. && pwd); ROOT=${MCP_ROOT:-$HOME/Projects/plasticity-mcp-surf}
W=$G/runs/_w-$LABEL; mkdir -p $W/scratch; NODE=$HOME/.nvm/versions/node/v24.21.0/bin/node
(cd $ROOT && PLASTICITY_ISOLATED_BACKUP_DIR=${PLASTICITY_ISOLATED_BACKUP_DIR:-$G/backups/$LABEL} $NODE scripts/start-plasticity-isolated.ts > $W/isolated.json 2> $W/isolated.err) || { echo "launch failed"; cat $W/isolated.err; exit 1; }
CDP=$(python3.11 -c "import json;print(json.load(open('$W/isolated.json'))['rendererEndpoint'])")
PROF=$(python3.11 -c "import json,os;print(os.path.basename(json.load(open('$W/isolated.json'))['userDataDirectory']))")
VER=$(python3.11 -c "import json;print(json.load(open('$W/isolated.json'))['applicationVersion'])")
[[ "$VER" == "26.1.3" ]] || { echo "wrong version $VER"; exit 1; }
[[ "$PROF" == plasticity-mcp-isolated-profile-?????? ]] || { echo "bad profile '$PROF'"; exit 1; }
[[ "$CDP" == *:9223* ]] && { echo "refusing 9223"; exit 1; }
echo $PROF > $W/profile
PLASTICITY_EXPERIMENTAL_TOOLS=surface_align PLASTICITY_MCP_ROOT=$ROOT PLASTICITY_CDP_URL=$CDP PLD_SCRATCH=$W/scratch PLD_PORT=0 nohup $NODE $G/tools/daemon2.mjs > $W/daemon.log 2> $W/daemon.err &
echo $! > $W/daemon.pid
for i in $(seq 1 90); do sleep 1; grep -q port $W/daemon.log && break; done
grep -q port $W/daemon.log || { echo "daemon failed"; tail -5 $W/daemon.err; exit 1; }
python3.11 -c "import json;print(json.load(open('$W/daemon.log'))['port'])" > $W/port
echo "up $LABEL cdp=$CDP prof=$PROF port=$(cat $W/port)"
