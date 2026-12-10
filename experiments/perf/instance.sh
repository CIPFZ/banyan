#!/bin/sh
# A workbench for the measurements in this folder: reached from this machine only, with a data
# directory of its own, and with Claude Code replaced by the stand-in (stand-ins/stand-in.mjs).
# Every session's stream is written down (--tap). Test data only.
#
#   sh experiments/perf/instance.sh <workbench dir> <data dir> <port> start|stop
#
# <workbench dir> holds the build to measure (its dist/), for example
# ../../workbench for the sources here, or a copy of an earlier build's workbench/dist.
set -eu
W=$1
D=$2
PORT=$3
STANDIN=$(cd "$(dirname "$0")" && pwd)/stand-ins/stand-in.mjs
case "${4:-}" in
  start)
    mkdir -p "$D/node-options" && chmod 700 "$D"
    if [ ! -f "$D/passphrase" ]; then
      printf 'perf-only\nperf-only\n' | node "$W/dist/src/passphrase.js" set "$D/passphrase" >/dev/null
    fi
    cd "$W"
    # The stand-in is given as two words through --claude-args: the workbench splits that flag on spaces.
    # (The server writes <data dir>/server.pid itself: the pid and its start time, which is its lock.)
    nohup node dist/src/server.js --port "$PORT" --data "$D" --listen 127.0.0.1 --peer-messages off --claude node --claude-args "$STANDIN --dir $D" --tap "$D/tap" >>"$D/server.log" 2>&1 </dev/null &
    for _ in $(seq 1 60); do
      [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null)" = 200 ] && break
      sleep 0.5
    done
    echo "workbench for measurements on http://127.0.0.1:$PORT/ (pid $(cut -d' ' -f1 "$D/server.pid")), data $D, build $W: $(grep -E 'code ' "$D/server.log" | tail -n 1 | sed 's/^.*code //' | cut -c1-70)"
    ;;
  stop)
    if [ -f "$D/server.pid" ]; then
      pid=$(cut -d' ' -f1 "$D/server.pid")
      kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 40); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
      rm -f "$D/server.pid"
      echo "stopped ($pid)"
    fi
    ;;
  *)
    sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
