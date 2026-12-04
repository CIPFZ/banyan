#!/bin/sh
# A local clone of the real repository with the working tree's uncommitted workbench committed on
# a branch. The AT-36 step works in a worktree of this clone: a feature worktree is cut from the
# repository's current commit, so code that is not committed does not appear in it.
#
#   sh experiments/phase1/make-candidate.sh [<仓库路径>] [<克隆目录>]
#   defaults: /data/workspace/banyan, ~/.banyan-verify-samples/banyan-candidate
set -eu
REPO=${1:-/data/workspace/banyan}
DEST=${2:-"$HOME/.banyan-verify-samples/banyan-candidate"}
[ -e "$DEST" ] && { echo "已存在：$DEST（先移走或删除它）" >&2; exit 1; }
git clone -q "$REPO" "$DEST"
cd "$DEST"
git checkout -q -b candidate/phase1
# Only the workbench's sources; installed dependencies and build output are left out.
tar --exclude=node_modules --exclude=dist -cf - -C "$REPO" workbench | tar -xf -
git add workbench
git commit -q -m "candidate: 第一阶段工作台（候选代码，用于自用验证；尚未合入 main）"
git log --oneline -1
