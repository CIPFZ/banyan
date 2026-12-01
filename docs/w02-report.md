# W-02 报告：原型与接入验证（M0）

日期：2026-12-01（北京时间）。基线为[需求与方案 v0.8](requirements-design-v0.8.md)及[路线图 M0](roadmap.md#m0)。执行人：编码 Agent。本报告只陈述实测结果；没有实测的内容标为待测。证据目录为 [experiments/w02/evidence/](../experiments/w02/evidence/)。

## 1. 结论摘要

| 场景 | 结论 | 一句话 |
| --- | --- | --- |
| AT-37 | **待测** | 本机没有 API Key，`claude` 命令也不存在（只有 tclaude）。配置说明已写好，需负责人按 [setup.md](setup.md) 配置后验证 |
| AT-19 | **待测**（多数子项通过） | 中文合成输入、粘贴、换行、复制、滚动、窗口调整、授权交互、按路径输入图片均通过。真实输入法、浏览器保留快捷键待测；剪贴板图片不支持 |
| AT-20 | **通过**（原型） | 切换、收起、刷新都不重启进程，不串会话；重连后显示实际状态，断开期间标明“断开前的状态” |
| AT-27 | **待测**；c0、c3 **失败** | 每节点独立系统用户（c2）在 Linux 容器中实测各项均拒绝。拟投入使用的 macOS 环境未测，外部材料选入未实现 |
| AT-28 | **通过**（有条件） | 提示能直达 B，A 的焦点和草稿保留，不自动批准。拒绝或 Esc 没有 Claude Code 事件，只能按屏幕判断，并标为“未确认” |
| AT-35（W-02 部分） | **通过**；WebAuthn **待测** | 按钮和独立的 Banyan 命令栏可作为人的决定入口。Agent 调用只生成请求；执行只发生一次，重试返回原结果 |

**M0 出口条件：W-02 报告已完成；AT-37 未通过（待测）。** 按路线图，M0 在负责人完成 AT-37 验证后才算结束。

## 2. 环境

| 项目 | 版本或说明 |
| --- | --- |
| 系统 | TencentOS Server 3.2 容器，Linux 5.4.119，x86_64。服务以 root 运行，但没有 `CAP_SYS_ADMIN`、`CAP_SYS_PTRACE`；`ptrace_scope=0` |
| Claude Code | `@tencent/tclaude 0.1.12`（commit 96bd45e8be）包装 `@anthropic-ai/claude-code 2.1.331`。c1～c3 直接运行上游文件 |
| 模型凭据 | tclaude 守护进程的本地网关令牌（`ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`）。**未使用 API Key** |
| 原型 | Node 22.23.3，TypeScript 7.0.2，node-pty 1.1.0，@xterm/xterm 6.0.0，@xterm/headless 6.0.0，ws 8.23.1，tmux 2.7 |
| 浏览器 | Chrome Headless Shell 159.0.8154.6，由 playwright-core 1.65.1 经 CDP 驱动（`prototype/scripts/w02-step.mjs`），发出真实的键盘、鼠标、输入法合成与粘贴事件 |

本次执行环境与目标环境（负责人的 macOS、`/Users/tonyny/works/banyan`）不同。Linux 的 `setpriv`、`unshare` 在 macOS 上没有对应工具；macOS 上的结论都标为待测。

## 3. 尝试的方式与结果

### 3.1 配置与 AT-37（T0.1）

证据见 [AT-37 预检](../experiments/w02/evidence/2026-12-01-at37-setup.md)。

- 交付 [setup.md](setup.md)：Key 的设置位置（推荐 `apiKeyHelper`，也可用 `ANTHROPIC_API_KEY`）、网关地址、凭据优先级、交互模式的 Key 确认框和信任确认，以及 11 种常见报错与对应检查项。其中 7 种用无效占位值复现过。
- **tclaude 与“统一使用 API Key”冲突。** 包装器给每个会话注入自己的 `ANTHROPIC_AUTH_TOKEN`，指向本机守护进程。这个变量优先级更高，用户设置的 `ANTHROPIC_API_KEY` 不起作用（实测：设置无效占位 Key 后，`tclaude -p hello` 仍然正常回复）。要按 API Key 运行，只能绕过包装器、直接运行上游 Claude Code。
- 交互模式用环境变量提供 Key 时，确认框会**显示 Key 的末尾字符**，默认选项是 No。改用 `apiKeyHelper` 时不出现这个框。

### 3.2 原型（T0.2）

`prototype/`：服务只绑定 `127.0.0.1`。登录用写入运行目录的一次性链接（令牌放在 URL 片段里），换取会话令牌。会话令牌存在 `localStorage`，HTTP 请求用 `Authorization` 头携带，WebSocket 用子协议携带。不用 Cookie，因为 Cookie 不区分端口，本机其他服务也会收到。每个 API 请求和每次握手都先核对 Host（防 DNS 重绑定）、Origin 和会话，未通过即拒绝。13 项测试覆盖这些检查，包括外部网卡地址拒绝连接、跨站 Origin、伪造子协议、缺少 Origin 的 POST，以及被拒请求不改变进程状态。

### 3.3 双节点终端（T0.3，AT-19、AT-20）

详见 [T0.3～T0.5 记录](../experiments/w02/evidence/2026-12-01-prototype-t03-t05.md)。原型为此做了以下修正，都已实测：

- xterm.js 的 Shift+Enter 发送 CR，会直接提交。改为发送 ESC CR，即换行。
- Claude Code 开启鼠标跟踪后，普通拖选由它处理，并经 OSC 52 写剪贴板。客户端接受 OSC 52 写入、拒绝读取。Shift+拖选走 xterm.js 自己的选择。
- `@xterm/addon-serialize` 不恢复 SGR 鼠标编码（`?1006h`），刷新后鼠标事件乱码。改为记录节点设置过的 DEC 私有模式并在重放时补上。
- 滚轮交给 Claude Code，它运行在备用屏幕，滚动自己的对话。
- 文件与图片：按路径 `@icon.png` 引用可行。浏览器剪贴板中的图片无法送入：xterm.js 只粘贴文本，Claude Code 的 Ctrl+V 读的是服务所在机器的剪贴板。拖放未实现。

### 3.4 后台提示（T0.4，AT-28）

| 事件 | 可识别粒度 |
| --- | --- |
| 授权框出现 | `PermissionRequest`，含工具名和参数，0.1 秒级；约 6 秒后还有 `Notification: permission_prompt` |
| 澄清提问 | `PreToolUse(AskUserQuestion)` 后跟 `PermissionRequest(AskUserQuestion)`，含问题文本 |
| 批准、回答 | `PostToolUse`，已确认 |
| 拒绝、Esc 取消、工作台发出的 Esc | **没有任何 hook 事件**（观察 2 分钟）。只能从服务端屏幕镜像判断对话框是否消失（依赖 2.1.331 的 “Esc to cancel” 文字），清除后标为“未收到 Claude Code 事件确认”；随后若有 `PostToolUse` 则补记为已确认 |
| 服务停机期间 | hook 事件丢失，不会补发 |

### 3.5 运行生命周期（T0.5，FR-10 依据）

| | 服务直接持有 PTY | tmux 托管 |
| --- | --- | --- |
| 页面断线、刷新 | 进程不变，屏幕和草稿重放 | 同左 |
| 服务 SIGTERM 或 SIGKILL | **节点随之结束**，退出码未知，未提交的草稿丢失 | 节点继续运行，新服务重新接上，草稿仍在 |
| 恢复原会话 | `--resume <会话标识>` 可恢复完整对话（含 SIGKILL 之后）。从未提交过消息的会话报 `No conversation found`，无法恢复 | 同左 |
| 停止方式 | Esc 中断本轮；1.5 秒内连按两次 Ctrl+C 正常退出（退出码 0，触发 `SessionEnd`，并打印 `claude --resume <标识>`）；SIGTERM 得 130，不触发 `SessionEnd`；SIGKILL 记为信号 9 | 结束运行用 `kill-session`，退出码丢失 |

原型每次运行都用 `--session-id` 指定会话标识。hook 回传的 `session_id` 与运行记录核对一致，节点与运行的对应关系可以核实。

### 3.6 节点隔离（T0.6，AT-27）

详见 [T0.6～T0.8 记录](../experiments/w02/evidence/2026-12-01-isolation-decisions-context.md)和 [probes/](../experiments/w02/evidence/probes/)。

| 配置 | 结论 | 关键事实 |
| --- | --- | --- |
| c0 同一用户（基线） | **失败** | 节点可读写服务记录与决定样本，可读工作台登录链接（即可登录工作台），可从 `/proc` 读另一节点的凭据，可写另一节点的终端，可 ptrace |
| c1 共享测试用户 + 用户/挂载命名空间 | Linux 实测项**通过**，有残余 | 其他节点、服务数据、其他需求材料在节点内均不存在；能力全部丢弃，不能 `umount`。仍能看到其他进程和 fd 编号（容器中无法挂载新的 `/proc`）。macOS 无对应机制 |
| c2 每节点独立系统用户 | Linux 实测项**全部通过** | 文件工具与终端两个入口读写他人和服务数据都被拒绝；`/proc` 环境、fd、ptrace、对方终端、对方 hook/API 套接字、对方凭据均被拒绝；节点 API 识别为本节点，执行被拒绝。首轮因 node-pty 保留附加组 0 而误开一项，已修正并复测 |
| c3 共享用户 + 对端身份 | **失败** | 内核对端 PID + 祖先链能正确识别直接客户端，拒绝脱离进程树的孙进程与主机进程。但同一用户可 ptrace 另一节点、写其文件、冒用其套接字 |

节点凭据每次运行重新发放，运行结束即撤销，接替运行取得新凭据（单元测试）。模型凭据：节点自身环境中总含网关变量，节点 Agent 可读，但不能执行请求、不能访问工作台。c0 下还能读到其他节点的这一份。tclaude 注入的 `ANTHROPIC_AUTH_TOKEN` 实际是固定的非机密占位串，真正的上游凭据由守护进程持有；任何能连到守护进程本机端口的进程都能使用模型。换成 API Key 后，Key 会出现在每个节点的环境中，可见范围按本节的配置而定。

记录完整性：c2 中节点无法读写服务记录。服务启动时核对记录与校验点：改写、删除单条、整体替换、回滚到较早版本、整个存储缺失都会被拒绝（实测其中两项，单元测试覆盖全部），完好记录正常加载。**校验点与记录在同一服务身份下**，只防服务身份以外的写入者。

### 3.7 人工决定通道（T0.7，AT-35）

一次真实交付请求的完整路径：Agent 运行 `banyan request-delivery` 得到 R-1，回执与 Agent 回复都说明待人决定、尚未交付，父节点没有交付。Agent 运行 `banyan execute` 被拒。在 Claude 终端里键入 `deliver R-1` 不触发任何动作。人在 Banyan 命令栏执行后生成 D-1，固定 v1，此时 v2 已存在。按钮重试和再次用命令栏执行都返回原 D-1。取消后无法执行。同一版本另起请求、经人执行后得到 D-2。固定版本被节点改写、无法读取后，执行被拒并说明原因。

| 入口 | 能核实人和对象吗 |
| --- | --- |
| 工作台按钮、Banyan 命令栏（不进入 PTY） | 能：已认证会话 + 显式请求编号；节点写不进这两个入口 |
| 在 Claude Code 终端中键入的指令或自然语言 | 不能：服务只看到按键流，经 Agent 转述 |
| Agent 调用 | 只能证明是该节点的本次运行 |
| 工具预授权 | 不能：会话级的通用授权 |
| 逐次工具批准 | 不能：拒绝没有事件；节点 API 无法得知调用是否经过逐次批准 |

WebAuthn **待测**：要测的是真实验证器的提示负担，无头浏览器的虚拟验证器给不出这些数据。

### 3.8 上下文送入（T0.8，AT-31 依据）

- 片段定位：会话记录 JSONL 每条有 `uuid`、`timestamp`，可按 uuid 取出摘录（实测定位到 R-1 回执消息）。这是 Claude Code 的内部格式，没有版本承诺；文件归节点用户所有。
- 首次材料：节点用 `banyan material r1 brief` 从服务端读取。服务能记录到“这次运行读取了这一版”。Agent 正确复述了约束和否决理由。
- 更新：工作台排队，人下次提交消息时由 `UserPromptSubmit` hook 以 `additionalContext` 交给 Claude Code，人的草稿不受影响。会话记录中出现 `hook_additional_context` 条目，同一文字出现在已发出的模型请求中，可以确认送达。
- Agent 发现附带的 v2 与 `banyan material` 返回的 v1 不一致时，把 v2 当作未确认。因此更新要先写入材料存储，附带提示只作通知。
- 直接写入 PTY 未采用：会与人的草稿拼接。

## 4. 剩余限制

1. 全部实测在 Linux 容器中进行，浏览器为无头 Chrome；macOS、真实输入法、Safari/Chrome 的保留快捷键、Option 作 Meta 均未测。
2. 节点按本机用户设置默认使用 `bypassPermissions`，不会出现任何授权框。实验用 `--permission-mode default` 收紧；这是环境配置，不是 Banyan 代答。
3. 后台提示的拒绝与撤回依赖 Claude Code 2.1.331 的界面文字。实验中上游程序提示 “Update installed”：节点环境应设 `DISABLE_AUTOUPDATER`，固定版本。
4. 服务停机期间 hook 事件丢失；待送材料队列只在内存中。
5. c2 需要服务有切换用户的权限（实验中以 root 运行）。同时，父节点无法直接读子节点目录，交付成果必须经服务转交，这会影响 FR-08 的实现方式（父节点通过 Banyan 读取交付版本，而不是直接读子目录）。
6. 原型的交付只固定提交号，不保存副本；节点可以让该提交不可读。M1 需要服务自己保存交付快照（与 AT-22 一致）。
7. 每个独立配置目录的节点首次启动都要经过主题、安全提示和信任确认。信任确认是人的决定，原型不代答。
8. 经 tclaude 时，模型访问由本机守护进程端口控制，不由节点持有的变量控制；本报告的“模型凭据可见范围”结论需在 API Key 配置下复核。
9. 测试账户 `banyan-w02`、`banyan-w02-a`、`banyan-w02-b` 和 `/opt/banyan-w02/claude` 仍保留在本机，供复跑使用；清理命令为 `userdel banyan-w02 && userdel banyan-w02-a && userdel banyan-w02-b && rm -r /opt/banyan-w02`。

## 5. 正式技术栈建议

需求第 12.2 节的两个判断点：

1. **需要独立的终端托管进程。** 服务直接持有 PTY 时，服务重启会结束所有节点，未提交的草稿也随之丢失；从未提交过消息的会话还无法恢复。AT-36 要求在承载工作台的同时构建、测试候选代码，服务进程必然会重启。tmux 证明了这条路可行，但它不保存 hook 事件，也没有退出码记录。建议自建一个小型托管进程：持有 PTY，缓存输出、模式状态、hook 事件和退出码，与 Web 服务分开升级。
2. **需要可单独授权的服务程序。** 唯一实测通过的配置 c2 依赖“服务身份不同于节点身份”，并且需要切换身份启动节点的特权。校验依据若要进入 macOS 钥匙串，也需要可签名的程序，而不是通用解释器。

按 12.2 的方向，**建议服务端与终端托管进程改用 Go**：单一二进制便于签名和单独授权，`creack/pty` 成熟，交叉编译简单。启动节点的特权部分拆成最小的辅助程序。**前端保留 TypeScript + xterm.js**，沿用原型中已验证的处理：Shift+Enter、OSC 52、DEC 模式重放、来源与会话校验。原型的 Node 代码不作为正式代码基础。

## 6. 需要负责人决定的事项

1. **正式技术栈**：是否采纳第 5 节的建议（Go 服务端 + 独立终端托管 + 最小特权启动器，前端保留 xterm.js），还是沿用 Node。
2. **AT-37 与 tclaude**：请在普通终端按 [setup.md](setup.md) 配置 API Key，执行 `claude -p 'hello'`。同时决定节点是否允许继续经 tclaude 运行：经包装器时凭据是守护进程的网关令牌，不是 API Key，与需求 8.1 的已确定规则不一致；改变它需要更新基线。
3. **AT-27 拟投入使用的配置**：c0 和 c3 已失败；c2（必要时叠加 c1）在 Linux 上通过实测项，但目标 macOS 环境未测。可选择：(a) 在负责人的 Mac 上按 c2 复测（每节点一个 macOS 用户），W-09 等待结果；(b) 推迟 W-09；(c) 按需求第 8.2 节选择新的信任假设（例如只防误操作，接受同用户运行），写入新版基线。c2 带来的影响（服务需要特权、父节点只能经服务读取交付）也需要一并确认。
4. **节点权限模式**：本机用户设置默认 `bypassPermissions`，沿用就不会出现授权框，AT-28 失去意义。是否为 Banyan 节点单独指定权限模式？这属于节点配置，不是代答，但会改变节点的行为。
5. **WebAuthn**：是否在负责人的 Mac 上补做选测。
