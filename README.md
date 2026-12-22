# Banyan

一个需求是一个群。人只和入口的负责人会话打交道，负责人和成员会话自行拆分任务、开会话、通信和交接。每个会话都是一个独立、可持续交互的真实 Claude Code 进程；需要写代码的会话有自己的 git worktree 和分支。

人可以在 Web 上查看整个需求里有哪些会话、各自状态和谁在等自己，点进任一终端接手。

| 想了解什么 | 从这里看 |
| --- | --- |
| 产品模型和约定 | [产品需求](docs/product.md) |
| 当前要做什么、先验证什么 | [开发优先级](docs/roadmap.md) |
| 怎样判断做成了 | [验收清单](docs/acceptance.md) |
| Claude Code 配置 | [部署环境配置](docs/setup.md) |

工作台代码在 [`workbench/`](workbench/README.md)，将按新模型重构；终端链路和部分实现可沿用。
