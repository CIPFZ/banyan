# Claude Code 配置说明（API Key）

适用基线为[需求与方案 v0.8](requirements-design-v0.8.md#81-运行工具的边界)，整理于 2026-12-01，2026-12-02 按负责人确认修订（北京时间）。

**公司内开发环境使用 tclaude，它就是 Claude Code，直接使用即可，不需要另配 API Key**（[第 3 节](#tclaude)）。没有 tclaude、直接使用上游 Claude Code 时，按第 2 节配置 API Key。两种情况都按[第 4 节](#verify)验证，结果即 [AT-37](acceptance.md) 的证据。

**本页及任何记录中都不出现 Key 的值。** 只写变量名或配置项名称。检查 Key 是否存在时用 `test -n "$ANTHROPIC_API_KEY" && echo set`，不要执行 `env`、`printenv`、`set` 或 `echo $ANTHROPIC_API_KEY`，也不要把含 Key 的命令留在 shell 历史里。

## 1. 先确认实际运行的是哪个程序

```sh
command -v claude tclaude
claude --version
```

| `claude --version` 输出 | 含义 | 继续看 |
| --- | --- | --- |
| 只有一行 `x.y.z (Claude Code)` | 上游 Claude Code | [第 2 节](#api-key) |
| 先显示 `@tencent/tclaude …`，再显示 `@anthropic-ai/claude-code …` | tclaude 包装器 | [第 3 节](#tclaude) |
| `command not found` | 未安装或不在 `PATH` 中 | [第 5 节](#errors) |

2026-12-01 实测的包装器为 `@tencent/tclaude 0.1.12`（上游 Claude Code 2.1.331）。`tclaude --help` 显示的是包装器帮助；上游帮助要用 `tclaude -- -h`。

<a id="api-key"></a>

## 2. 设置 API Key

两种方式任选其一。**推荐 `apiKeyHelper`**：交互模式下不会弹出带 Key 片段的确认框（见 2.3）。

### 2.1 `apiKeyHelper`（推荐）

在 Claude Code 的用户设置文件中加入 `apiKeyHelper`，值是一条输出 Key 的命令。设置文件位置：

- 默认：`~/.claude/settings.json`；
- 设置了 `CLAUDE_CONFIG_DIR` 时：`$CLAUDE_CONFIG_DIR/settings.json`。

macOS 上可以把 Key 存进钥匙串，由 helper 读取：

```sh
# 交互输入 Key，不出现在命令行和 shell 历史中
security add-generic-password -a "$USER" -s banyan-claude-api-key -w
```

```json
{
  "apiKeyHelper": "security find-generic-password -a \"$USER\" -s banyan-claude-api-key -w"
}
```

Linux 上可改为读取权限为 `0600` 的本人文件，例如 `"apiKeyHelper": "cat ~/.config/banyan/claude-api-key"`。

helper 在非交互 shell 中执行。钥匙串首次被读取时，macOS 可能弹窗请求授权；请选“始终允许”，否则每次启动都会卡在弹窗上。

### 2.2 环境变量 `ANTHROPIC_API_KEY`

在 shell 启动文件（macOS 默认 `~/.zshrc`）中导出 `ANTHROPIC_API_KEY`。建议同样从钥匙串取值，避免把 Key 明文写入启动文件：

```sh
export ANTHROPIC_API_KEY="$(security find-generic-password -a "$USER" -s banyan-claude-api-key -w)"
```

### 2.3 交互模式首次读取 Key 的确认框

用环境变量时，交互式 `claude` 首次启动会显示：

```text
Detected a custom API key in your environment
ANTHROPIC_API_KEY: sk-ant-...<Key 末尾若干字符>
Do you want to use this API key?
  Yes
❯ No (recommended)
```

- 默认选项是 **No**。直接按回车会转入登录方式选择和浏览器 OAuth 页面，这不是 Banyan 采用的方式。请用方向键选 **Yes** 再回车。
- 该确认框会把 **Key 的末尾字符显示在终端里**。终端录屏、回放缓存或截图都会带上这段内容，不要作为证据保存。
- 选择结果记在用户配置文件 `.claude.json`（位于 `~` 或 `$CLAUDE_CONFIG_DIR`）中，同一 Key 以后不再询问；选错后可在 `/config` 的 “Use custom API key” 开关中更改。该文件因此含有 Key 片段，不要提交或分享。
- `claude -p` 非交互模式不询问，有 Key 即使用。
- 用 `apiKeyHelper` 时不出现此确认框（2026-12-01 用无效占位值实测）。

确认框之后，全新配置目录下还会依次出现主题选择、安全提示和工作目录信任确认。信任确认的默认选项是 “No, exit”，选 “Yes, I trust this folder” 才会进入会话。这些选择由人在终端里作出，Banyan 不代答。

### 2.4 网关地址（需要时）

直连 Anthropic API 时不需要设置。经公司网关或代理访问时设置 `ANTHROPIC_BASE_URL`，例如：

```sh
export ANTHROPIC_BASE_URL="https://<网关地址>"
```

网关要求 `Authorization: Bearer` 形式的令牌时，用 `ANTHROPIC_AUTH_TOKEN` 代替 `ANTHROPIC_API_KEY`；具体以网关的接入说明为准。Claude Code 选用凭据的顺序是 `ANTHROPIC_AUTH_TOKEN` 优先于 `ANTHROPIC_API_KEY`，后者又优先于 `apiKeyHelper`；同时设置多项时，以优先者为准（[官方说明](https://code.claude.com/docs/en/iam#authentication-precedence)）。

<a id="tclaude"></a>

## 3. tclaude 包装器的额外要求

2026-12-01 在 Linux 开发机上实测 tclaude 0.1.12：

- 包装器运行一个本机网关守护进程（`tclaude daemon status` 显示 `Daemon running at http://127.0.0.1:<端口>`），并在每次启动上游 Claude Code 时注入一份临时设置，其中的 `ANTHROPIC_BASE_URL` 指向该守护进程，`ANTHROPIC_AUTH_TOKEN` 是包装器自己的本地令牌。真正的上游凭据由守护进程在 `tclaude login` 后持有。
- 因为 `ANTHROPIC_AUTH_TOKEN` 优先，**经 tclaude 启动时，自己设置的 `ANTHROPIC_API_KEY` 不起作用**：用无效占位值设置该变量后，`tclaude -p hello` 仍经守护进程正常回复。`apiKeyHelper` 按同一优先级也会被覆盖（未单独实测）。
- 包装器的配置目录是 `~/.tclaude`（启动时设置 `CLAUDE_CONFIG_DIR`），与上游默认的 `~/.claude` 不同。
- 在新的用户目录首次运行时，包装器会先下载约 400 MB 的上游运行文件，期间终端没有输出，看起来像卡住。
- 守护进程未登录时，此前在 macOS 上观察到 `Sign-in didn't finish.`；在受限的 Agent 会话中观察到 `daemon I/O: Operation not permitted`。

**使用方式（负责人 2026-12-02 确认）：** 在 tclaude 环境中把 `tclaude` 当作 `claude` 使用，凭据由包装器的登录和守护进程负责，不再另设 API Key；设置了也不会生效。Banyan 节点以 `tclaude` 作为启动命令即可。守护进程未运行或未登录时，执行 `tclaude daemon status`、`tclaude login`。

只有在没有 tclaude 的环境中，才直接运行上游 Claude Code 并按第 2 节配置 Key。包装器自带的上游文件在 `~/.tclaude/runtime/claude-code-<版本>/claude`，单独运行它时默认配置目录是 `~/.claude`，与包装器的 `~/.tclaude` 分开。

<a id="verify"></a>

## 4. 验证（AT-37）

**新开**一个普通终端窗口，不要在另一个 Claude Code 会话或其终端里执行：外层会话的 `ANTHROPIC_*`、`CLAUDE_*` 变量会被继承，改变实际使用的凭据。

```sh
# tclaude 环境
tclaude --version
tclaude -p 'hello'; echo "exit=$?"

# 上游 Claude Code + API Key
claude --version
test -n "$ANTHROPIC_API_KEY" && echo "ANTHROPIC_API_KEY: set"   # 用 apiKeyHelper 时此行无输出属正常
claude -p 'hello'; echo "exit=$?"
```

通过条件：有正常回复，最后一行为 `exit=0`。证据只记录命令、程序版本、所用方式（环境变量或 `apiKeyHelper`、是否设置网关地址）和结果；不要粘贴 `env` 输出或 Key 的任何片段。

该检查只证明 Key 与网络可用。交互模式下的确认框和信任确认在节点终端接入时处理（AT-19）。

<a id="errors"></a>

## 5. 常见报错与检查项

“实测”一栏表示 2026-12-01 在 Linux 开发机上用无效占位值复现过；其余来自此前 macOS 记录或文档推断。

| 现象 | 实测 | 常见原因 | 检查项 |
| --- | --- | --- | --- |
| `command not found: claude` | 是 | 未安装，或只装了 `tclaude` | `command -v claude tclaude`；包装器环境下命令名可能是 `tclaude` |
| `Not logged in · Please run /login`，退出码 1 | 是 | 进程没拿到任何凭据：变量未导出到新终端，或设置写在了另一个配置目录 | 新终端里 `test -n "$ANTHROPIC_API_KEY" && echo set`；确认设置文件位于 `~/.claude/` 或 `$CLAUDE_CONFIG_DIR/` |
| `Invalid API key · Fix external API key`，退出码 1 | 是 | 环境变量中的 Key 错误、已吊销，或属于另一个端点 | 重新从控制台复制 Key；有网关时核对 Key 与 `ANTHROPIC_BASE_URL` 匹配 |
| 长时间无输出，几分钟后才失败 | 是 | `apiKeyHelper` 返回了无效 Key：Claude Code 对 401 最多重试 10 次。helper 本身出错、超时或无输出时则报 `Your apiKeyHelper script is failing` | 单独执行 helper 命令，只看退出码和输出长度（`<命令> \| wc -c`）；加 `--debug-file /tmp/claude-debug.log` 后搜索 `API error` |
| 长时间无输出（网关不可达） | 是 | `ANTHROPIC_BASE_URL` 写错或网关未启动，连接失败后持续重试 | `curl -sS -o /dev/null -w '%{http_code}\n' "$ANTHROPIC_BASE_URL"` 只看状态码 |
| 交互模式进入登录方式选择或浏览器 OAuth 页 | 是 | 在 Key 确认框中按了默认的 No | 见 2.3；或改用 `apiKeyHelper` |
| 交互模式提示 “didn't start because this folder isn't trusted” | 是 | 信任确认选了默认的 “No, exit” | 重新启动并选 “Yes, I trust this folder” |
| 设置了 Key，`tclaude` 仍走包装器账号 | 是 | 包装器注入的 `ANTHROPIC_AUTH_TOKEN` 优先，属正常 | tclaude 环境不需要 Key，见第 3 节 |
| 包装器首次运行长时间无输出 | 是 | 正在下载上游运行文件 | 等待完成；查看 `~/.tclaude/logs/` |
| `Sign-in didn't finish.`，退出码 1 | 否（早期记录） | tclaude 守护进程未登录 | 执行 `tclaude login`，再 `tclaude daemon status` |
| `daemon I/O: Operation not permitted` | 否（早期记录） | 当前会话受沙箱限制，无法访问包装器守护进程 | 改到不受限的终端执行，不据此推断产品能力 |
| 长时间无输出，最终正常回复 | 是 | 网关排队或延迟（2026-12-02 实测首次回复 70～200 秒） | 稍等；用 `--debug-file` 查看是否在重试 |

排查时可以用 `--debug-file <路径>` 输出调试日志。实测中用作占位的 Key 未出现在调试日志里，但日志仍可能含请求标识、路径等信息，不要整份附入证据。
