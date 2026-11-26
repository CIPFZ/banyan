# Banyan

以人为核心的项目级多 Agent 协作工作台。

**一个需求一棵独立的会话树；在可视化工作台管理全局，在 Claude Code 终端里与每个 Agent 工作。**

![Banyan 图标](assets/brand/banyan-icon.png)

## 当前状态

- 已完成：需求与协作规则整理、项目命名、图标选择、交互方向及效果图确认。
- 尚未完成：应用代码、真实 Claude Code 接入验证、运行与恢复、上下文及交付机制。
- 开发目录：`/Users/tonyny/works/banyan`。
- 文档当前基线为 v0.2；v0.1 和早期视觉草稿单独归档。效果图是设计示例，不是运行截图。

## 从这里开始

| 资料 | 用途 |
| --- | --- |
| [需求与方案 v0.2](docs/requirements-design-v0.2.md) | 当前产品基线、功能需求、优先级、验收与自用路线 |
| [交互形式决策](docs/interaction-design.md) | 本地 Web、节点终端、周边上下文面板及生命周期边界 |
| [开发交接](docs/development-handoff.md) | 已完成事项、下一步验证范围、环境快照和未决问题 |
| [素材索引](docs/assets.md) | 正式图标、最新版效果图与历史草稿 |
| [Agent 工作约定](AGENTS.md) | 后续开发应遵守的产品边界 |
| [原始需求文档 v0.1](docs/archive/agent-workbench-requirements-design-v0.1.md) | 保留最初需求和优先级原稿 |

## 已确认的界面方向

![Banyan 终端工作台](assets/mockups/banyan-workbench-terminal-v1.png)

需求导航、会话树、Claude Code 终端、上下文与成果面板组成默认工作区。终端作为长期默认工作入口。

## 开发顺序

先完成 W-02：验证真实 Claude Code 终端接入及会话控制边界；再逐步实现需求树、节点终端、精选上下文、人工交付与基本恢复。最小版本可用后，使用已验证版本组织 Banyan 自身的后续研发。

具体顺序和验收以需求文档第 9～11 节为准。此目录资料整理不表示已选择技术栈、完成应用实现或执行任何发布。
