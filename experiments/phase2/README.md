# 第二阶段的实测资料

第二阶段分五块做（顺序和做法是负责人的决定，2026-12-10，见[路线图](../../docs/roadmap.md)）。第 1 块（会话的名字、名单和消息）的核对在 [experiments/messaging](../messaging/README.md)；从第 2 块起，每一块用一个脚本在只监听本机的验证实例上用真实 Claude Code 走一遍，脚本和原始输出放在这里。程序自己的检查（`npm test`）另算，分别记在[验收清单](../../docs/acceptance.md#phase-2-record)里。

| 块 | 脚本 | 记录 |
| --- | --- | --- |
| 2. 任务书，Agent 自己开会话 | [open-session-with-task.mjs](open-session-with-task.mjs) | 见下 |

## 怎么跑

和第一阶段的整段场景一样起一个验证实例（[experiments/phase1/README.md](../phase1/README.md)），但不带 `--permission-mode`、也不带 `--peer-messages off`：这些检查要的是公司环境本来的权限模式，会话之间也要能发消息。浏览器要带调试端口。示例仓库放一份 Claude Code 信任过的本地克隆（`sample-backend`）。

```sh
BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=<验证实例的口令> \
  BANYAN_SAMPLES=<放着 sample-backend 的目录> \
  node experiments/phase2/open-session-with-task.mjs
```

脚本每次新建一个项目、一个需求，结束时停掉它开的两个会话，失败时也一样。结果和截图写进 `evidence/`。

## 第 2 块：任务书，Agent 自己开会话（2026-12-10）

做法：每个 Claude Code 会话都带着工作台给的三个工具（一个 MCP 服务器，`workbench/src/node-tools.ts`，会话用 `--mcp-config` 加载）。`open_session` 在同一个需求里开一个新会话：建 worktree 和分支，把任务书作为它的第一句话启动它，新会话挂在开它的会话下面；任务书每一版都留着，人在检查器里能读、能写新一版，新一版在会话下一次收到提示时带给它。会话只能在自己需求里做这些事；身份来自会话的环境和它自己的套接字，和钩子一样，没有另设凭据。

**真实 Claude Code 上的核对**（[记录](evidence/20261210T150309-open-session-with-task.json)，[协作树](evidence/20261210T150309-open-session-with-task-tree.png)，[检查器](evidence/20261210T150309-open-session-with-task-inspector.png)），八项都成立：

| 核对的 | 看到的 |
| --- | --- |
| 规划的会话用工具开了一个新会话 | 会话“项目 CC”调用 `mcp__banyan__open_session`，11 秒后拿到结果；新会话“导出账号 JSON”挂着它（树上第二层），任务书是它写的（419 个字符：要做什么、约束、已否决的方案和理由、出处、怎样算做完、不要做什么） |
| 新会话以任务书开始 | 启动后 3 秒它的第一轮就开始了，钩子里这一轮记的是“任务书”，不是人的消息；它一开始就去读任务书指出处的文件，发现 `src/index.js` 不在仓库里，改读了 `src/accounts.js` |
| 它照着任务书做 | 一次提交“feat: 新增账号池 JSON 导出”，改了 `src/export.js` 和 `test/export.test.js`，没有碰 `src/index.js`，没有 push |
| 它用 SendMessage 向规划的会话报告 | 报告里写着提交、分支、测试结果，还点明“任务书里说有 `src/index.js`，仓库里没有这个文件” |
| 不用工具也知道任务书 | 约束（JSON、不改 `src/index.js`、在 `src/export.js`、补测试、提交不 push）、否决的 CSV 和理由、出处、任务书是谁写的：都答对了 |
| 人写新一版 | 检查器里改了任务书：第 2 版，状态是“这一版还没带给会话”，卡片上写着“任务书改了，下次说话时带给会话” |
| 新会话拿到了新一版 | 下一次有人对它说话时，钩子把新一版带给了它（记为已给）；问它多了什么要求，答“提交说明用中文” |
| 协作树 | 两张卡片各一行：规划的会话“← 导出账号 JSON：…”（它收到的报告），做事的会话“→ 项目 CC：…”（它发出的报告） |

两次没跑成，都记下：第一次是驱动没回答“信任这个文件夹”的询问，输入法探针敲的字和回车落在了对话框的“不，退出”上，会话没起来；第二次驱动用错了打开检查器的办法（检查器是从工具栏的“更多”里的“会话详情”打开的），在等一个不在页面上的按钮时超时。脚本改了之后第三次跑通。第三次的协作树截图里“最近动态”有六行的次序和会话名对不上，之后从首页进树、或者从会话进树再读这个栏目，都是对的，没有再现；原因没有找到。

**没有核对的：** 会话在不是 bypass 的权限模式下调用工具会不会要人批准（验收实例是 `--permission-mode default`，整段场景里没有会话主动调用过工具）；`open_session` 传了不存在的仓库、空的任务书时 Claude Code 拿到的错误文字（服务端的测试核对过拒绝，模型这一头没看）；任务书里让新会话“做完向谁报告”不写时会怎样。
