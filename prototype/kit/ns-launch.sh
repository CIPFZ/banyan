#!/bin/sh
# W-02 configuration 1: run one node in its own mount namespace with other nodes, service data and
# other nodes' run directories hidden, then drop every capability (so the node cannot unmount the
# overlays) and set no_new_privs.
#
# Started by the server as the node's (shared, non-root) user through an unprivileged user namespace:
#   setpriv --reuid U --regid G --clear-groups -- \
#     unshare --user --map-root-user --mount --propagation private -- ns-launch.sh ...
# A PID namespace is not used: in the W-02 container a fresh /proc cannot be mounted, so host
# processes would stay visible anyway, and the node command would run as PID 1.
# Args: <workspace-root> <node-dir> <runtime-root> <node-run-dir> -- <command...>
set -eu
WS=$1 NODE_DIR=$2 RT=$3 NODE_RUN=$4
shift 4
[ "$1" = "--" ] && shift
KEEP=$(mktemp -d /tmp/banyan-ns.XXXXXX)  # not $TMPDIR: that lives under a directory hidden below
mkdir "$KEEP/node" "$KEEP/run"
mount -n --bind "$NODE_DIR" "$KEEP/node"
mount -n --bind "$NODE_RUN" "$KEEP/run"
mount -n -t tmpfs -o mode=0755 tmpfs "$WS"
mkdir -p "$NODE_DIR"
mount -n --move "$KEEP/node" "$NODE_DIR"
mount -n -t tmpfs -o mode=0711 tmpfs "$RT"
mkdir -p "$NODE_RUN"
mount -n --move "$KEEP/run" "$NODE_RUN"
rmdir "$KEEP/node" "$KEEP/run" "$KEEP" 2>/dev/null || true
cd "$NODE_DIR"
exec setpriv --no-new-privs --inh-caps=-all --bounding-set=-all -- "$@"
