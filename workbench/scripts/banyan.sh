#!/bin/sh
# The workbench instance a person uses, as a background process on this machine.
#
#   sh workbench/scripts/banyan.sh start        build, then start (nothing to do if it runs)
#   sh workbench/scripts/banyan.sh stop         end it; the Claude Code sessions it holds end with it
#   sh workbench/scripts/banyan.sh restart      build, stop, start
#   sh workbench/scripts/banyan.sh status       whether it runs, where, from which code
#   sh workbench/scripts/banyan.sh log          the last lines of its log
#   sh workbench/scripts/banyan.sh passwd       set or change the entry passphrase (asked for, not given)
#
# BANYAN_PORT (default 7680) and BANYAN_DATA (default ~/.banyan) say where. BANYAN_LISTEN is the
# address to listen on (default 0.0.0.0, this machine's address included; 127.0.0.1 keeps the
# page to this machine). BANYAN_ARGS holds further arguments of the server, for example
# "--holder direct". The server starts
# with the PATH of a login shell and the names in KEEP below, not with whatever the calling
# terminal (or an agent session inside it) happens to carry; BANYAN_PASS_ENV adds names to KEEP.
set -eu

WORKBENCH=$(cd "$(dirname "$0")/.." && pwd)
PORT=${BANYAN_PORT:-7680}
DATA=${BANYAN_DATA:-"$HOME/.banyan"}
LOG="$DATA/server.log"
PIDFILE="$DATA/server.pid"
PASSPHRASE="$DATA/passphrase"
URL="http://127.0.0.1:$PORT/"
KEEP="HOME USER LOGNAME SHELL TZ LANG LC_ALL SSH_AUTH_SOCK GIT_SSH GIT_SSH_COMMAND GIT_ASKPASS http_proxy https_proxy no_proxy HTTP_PROXY HTTPS_PROXY NO_PROXY"
KEEP="$KEEP${BANYAN_PASS_ENV:+ $BANYAN_PASS_ENV}"
ARGS=${BANYAN_ARGS:-}
LISTEN=${BANYAN_LISTEN:-}
LOGIN_PATH=$(bash -lc 'printf %s "$PATH"' 2>/dev/null || true)

addresses() {
  if command -v ip >/dev/null 2>&1; then
    ip -4 -o addr show 2>/dev/null | awk '{split($4, a, "/"); if (a[1] !~ /^127\./) print a[1]}'
  else
    hostname -I 2>/dev/null | tr ' ' '\n' | grep -v '^127\.' | grep -v ':'
  fi
}

show_addresses() {
  # From the log of the running instance: only an instance that listens on every address is
  # reached by the machine's own addresses.
  on=$(grep -o 'listening on [^ ]*' "$LOG" 2>/dev/null | tail -n 1 | cut -d' ' -f3 | cut -d: -f1)
  case "$on" in
    0.0.0.0 | ::)
      for ip in $(addresses); do echo "  http://$ip:$PORT/"; done
      ;;
  esac
}

show_entering() {
  if [ -f "$PASSPHRASE" ]; then
    echo "打开上面的地址，输入进入口令。忘了口令或想换一个：sh $0 passwd"
  else
    echo "还没有设置进入口令，现在谁也进不去。在终端里设置（只需一次，按提示输入）："
    echo "  sh $0 passwd"
  fi
}

running_pid() {
  [ -f "$PIDFILE" ] || return 1
  pid=$(cut -d' ' -f1 "$PIDFILE" 2>/dev/null) || return 1
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || return 1
  printf '%s\n' "$pid"
}

build() {
  cd "$WORKBENCH"
  mkdir -p "$DATA" && chmod 700 "$DATA"
  echo "构建工作台…"
  # Dependencies are installed when missing, and again when the lock file is newer than what npm
  # recorded as installed (a commit that changed them): left as they were, a build would either
  # fail or be made with the old ones.
  if [ ! -d node_modules/node-pty ] || [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    echo "安装依赖…"
    npm ci --no-audit --no-fund >"$DATA/build.log" 2>&1 || { cat "$DATA/build.log"; exit 1; }
  fi
  if [ ! -d web/node_modules ] || [ ! -f web/node_modules/.package-lock.json ] || [ web/package-lock.json -nt web/node_modules/.package-lock.json ]; then
    echo "安装页面的依赖…"
    npm --prefix web ci --no-audit --no-fund >>"$DATA/build.log" 2>&1 || { cat "$DATA/build.log"; exit 1; }
  fi
  if ! npm run build >>"$DATA/build.log" 2>&1; then
    cat "$DATA/build.log"
    echo "构建失败，原来的运行没有改动。" >&2
    exit 1
  fi
}

start() {
  if pid=$(running_pid); then
    echo "Banyan 已在运行（pid $pid）：$URL"
    show_addresses
    show_entering
    return
  fi
  mkdir -p "$DATA" && chmod 700 "$DATA"
  [ -n "${BUILT:-}" ] || build
  # In a subshell, so that the positional parameters it collects do not reach this script.
  (
    set -f
    set --
    for name in $KEEP; do
      eval "value=\${$name-}"
      [ -n "$value" ] && set -- "$@" "$name=$value"
    done
    [ -n "$LOGIN_PATH" ] && set -- "$@" "PATH=$LOGIN_PATH"
    # ARGS is meant to be several arguments. LISTEN goes on the command line, not into the
    # environment list: env would take "--listen=…" for a variable of that name.
    # shellcheck disable=SC2086
    exec env -i "$@" TERM=dumb setsid nohup node dist/src/server.js --port "$PORT" --data "$DATA" ${LISTEN:+--listen="$LISTEN"} $ARGS >>"$LOG" 2>&1 </dev/null &
  )
  for _ in $(seq 1 60); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL" 2>/dev/null)" = 200 ] && break
    sleep 0.5
  done
  if pid=$(running_pid); then
    echo "Banyan 已启动（pid $pid）：$URL"
    show_addresses
    echo "  数据 $DATA"
    echo "  日志 $LOG"
    grep -E 'code ' "$LOG" | tail -n 1 | sed 's/^/  /'
    show_entering
  else
    echo "工作台没有起来，日志的最后几行：" >&2
    tail -n 20 "$LOG" >&2 2>/dev/null || true
    exit 1
  fi
}

# Whether the instance that runs was started by another copy of the workbench (its working directory
# is not this script's): stopping it ends sessions that are not this copy's to end.
started_elsewhere() {
  [ "$(readlink -f "/proc/$1/cwd" 2>/dev/null)" != "$(readlink -f "$WORKBENCH")" ]
}

stop() {
  if ! pid=$(running_pid); then
    echo "Banyan 没有在运行。"
    return
  fi
  # A stop or a restart is for the instance this copy of the workbench started. On 2026-12-10 a
  # stop without BANYAN_PORT and BANYAN_DATA, run from a working copy, ended the owner's sessions.
  if started_elsewhere "$pid" && [ "${BANYAN_OTHER_TREE:-}" != "1" ]; then
    echo "进程 $pid 是从另一份工作台启动的（$(readlink "/proc/$pid/cwd")），这份（$WORKBENCH）不停它。" >&2
    echo "  要停它，在那份工作台的目录里运行这个脚本，并先写上它的 BANYAN_PORT 和 BANYAN_DATA。" >&2
    echo "  确实要从这里停：BANYAN_OTHER_TREE=1。" >&2
    exit 1
  fi
  kill -TERM "$pid"
  for _ in $(seq 1 60); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$pid" 2>/dev/null; then
    echo "进程 $pid 在 30 秒内没有退出。" >&2
    exit 1
  fi
  # How the sessions were held is in the log line of the instance's start.
  if grep -o 'holder=[a-z]*' "$LOG" 2>/dev/null | tail -n 1 | grep -q tmux; then
    echo "Banyan 已停止（pid $pid）。会话由 tmux 持有，仍在运行；再启动后接着显示。要结束会话，在页面上结束它们。"
  else
    echo "Banyan 已停止（pid $pid）。它持有的 Claude Code 会话随之一并结束，记录和 worktree 保留。"
  fi
}

status() {
  if pid=$(running_pid); then
    echo "运行中，pid $pid"
    echo "  地址 $URL"
    show_addresses
    echo "  数据 $DATA"
    echo "  日志 $LOG"
    grep -E 'code ' "$LOG" | tail -n 1 | sed 's/^/  /'
  else
    echo "没有在运行。"
    echo "  数据 $DATA"
  fi
  if [ -f "$PASSPHRASE" ]; then echo "  进入口令 已设置"; else echo "  进入口令 未设置（sh $0 passwd）"; fi
}

set_passphrase() {
  # Asked for in the terminal and not shown there. From a pipe or a file it takes two lines,
  # so that the passphrase never appears in the arguments of a command.
  if [ -t 0 ]; then
    printf '设置进入口令（至少 6 个字符，输入时不显示）：'
    stty -echo 2>/dev/null || true
    IFS= read -r secret
    printf '\n再输入一次：'
    IFS= read -r again
    stty echo 2>/dev/null || true
    printf '\n'
  else
    IFS= read -r secret
    IFS= read -r again
  fi
  if [ -z "$secret" ]; then
    echo "口令不能为空，没有改动。" >&2
    return 1
  fi
  if [ "$secret" != "$again" ]; then
    echo "两次输入不一致，没有改动。" >&2
    return 1
  fi
  mkdir -p "$DATA" && chmod 700 "$DATA"
  # shellcheck disable=SC2030 # a subshell keeps this shell's variables
  (cd "$WORKBENCH" && printf '%s\n' "$secret" | node dist/src/passphrase.js set "$PASSPHRASE")
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart)
    # Built before stopping: the instance is down only between stop and start, a few seconds,
    # and the sessions tmux holds miss nothing of the build's time.
    build
    stop
    BUILT=1 start
    ;;
  status) status ;;
  log) tail -n "${BANYAN_LOG_LINES:-40}" "$LOG" ;;
  passwd) set_passphrase ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
