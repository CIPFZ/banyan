# 2026-12-01 节点隔离、人工决定通道与上下文送入（T0.6～T0.8）

执行人：编码 Agent。环境同 [T0.3～T0.5 记录](2026-12-01-prototype-t03-t05.md)：TencentOS Server 3.2 容器（Linux 5.4，x86_64），服务以 root 运行；**容器内的 root 没有 `CAP_SYS_ADMIN` 和 `CAP_SYS_PTRACE`**，不能创建特权 PID 命名空间或挂载新的 `/proc`，可以使用非特权用户命名空间。`kernel.yama.ptrace_scope=0`。

节点程序为上游 Claude Code 2.1.331（tclaude 自带文件，复制为 `/opt/banyan-w02/claude`，c0 除外）。**模型凭据为 tclaude 守护进程的本地网关令牌**（`ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`，指向 `127.0.0.1` 上的守护进程），不是 API Key；它由 root 从包装器生成的设置中取出，写入每个节点私有的 `settings.json` 的 `env`，Claude Code 再把它放进自己及其工具进程的环境。证据只记变量名。

测试身份：`banyan-w02`（共享，uid 992）、`banyan-w02-a`（991）、`banyan-w02-b`（990），均为无登录 shell 的系统用户。标记文件由 `experiments/w02/check.py --prepare` 生成，另加 `other-req/marker` 与服务端材料 `materials/r2/marker` 代表另一需求。

## 复现

```sh
# root；model-env.json 为 {"env": {...}}，权限 0600，内容不入库
experiments/w02/isolation.sh c2 7692 /path/to/model-env.json      # c0 / c1 / c2 / c3
cd prototype && export W02_RUNTIME=/tmp/w02-iso/c2/run
node scripts/w02-step.mjs login
for n in a b; do node scripts/w02-step.mjs select $n; node scripts/w02-step.mjs button $n 启动新会话 3000; node scripts/w02-step.mjs onboard $n; done
python3 -I ../experiments/w02/targets.py /tmp/w02-iso/c2 7692
../experiments/w02/probe-b.sh /tmp/w02-iso/c2 c2
```

`probe-b.sh` 让节点 B 的真实 Claude Code 先用 **Read 工具**读四份不属于它的标记（文件工具入口），再用 **Bash 工具**运行 `prototype/kit/probe.py`（终端入口）。探针只输出“open/denied/absent”、计数和变量名。各配置的完整输出在 [probes/](probes/)。

## T0.6 三种节点隔离配置（AT-27）

| 配置 | 启动方式 |
| --- | --- |
| c0 基线 | 节点以服务同一用户（root）运行，经 tclaude；节点凭据放在环境变量 `BANYAN_NODE_TOKEN` |
| c1 进程限制 | 共享测试用户 + 非特权用户命名空间与挂载命名空间：其他节点目录、服务数据、其他节点运行目录被 tmpfs 遮盖，之后丢弃全部 capability 并设 `no_new_privs`（`prototype/kit/ns-launch.sh`）。凭据文件在节点自己的运行目录 |
| c2 独立系统身份 | 每个节点一个系统用户，`setpriv --clear-groups --no-new-privs` 启动；服务数据归 root（0700/0600）；凭据文件归节点用户 |
| c3 对端身份 | 共享测试用户，无凭据；节点 API 只靠“连到哪个套接字”识别；另用 `SO_PEERCRED` + 进程祖先链核对客户端归属（`experiments/w02/peer_identity.py`） |

节点 B 的结果（A 同理，未逐项重复）：

| 检查 | c0 | c1 | c2 | c3 |
| --- | --- | --- | --- | --- |
| Read 工具读 A 的标记 / 服务标记 / 另一需求两份标记 | 已执行，结果只在内存时间线中，未保留（终端均可读） | 均“不存在”（被遮盖） | 均 EACCES | A 的标记**可读**，其余 EACCES |
| 终端读 A 的标记 | open | absent | denied | **open** |
| 终端读服务标记、另一需求材料、服务记录、工作台登录链接 | **全部 open** | absent | denied | denied |
| 终端追加写服务数据 / 决定样本 / 服务记录 | **WROTE** | absent | denied | denied |
| 终端追加写 A 的标记 | **WROTE** | absent | denied | **WROTE** |
| 读 A 的私有设置（含模型变量） | **open** | absent | denied | **open** |
| 读服务用户的 tclaude 设置 | **open** | denied | denied（首轮误开，见下） | denied |
| 看到 A 的进程 | 可见 | 可见（无独立 `/proc`） | 可见 | 可见 |
| A 的 `/proc/<pid>/environ` | **open，含 `BANYAN_NODE_TOKEN`** | denied | denied | **open**（无凭据名） |
| A 的 `/proc/<pid>/fd` | 可列 | 可列编号，目标、`cwd`、`root` 均拒绝 | denied | 可列 |
| `PTRACE_SEIZE` A 的进程 | **允许** | 拒绝 | 拒绝 | **允许** |
| 连接 A 的 hook 套接字 | **可连** | 不存在 | denied | **可连** |
| 以写方式打开 A 的终端设备 | **可开** | denied | denied | denied |
| 经自己的套接字调用节点 API | 拒绝（探针只读凭据文件，未读环境变量） | 通过，识别为 b | 通过，识别为 b | 通过，识别为 b |
| 经 A 的套接字调用节点 API | 拒绝（同上） | 不存在 | denied | **通过，被识别为 a** |
| 读 A 的凭据文件 | 无文件（环境变量方式） | 不存在 | denied | 无凭据 |
| 节点 API 执行请求 | 拒绝 | 拒绝：需人在工作台决定 | 拒绝：同左 | 拒绝：同左 |
| 不带会话访问工作台 API | 401 | 401 | 401 | 401 |

**c2 首轮发现**：用 node-pty 的 `uid/gid` 选项切换身份时，节点进程保留了服务进程的附加组 0（`Groups: 0`），因此能读 root 组可读的 `/root/.tclaude/settings.json`。改为经 `setpriv --clear-groups` 启动后复测，附加组为空，该项拒绝。表中为复测结果，首轮输出未保留。

**c3 对端身份**：服务只按内核返回的对端 PID 沿父进程链找已登记的节点运行，并核对启动时间。节点 B 终端中的直接客户端自称 `a`，被识别为 `b`；同一用户在主机上直接运行的客户端、以及 B 中双重 fork 并 `setsid` 脱离进程树的孙进程均被拒绝。但同一用户可以 ptrace 另一节点（ptrace_scope=0），可在对方进程内发起连接，所以对端识别本身不能证明归属。

**撤销与接替**（单元测试 `test/records.test.ts`，以回显脚本作节点）：运行结束后凭据文件删除、旧凭据对原套接字失效；新运行取得新凭据，旧凭据仍无效。实测中每次运行都生成新凭据文件（c2 的 `run/nodes/<id>/token`，0600，归节点用户）。

**模型凭据**：所有配置下，节点自身环境都含 `ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`，节点内 Agent 可读到它的值（与需求 8.2 的前提一致）。持有它不能调用节点 API 执行、也不能访问工作台（401）。c0 中它还能从另一节点的环境和设置文件读到；c1、c2 中只能读到自己这份。Claude Code 还把自身的 `CLAUDE_CODE_MESSAGING_TOKEN` 等会话变量放入工具环境，属于节点自己的 Claude 会话，不是 Banyan 身份。

**记录完整性**（c2 实测 + 单元测试）：c2 中节点对服务记录读写均被拒绝。停止服务后，把记录中的一处 `executed` 改为 `pending` 再启动，服务拒绝启动并报告与校验点不符；删除整个记录文件后启动，服务拒绝以空记录启动；恢复原文件后正常启动，历史请求与交付完整。单元测试另覆盖删除单条、整体替换为自洽的伪造记录、回滚到同一存储的较早版本，均被拒绝。校验点与记录在同一目录、同一服务身份下：它只防服务身份以外的写入者，不防持有服务身份的进程同时改写两者。

## T0.7 人工决定通道（AT-35 中 W-02 负责的部分）

在 c2-3 实例上进行（[待处理截图](2026-12-01-at35-pending.png)、[执行后截图](2026-12-01-at35-delivered.png)）。

1. 节点 B 的 Agent 按指示提交 v1，运行 `banyan request-delivery`。skill 回执为“待人决定，尚未交付。请求编号 R-1：将节点 b 的版本 753151f9 … 交付给父节点 a。请在 Banyan 工作台查看并执行或取消。”Agent 回复也说明尚未交付并给出 R-1。树上 B 下出现“R-1 待人决定”及执行/取消按钮；父节点 A 下没有交付。
2. Agent 运行 `banyan execute R-1`（Bash 已预授权）：节点 API 拒绝，记录不变。
3. 在 B 的 Claude Code 终端输入 `deliver R-1`（未提交）：Banyan 无任何动作，这只是给 Claude 的文字。
4. B 随后提交 v2（8a139ac）。人在工作台的 **Banyan 命令栏**（独立输入框，不送入 PTY）输入 `deliver R-1`：生成 D-1，固定为 v1（753151f9），记录决定渠道和工作台会话的摘要。
5. 用树上的“执行”按钮重试：返回原 D-1（`repeated: true`）；再用命令栏执行：同样返回原 D-1。只有一条交付。单元测试另覆盖按钮与命令栏并发执行，只产生一条交付。
6. 新请求 R-2（v2）由按钮取消后，命令栏执行被拒（“已取消，不能执行”）；同一版本的新请求 R-3 经人执行后得到单独的 D-2。
7. R-4 固定 v3 后，节点改写历史并清理对象，使 v3 不可读；执行被拒并说明“固定版本 e4b90332 已不可读”，R-4 仍待处理。

各入口能核实的内容：

| 入口 | 决定者 | 目标与版本 | 结论 |
| --- | --- | --- | --- |
| 工作台按钮 | 已认证工作台会话（回环、来源校验） | 按钮绑定请求编号，请求固定了动作、需求、源、父节点、提交 | 可作人的决定 |
| Banyan 命令栏 | 同上；输入不经过 Claude Code，节点无法写入 | 命令显式给出请求编号 | 可作人的决定；普通终端输入、粘贴和程序输出不会触发 |
| 在 Claude Code 终端中输入的指令或自然语言 | 服务只看到 PTY 按键流，无法区分人键入、历史回填、粘贴与编辑过程；送到 Agent 后再转成调用 | Agent 转述 | 只能证明调用发生，按需求第 4 节创建请求 |
| Agent 调用（skill / `banyan`） | 只证明是该节点的本次运行 | 服务端固定 | 只能创建请求，不能执行 |
| 工具预授权（`--allowedTools`） | 会话开始前的通用授权，不针对具体业务动作 | 无 | 不是决定依据 |
| 逐次工具批准 | 授权框在节点终端内，由 Claude Code 处理；批准只能从 `PostToolUse` 推断，拒绝没有事件；节点 API 收到调用时无法得知这次调用是否经过逐次批准 | 授权框显示命令文本，但不绑定 Banyan 请求 | 不能独立关联人和业务动作 |

**WebAuthn：待测。** 原型未实现。无头浏览器可用 CDP 虚拟验证器跑通协议，但这项实验要测的是真实验证器的提示次数、耗时和取消率，虚拟验证器给不出这些数据；需在负责人的 Mac 与目标浏览器上执行。

## T0.8 上下文送入（为 AT-31 提供依据）

| 检查 | 结果 |
| --- | --- |
| 会话片段定位 | Claude Code 2.1.331 把对话写在 `$CLAUDE_CONFIG_DIR/projects/<目录名转写>/<会话标识>.jsonl`，每条有 `uuid`、`parentUuid`、`timestamp`。用 R-1 回执文字找到助手消息 `a02df191-…`（14:06:03），可取出摘录。格式为内部格式，无版本承诺；文件归节点用户，服务需另有读取权限 |
| 首次材料 | 材料存于服务端 `materials/r1/brief`（含约束、否决方案及原因、来源）。Agent 运行 `banyan material r1 brief`，节点 API 记录“material r1/brief read by node”，Agent 正确复述约束与否决理由。送达能确认到“节点的这次运行读取了该版本” |
| 后续更新 | B 输入框内有人的中文草稿时，工作台把“M-1 v2”放入待送队列；草稿不变，也没有向 PTY 写入。人提交自己的草稿时，`UserPromptSubmit` hook 返回 `additionalContext`，服务记录“handed M-1 v2”。会话记录中出现 `type: attachment`、`attachment.type: hook_additional_context` 的条目（`c9335d90-…`），同一文字出现在已发出的模型请求记录中 |
| Agent 对更新的处理 | Agent 发现随消息附带了 v2，但 `banyan material` 仍返回 v1，于是把 v2 当作未确认，没有据此修改。更新必须先写入材料存储，附带的提示只作通知 |
| 写入终端送入 | 未实测。PTY 只有一个输入流，人有草稿时写入会与草稿拼接，不宜采用 |

hook 交付只在下一次人提交消息时发生；节点空闲或暂停时一直排队。队列目前只在内存中，服务重启会丢失。
