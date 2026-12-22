# 新模型验证

2026-12-22 在本机真实 Claude Code（tclaude 0.1.10，Claude Code 2.1.303）上核对新模型里尚未确定的几件事。验证实例只监听 `127.0.0.1:7691`，数据目录和示例仓库都是临时的。

| 脚本 | 核对什么 | 记录 |
| --- | --- | --- |
| [probe-sendmessage.mjs](probe-sendmessage.mjs) | 向已退出的会话发 `SendMessage` 的结果，以及发送方钩子能看到什么 | [记录](evidence/20261222T065405-probe-sendmessage.json) |
| [probe-permission.mjs](probe-permission.mjs) | `--permission-mode default` 下调用 banyan MCP 工具是否需要人授权 | [记录](evidence/20261222T065849-probe-permission.json) |
| [probe-settings.mjs](probe-settings.mjs) | 在 settings 里预授权 banyan 工具，以及 `PreCompact` 钩子是否触发 | [记录](evidence/20261222T073148-probe-settings.json) |
| [probe-newmodel.mjs](probe-newmodel.mjs) | 新模型的服务端和工具在真实 Claude Code 上：负责人用 `open_session` 开会话，再用 `close_session` 结束它 | [记录](evidence/20261222T082143-probe-newmodel.json) |
| [probe-handoff.mjs](probe-handoff.mjs) | 真实 Claude Code 上：成员报告、负责人接替、旧名字待送达、新负责人收到并关闭成员 | [记录](evidence/20261222T090711-probe-handoff.json) |
| [probe-ui.mjs](probe-ui.mjs) | 真实浏览器：群视图、新建会话对话框、进入终端、刷新重开、回到群视图、归档需求 | [记录](evidence/20261222T092121-probe-ui.json) |
| [probe-resume.mjs](probe-resume.mjs) | 真实 Claude Code 上：负责人结束成员后用 `resume_session` 继续它，再发消息，成员在原对话里回答 | [记录](evidence/20261222T093814-probe-resume.json) |
| [selfuse.mjs](selfuse.mjs) | 自用：Banyan 自身的“清理旧兼容字段”，人只对负责人说一句需求，脚本只观察 | [记录](evidence/20261222T094723-selfuse.json) |
| [probe-ui-work.mjs](probe-ui-work.mjs) | 真实浏览器：会话的成果在卡片（已提交 1 · 未提交 1）和检查器（提交列表、未提交的文件）里，开启者按标题写出 | [记录](evidence/20261222T105435-probe-ui-work.json)，[卡片](evidence/20261222T105435-ui-work-card.png)，[检查器](evidence/20261222T105435-ui-work-inspector.png) |
| [selfuse.mjs](selfuse.mjs) + [selfuse3-task.json](selfuse3-task.json) | 第三次自用：`sessions` 工具带上成果；仓库登记了准备命令，检查新 worktree 的依赖和负责人是否轮询 | [记录](evidence/20261222T142334-selfuse.json) |
| [probe-tmux-restart.mjs](probe-tmux-restart.mjs) | `--holder tmux` 下，成员正在一轮中间时重启工作台：进程、状态、成员自己做完、汇报和消息簿 | [记录](evidence/20261222T144305-probe-tmux-restart.json) |
| [probe-tmux-terminal.mjs](probe-tmux-terminal.mjs) | 页面终端里的真实 Claude Code，tmux 持有：中文输入法、Shift+Enter、多行粘贴不提前提交、Esc 中断、长回复能否回滚；同一脚本在直接持有下跑一遍作对照 | [tmux](evidence/20261222T150727-probe-tmux-terminal.json)，[直接持有](evidence/20261222T150819-probe-tmux-terminal.json) |
| [probe-ui-acceptance.mjs](probe-ui-acceptance.mjs) | 页面上：待送达标记、在负责人卡片上请它交接、接替后旧负责人折叠、会话运行时归档先确认 | [记录](evidence/20261222T160428-probe-ui-acceptance.json) |
| [probe-bell.mjs](probe-bell.mjs) | 铃铛：一个会话提问时人在另一个会话里，计数、列表、“前往”、回答后清空 | [记录](evidence/20261222T160816-probe-bell.json) |
| [selfuse2.mjs](selfuse2.mjs) | 第二次自用：两层开会话、负责人接替、工作台重启放在同一个需求里；脚本只在这几处和授权提示上替人做事，并计数 | [记录](evidence/20261222T121050-selfuse2.json) |
| [probe-ui-lifecycle.mjs](probe-ui-lifecycle.mjs) | 真实浏览器：从菜单归档需求、在“已归档”里打开并恢复、从菜单删除并确认 | [记录](evidence/20261222T094159-probe-ui-lifecycle.json) |

## 结论

- 向已退出会话发 `SendMessage` 会失败，工具返回 `success:false`、`No agent named '…' is reachable.`；发送方的 `PreToolUse` 仍带 `to` 和 `message` 参数，`PostToolUse` 仍带失败的 `tool_response`。因此可以在钩子里把失败的发送记为待送达消息。
- `--permission-mode default` 下调用 `mcp__banyan__sessions` 会弹出工具授权框（`PermissionRequest`，summary 为 `mcp__banyan__sessions`），不会自动放行。在节点的 `settings.json` 里写 `permissions.allow: ["mcp__banyan__sessions"]` 后，工具直接执行，时间线只有 `PreToolUse` / `request` / `PostToolUse`，没有授权提示。
- 在节点的 `settings.json` 里注册 `PreCompact` 钩子后，终端执行 `/compact` 时收到 `PreCompact` 事件（`matched: true`）。
- 新模型在真实 Claude Code 2.1.303 上：负责人调用 `open_session` 建出带独立 worktree 和分支的会话（`baseCommit` 为仓库 HEAD，目录存在，状态 running）；随后调用 `close_session` 结束它，返回 `exited`，负责人仍在运行；两个调用都记为 `request` 事件，没有工具授权提示。
- 真实 Claude Code 2.1.303 上接替与消息：成员通过 `SendMessage` 向负责人报告，消息簿记为 delivered；负责人 `handoff_session` 后新负责人启动、旧负责人退出、旧名字别名生效；成员向旧名字发消息在 Claude Code 中失败，但被 Banyan 记为发给新负责人的 pending；新负责人下一次收到提示时拿到该消息（delivered）；新负责人可以 `close_session` 结束旧负责人开启的成员。七项检查全部成立。
- 启动方式修正：tclaude 0.1.10 下交互式会话通过命令行 `--` 直接给第一句话会显示 `Not logged in`；现在会话启动后由工作台把 brief 作为输入送进终端。新 worktree 的文件夹信任提示由工作台自动回答“是”，否则由另一个会话开的子会话会停在信任对话框。
- 真实浏览器走查：群视图、新建会话对话框、进入终端、刷新后回到同一会话、回到群视图、归档需求全部成立，页面没有错误。
- `resume_session`：成员被结束后，负责人让它接着原对话运行（新运行的 `resumedFrom` 指向上一次运行），随后发去的 `SendMessage` 在成员的原对话里被接收并回答，屏幕上保留了之前的对话。
- 自用（实例不带权限模式，即本机的 bypass）：人介入 0 次，用时 8.3 分钟。负责人调用 `repositories`、`open_session` 开成员，任务说明写了背景、清单、约束、怎样算完和汇报内容；成员提交 `30efcc7` 并汇报，把 `parentId` 标为“页面在读，先保留”；负责人在成员目录里复核、复跑 typecheck 和测试后，用 SendMessage 发回一轮补充（`treeLayout.ts` 改读 `openerId` 后删 `parentId`，删无人调用的 `worktreeInfo`/`worktreeSummary`）；成员提交 `6cf146b` 再汇报；负责人复跑后向人给出结论和有意保留的项。三条消息都记在消息簿里。另行复核：成员分支上 typecheck 通过、测试 19/19 通过。
- 第二次自用：15.7 分钟完成。负责人开成员；人请负责人交接，新负责人接位；成员提交 `399a55b` 后用 `open_session`（`base` 为它的提交）开只读审查会话；审查进行中重启工作台，四个会话全部结束。人在新负责人卡片上继续它并说“工作台重启过”，新负责人用 `sessions`/`messages` 看清情况、`resume_session` 继续成员，成员继续审查会话，审查意见（两处要改）回到成员，成员修正提交 `4e31cb1` 后向新负责人汇报。另行复核：typecheck 通过，测试 22/22 通过。这一轮特意用 `--permission-mode default` 启动工作台，所以另有 39 次授权由人批准（成员 29、负责人 9、审查 1）；工作台现在一律以 `bypassPermissions` 运行会话，不再接受 `--permission-mode`，不会出现授权。成员为跑测试软链了另一个检出的 `node_modules`；负责人等汇报时反复调用 `messages`/`sessions` 轮询。
- 这一轮之前有一次失败：负责人第一次在新目录启动时，工作台的信任提示自动回答（盲按“下 + 回车”）和脚本的按键交错，选中了“No, exit”，负责人退出。已改为只在确认选中“Yes”时回车，并加了测试。
- 第三次自用：4 分钟完成，人介入 0 次。仓库登记了准备命令（`cd workbench && npm ci … && npm --prefix web ci …`），成员的 worktree 先执行它（8 秒，成功）再启动，成员用的是自己目录里的 `node_modules`；负责人和成员等待时调用 `messages`/`sessions` 都是 0 次（第二次自用时负责人约 10 次）。成员提交 `9a08830` 并汇报，负责人看过全部改动、复跑 typecheck 和测试（25/25）后给人结论，合不合由人定。
- `--holder tmux` 下重启工作台（停 1.1 秒），成员正在一轮中间：重启后负责人和成员都是原来的进程、显示运行中；成员照常等完、提交 `slow done`、用 SendMessage 汇报，汇报记在消息簿里（重启之后）并叫醒了负责人；负责人回答了重启后的新提示。第一次跑时重启后成员的成果是空的：工作台只在页面连上或一轮结束时读成果，没有页面时也不定时读；改为启动时就读、没有页面也定时读，第二次跑全部成立。
- 改用 tmux 作默认之前对页面终端的验收（2026-12-22）。程序测试和浏览器里先后发现三处 tmux 和直接持有不一样，都已改：24 位颜色被 tmux 降成 256 色（`terminal-features RGB`）；滚出去的行进不了页面的回滚——tmux 用备用屏，而且一次滚多行时用 `CSI n S`，页面的终端不把这样滚掉的行留在回滚里（`smcup@:rmcup@:indn@`），工作台重新接上时再把 tmux 记下的历史补进屏幕；程序的复制请求（OSC 52）到不了页面——tmux 接下后报 `could not expand Ms`，Claude Code 知道自己在 tmux 里还会包上透传（`allow-passthrough on`，另经 `pane-set-clipboard` 钩子由工作台转给页面）。之后：复制粘贴按键检查（替身）13 项都成立（[记录](../clipboard/evidence/20261222T150448-keys.json)），真实 Claude Code 里拖选后剪贴板上有了（[记录](../clipboard/evidence/20261222T150610-in-claude-code.json)）；中文输入法、Shift+Enter、多行粘贴、Esc 中断都和直接持有一样成立。长回复回滚两种持有方式结果相同：Claude Code 2.1.303 的回复不留在终端的回滚里（150 行里 107 行回滚不到），不是 tmux 带来的。
- 页面验收（2026-12-22）：停掉的成员有一条发给它的消息时，卡片写“1 条待送达消息”；在负责人卡片上点“换新会话接替”、说明留空，负责人收到请求后自己写了交接总结并调用 `handoff_session`，新负责人在最上面，旧负责人折进“已退出 / 已接替”并写“已由新会话接替”；会话运行时归档，确认框写出“负责人还在运行”，确认后先结束再归档。截图里发现被接替的负责人卡片上还有“继续会话”，而页面的启动接口也没拦它——已改为服务端拒绝、页面不显示。
- 需求生命周期：归档后需求进入边栏“已归档”，打开后标题旁的按钮可恢复；删除经确认框完成，记录移出工作台。页面没有错误。

## 还没核对

- 旧名字别名转交、待送达消息交给接替后的负责人。
- 长消息在钩子中的完整性。
