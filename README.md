# Banyan

一个需求一棵会话树，每个节点都是一个独立、可持续交互的 Claude Code。你可以进入任一节点，照常对话、用工具、调用原生 subagent。Banyan 负责组织这些会话，帮助它们交接上下文、直接通信、同步方案变化和交回成果。

**第一版要让你在 Web 里做完一个真实需求。** 把多个仓库导入项目，在需求下开项目级 CC 讨论方案，或选一个仓库开 CC 写代码。你能在一页切换会话、查看状态，再回到原目录继续。接下来让 CC 直接交换依据和处理修订，再扩展到按需创建多层节点和跨分支协作。

| 想了解什么 | 从这里看 |
| --- | --- |
| 为什么做、用户怎样工作 | [产品需求](docs/product.md) |
| 现在先做什么、何时可以自用 | [开发优先级](docs/roadmap.md) |
| 怎样判断做成了 | [验收清单](docs/acceptance.md) |
| 启动第一阶段工作台 | [工作台说明](workbench/README.md) · [Claude Code 配置](docs/setup.md) |
| 跑原型、看 M0 的实测边界 | [运行原型](prototype/README.md) · [W-02 结论](docs/w02-report.md) |

目前：M0 原型验证了真实终端链路；第一阶段的工作台已经能走通“项目 → 仓库 → 需求 → 功能 worktree 里的真实 CC”，并与真实 Claude Code 核对过（[第一阶段核对记录](docs/acceptance.md#phase-1-record)）。最早的需求原稿和本次整理前的文档都可回查。[v0.1 原稿](docs/archive/agent-workbench-requirements-design-v0.1.md) · [整理前的 v0.8 文档快照](https://github.com/CIPFZ/banyan/tree/4640f5cd5f7d74a2005a150c99bf4b7461cc6f52/docs)

![Banyan 工作台概念图](assets/mockups/banyan-workbench-terminal-v1.png)

设计素材可从[正式图标](assets/brand/banyan-icon.png)和上图取得。旧交接包及其校验清单可从[同一提交的根目录](https://github.com/CIPFZ/banyan/tree/4640f5cd5f7d74a2005a150c99bf4b7461cc6f52)取回。
