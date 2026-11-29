# Banyan

以人为核心的项目级多 Agent 协作工作台。

**一个需求一棵独立的会话树；在可视化工作台管理全局，在 Claude Code 终端里与每个 Agent 工作。**

![Banyan 图标](assets/brand/banyan-icon.png)

## 当前状态

- 已完成：需求与协作规则整理、项目命名、图标选择、交互方向及效果图确认。
- 尚未完成：应用代码、真实 Claude Code 接入验证、运行与恢复、上下文及交付机制。
- 开发目录：`/Users/tonyny/works/banyan`。
- 当前需求基线为 v0.7。首次自用采用一个需求、一个仓库、一个写入会话；正式 M1 按完整清单验收。效果图展示目标体验。

## 从这里开始

| 资料 | 用途 |
| --- | --- |
| [需求与方案 v0.7](docs/requirements-design-v0.7.md) | 当前基线。第 4 节说明人的决定和操作请求，第 8.2 节区分工作台与节点凭据，第 9.5 节列出首次自用条件 |
| [验收清单](docs/acceptance.md) | 按 AT 编号核对阶段和通过条件 |
| [交互形式决策](docs/interaction-design.md) | 本地 Web、节点终端、周边上下文面板及生命周期边界 |
| [开发交接](docs/development-handoff.md) | 已完成事项、下一步验证范围、环境快照和未决问题 |
| [W-02 实验记录](docs/w02-credential-isolation.md) · [第二轮运行说明](experiments/w02/README.md) | 已测环境、结果、放行依据及普通终端的复跑入口 |
| [素材索引](docs/assets.md) | 正式图标、最新版效果图与历史草稿 |
| [Agent 工作约定](AGENTS.md) | 后续开发应遵守的产品边界 |
| [上一版需求 v0.6](docs/archive/requirements-design-v0.6.md) · [当版验收清单](docs/archive/acceptance-v0.6.md) | W-09 进入条件、终端回执与定向共享 |
| [历史需求 v0.5](docs/archive/requirements-design-v0.5.md) · [当版验收清单](docs/archive/acceptance-v0.5.md) | 决定者与执行者、独立验收清单 |
| [历史需求 v0.4](docs/archive/requirements-design-v0.4.md) | 首次自用的范围与本地终端访问边界 |
| [历史需求 v0.3](docs/archive/requirements-design-v0.3.md) | 节点操作、交付版本、来源与接续的设计依据 |
| [历史需求 v0.2](docs/archive/requirements-design-v0.2.md) | 终端工作台与自用路线的早期基线 |
| [原始需求文档 v0.1](docs/archive/agent-workbench-requirements-design-v0.1.md) | 保留最初需求和优先级原稿 |

根目录的 `banyan-project-materials.zip` 与 `materials-manifest.json` 保存 v0.2 交接时的资料与校验值。清单路径对应压缩包内的原始目录。

## 已确认的界面方向

![Banyan 终端工作台](assets/mockups/banyan-workbench-terminal-v1.png)

需求导航、会话树、Claude Code 终端、上下文与成果面板组成默认工作区。终端作为长期默认工作入口。

## 开发顺序

先用 W-02 验证真实 Claude Code 终端、本机访问控制，以及人在一个节点输入时如何发现另一个节点正在等待授权。单仓库路径就绪后开展 W-09，留下自身代码修改、交付、整合和人工验收证据。正式 M1 验收后，用稳定版本组织后续研发。

开发顺序与自用路线见[需求与方案第 9～11 节](docs/requirements-design-v0.7.md#development-order)。场景的阶段与通过条件以[验收清单](docs/acceptance.md)为准，AT-36 用于进入 W-09，AT-12 用于验收其真实成果。
