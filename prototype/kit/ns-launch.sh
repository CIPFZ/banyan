#!/bin/sh
# W-02 configuration 1: run one node in its own PID and mount namespaces, then drop to the node
# user with no_new_privs. Must be started as root through:
#   unshare --pid --fork --mount --mount-proc --propagation private -- ns-launch.sh ...
# Args: <workspace-root> <node-dir> <runtime-root> <node-run-dir> <uid> <gid> -- <command...>
set -eu
WS=$1 NODE_DIR=$2 RT=$3 NODE_RUN=$4 U=$5 G=$6
shift 6
[ "$1" = "--" ] && shift
KEEP=$(mktemp -d /dev/shm/banyan-ns.XXXXXX)
mkdir "$KEEP/node" "$KEEP/run"
mount --bind "$NODE_DIR" "$KEEP/node"
mount --bind "$NODE_RUN" "$KEEP/run"
# Hide every other node, the service data and the other nodes' run directories.
mount -t tmpfs -o mode=0755 tmpfs "$WS"
mkdir -p "$NODE_DIR"
mount --move "$KEEP/node" "$NODE_DIR"
mount -t tmpfs -o mode=0711 tmpfs "$RT"
mkdir -p "$NODE_RUN"
mount --move "$KEEP/run" "$NODE_RUN"
cd "$NODE_DIR"
exec setpriv --reuid "$U" --regid "$G" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all -- "$@"
