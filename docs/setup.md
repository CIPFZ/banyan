# 在部署环境连接 Claude Code

先在服务所在机器新开的终端确认使用哪个程序。公司环境通过 tclaude 的已有认证运行；直接使用上游 Claude Code 的环境可配置 API Key。Banyan 沿用节点的模型选择。运行模型的凭据与工作台、节点的身份分别管理。

| 环境 | 启动前准备 | AT-37 验证 |
| --- | --- | --- |
| 公司 tclaude | 用 `tclaude --version` 确认包装器。通过 `tclaude daemon status` 检查守护进程，需要登录时运行 `tclaude login`。已登录的包装器使用自己的网关。 | `tclaude -p 'hello'` |
| 上游 Claude Code | 用 `claude --version` 确认程序。通过服务运行用户的 `ANTHROPIC_API_KEY` 或用户配置文件中的 `apiKeyHelper` 提供 Key。使用公司指定网关时同时设置 `ANTHROPIC_BASE_URL`。 | `claude -p 'hello'` |

收到正常回复后用 `echo $?` 确认退出码为 0。记录程序版本、配置方式和结果；不要记录凭据值或含 Key 片段的终端画面。交互模式首次运行时，由人在节点终端完成必要的确认。

第一阶段工作台默认启动 `tclaude`（找不到时用 `claude`），节点沿用这里的登录，启动方法见[工作台说明](../workbench/README.md)。复查 M0 原型的终端实测时，按[原型运行说明](../prototype/README.md)操作。

## 常见问题

- **找不到命令。** 用 `command -v tclaude` 和 `command -v claude` 分别检查；部署机可能只有前者。
- **包装器登录失败。** 检查当前运行用户的守护进程和登录状态。包装器路径与上游 CLI 路径使用的配置可能不同。
- **上游 CLI 报 Key 无效或未配置。** 确认运行服务的用户能取得该配置、Key 与网关匹配。用 `test -n "$ANTHROPIC_API_KEY" && echo set` 检查环境变量是否存在。使用 helper 时，核对 `~/.claude/settings.json` 或 `$CLAUDE_CONFIG_DIR/settings.json` 中的配置。
- **终端一直等待。** 检查网关连接及首次启动的工作目录信任提示。一次非交互回复仅证明模型调用可用，真实终端和工具交互另按 AT-19 验证。

[部署环境实测](../experiments/w02/evidence/2026-12-01-at37-setup.md) · [原版配置示例和排错表](https://github.com/CIPFZ/banyan/blob/4640f5cd5f7d74a2005a150c99bf4b7461cc6f52/docs/setup.md)
