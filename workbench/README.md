# Banyan 工作台

本地 Web 工作台：一个需求是一个群，人是群主，通常只和入口负责人会话对话；负责人和成员会话自行拆分任务、开启新会话、互相通信和交接。每个会话都是一个独立、可持续交互的真实 Claude Code 进程；指定仓库的会话有自己的 git worktree 和分支。

页面在 `web/`（React、Vite、Tailwind、shadcn/ui），配色照 VS Code 的暗色主题，工具栏上可以换成亮色主题，界面约定见 [DESIGN.md](DESIGN.md)。终端链路沿用 W-02 原型验证过的实现（Node + TypeScript、node-pty、xterm.js、WebSocket），原型保留在 [`prototype/`](../prototype/README.md)。

## 部署

需要 Node 20 或更新版本、Git、Python 3（运行节点内的 hook 转发）、tmux（持有会话的终端，见下），以及本机的 `tclaude` 或 `claude`。Linux 上 `node-pty` 没有预编译包，`npm install` 会从源码编译它，需要 `make`、`g++` 和 Python 3。

```sh
sh workbench/scripts/banyan.sh start        # 构建，然后作为后台进程启动
sh workbench/scripts/banyan.sh status       # 是否在运行、数据在哪、运行的是哪个提交
sh workbench/scripts/banyan.sh log          # 日志的最后几行
sh workbench/scripts/banyan.sh restart      # 先构建，再重启；tmux 持有的会话继续运行
sh workbench/scripts/banyan.sh passwd       # 设置或修改进入口令
sh workbench/scripts/banyan.sh stop
```

实例默认监听本机所有地址（`0.0.0.0`），端口 `7680`，数据在 `~/.banyan`，日志在 `~/.banyan/server.log`。`BANYAN_PORT`、`BANYAN_DATA`、`BANYAN_LISTEN` 改端口、数据目录和监听地址，`BANYAN_ARGS` 带上服务的其他参数（例如 `--holder direct`）。

会话的终端默认由 tmux 持有（负责人的决定，2026-12-22）：重启、升级或停止工作台时，会话仍是原来的进程、接着运行，工作台再起来后重新接上；要结束会话，在页面上结束它。本机没有 tmux 时退回由服务直接持有，那样服务一退出，会话也随之结束。

## 参数

| 参数 | 作用 |
| --- | --- |
| `--port <端口>` | 监听端口，默认 `7680` |
| `--listen <地址>` | 监听地址，默认 `0.0.0.0`；`127.0.0.1` 只让本机访问 |
| `--data <目录>` | 数据目录，默认 `~/.banyan` |
| `--claude <程序>` | 节点启动的程序，默认优先 `tclaude`，其次是 `claude` |
| `--pass-env A,B` | 额外传给节点的环境变量**名称** |
| `--allow-host <地址>` | 额外放行的 `Host` |
| `--max-sessions <n>`、`--max-depth <n>` | 一个需求同时运行的会话最多几个（默认 8）、开会话最多向下几层（默认 3）；超过时 `open_session` 被拒绝 |
| `--peer-messages off` | 让这个实例的会话退出 Claude Code 会话间消息通道；只用于检查的实例 |
| `--holder tmux\|direct` | 终端交给 tmux（本机有 tmux 时的默认，会话挺过工作台重启），或由服务直接持有（服务退出时会话随之结束） |
| `--python <路径>` | 运行 hook 转发的 Python，默认 `/usr/bin/python3` |

## 在页面里做事

1. **新建项目**，可以指定已有目录作为项目目录。目录本身是 Git 仓库时自动登记为项目仓库。
2. **添加仓库**：填本地路径或 Git 地址。一个仓库在一个项目里只登记一次。可以填一条“准备命令”（例如 `npm ci`），每个新 worktree 先执行它，完成后会话才启动；输出在 `nodes/<会话>/setup.log`，最长 20 分钟。
3. **新建需求**：自动建立入口负责人会话记录，进程在第一次进入或发送消息时启动。
4. **需求群视图**：负责人置顶，运行中的成员平铺在下面，已退出和已接替的会话折叠。每张卡片显示名称、会话名、开启者、分支、成果（已提交几个、未提交几个）、状态、压缩次数和待送达消息；点击卡片进入该会话的终端，检查器里列出提交和未提交的文件。负责人卡片上的“换新会话接替”请负责人总结并交接；负责人没法回应时，人在同一个对话框里自己写交接说明。被接替的负责人只读，不能再运行。
5. **新建会话**：可指定仓库（建立独立 worktree 和分支，从开启者当前提交或显式 `base` 切出）、任务说明（作为第一句话）和起始提交。
6. **会话终端**：回到群视图、继续会话、中断、结束会话；离开终端不会结束会话。Claude Code 占着鼠标，在它里面拖选即复制（右下角提示“已复制 N 个字”），之后按 ⌘C（其他系统 Ctrl+C）会再复制一次、不发给 Claude Code；按住 ⌥（其他系统 Shift）拖选由终端自己选中。粘贴用 ⌘V / Ctrl+V。工具栏的全屏按钮（⌘/Ctrl Shift Enter）让整个工作台全屏，浏览器的标签栏和地址栏让开；全屏时 Esc 归浏览器退出全屏，要中断 Claude Code 用会话条上的“中断”。
7. **管理**：项目、需求、仓库可改名；需求可归档、恢复、删除；删除只移出记录，目录、worktree、分支和提交保留。

## 会话的工具

每个会话都以 `bypassPermissions` 运行，不管本机 Claude Code 默认是什么；服务不接受 `--permission-mode`。每个 Claude Code 会话通过 MCP 加载以下工具；会话的设置里已预授权这些工具，并注册了 `PreCompact` 钩子。

- `open_session`（title、brief，可选 repository、base）：在同一需求里开新会话。指定仓库时创建 worktree 和分支，默认从开启者当前提交切出，否则从仓库默认分支切出。仓库有准备命令时先在新 worktree 里执行它，完成后会话才启动，并在开始时被告知结果。brief 作为新会话第一句话；会话启动后由工作台作为输入送入终端。
- `close_session`：结束自己的一个子孙会话，不能结束自己或其他分支的会话；结果列出仍在运行的子孙和未提交改动。
- `resume_session`：让已结束的子孙会话接着原对话运行，停在输入框。
- `sessions`：同一需求里的会话、状态、开启者、接替关系和目录。
- `repositories`：项目登记的仓库。
- `messages`：查看自己发出、收到和待送达的消息。
- `handoff_session`（summary）：只有入口负责人使用，写一份自由文本交接总结；新负责人以它开始，继承位置、子孙权限、消息线程和旧名字别名，旧负责人随即结束。

会话第一次在某个目录启动时，Claude Code 会问是否信任这个文件夹；工作台替人回答“是”（目录是人登记的项目或工作台建的 worktree），只在确认选中的是“Yes, I trust this folder”时才按回车，看不出选中项就留给人。

消息使用 Claude Code 自带的 `SendMessage`。工作台从钩子记录需求内消息簿：对方不在运行时保存为待送达，对方启动或恢复时作为上下文交给它并标记已送达。子会话默认向开启者汇报，不自动报给负责人。

## 数据目录

```
~/.banyan/
  state.json       项目、仓库、需求、会话、运行记录和消息簿（format banyan/2）
  passphrase       进入口令的 scrypt 哈希
  sessions.json    页面会话的哈希
  server.pid       正在使用该目录的服务进程
  nodes/<会话>/    hook 套接字和注入 hook 的设置
  projects/<项目>/ 默认项目目录
  repos/<仓库>/    按 Git 地址登记的仓库克隆
  worktrees/       各会话的 worktree：<项目>/<会话>
```

一个数据目录同一时间只能由一个服务使用。开发阶段不做数据迁移：记录格式变了，服务会拒绝启动而不覆盖旧文件，删掉数据目录重来即可。

## 开发与验证

```sh
npm run build       # 构建服务端和页面
npm run typecheck
npm test            # 用替身节点检查服务端行为
```

真实 Claude Code 的验证脚本和记录在 [`experiments/new-model/`](../experiments/new-model/README.md)。

## 目前还没有的

- 所有节点以启动服务的同一系统用户运行，彼此没有隔离；工具权限和数量限制是约定，不是安全边界。
- 工作台停着的那几秒里，会话的钩子事件送不到：状态先显示“未知”，下一个事件来了才更新；这期间发出的消息不进消息簿，弹出的授权或提问不进铃铛。`restart` 先构建再停、再起，停的时间只有几秒。
- 页面终端在 tmux 下的配置（`src/holders.ts`）：24 位颜色照原样；不用备用屏，并且只用换行滚动，滚出去的行留在页面的回滚里；程序复制（OSC 52）——包在 tmux 透传里的直接放过，tmux 自己接下的经它的 `pane-set-clipboard` 钩子由工作台转给页面（这一版 tmux 与 ncurses 展开不了 `Ms`，不能自己转）。
- 没有清理 worktree 的界面。
- 页面和部分旧组件还保留了旧模型的命名或未使用代码。
