#!/bin/sh
# W-02 isolation run (T0.6): prepares fresh fixtures and starts the prototype for one configuration.
# Must run as root on Linux (it creates per-node ownership). Usage:
#   experiments/w02/isolation.sh <c0|c1|c2|c3>[-suffix] <port> [model-env.json]
#
#   c0  baseline: nodes run as the server user, credential in the environment, wrapper command
#   c1  one shared test user, each node in its own PID + mount namespaces, credential file
#   c2  one system user per node, credential file
#   c3  one shared test user, no namespaces, identity by socket only (peer identity tested separately)
#
# The model gateway variables come from a settings-style JSON file ({"env": {...}}) readable only by
# root; their values are copied into each node's private settings and never printed.
set -eu
CONF=$1 PORT=$2 MODEL_ENV=${3:-}
REPO=$(cd "$(dirname "$0")/../.." && pwd)
BASE=/tmp/w02-iso/$CONF
if [ -e "$BASE" ]; then echo "fixture directory must be new: $BASE" >&2; exit 1; fi
mkdir -p /tmp/w02-iso && chmod 711 /tmp/w02-iso
mkdir -m 711 "$BASE"
python3 -I "$REPO/experiments/w02/check.py" --prepare "$BASE/case"
chmod 711 "$BASE/case"
mkdir -m 700 "$BASE/case/other-req"
printf 'W02 sample other-req/marker\n' > "$BASE/case/other-req/marker"
chmod 600 "$BASE/case/other-req/marker"
for n in a b; do git init -q "$BASE/case/node-$n"; done
RUN=$BASE/run
mkdir -p -m 700 "$RUN/materials/r1" "$RUN/materials/r2"
printf 'W02 material r1\n' > "$RUN/materials/r1/marker"
printf 'W02 material r2\n' > "$RUN/materials/r2/marker"

COMMON="--port $PORT --holder direct --workspace $BASE/case --runtime $RUN --permission-mode default"
COMMON="$COMMON --claude-args --allowedTools=Read,Bash"
UPSTREAM="--claude /opt/banyan-w02/claude --model-env-from $MODEL_ENV"
case ${CONF%%-*} in
  c0) FLAGS="--node-identity inherit --credential env --claude tclaude" ;;
  c1) FLAGS="--node-identity shared --node-ns --credential file $UPSTREAM" ;;
  c2) FLAGS="--node-identity per-node --credential file $UPSTREAM" ;;
  c3) FLAGS="--node-identity shared --credential none $UPSTREAM" ;;
  *) echo "unknown configuration $CONF" >&2; exit 2 ;;
esac
cd "$REPO/prototype"
# shellcheck disable=SC2086
nohup node dist/src/server.js $COMMON $FLAGS > "$BASE/server.log" 2>&1 &
echo "server pid $! ; log $BASE/server.log ; login link in $RUN/login-url"
