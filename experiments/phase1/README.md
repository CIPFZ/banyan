# 第一阶段实测资料

第一阶段工作台（[`workbench/`](../../workbench/README.md)）与真实 Claude Code 的核对记录。脚本、原始观察值和截图都在这里，供复查和再次运行。

| 查哪项结果 | 记录 |
| --- | --- |
| 结论：对照验收清单、逐步观察、发现的问题、待测项 | [2026-12-04 核对记录](evidence/2026-12-04-phase-1.md) |
| 主运行每一步的观察值 | [2026-12-04-p1-run.json](evidence/2026-12-04-p1-run.json) |
| 补充运行的观察值（未提交改动隔离、在候选克隆上的自用） | [2026-12-04-p1-supplement.json](evidence/2026-12-04-p1-supplement.json) |
| 页面截图和终端屏幕文本 | `evidence/2026-12-04-p1-*.png`、`.txt` |
| 整段场景 | [acceptance.mjs](acceptance.mjs) |
| 单步操作与观察 | [drive.mjs](drive.mjs) |
| 建立两个示例仓库 | [make-samples.sh](make-samples.sh) |
| 建立候选克隆（AT-36 一步用） | [make-candidate.sh](make-candidate.sh) |

## 再次运行

需要一个带远程调试端口的无头浏览器（`chrome-headless-shell --remote-debugging-port=9222`），由 `workbench/node_modules` 里的 playwright-core 连接。

```sh
# 1. 两个受控测试仓库
sh experiments/phase1/make-samples.sh ~/.banyan-verify-samples

# 2. 一个与工作数据分开的工作台实例。default 权限模式让真实的工具授权提示出现。
cd workbench && npm run build
node dist/src/server.js --port 7690 --data ~/.banyan-verify --permission-mode default --listen 127.0.0.1 &
cd ..

# 3. 给这个验证实例设进入口令（它只监听本机；下面用的是示例口令，换成自己的也可以）
printf 'verify-only-7690\nverify-only-7690\n' | sh workbench/scripts/banyan.sh passwd   # 需 BANYAN_DATA=~/.banyan-verify
export BANYAN_PASSPHRASE=verify-only-7690

# 4. 真实仓库的候选克隆（步骤 s 在它的 worktree 里修改并测试工作台自身）
sh experiments/phase1/make-candidate.sh

# 5. 整段场景：按 a～m、z、s、o 的顺序，用真实 Claude Code 做完第一阶段的验收路径
BANYAN_DATA=~/.banyan-verify node experiments/phase1/acceptance.mjs
```

驱动脚本用 `BANYAN_PASSPHRASE` 里的口令进入页面，和人在页面上输入一样。

场景从空的数据目录开始，依次创建项目、仓库、需求、功能，让每个会话做一件小事，并把页面状态、git 输出和屏幕文本写进 `evidence/`。它会在步骤 l 里强行终止并重启这个工作台实例（只对由它管理的端口 7690 有效）。

本轮是分两批跑完的：主运行（a～o，其中 j、n、o 失败，原因见核对记录），再在它的状态上跑补充步骤。按上面的顺序一次跑完整段场景，本轮没有再试；补充步骤的写法支持在已有状态上重跑，也支持直接接在主运行后面。

只在已有状态上运行的步骤要按名字点名，顺序以给出的顺序为准，并写进单独的记录：

```sh
BANYAN_RECORD=supplement node experiments/phase1/acceptance.mjs --only=c,y,s,o
```

| 步 | 做什么 |
| --- | --- |
| a～c | 首次使用的路径：项目、仓库、需求、功能 worktree 里的 CC，修改代码、跑测试、提交，刷新 |
| d～f | 第二个仓库、项目 CC 讨论方案、切换时保留输入、收起终端 |
| g～i | 另一节点出现工具授权、澄清提问，以及从工作台请求撤回 |
| j～m | 同仓库第二个功能、结束并继续会话、服务被强行终止后重启、试整合的冲突 |
| s、o | AT-36：在候选克隆的 worktree 里修改并测试候选代码；承载工作台未重启，原终端仍能交流 |
| n | 只按名字运行：直接在仓库当前提交的 worktree 里自用。候选代码没有提交到基线时，这一步会失败，第一次实测就是这样 |
| c、y、p | 只按名字运行，用于已有状态：移除功能、未提交改动的隔离、多行粘贴 |

## 脚本做什么、不做什么

- 输入都是真实的键盘事件、输入法合成和点击，和人在页面上的操作走同一条路。
- `default` 权限模式下，Claude Code 的工具授权框由脚本在节点终端里回应（选择“是”，或“本次会话不再询问”）；需要先观察提示的步骤（g、h、i）不自动回应。
- 不注入终端输出，不伪造回复。节点状态由页面自己的只读接口读出（`window.__banyan`），它不能写任何东西。
- 进入口令只从环境变量 `BANYAN_PASSPHRASE` 读取，不写进记录、截图和终端文本。

AT-36 一步需要一个候选克隆：`banyan-candidate` 是真实仓库的本地克隆，候选代码提交在它的 `candidate/phase1` 分支上，由 `make-candidate.sh` 建立。功能 worktree 从仓库当前提交建立，所以未提交的代码不会出现在 worktree 里——这是第一次自用尝试失败的原因，见核对记录。
