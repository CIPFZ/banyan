# 复制和粘贴（AT-19，2026-12-11）

负责人在 Collie 上试用时提出：“测试 复制cc中的内容 网页上 复制不了 ctrl + c/v 用不了”。

**原因。** 页面是用这台机器的地址、以 http 打开的，这不是浏览器的“安全来源”，那里没有 Clipboard API（`navigator.clipboard` 是 `undefined`）。而页面上每一处复制和粘贴用的都是它：Claude Code 里选中文字后让终端写剪贴板（OSC 52）、Ctrl+Shift+C、Ctrl+Shift+V、页面上各个“复制目录”的按钮。Ctrl+Shift+V 还会在页面上抛错。原型 W-02 那时在本机的回环地址上测（那是安全来源），所以没看到。

**改了什么**（`workbench/web/src/lib/clipboard.ts`、`terminal/term.ts`、`app/actions.ts`）：

- 复制：有 Clipboard API 就用它；没有时用旧办法（在一个辅助输入框上执行复制命令），`navigator.userActivation` 还在的时候浏览器照办。Claude Code 的 OSC 52、各处“复制”按钮、复制键都走这一条。
- 复制键：Ctrl+Shift+C（⌘⇧C），以及有选中时的 Ctrl+C（Windows、Linux）和 ⌘C（Mac）。“有选中”包括终端自己的选择，和 Claude Code 刚请终端复制、之后还没按过别的键的那段文字（见下面的全屏一节）。都没有时 Ctrl+C 还是程序自己的中断；Mac 上 Ctrl+C 永远是中断。
- 按住 ⌥（其他系统按 Shift）拖选，由终端自己选中，不经 Claude Code。
- 复制成功或被浏览器拒绝，页面右下角都会提示（“已复制 N 个字”，或“按 ⌘C 复制刚选中的文字”）。
- 粘贴键：Ctrl+V（⌘V），带不带 Shift。有 Clipboard API 时读出来交给终端；没有时不拦按键，由浏览器自己往终端的输入框里粘贴，终端库把粘贴事件发给会话（括号粘贴模式照旧）。工具栏的快捷键提示跟着改了。

**核对**，分开记程序上的和真实 Claude Code 上的：

- [keys.mjs](keys.mjs)（替身程序，13 项都成立，[记录](evidence/20261211T061515-keys.json)），在一个**不是安全来源**的地址上：OSC 52 的复制到了剪贴板（按一个键之后的，和人 8 秒没碰页面时自己来的）；拖选后 Ctrl+Shift+C、Ctrl+C 都复制了选中的，而且 Ctrl+C 没有送到程序；没有选中时 Ctrl+C 送达程序（替身把它收到的字节用十六进制回出来：03）；浏览器送来的粘贴事件到了会话；Ctrl+V、Ctrl+Shift+V 的按键没有被拦；从同一浏览器的安全来源页面写入剪贴板后，一次**真的 Ctrl+V** 把文字送到了会话；模拟成 Mac 时 ⌘C 复制了选中、没有送到程序，Ctrl+C 是中断，⌘V 的按键没有被拦；页面上没有报错。
- [in-claude-code.mjs](in-claude-code.mjs)（真实 Claude Code 2.1.331，[记录](evidence/20261211T061726-in-claude-code.json)、[截图](evidence/20261211T061726-in-claude-code.png)），同样在一个不是安全来源的地址上：问它一句话，在它的回答上拖选（Claude Code 开着鼠标跟踪，拖选由它自己处理），它请终端复制 19 个字符，剪贴板上有了。
- 在本机回环地址上（有 Clipboard API）：OSC 52 写进了剪贴板，Ctrl+Shift+V 把文字粘进了会话（一次性的检查，没有留下脚本）。

**没有核对、或核对不了的：** 真的 Mac 上的 ⌘V（粘贴是浏览器做的，这台机器不是 Mac，只能核对按键没有被拦）；真人的拖选手感；真人输入法。**一处库里的事：** 终端库 6.1 里按住 Shift 拖选只有“延长已有的选择”这一种含义，没有选择时起不了头（`keys.mjs` 的拖选因此不按 Shift；替身不开鼠标跟踪）。Claude Code 开着鼠标跟踪，在它的会话里终端自己的选择实际上用不上，用的是它自己的选择。

## 全屏的 Claude Code、tmux 持有（2026-12-25）

负责人在部署的实例上用（Mac，经本机地址以 http 打开）时又提出：“终端显示这里的复制不了，例如 command + c / v、ctrl + c / v 复制粘贴不了”。

**情况。** 本机 Claude Code 设置了 `"tui": "fullscreen"`，会话在 tmux 里开着鼠标跟踪（任意移动、SGR）和它自己的备用屏，所以拖选由 Claude Code 自己做，终端没有选择：⌘C 在终端里没有东西可复制，按下去什么都不发生。Claude Code 在松开鼠标时请终端复制（OSC 52，tmux 下来两次：透传一次，tmux 缓冲一次），屏幕上却写“copied N chars to tmux buffer · paste with prefix + ]”，人看不出有没有到剪贴板；而页面没有 Clipboard API，那次复制靠的是浏览器在没有按键时也照办，并不是每个浏览器都照办。

**改了什么**（`web/src/terminal/term.ts`、`app/Toolbar.tsx`）：Claude Code 请终端复制的文字记到下一次按键；这期间按复制键（⌘C，其他系统 Ctrl+C 或 Ctrl+Shift+C）就在这次按键里再复制一次，不发给 Claude Code；⌥ 拖选（其他系统 Shift）由终端自己选中；复制的结果用提示告诉人。工具栏的快捷键说明加了这两种拖选。

**核对**：[fullscreen.mjs](fullscreen.mjs)，真实 Claude Code 2.1.303（全屏、tmux 持有、bypass），不是安全来源的地址，剪贴板从同一浏览器的安全来源页面读回。Linux 和模拟成 Mac 各一次，8 项都成立（[Linux](evidence/20261225T083353-fullscreen.json)、[Mac](evidence/20261225T083414-fullscreen.json)）：拖选后剪贴板上是选中的文字；把剪贴板改掉后按复制键，剪贴板又是那段文字，按键没有送到 Claude Code，会话照常；页面提示“已复制 21 个字”；⌥/Shift 拖选后复制键复制终端的选择；真的 Ctrl+V 把文字粘进 Claude Code 的输入框（模拟的 Mac 上只能核对 ⌘V 没被拦）。**没有核对的：** 真的 Mac 和 Safari 上的复制和 ⌘V。

## 怎么跑

需要一个“不是安全来源”的地址，又不能真的把实例暴露到网络上：实例只听回环地址，放行一个假名字；浏览器把那个名字解析到回环地址。

```sh
# 实例（替身程序，口令 perf-only），只听 127.0.0.1，放行 banyan.test:7693
cd workbench && mkdir -p /tmp/clip && printf 'perf-only\nperf-only\n' | node dist/src/passphrase.js set /tmp/clip/passphrase
node dist/src/server.js --port 7693 --data /tmp/clip --listen 127.0.0.1 --allow-host banyan.test:7693 \
  --claude node --claude-args "$PWD/../experiments/perf/stand-ins/stand-in.mjs --dir /tmp/clip" &
# 浏览器（headless 里手动退出）
chrome-headless-shell --remote-debugging-port=9226 --user-data-dir=<新目录> --no-sandbox \
  --host-resolver-rules="MAP banyan.test 127.0.0.1" about:blank &
# 检查
BANYAN_ORIGIN=http://banyan.test:7693 BANYAN_SECURE_ORIGIN=http://127.0.0.1:7693 BANYAN_CDP=http://127.0.0.1:9226 \
  BANYAN_PASSPHRASE=perf-only BANYAN_DATA=/tmp/clip node experiments/clipboard/keys.mjs
```

真实 Claude Code 的那一个检查再起一个实例（同上，换端口、换数据目录，不带 `--claude` 和 `--claude-args`，放行 `banyan.test:<端口>`），`BANYAN_DATA` 指向一个 Claude Code 信任过的本地克隆（里面要有 `sample-backend`）：

```sh
BANYAN_ORIGIN=http://banyan.test:7694 BANYAN_CDP=http://127.0.0.1:9226 BANYAN_PASSPHRASE=perf-only \
  BANYAN_DATA=/root/.banyan-verify-samples-run15 node experiments/clipboard/in-claude-code.mjs
```

它结束时停掉自己开的会话、删掉自己建的项目。

全屏那一个检查用不带 `--claude` 的实例（本机 Claude Code 设置为全屏，tmux 持有），`BANYAN_DATA` 是任意一个 git 仓库，`BANYAN_MAC=1` 时页面模拟成 Mac：

```sh
BANYAN_ORIGIN=http://banyan.test:7695 BANYAN_SECURE_ORIGIN=http://127.0.0.1:7695 BANYAN_CDP=http://127.0.0.1:9240 \
  BANYAN_PASSPHRASE=perf-only BANYAN_DATA=<仓库> [BANYAN_MAC=1] node experiments/clipboard/fullscreen.mjs
```
