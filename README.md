# Banyan

以人为核心的项目级多 Agent 协作工作台。

**一个需求一棵独立的会话树；在可视化工作台管理全局，在 Claude Code 终端里与每个 Agent 工作。**

![Banyan 图标](assets/brand/banyan-icon.png)

## 当前状态

- 已完成：需求与协作规则整理、项目命名、图标选择、交互方向及效果图确认。
- M0 已执行：[配置说明](docs/setup.md)、`prototype/` 验证原型及 [W-02 报告](docs/w02-report.md)。等待负责人完成 AT-37 验证并作出决策点 D1 的决定。
- 尚未完成：正式应用代码、上下文及交付机制。
- 开发目录：`/Users/tonyny/works/banyan`。
- 当前需求基线为 v0.8。M0、M1 已拆成可运行的小阶段，任务与出口见开发路线图。Claude Code 统一使用 API Key 配置。效果图展示目标体验。

## 从这里开始

| 资料 | 用途 |
| --- | --- |
| [需求与方案 v0.8](docs/requirements-design-v0.8.md) | 当前基线。第 4 节说明人的决定和操作请求，第 8.1、8.2 节说明 API Key 与凭据边界，第 9 节定义阶段 |
| [开发路线图](docs/roadmap.md) | 各阶段的任务、出口、决策点和场景归属 |
| [验收清单](docs/acceptance.md) | 按 AT 编号核对阶段和通过条件 |
| [Claude Code 配置说明](docs/setup.md) | API Key 的设置位置、网关地址、tclaude 包装器的差异与常见报错（AT-37） |
| [交互形式决策](docs/interaction-design.md) | 本地 Web、节点终端、周边上下文面板及生命周期边界 |
| [开发交接](docs/development-handoff.md) | 已完成事项、下一步验证范围、环境快照和未决问题 |
| [W-02 报告](docs/w02-report.md) | M0 结论：各场景结果、剩余限制、技术栈建议与待决定事项 |
| [W-02 实验记录](docs/w02-credential-isolation.md) · [第二轮运行说明](experiments/w02/README.md) | 已测环境、结果、放行依据及普通终端的复跑入口 |
| [素材索引](docs/assets.md) | 正式图标、最新版效果图与历史草稿 |
| [Agent 工作约定](AGENTS.md) | 后续开发应遵守的产品边界 |
| [上一版需求 v0.7](docs/archive/requirements-design-v0.7.md) · [当版验收清单](docs/archive/acceptance-v0.7.md) | 节点凭据、操作请求、AT-27 放行条件与 WebAuthn 实验 |
| [历史需求 v0.6](docs/archive/requirements-design-v0.6.md) · [当版验收清单](docs/archive/acceptance-v0.6.md) | W-09 进入条件、终端回执与定向共享 |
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

按[开发路线图](docs/roadmap.md)推进：M0 先交付 API Key 配置说明并以 `claude -p 'hello'` 验证，再搭本地 Web 原型完成 W-02 实验；负责人决定正式技术栈后进入 M1a、M1b；M1b 出口后开展 W-09 首次自用，随后完成 M1c 与 M1 正式验收，再用稳定版本组织后续研发。

阶段定义见[需求与方案第 9 节](docs/requirements-design-v0.8.md#development-order)。场景的阶段与通过条件以[验收清单](docs/acceptance.md)为准，AT-37 用于 M0 配置验证，AT-36 用于进入 W-09，AT-12 用于验收其真实成果。
