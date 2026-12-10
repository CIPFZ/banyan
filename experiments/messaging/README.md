# 会话之间用 Claude Code 自己的 SendMessage（2026-12-10）

负责人在讨论下一步时提出：“claude code 有 SendMessage 功能可以实现 session 间的消息传递，可以一块考虑下”，并说明 tclaude 只是现在的开发工具、不代表 Claude Code；我们不改 Claude Code 本身的能力，它本身怎样做就怎样做；说“新会话”指的是新开的一个 Claude Code 会话（Claude Code 按 session 区分），和它自己的 subagent 能力无关。

这里核对的是：Banyan 在这台机器上开出来的两个 Claude Code 会话，用 Claude Code 自己的 SendMessage 能不能从一个发到另一个；接收的那个没人碰，会不会自己动起来；Banyan 这边（hook、屏幕）能看到什么。执行人：编码 Agent。环境：Claude Code 2.1.331（由 tclaude 0.1.12 启动，`/opt/banyan-w02/claude` 是它的程序），模型经公司网关，权限模式是 bypass permissions（环境的默认）。只在只监听本机的验证实例上做，数据是测试数据。

## 先核对通道：工作台还没有做任何事时

那时会话的名字还是 Claude Code 按目录起的（`f-…-c1` 这样），发送方得先调用 ListAgents 才知道接收方叫什么。[这一轮的记录](evidence/20261210T100937-sessions-message-each-other.json)和两张截图留在后面这一轮之前。

| 问题 | 结果 |
| --- | --- |
| 两个 Banyan 开的会话之间能发吗 | 能。发送方调用 SendMessage，工具返回 `success: true` 和一个 `msg_id` |
| 接收方要人碰吗 | 不要。接收方从启动起没有人输入过任何字；消息到后 15 毫秒内它自己开始了一轮，读完消息回了“收到” |
| 回答会回到发送方吗 | 会。发送方当时空闲，回答作为新的一轮到达，它自己接着处理 |
| Banyan 的 hook 看得到吗 | 看得到。发送方：`PreToolUse`、`PostToolUse`（工具 SendMessage）；接收方：`UserPromptSubmit`（一轮新的），随后它自己的 `PreToolUse`、`PostToolUse`（SendMessage）和 `Stop`；发送方收到回答时又有一条 `UserPromptSubmit` |
| 怎么送的 | 同一台机器上的套接字：接收方的屏幕上写着 `uds:/tmp/cc-socks/<pid>.sock`，不经过外部服务器 |

一次完整运行里 hook 的时间（[记录](evidence/20261210T100937-sessions-message-each-other.json)，[发送方](evidence/20261210T100937-sessions-message-each-other-sender.png)和[接收方](evidence/20261210T100937-sessions-message-each-other-receiver.png)的截图）：

```
10:09:55.711  发送方  UserPromptSubmit       脚本替人输入“请用 SendMessage 给 … 发消息”
10:09:59.687  发送方  PreToolUse   SendMessage
10:09:59.878  接收方  UserPromptSubmit       没有人碰它
10:09:59.893  发送方  PostToolUse  SendMessage
10:10:03.480  发送方  Stop
10:10:04.729  接收方  PreToolUse   SendMessage   它回“收到”
10:10:04.857  发送方  UserPromptSubmit       回答到了，新的一轮
10:10:04.861  接收方  PostToolUse  SendMessage
10:10:10.093  接收方  Stop
10:10:11.335  发送方  Stop                   它说明了对方回了什么
```

## 怎么跑

在验证实例上（怎么起见 [experiments/phase1/README.md](../phase1/README.md)），带调试端口的浏览器：

```sh
BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=<验证实例的口令> \
  BANYAN_SAMPLES=<放着 sample-backend、已被 Claude Code 信任的目录> \
  node experiments/messaging/sessions-message-each-other.mjs
```

脚本在一个需求里建两个功能会话，先让第一个调用 ListAgents，从它的回答里读出第二个的名字，再让它用 SendMessage 发给这个名字；第二个从那以后不再去碰。结束时两个会话都停掉，失败时也一样。结果和截图写进 `evidence/`。

**这条通道是整个用户的。** 实验里会话的跨会话消息是开着的，它们能看到这台机器上同一个用户的每一个 Claude Code 会话（记录里有一行 `banyan-4b`，那是编码 Agent 自己的会话）。脚本只按读到的名字发消息，不让模型自由发挥。

## 第二阶段第 1 块的核对（2026-12-10）

第 1 块做进工作台之后（`90b1221`、`61eb8be`），同一个脚本改成核对工作台自己做的事：脚本不再读接收方的名字告诉发送方，也不让它调用 ListAgents。在只监听本机的验证实例上用真实 Claude Code 2.1.331 跑的（[记录](evidence/20261210T120253-sessions-message-each-other.json)，[协作树](evidence/20261210T120253-sessions-message-each-other-tree.png)、[发送方](evidence/20261210T120253-sessions-message-each-other-sender.png)、[接收方](evidence/20261210T120253-sessions-message-each-other-receiver.png)），脚本末尾的七项判断都成立：

| 核对的 | 看到的 |
| --- | --- |
| 会话的名字是工作台给的 | 发送方 `sender-cmi9rv`，接收方 `receiver-xqcqf6`：标题加一段编号，Claude Code 页脚里显示的就是它 |
| 会话一开始就知道名单 | 不调用任何工具，只凭启动时得到的信息，答出了需求的名字、自己的名字、同一需求里另一个会话的名字、它的标题和目录 |
| 按工作台给的名字发 | 发送成功 |
| 发送方等着回音 | 发出之后、回音到之前，工作台的状态里它是“向接收方发了消息，还没有回音” |
| 接收方没人碰 | 同一个进程；消息到后它自己开始一轮，回了“收到” |
| 回音 | 回到发送方，也是新的一轮；发送方不再等 |
| 协作树 | 两张卡片各多一行（发送方“← receiver：收到”，接收方“→ sender：收到”），最近动态里有发出、收到、回复 |

这一轮 hook 的时间：

```
12:03:15.690  发送方  PreToolUse   SendMessage
12:03:15.873  接收方  UserPromptSubmit  来自另一个会话的消息   没有人碰它
12:03:15.883  发送方  PostToolUse  SendMessage
12:03:26.073  接收方  PostToolUse  SendMessage   它回“收到”
12:03:26.068  发送方  UserPromptSubmit  来自另一个会话的消息   回音到了
```

验证这个块的实例不带 `--peer-messages off`：它要的就是通道。整段验收场景用的实例带（见 `experiments/phase1/README.md`）。

## 另外核对过的几件事

探索时用的小脚本在 `/tmp/banyan-probe/` 下跑过，没有留在仓库里；输出留着：

- **按 `--session-id` 的 UUID 找不到。** “No agent named '…' is reachable.”（[记录](evidence/2026-12-10-by-session-id.json)）按名字可以。
- **名字来自会话的目录名**：worktree 目录 `f_csulj05v5j` 的会话叫 `f-csulj05v5j-c1`，后两个字符不固定（[第一次列出的结果](evidence/2026-12-10-list-agents.json)，[按名字发成功](evidence/2026-12-10-sent-by-name.json)）。`--name` 指定的名字就是地址，中文也可以（“规划审核测试”）。
- **关掉的办法**：环境变量 `CLAUDE_CODE_HARBOR_KITE=0`，写在进程环境里或经 `--settings` 的 `env` 都行，这个会话就不再被列出（[带各种开关的列出结果](evidence/2026-12-10-list-with-knobs.json)，[settings 和中文名](evidence/2026-12-10-list-with-settings-and-chinese-name.json)）。换 `TMPDIR` 没有用（它的套接字建到了新的临时目录下，但别的会话仍然列得出它），`--messaging-socket-path` 也没有隔开。
- **官方文档**（2026-12-10 由 Claude Code 的文档核对，[cross-session-messaging](https://code.claude.com/docs/en/cross-session-messaging)）：2.1.224 起在 macOS 和 Linux 上开箱即用，同一系统用户的会话之间可以互发；接收方空闲时以消息开始新的一轮，正在工作的一轮里在工具调用之间读；`UserPromptSubmit` 也在收到别的会话的消息时触发；接收方处于 bypass permissions 而发送方不是时，消息停下来等人批准（`crossSessionInbound` 可设为 `accept`、`hold`、`refuse`，默认约 5 分钟过期）；一条消息不能当作同意，也不能替人批准任何操作；`notify_when_idle` 可以订阅另一个会话空闲的通知。这次两个会话都是 bypass，所以直接送了。

## 没有核对的

- 接收方正在忙时消息多久被读到，它的草稿和正在做的事受不受影响。
- 接收方不在 bypass 模式（例如验证实例的 `--permission-mode default`）时“等批准”的样子，以及 Banyan 能不能把它列成待处理。
- Banyan 自己从外面往一个会话里投消息：会话给它的 hook 和 Bash 导出了 `CLAUDE_CODE_MESSAGING_SOCKET` 和 `CLAUDE_CODE_MESSAGING_TOKEN`，文档没有写消息的格式。
- 负责人实例里的会话（Collie、pixel-art 项目）：这次运行时它们没有开着（列出里没有），“它们和验证实例的会话在同一条通道里”是从“同一用户”推出来的，没有在它们上面试。
- Agent teams（实验性，要显式打开）：这次没有用。它把会话拉成组长和组员的结构，和“每个会话由 Banyan 开”不是一回事。

## 对下一步的建议（待负责人定）

- 第二阶段的“定向消息”不必自己造通道，也不必往终端里打字：用 Claude Code 自己的 SendMessage。Banyan 要做的是：给每个会话起名字（`--name`）；告诉一个会话同一需求里还有谁（名字和分工，经 hook 带进去）；在协作树上显示谁发了什么、谁在等谁（hook 里都有）；把验证实例的会话关在这条通道之外。
- “Agent 自己开新会话”：由 Agent 通过 Banyan 提供的命令开一个新的 Claude Code 会话（在 worktree 里），带着任务书开始；Claude Code 原生的 subagent 不动。
- 同一个用户的会话互相可见，是 Claude Code 自己的行为。负责人 2026-12-10 决定先保持 Claude Code 原样，记在 AT-27 下。
