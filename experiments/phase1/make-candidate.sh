#!/bin/sh
# A local clone of the real repository for the AT-36 step, which works in a worktree of this clone.
# A feature worktree is cut from the repository's current commit, so the code under test has to be
# in a commit. When the workbench is in a commit (as since it was merged), the clone stays at that
# commit. When it exists only as uncommitted changes in the working tree (as on 2026-12-04, at the
# first self-use), they are committed here on a candidate branch instead.
#
# The clone is a clone of the main checkout, and a project takes a repository once whichever form it
# comes in. So the self-use step registers the clone alone, not the checkout next to it.
#
#   sh experiments/phase1/make-candidate.sh [<仓库路径>] [<克隆目录>]
#   defaults: /data/workspace/banyan, ~/.banyan-verify-samples/banyan-candidate
set -eu
REPO=${1:-/data/workspace/banyan}
DEST=${2:-"$HOME/.banyan-verify-samples/banyan-candidate"}
[ -e "$DEST" ] && { echo "已存在：$DEST（先移走或删除它）" >&2; exit 1; }
git clone -q "$REPO" "$DEST"
cd "$DEST"
if ! git ls-tree --name-only HEAD workbench/package.json | grep -q .; then
  git checkout -q -b candidate/phase1
  # Only the workbench's sources; installed dependencies and build output are left out.
  tar --exclude=node_modules --exclude=dist -cf - -C "$REPO" workbench | tar -xf -
  git add workbench
  git commit -q -m "candidate: 第一阶段工作台（候选代码，用于自用验证；尚未合入 main）"
fi
git log --oneline -1
