# 开发优先级

按[产品需求](product.md)的新模型重构工作台。旧模型的功能、交付、版本和记录体系不再实现；现有 `workbench/` 代码作为重构起点，终端链路、访问控制和部分界面可沿用。

## 1. 已核对的事实

2026-12-22 在本机真实 Claude Code（tclaude 0.1.10，Claude Code 2.1.303）上核对，脚本和记录在 [`experiments/new-model/`](../experiments/new-model/README.md)：

- **向已退出会话发 `SendMessage`**：工具返回 `success:false` 和 `No agent named '…' is reachable.`；发送方钩子仍有 `PreToolUse`（带 `to`、`message` 参数）和 `PostToolUse`（带失败的 `tool_response`）。Banyan 可以据此把消息记为“待送达”，对方恢复或启动时再交给它。
- **默认权限模式下的 MCP 工具**：`--permission-mode default` 下调用 `mcp__banyan__sessions` 会弹出工具授权，等待人选择，不是自动放行。在会话的 `--settings` 里写 `permissions.allow: ["mcp__banyan__sessions"]` 后，工具直接执行，不再弹授权。
- **上下文压缩钩子**：注册 `PreCompact` 后，执行 `/compact` 时钩子收到 `PreCompact` 事件（`matched: true`），可以用来在卡片上显示压缩次数。

尚未核对：旧名字别名和待送达消息交给新负责人（待实现后验证）；长消息在钩子中的完整性。

## 2. 按新模型重构工作台

当前状态（2026-12-22）：服务端最小闭环已完成——新数据模型、`open_session`/`close_session`/`resume_session`/`sessions`/`repositories`/`messages`/`handoff_session`、worktree 与 base 规则、消息簿和待送达、接替继承、群视图页面；程序测试 19 项通过，真实 Claude Code 已核对开会话、结束会话、继续会话、成员报告、负责人接替、旧名字待送达和新负责人接管，真实浏览器走查了群视图、新建会话、终端、刷新，以及需求的归档、恢复和删除（见 [`experiments/new-model/`](../experiments/new-model/README.md)）。

- **数据**：项目、仓库、需求、会话（名称、标题、开启者、接替关系、仓库、worktree、分支、状态）和需求消息簿；不再有功能、任务书版本、交付记录。
- **工具**：`open_session`、`close_session`、`resume_session`、`sessions`、`repositories`、`messages`、`handoff_session`；消息使用 Claude Code 的 `SendMessage`。
- **会话**：worktree 和分支按 `base` 规则创建；结束和继续的权限按子孙关系判断；数量与层级上限可配置。
- **消息簿**：钩子记录收发和待送达；恢复或启动时注入积压；按参与者查询。
- **接替**：负责人自接替、位置和子孙权限继承、旧名字别名、旧会话只读。
- **界面**：项目管理；需求群视图（负责人置顶、成员平铺、状态、待人回应、最近动态、折叠已退出和已接替）；单会话终端。

## 3. 真实使用验证

用一个真实需求走完：人建需求并与负责人讨论；负责人拆任务、开实现和验证会话；子会话自行再开子会话；结果沿开启关系汇报；负责人接替一次；重开工作台后消息、会话和目录都在。

第一次自用（2026-12-22）：Banyan 自身的“清理旧兼容字段”。人只对负责人说了一句需求，之后没有介入，8 分钟完成：负责人自己写任务说明开成员会话，成员提交并汇报，负责人复核后发回一轮补充（删 `parentId` 和两处无人调用的旧函数），成员再提交，负责人复跑检查后向人给出结论。

第二次自用（2026-12-22）：检查器“成果”里未提交文件从 porcelain 状态码改成中文状态，同一个需求里依次经历了两层开会话（成员提交后自己开只读审查会话）、负责人接替、工作台重启。15.7 分钟完成，成员按审查意见修正后提交，测试 22/22 通过。人做的事：说出需求、请负责人交接、重启后在新负责人卡片上点“继续会话”并说一句“工作台重启过”。（这次特意用 `--permission-mode default` 启动，另外批准了 39 次授权；实际使用时会话沿用本机的 bypass 设置，不会出现授权，第一次自用就是 0 次。）重启后由新负责人自己用 `sessions`、`messages` 看清情况，继续成员，成员继续审查会话，事情接着做完。两次的记录见 [`experiments/new-model/`](../experiments/new-model/README.md)。

两次自用暴露、还没解决的缺口：

- **新 worktree 没有依赖**：成员为了跑测试，找到并软链了另一个检出（`/dev-data/banyan`）的 `node_modules`，跨出了自己的目录。需要仓库级的“准备命令”（建 worktree 后自动执行，如 `npm ci`）。
- **重启工作台会结束全部会话**（直接持有终端时）：要人继续负责人并说明一句，之后由会话自己恢复。
- **负责人等汇报时轮询**：反复调用 `messages`、`sessions`（约 10 次），而不是等 `SendMessage` 叫醒它；工具说明可以写明不用轮询。
- **成果的取回和合并仍靠人用 git 手做**；卡片和检查器已经能看到每个会话起始提交之后的提交和未提交改动。

已修：工作台回答文件夹信任提示原来是盲按“下 + 回车”，人同时按键时会选中“No, exit”把会话关掉（第二次自用的第一轮就这样失败）；现在只在确认选中“Yes”时才回车。

## 以后

worktree 清理界面、节点隔离、跨需求消息、会话空闲回收和成本控制。
