# Banyan 验收清单

按[产品需求](product.md)和[开发优先级](roadmap.md)核对。验证记录和原始证据放在 `experiments/`，本页只列通过条件。

| 编号 | 场景 | 通过时可观察到的结果 |
| --- | --- | --- |
| AT-01 | 创建项目、登记仓库、创建需求并刷新重开 | 项目、仓库和需求都在；需求自动有入口负责人会话记录，第一次进入或发送消息时启动进程；人能进入终端对话；刷新或重启后回到原会话和目录 |
| AT-02 | 负责人开会话实现一个功能 | 新会话有独立 worktree 和分支，第一句是 brief；开启者记录正确；默认从开启者当前提交切出，显式 `base` 生效；未提交改动不会带过去；仓库登记了准备命令时，它先在新 worktree 里执行，会话随后启动并知道结果 |
| AT-03 | 任意形状的协作 | 负责人开多个成员、成员再开子会话、不同分支的会话直接互发消息，结构正常；结束开启者不影响被它开启的会话 |
| AT-04 | 结束和继续的权限 | Agent 能结束或继续自己的子孙会话，不能结束自己或其他分支的会话；人能操作任何会话；结束结果列出运行中的子孙和未提交改动；结束不连带结束子孙 |
| AT-05 | 数量与层级限制 | 超过同时运行成员数或开启层级时 `open_session` 被拒绝并说明原因；配置调高后可以继续 |
| AT-06 | 汇报和消息隔离 | 子会话默认向开启者汇报，不自动报给负责人；负责人看不到不属于它的对话；`messages` 只返回自己的收发和待送达消息；人能看整个需求 |
| AT-07 | 对方已退出时的消息 | 发给已退出会话的消息记为待送达并保留；对方恢复或启动后拿到这些消息，不重复投递；消息簿在重启后仍在 |
| AT-08 | 负责人接替 | 旧负责人总结并调用 `handoff_session`；新负责人以总结为第一句开始，成为入口负责人，继承旧负责人的子会话管理权限、名下消息线程和待送达消息；发给旧名字的消息交给新负责人；旧负责人只读且不能再继续 |
| AT-09 | 人触发接替 | 人在负责人卡片触发接替，旧负责人收到提示并完成交接；旧会话无法响应时人可自己写交接文本；普通子会话由开启者用新 brief 重开或按接替规则继承位置 |
| AT-10 | 任务说明和共享方案 | brief 作为第一句送达并只读显示，不版本化；共享方案写在仓库文件里，由 git 记录变化 |
| AT-11 | 成果与整合 | 各会话在自己的分支提交，人在卡片上看到已提交和未提交的数量，在检查器里看到起始提交之后的提交列表和未提交的文件（用中文写明新文件、已修改、已删除、已重命名等状态，暂存的另注明，暂存与未暂存都有时分别注明，路径照常显示）；合并与冲突由人或会话用 git 处理，没有交付记录对象 |
| AT-12 | 需求群视图 | 负责人置顶、成员平铺并显示开启者、状态和等待事项；已退出和已接替的旧会话折叠；有待送达消息的会话有标记；人能直接新建顶层会话；点击进入终端，离开不结束会话；铃铛汇总待人回应事项 |
| AT-13 | 归档、删除和重启 | 归档前列出运行中的会话并确认结束；归档后保留会话、消息和目录，可恢复；删除只处理记录，目录、worktree、分支和提交保留；服务重启后运行中的会话仍是原来的进程、接着运行（tmux 持有），已退出的会话显示真实状态并可继续；worktree 清理由人手动处理 |
| AT-14 | 真实使用 | 用一个真实需求完成上述主路径，再用 Banyan 自身的一项修改验证一次 |

## 核对记录（2026-12-22）

“程序”指 `workbench` 的 `npm test`（替身程序代替 Claude Code，共 30 项）；“真实”指用真实 Claude Code 2.1.303（tmux 持有、bypass 运行）在只听本机的验证实例上跑的脚本，记录在 [`experiments/new-model/`](../experiments/new-model/README.md)。

| 编号 | 结果 | 依据 |
| --- | --- | --- |
| AT-01 | 通过 | 程序：负责人记录随需求建立、首次启动才有进程；真实：浏览器里刷新回到同一会话和终端（[probe-ui](../experiments/new-model/evidence/20261222T092121-probe-ui.json)），工作台重启后会话照常运行（[probe-tmux-restart](../experiments/new-model/evidence/20261222T144305-probe-tmux-restart.json)） |
| AT-02 | 通过 | 程序：worktree 和分支、brief、开启者、默认与显式 `base`、开启者未提交的改动不带过去、准备命令；真实：负责人用 `open_session` 开会话（[probe-newmodel](../experiments/new-model/evidence/20261222T082143-probe-newmodel.json)），准备命令装好依赖（[第三次自用](../experiments/new-model/evidence/20261222T142334-selfuse.json)） |
| AT-03 | 通过 | 程序：多层开会话，结束开启者不影响它开的会话；真实：负责人 → 成员 → 审查会话，审查与成员、负责人与审查会话之间直接互发消息（[第二次自用](../experiments/new-model/evidence/20261222T121050-selfuse2.json)） |
| AT-04 | 通过 | 程序：子孙关系的权限、不能结束自己和别的分支、结果列出运行中的子孙和未提交改动、不连带结束；真实：结束和继续（[probe-newmodel](../experiments/new-model/evidence/20261222T082143-probe-newmodel.json)、[probe-resume](../experiments/new-model/evidence/20261222T093814-probe-resume.json)） |
| AT-05 | 通过（程序） | 超过同时运行数或层级时被拒绝并说明怎样调高；`--max-sessions`、`--max-depth` 调高后重启，同样的请求成功。没有用真实会话碰上限 |
| AT-06 | 通过 | 程序：`messages` 只返回自己收发的；真实：审查会话把结论发给开它的成员，不发给负责人（[第二次自用](../experiments/new-model/evidence/20261222T121050-selfuse2.json)） |
| AT-07 | 通过 | 程序：待送达、恢复后交给对方、不重复、消息簿在重启后仍在；真实：发给旧名字的消息待送达后交给新负责人（[probe-handoff](../experiments/new-model/evidence/20261222T090711-probe-handoff.json)） |
| AT-08 | 通过 | 程序与真实（[probe-handoff](../experiments/new-model/evidence/20261222T090711-probe-handoff.json)、[第二次自用](../experiments/new-model/evidence/20261222T121050-selfuse2.json)）：新负责人以总结开始、接管旧负责人开的会话、旧名字的消息转给它、旧负责人结束 |
| AT-09 | 通过 | 程序：请负责人交接、人自己写交接说明两条路，被接替的负责人不能再运行；真实：在负责人卡片上点“换新会话接替”留空，负责人自己总结并交接（[probe-ui-acceptance](../experiments/new-model/evidence/20261222T160428-probe-ui-acceptance.json)）。人自己写说明的那条路只有程序检查 |
| AT-10 | 通过 | brief 作为第一句送达（真实：各次自用），检查器里只读显示；共享方案由会话写进仓库文件，工作台不另设功能 |
| AT-11 | 通过 | 程序：成果的提交数、最近提交、未提交文件；真实：卡片和检查器显示成果（[probe-ui-work](../experiments/new-model/evidence/20261222T105435-probe-ui-work.json)），三次自用的成果都由人用 git 取回合入 |
| AT-12 | 通过 | 真实：负责人置顶、成员平铺、开启者、新建会话、进入终端、离开不结束（[probe-ui](../experiments/new-model/evidence/20261222T092121-probe-ui.json)），待送达标记、接替后旧负责人折叠为“已由新会话接替”（[probe-ui-acceptance](../experiments/new-model/evidence/20261222T160428-probe-ui-acceptance.json)）；一个会话用 AskUserQuestion 提问而人在另一个会话里时，铃铛报“待处理，1 项”、人不被带走，列表写出问题，“前往”进入提问的会话，回答后铃铛清空（[probe-bell](../experiments/new-model/evidence/20261222T160816-probe-bell.json)） |
| AT-13 | 通过 | 程序：会话运行时不能归档、归档保留会话、删除只移记录而 worktree 和分支留下；真实：归档前确认框列出运行中的会话并先结束（[probe-ui-acceptance](../experiments/new-model/evidence/20261222T160428-probe-ui-acceptance.json)）、归档恢复删除（[probe-ui-lifecycle](../experiments/new-model/evidence/20261222T094159-probe-ui-lifecycle.json)）、重启后会话照常运行（[probe-tmux-restart](../experiments/new-model/evidence/20261222T144305-probe-tmux-restart.json)） |
| AT-14 | 通过 | Banyan 自身的三项修改都在工作台里由会话做完，人只说需求（[第一次](../experiments/new-model/evidence/20261222T094723-selfuse.json)、[第二次](../experiments/new-model/evidence/20261222T121050-selfuse2.json)、[第三次](../experiments/new-model/evidence/20261222T142334-selfuse.json)）。还没有用负责人自己的真实需求试过 |
