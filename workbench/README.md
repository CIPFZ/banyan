# Banyan 工作台（第一阶段）

本地 Web 工作台：登记项目和仓库，为每个需求打开真实的 Claude Code（下称 CC）会话。页面在 `web/`（React、Vite、Tailwind、shadcn/ui），整个页面是暗色的，界面约定见 [DESIGN.md](DESIGN.md)。终端链路沿用 W-02 原型验证过的实现（Node + TypeScript、node-pty、xterm.js、WebSocket），终端交互、hook 和访问控制的结论见 [W-02 报告](../docs/w02-report.md)；第一阶段的验收记录见 [验收清单](../docs/acceptance.md) 和 [实验目录](../experiments/phase1/README.md)。原型本身保留在 [`prototype/`](../prototype/README.md，用于复查 W-02 的实验）。

## 部署

需要 Node 20 或更新版本、Git、Python 3（运行节点内的 hook 转发），以及本机的 `tclaude` 或 `claude`。Linux 上 `node-pty` 没有预编译包，`npm install` 会从源码编译它，需要 `make`、`g++` 和 Python 3。

```sh
sh workbench/scripts/banyan.sh start        # 构建，然后作为后台进程启动（已在运行时不重复启动）
sh workbench/scripts/banyan.sh status       # 是否在运行、数据在哪、运行的是哪个提交
sh workbench/scripts/banyan.sh log          # 日志的最后几行
sh workbench/scripts/banyan.sh restart      # 重新构建并重启；运行中的 Claude Code 会话会结束
sh workbench/scripts/banyan.sh passwd       # 设置或修改进入口令（按提示输入，只需设置一次）
sh workbench/scripts/banyan.sh stop
```

实例默认监听本机所有地址（`0.0.0.0`），端口 `7680`，数据在 `~/.banyan`，日志在 `~/.banyan/server.log`。`BANYAN_PORT`、`BANYAN_DATA`、`BANYAN_LISTEN` 改端口、数据目录和监听地址，`BANYAN_ARGS` 带上服务的其他参数（例如 `--permission-mode default`）。服务以登录 shell 的 `PATH` 和少数几个变量启动，不继承调用它的终端里的其他变量；需要额外继承的用 `BANYAN_PASS_ENV` 写变量名。

打开页面：

1. 在浏览器打开 `http://<本机 IP>:7680/`。启动和 `status` 会列出这个地址。
2. 输入进入口令。

进入口令用 `banyan.sh passwd` 设置（第一次必须先做，否则谁也进不去），至少 6 个字符，6 位数字也可以。每个浏览器输一次即可：会话在 Banyan 重启后仍然有效，30 天没有使用才过期。页面右上角的“退出”结束当前浏览器的会话；重新设置口令会让所有已进入的浏览器退出。

页面只接受本机地址和 `localhost` 作为访问地址；要用别的名字访问，用 `BANYAN_ARGS="--allow-host <地址>"` 启动来放行它。

**这样暴露在哪里。** 监听本机所有地址，意味着网络上能连到本机这个端口的人都能打开进入页；进入需要进入口令，或者一个仍有效的页面会话，而一个页面会话等于能在本机以服务用户的身份执行命令。口令可以被人猜，所以同一地址连续输错 5 次后每次都要等更久（从 1 秒起翻倍，最长 1 小时）。数据目录里只保存口令和会话令牌的哈希。流量是不加密的 HTTP：口令、会话和终端内容在网络上是明文。这两点（用 IP:端口 直接访问、以口令进入）是负责人在 2026-12-04 的决定。想只让本机访问，用 `BANYAN_LISTEN=127.0.0.1` 启动。

**替换在用的实例之前。** 实例一旦用来做真实的工作，重启或换成新版本之前按 [AT-33](../docs/acceptance.md) 核对：先在数据目录的副本上试升级并演练退回，再替换。

## 参数

想直接看输出时，也可以在前台运行：`cd workbench && npm run build && node dist/src/server.js`。服务的参数：

| 参数 | 作用 |
| --- | --- |
| `--port <端口>` | 监听端口，默认 `7680` |
| `--listen <地址>` | 监听地址，默认 `0.0.0.0`（本机所有地址）；`127.0.0.1` 只让本机访问 |
| `--data <目录>` | 数据目录，默认 `~/.banyan`。记录、克隆、功能 worktree、进入口令的哈希都在这里 |
| `--claude <程序>` | 节点启动的程序，默认优先 `tclaude`，其次是 `claude` |
| `--permission-mode <模式>` | 传给 CC 的 `--permission-mode`。留空沿用你自己的 Claude Code 设置；W-02 和第一阶段验收用的是 `default`，这样会出现工具授权提示 |
| `--pass-env A,B` | 额外传给节点的环境变量**名称**，例如 `SSH_AUTH_SOCK`。其余变量不继承，节点使用 tclaude 的已有登录 |
| `--allow-host <地址>` | 额外放行的 `Host`，见上面 |
| `--holder direct\|tmux` | 终端由服务直接持有（默认），或交给独立的 tmux 服务器（服务重启后节点仍在运行） |
| `--python <路径>` | 运行 hook 转发的 Python，默认 `/usr/bin/python3` |

## 在页面里做事

1. **新建项目**（左上角的项目选择器）。可以指定一个已有目录作为项目级 CC 的工作目录，留空则使用数据目录下的 `projects/<编号>`。
2. **添加仓库**：填本地路径，或填 Git 地址（Banyan 会克隆到数据目录，克隆完成前不能在其中建功能）。同一个仓库只需要添加一次：之后再以另一种路径或地址添加时，Banyan 会指出它已经登记在哪个条目下。名称和用途备注随时可以改。
3. **新建需求**。每个需求自动带一个“项目 CC”入口节点，用来讨论方案和协调仓库；它不承担实现。
4. **新建功能**：选一个仓库、填功能名称。Banyan 从仓库当前提交新建分支（默认 `banyan/<功能名>-<编号>`，也可以自己指定）和独立 worktree，然后在该目录里启动 CC。
5. 同一个仓库可以建多个功能，各自有自己的 worktree、分支和会话。

需求左侧是它的协作树：每个会话一张卡片，子会话挂在父会话下面，树的下面是这个需求的最近动态。会话的状态显示在卡片的胶囊上和标签页右侧：

| 显示 | 含义 |
| --- | --- |
| 未启动 | 这个会话还没有运行过 |
| 运行中 | 进程在运行，CC 还没有报告状态：刚启动，或被中断之后 |
| 处理中 | CC 正在回复 |
| 等你输入 | 空闲，等你输入下一条 |
| 已回复 | 回复过了，你还没有看 |
| 待授权、待回答、待输入 | CC 在等你：工具需要授权，或提出了澄清问题。工具栏的铃铛报数，列表里点“前往”会切换到该会话 |
| 已退出 | 进程已结束，并写明退出码或原因。点击“继续会话”用 `--resume` 接上原来的对话；工作目录和未提交改动都在 |

切换会话只是隐藏和显示各自的终端，正在输入的内容留在原会话里。刷新页面会回到原来的会话，并重放它的屏幕。收起面板、中断本轮、结束会话是三件不同的事：只有结束会话会终止进程。

“移除功能”在会话结束后可用。它只把会话节点和功能记录移出工作台，worktree、分支和提交都保留；页面会提示目录在哪里。

Claude Code 按仓库的主目录记录“信任文件夹”，所以同一仓库只在第一个功能目录里询问一次。

## 数据目录

```
~/.banyan/
  state.json       项目、仓库、需求、功能、节点和运行记录（格式标识 banyan/1；不含终端内容和凭据）
  passphrase       进入口令的 scrypt 哈希
  sessions.json    页面会话的哈希
  server.pid       正在使用该目录的服务进程
  nodes/<节点>/    该节点的 hook 套接字和注入 hook 的 settings 文件
  projects/<项目>/ 项目级 CC 的工作目录（未指定目录时）
  repos/<仓库>/    按 Git 地址登记的仓库的克隆
  worktrees/       各功能的 worktree：<项目>/<功能>
```

一个数据目录同一时间只能由一个服务使用。

## 开发页面

`npm run build` 同时构建服务（`tsc`）和页面（Vite，输出到 `dist/public`）。改页面时用带即时刷新的开发服务，后台接任意一个运行中的工作台：

```sh
# 在 workbench 里；先在另一个端口启动一个工作台，例如 7682
BANYAN_DEV_TARGET=http://127.0.0.1:7682 npm --prefix web run dev
# 页面在 http://127.0.0.1:5173 ，接口和终端经开发服务转发到 7682
```

转发只在开发服务里进行，工作台自身的来源校验不变。

## 验证

```sh
npm run typecheck
npm test
```

自动化测试用一个代替 Claude Code 的脚本检查工作台自身的行为：访问控制、记录、worktree 和分支的隔离、终端流、重启后的状态，以及 Git 辅助函数。它们不验证 CC 的行为；与真实 CC 的运行记录在 [`experiments/phase1/`](../experiments/phase1/README.md)。

## 目前还没有的

- 节点都以启动服务的同一个系统用户运行，彼此之间没有隔离；W-02 验证过的独立身份配置（c2）尚未接入。
- 直接持有终端时，Banyan 服务退出会结束所有 CC 进程（对话可以用“继续原会话”接上）。`--holder tmux` 可以让进程跨服务重启保留，本轮没有重新验收它的交互。
- 没有需求归档和 worktree 清理的界面。移除功能后，worktree 需要自己用 `git worktree remove` 清理。
- 一个功能对应一个仓库；跨仓库的需求要为每个仓库各建一个功能。
- CC 间投递消息、共享上下文、交付与人的验收属于第二阶段；自由创建子节点属于第三阶段。
