# Banyan

一个需求一棵会话树，每个节点都是一个独立、可持续交互的 Claude Code。你可以进入任一节点，照常对话、用工具、调用原生 subagent。Banyan 负责组织这些会话，帮助它们交接上下文、直接通信、同步方案变化和交回成果。

**第一次自用**要在同一仓库改完一个小功能。参与的 CC 根据框架提供的节点工作和方案引用选择协作对象，直接交换证据。子方案修订后，引用它的项目 CC 能说清变化。你在项目入口核对改动和验证结果，决定是否采用。重开工作台还能找到这次交付。

| 想了解什么 | 从这里看 |
| --- | --- |
| 为什么做、用户怎样工作 | [产品需求](docs/product.md) |
| 现在先做什么、何时可以自用 | [开发优先级](docs/roadmap.md) |
| 怎样判断做成了 | [验收清单](docs/acceptance.md) |
| 跑已有原型、看实测边界 | [运行原型](prototype/README.md) · [W-02 结论](docs/w02-report.md) · [Claude Code 配置](docs/setup.md) |

目前完成了 M0 原型验证。首次自用仍待完成。最早的需求原稿和本次整理前的文档都可回查。[v0.1 原稿](docs/archive/agent-workbench-requirements-design-v0.1.md) · [整理前的 v0.8 文档快照](https://github.com/CIPFZ/banyan/tree/4640f5cd5f7d74a2005a150c99bf4b7461cc6f52/docs)

![Banyan 工作台概念图](assets/mockups/banyan-workbench-terminal-v1.png)

设计素材可从[正式图标](assets/brand/banyan-icon.png)和上图取得。旧交接包及其校验清单可从[同一提交的根目录](https://github.com/CIPFZ/banyan/tree/4640f5cd5f7d74a2005a150c99bf4b7461cc6f52)取回。
