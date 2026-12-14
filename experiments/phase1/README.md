# 第一阶段实测资料

第一阶段工作台（[`workbench/`](../../workbench/README.md)）与真实 Claude Code 的核对记录。脚本、原始观察值和截图都在这里，供复查和再次运行。

| 查哪项结果 | 记录 |
| --- | --- |
| 结论：对照验收清单、逐步观察、发现的问题、待测项 | [2026-12-04 核对记录](evidence/2026-12-04-phase-1.md) |
| 主运行每一步的观察值 | [2026-12-04-p1-run.json](evidence/2026-12-04-p1-run.json) |
| 补充运行的观察值（未提交改动隔离、在候选克隆上的自用） | [2026-12-04-p1-supplement.json](evidence/2026-12-04-p1-supplement.json) |
| 页面换成 React 之后的复核：结论、逐步观察、发现的问题 | [React 页面的核对记录](evidence/2026-12-07-react-page.md) |
| React 页面上每一步的观察值：2026-12-04 的首次通过；2026-12-07 在最终构建上的整段运行和补跑的 v、p；当晚带协作树的构建；2026-12-08 的暗色页面、画成图的协作树、树成为主界面的那一版，以及工具栏精简的那一版；2026-12-09 带管理操作的那一版（之后点所在的项目可以收起的那一处只补跑过 w、p 两步）；2026-12-09 带性能改动的那一版；2026-12-10 带第二阶段第 1 块（会话的名字和消息）的那一版，、带第 2 块（任务书和会话的工具）的那一版、带 http 上的复制粘贴、项目自己的仓库的那一版（2026-12-11），和带结束和继续会话的工具的那一版（2026-12-14） | [2026-12-04-p1-ui.json](evidence/2026-12-04-p1-ui.json)、[2026-12-07-p1-ui.json](evidence/2026-12-07-p1-ui.json)、[2026-12-07-p1-tree.json](evidence/2026-12-07-p1-tree.json)、[2026-12-08-p1-dark.json](evidence/2026-12-08-p1-dark.json)、[2026-12-08-p1-treefirst.json](evidence/2026-12-08-p1-treefirst.json)、[2026-12-08-p1-toolbar.json](evidence/2026-12-08-p1-toolbar.json)、[2026-12-09-p1-lifecycle.json](evidence/2026-12-09-p1-lifecycle.json)、[2026-12-09-p1-fold.json](evidence/2026-12-09-p1-fold.json)、[2026-12-09-p1-perf.json](evidence/2026-12-09-p1-perf.json)、[2026-12-10-p1-p2a.json](evidence/2026-12-10-p1-p2a.json)、[2026-12-10-p1-p2b.json](evidence/2026-12-10-p1-p2b.json)、[2026-12-11-p1-clipboard.json](evidence/2026-12-11-p1-clipboard.json)、[2026-12-14-p1-p2c.json](evidence/2026-12-14-p1-p2c.json) |
| 页面截图和终端屏幕文本 | 第一版页面 `evidence/2026-12-04-p1-*.png`、`.txt`；React 页面 `evidence/2026-12-04-p1-ui-*`、`evidence/2026-12-07-p1-ui-*` |
| 整段场景 | [acceptance.mjs](acceptance.mjs) |
| 单步操作与观察 | [drive.mjs](drive.mjs) |
| 建立两个示例仓库 | [make-samples.sh](make-samples.sh) |
| 建立候选克隆（AT-36 一步用） | [make-candidate.sh](make-candidate.sh) |
| 进入 React 页面的方式（页面上的定位标记），包括行末和卡片上的菜单、确认框 | [page.mjs](page.mjs) |

## 再次运行

需要一个带远程调试端口的无头浏览器（`chrome-headless-shell --remote-debugging-port=9222`），由 `workbench/node_modules` 里的 playwright-core 连接。终端用 WebGL 画，无头浏览器要带 `--use-angle=swiftshader --enable-unsafe-swiftshader` 才画得出来，否则页面自动用终端库自己的画法。示例仓库要放在没用过的目录里：Claude Code 按仓库主目录记住“信任”，用过的路径不再询问，a 步会白等 40 秒。

```sh
# 1. 两个受控测试仓库
sh experiments/phase1/make-samples.sh ~/.banyan-verify-samples

# 2. 一个与工作数据分开的工作台实例。default 权限模式让真实的工具授权提示出现。
#    自用一步（s）把这个检出里安装好的依赖链接进 worktree，所以这里要装全。
cd workbench && npm ci && npm --prefix web ci && npm run build
node dist/src/server.js --port 7690 --data ~/.banyan-verify --permission-mode default --peer-messages off --listen 127.0.0.1 &
#    （或者：BANYAN_PORT=7690 BANYAN_DATA=~/.banyan-verify BANYAN_LISTEN=127.0.0.1 BANYAN_ARGS="--permission-mode default --peer-messages off" sh workbench/scripts/banyan.sh start）
cd ..

# 3. 给这个验证实例设进入口令（它只监听本机；下面用的是示例口令，换成自己的也可以）
printf 'verify-only-7690\nverify-only-7690\n' | sh workbench/scripts/banyan.sh passwd   # 需 BANYAN_DATA=~/.banyan-verify
export BANYAN_PASSPHRASE=verify-only-7690

# 4. 真实仓库的候选克隆（步骤 s 在它的 worktree 里修改并测试工作台自身）
sh experiments/phase1/make-candidate.sh

# 5. 整段场景：按 a～m、z、s、o、ma～me 的顺序，用真实 Claude Code 做完第一阶段的验收路径
BANYAN_DATA=~/.banyan-verify node experiments/phase1/acceptance.mjs
```

驱动脚本用 `BANYAN_PASSPHRASE` 里的口令进入页面，和人在页面上输入一样。

`BANYAN_SAMPLES` 和 `BANYAN_CANDIDATE` 可以把示例仓库和候选克隆指到别的目录（比如默认目录正被别的实例使用时）。

验证实例从 2026-12-10 起带 `--peer-messages off`（上面的命令里有）：它的会话不进 Claude Code 会话之间互发消息的通道，也就不会给负责人实例里的会话发消息；场景在步骤 l 里重启实例时带着同一项。要核对会话之间发消息，用 `experiments/messaging/` 里的脚本，它另起一个不带这一项的实例。

场景从空的数据目录开始，依次创建项目、仓库、需求、功能，让每个会话做一件小事，并把页面状态、git 输出和屏幕文本写进 `evidence/`。它会在步骤 l 里强行终止并重启这个工作台实例（只对由它管理的端口 7690 有效）。

本轮是分两批跑完的：主运行（a～o，其中 j、n、o 失败，原因见核对记录），再在它的状态上跑补充步骤。按上面的顺序一次跑完整段场景，本轮没有再试；补充步骤的写法支持在已有状态上重跑，也支持直接接在主运行后面。

页面换成 React 之后，同一个场景在新页面上跑过两轮（[记录](evidence/2026-12-07-react-page.md)）：2026-12-04 的那一轮在中间构建上通过了 a～m、z；2026-12-07 在最终构建上从空的数据目录把 a～o 整段一次跑完，再按名字补跑 v、p。每次运行（包括按名字点名的运行）都从重新打开并进入的页面、默认的布局开始，所以上一次失败的运行留在页面上的东西不会挡住下一次；按名字补跑的步骤用 `BANYAN_APPEND=1` 并入原来的记录。

只在已有状态上运行的步骤要按名字点名，顺序以给出的顺序为准，并写进单独的记录：

```sh
BANYAN_RECORD=supplement node experiments/phase1/acceptance.mjs --only=y,s,o
```

| 步 | 做什么 |
| --- | --- |
| a～c | 首次使用的路径：项目、仓库、需求、功能 worktree 里的 CC，修改代码、跑测试、提交，刷新 |
| d～f | 第二个仓库、项目 CC 讨论方案、切换时保留输入、收起和显示边栏 |
| g～i | 另一节点出现工具授权、澄清提问，以及从工作台请求撤回 |
| j～m | 同仓库第二个功能、结束并继续会话、服务被强行终止后重启、试整合的冲突 |
| s、o | AT-36：在候选克隆的 worktree 里修改并测试候选代码；承载工作台未重启，原终端仍能交流。o 要用 s 留在内存里的记录，两步要在同一次运行里 |
| ma～me | 管理（2026-12-09 起），都在一个单独建的项目里，走页面自己的菜单和确认框：项目改名、换目录，右键是同一个菜单；需求编辑、归档、从提示和边栏的“已归档”恢复；功能从卡片改名、移除，会话在运行时先结束，边栏的菜单和对话框关掉后键盘回到会话；会话运行时归档、恢复后删除需求；在用的仓库不能移除，删除会话在运行的项目。每一步都核对了会话的进程确实结束、worktree 和分支还在、页面不再要已离开的会话的终端 |
| n | 只按名字运行：直接在仓库当前提交的 worktree 里自用。候选代码没有提交到基线时，这一步会失败，第一次实测就是这样 |
| y、p | 只按名字运行，用于已有状态：未提交改动的隔离、多行粘贴 |
| w | 只按名字运行，用于已有状态（2026-12-09 起）：点所在的项目收起它的内容，再点展开，屏幕不变，在会话里也一样；点另一个项目则打开并展开。不需要会话 |
| r | 只按名字运行，用于已有状态：移除第一次自用尝试留下的功能节点（移除功能保留 worktree 和分支）。2026-12-09 起移除功能在卡片右上角的菜单里，这一步跟着改了，改后没有再运行 |
| v | 只按名字运行，用于已有状态：Shift+Enter 在输入框里换行、会话结束的提示独占一行。它结束所用的那个会话 |

## 脚本做什么、不做什么

- 输入都是真实的键盘事件、输入法合成和点击，和人在页面上的操作走同一条路。
- `default` 权限模式下，Claude Code 的工具授权框由脚本在节点终端里回应（选择“是”，或“本次会话不再询问”）；需要先观察提示的步骤（g、h、i）不自动回应。
- 不注入终端输出，不伪造回复。节点状态由页面自己的只读接口读出（`window.__banyan`），它不能写任何东西。
- 进入口令只从环境变量 `BANYAN_PASSPHRASE` 读取，不写进记录、截图和终端文本。
- 页面从 2026-12-09 起只带一个终端，不在屏幕上的会话没有实时的屏幕。驱动进一个会话时等它的屏幕到了（`.term-pane.active.ready`）才读；要看一个不在屏幕上的会话的屏幕，先进入它，看完再回到原来在的地方（i 步）。往一个会话里打字之前，驱动先打一个字母、等 Claude Code 把它回显在输入框里、再删掉：续跑的会话会先放出上一次的屏幕，程序却要过一会儿才读键盘；2026-12-09 第一轮的 l 步，提问进了输入框却带着换行、没有被提交，判断就是这个原因（之后五次单独重做都提交了，没有反过来证明），加上这个等待之后 l 步通过了。
- 一轮在跑的时候，不要让别的脚本连同一个浏览器或数据目录：关掉它的页面，这一轮就作废了。

AT-36 一步需要一个候选克隆：`banyan-candidate` 是真实仓库的本地克隆，由 `make-candidate.sh` 建立，停在工作台已经提交的那个提交上。功能 worktree 从仓库当前提交建立，所以未提交的代码不会出现在 worktree 里——这是第一次自用尝试失败的原因，见核对记录；当时工作台还没提交，`make-candidate.sh` 把它提交在克隆的 `candidate/phase1` 分支上。自用项目里只登记这一个克隆：它是主检出的克隆，而一个项目里一个仓库只登记一次，把主检出也登记进去，克隆会被认成同一个仓库而遭到拒绝。
