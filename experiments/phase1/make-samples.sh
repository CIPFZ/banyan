#!/bin/sh
# Creates the two controlled sample repositories used by the phase-1 run: a stand-in for the
# "账号池" project of the examples, with a backend and a frontend repository. They are clearly
# marked as samples and are not real business code.
#
#   sh experiments/phase1/make-samples.sh [<目标目录>]     default: ~/.banyan-verify-samples
set -eu
S=${1:-"$HOME/.banyan-verify-samples"}
[ -e "$S" ] && { echo "已存在：$S（先移走或删除它）" >&2; exit 1; }
mkdir -p "$S/sample-backend/src" "$S/sample-backend/test" "$S/sample-frontend/src" "$S/sample-frontend/test"

cat > "$S/sample-backend/README.md" <<'EOF'
# sample-backend

受控测试仓库：模拟“账号池”项目的后端，仅用于 Banyan 工作台验收，不是真实业务代码。

```sh
npm test
```
EOF
cat > "$S/sample-backend/package.json" <<'EOF'
{
  "name": "sample-backend",
  "version": "0.1.0",
  "private": true,
  "description": "账号池后端示例（Banyan 验收用受控测试仓库）",
  "scripts": { "test": "node --test" }
}
EOF
cat > "$S/sample-backend/src/accounts.js" <<'EOF'
// 账号池后端（示例仓库，仅用于 Banyan 验收）
const DEFAULT_TTL_SECONDS = 3600;

const accounts = new Map();

function createAccount(name) {
  if (!name || typeof name !== "string") throw new Error("账号名不能为空");
  const account = { name, token: `tok_${name}`, expiresAt: Date.now() + DEFAULT_TTL_SECONDS * 1000 };
  accounts.set(name, account);
  return account;
}

function getAccount(name) {
  return accounts.get(name) ?? null;
}

function listAccounts() {
  return [...accounts.values()];
}

module.exports = { DEFAULT_TTL_SECONDS, createAccount, getAccount, listAccounts };
EOF
cat > "$S/sample-backend/test/accounts.test.js" <<'EOF'
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_TTL_SECONDS, createAccount, getAccount, listAccounts } = require("../src/accounts");

test("创建账号后可以查到，令牌按默认有效期过期", () => {
  const before = Date.now();
  const account = createAccount("alpha");
  assert.equal(getAccount("alpha"), account);
  assert.ok(account.expiresAt >= before + DEFAULT_TTL_SECONDS * 1000);
});

test("账号名为空时拒绝创建", () => {
  assert.throws(() => createAccount(""), /账号名不能为空/);
  assert.throws(() => createAccount(undefined), /账号名不能为空/);
});

test("列表包含已创建的账号", () => {
  createAccount("beta");
  assert.ok(listAccounts().some((a) => a.name === "beta"));
});
EOF

cat > "$S/sample-frontend/README.md" <<'EOF'
# sample-frontend

受控测试仓库：模拟“账号池”项目的前端，仅用于 Banyan 工作台验收，不是真实业务代码。

```sh
npm test
```
EOF
cat > "$S/sample-frontend/package.json" <<'EOF'
{
  "name": "sample-frontend",
  "version": "0.1.0",
  "private": true,
  "description": "账号池前端示例（Banyan 验收用受控测试仓库）",
  "scripts": { "test": "node --test" }
}
EOF
cat > "$S/sample-frontend/src/format.js" <<'EOF'
// 账号池前端（示例仓库，仅用于 Banyan 验收）
const DEFAULT_TTL_SECONDS = 3600;

function formatExpiry(expiresAt, now = Date.now()) {
  const minutes = Math.max(0, Math.round((expiresAt - now) / 60000));
  return `${minutes} 分钟后到期`;
}

function formatAccount(account) {
  return `${account.name}：${formatExpiry(account.expiresAt)}`;
}

module.exports = { DEFAULT_TTL_SECONDS, formatExpiry, formatAccount };
EOF
cat > "$S/sample-frontend/test/format.test.js" <<'EOF'
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_TTL_SECONDS, formatExpiry, formatAccount } = require("../src/format");

test("按分钟显示到期时间", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatExpiry(now + 5 * 60_000, now), "5 分钟后到期");
  assert.equal(formatExpiry(now - 60_000, now), "0 分钟后到期", "已过期的令牌不显示负数");
});

test("默认有效期是 60 分钟", () => {
  assert.equal(DEFAULT_TTL_SECONDS / 60, 60);
});

test("账号一行显示名称与到期时间", () => {
  // formatAccount 用当前时间计算剩余分钟，所以这里要用真实时钟。
  assert.equal(formatAccount({ name: "alpha", expiresAt: Date.now() + 10 * 60_000 }), "alpha：10 分钟后到期");
});
EOF

commit_sample() {
  # commit_sample <目录名> <中文名>
  (cd "$S/$1" &&
    git init -q -b main &&
    git config user.name "Banyan Verification" &&
    git config user.email "banyan-verify@localhost" &&
    git add -A &&
    git commit -q -m "chore: 账号池$2示例的初始版本" &&
    echo "$1 $(git log --oneline -1)")
}
commit_sample sample-backend 后端
commit_sample sample-frontend 前端
