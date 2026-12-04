# Banyan W-02 原型

W-02 验证原型，使用 Node + TypeScript、node-pty、xterm.js 和 WebSocket。这里的运行步骤用于复现原型；原型保留原样，供复查 W-02 的实验。

第一阶段的可用工作台在 [`workbench/`](../workbench/README.md)：它沿用这里验证过的终端链路，加入了项目、仓库、需求和功能 worktree 的管理。正式驱动与技术栈的选型见[开发路线图](../docs/roadmap.md)。

## 运行

```sh
cd prototype
npm install
npm run build
node dist/src/server.js --claude tclaude --holder direct    # 上游 CLI 使用 --claude claude
```

服务只监听 `127.0.0.1`（默认端口 7680）。启动后把一次性登录链接写入运行目录（默认 `~/.banyan-proto/run-<端口>/login-url`，权限 `0600`），在本机浏览器打开该链接即可。链接使用一次后自动换新。

| 参数 | 作用 |
| --- | --- |
| `--claude <命令>` | 节点启动的程序，例如 `claude`、`tclaude` 或上游程序的绝对路径 |
| `--holder direct\|tmux` | PTY 由服务进程直接持有，或由独立的 tmux 服务器持有（T0.5） |
| `--pass-env A,B` | 额外传给节点的环境变量**名称**，例如 `ANTHROPIC_API_KEY,ANTHROPIC_BASE_URL`。其他变量一律不继承 |
| `--permission-mode <模式>` | 传给 Claude Code 的 `--permission-mode`。只用于收紧实验设置，不放宽 |
| `--workspace <目录>` | 两个节点的工作目录所在位置（`node-a`、`node-b`） |
| `--runtime <目录>` | 运行记录、hook 套接字和登录链接所在目录（`0700`） |
| `--auto-start` | 启动服务后立即为两个节点各开一次运行 |

## 已实现的验证能力

- 工作台认证：一次性登录令牌换取会话令牌。会话令牌存在 `localStorage` 中，HTTP 请求用 `Authorization` 头携带，WebSocket 用子协议携带。不用 Cookie，原因是 Cookie 不区分端口，本机其他端口上的网页服务也会收到。
- 每个 HTTP API 请求和每次 WebSocket 握手都先校验 `Host`、`Origin` 和会话，未通过的在读取数据或触发操作前拒绝。静态页面只校验 `Host`，不含任何记录。
- 节点 A、B 各在自己的目录运行真实 `claude`。每次运行都用 `--session-id` 指定会话标识，并经 `--settings` 注入 hook。
- hook 经节点自己的 Unix 套接字把事件送回服务，服务核对会话标识与运行标识。
- 服务端为每个节点保留一份内存中的屏幕镜像（`@xterm/headless`），断线重连时重放，**不写盘**。
- 后台提示：节点出现工具授权或澄清提问时，页面顶部显示提示，可直达对应节点，不抢焦点。
- 停止方式：Esc、Ctrl+C、SIGINT、SIGTERM、SIGKILL，以及结束整个运行（tmux 下为 `kill-session`）。

## 测试

```sh
npm run typecheck
npm test
```

服务测试用回显脚本覆盖 PTY 和访问控制；记录测试验证节点材料范围、交付请求、重试和记录完整性。真实 Claude Code 的接入结论和限制见 [W-02 报告](../docs/w02-report.md)。
