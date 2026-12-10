# 性能测量

负责人在 2026-12-09 提出：页面上的 Claude Code 终端有些卡，后面还会同时开很多 CC 终端，希望性能提升一百倍，允许重构整个项目，需求和功能不变。这里先量，再改，再量。结论和前后对比在 [记录](evidence/2026-12-09-performance.md)。

量的是两处。**页面**（浏览器里）：按一个键到它的字出现在屏幕上要多久；一次来两万行要多久画完、期间页面停了多久；同时有 10、30、100 个会话在刷屏时，页面自己花了多少时间。**工作台**（服务进程）：同样多的会话时占多少处理器和内存，一次按键在它这里来回要多久。

会话大多是替身（`stand-ins/stand-in.mjs`，代替 Claude Code 的小程序：回显按键、按固定频率重画屏幕、一次打印很多行、按录下的时间回放真实输出、给终端留下一堆状态），这样同一件事可以反复量。真实 Claude Code 的流用 `--tap` 录下来分析，也在它上面量过按键。

## 脚本

| 做什么 | 用哪个 |
| --- | --- |
| 起一个只监听本机的测量用工作台（自己的数据目录、口令 `perf-only`、会话用替身、`--tap`、带 `--peer-messages off` 不进会话之间的消息通道） | `sh experiments/perf/instance.sh <workbench 目录> <数据目录> <端口> start\|stop` |
| 页面：按键、一次两万行、10/30/100 个会话刷屏、状态每秒变 20 次 | `node experiments/perf/bench-page.mjs` |
| 工作台：10/30/100 个会话刷屏时，只有镜像、再各接一个客户端时的处理器、内存、消息量，按键来回，取状态要多久 | `node experiments/perf/bench-server.mjs` |
| 工作台把两万行发完要多久（没有页面） | `node experiments/perf/bench-throughput.mjs` |
| 一个键的时间去了哪里：到页面的连接、到终端的缓冲、到下一帧 | `node experiments/perf/decompose.mjs` |
| 录一段真实 Claude Code 的流（按键、中文输入法、让它读文件和跑测试），并量页面上的按键 | `BANYAN_PORT=… BANYAN_PASSPHRASE=… node experiments/perf/record.mjs` |
| 录下的流是什么样（多久画一次、一次多少、转义序列多少、JSON 让它大了多少） | `node experiments/perf/analyze.mjs <tap 文件>` |
| 页面的处理器时间去向：状态到达时、一次两万行时 | `profile-pushes.mjs`、`profile-burst.mjs`（后者要先把页面不压缩地构建出来，才看得到函数名） |
| 进入会话时键盘有没有进终端；进会话六十次屏幕是否都到了；工作台被连上后屏幕是否都给了 | `keyboard.mjs`、`stress-enter.mjs`、`stress-attach.mjs` |
| 屏幕迟迟不到时页面会不会自己重做终端 | `watchdog.mjs` |
| 一个会话留在终端里的状态（鼠标跟踪、图形字符集、不自动换行、应用键、kitty 键盘协议、另一块屏幕）有没有带到接替它的会话：键照常发出去、文字照常换行 | `modes.mjs` |
| 比终端还宽的行，再次进入会话时是否整行回来（没有被按终端的起始宽度折行） | `wide.mjs` |
| Claude Code 用来设置剪贴板的序列（OSC 52），换会话、续跑之后页面是否仍然照办 | `clipboard.mjs` |
| 进入一个会话要多久（改地址到屏幕出现、到树）：新建终端和保留一个终端相比，两种画法 | `enter-cost.mjs` |
| 重启工作台并续跑一个会话后往里打字：页面在它的连接上发了什么、收到了什么 | `repro-enter.mjs`（默认对着验收用的实例，见 `experiments/phase1/README.md`） |

页面脚本要一个带调试端口的无头浏览器（`BANYAN_CDP`，默认 `http://127.0.0.1:9222`）和测量用的工作台（`BANYAN_PORT` 默认 7693、`BANYAN_DATA` 默认 `/root/.banyan-perf`、`BANYAN_PASSPHRASE` 默认 `perf-only`）。`BANYAN_LABEL` 给被量的构建起名字，结果写到 `evidence/<日期>-page-<名字>.json` 和 `evidence/<日期>-server-<名字>.json`。

量 WebGL 时浏览器要带 `--use-angle=swiftshader --enable-unsafe-swiftshader`：这台机器的无头浏览器没有图形处理器，只能用软件模拟，所以 WebGL 的数字是它的下限，真机上会更好。

## 两个构建怎么比

被比的构建各自留在 `/root/banyan-perf-builds/<名字>`（`workbench/dist` 和 `kit`，加一个指向已装依赖的链接；这台机器上留着改之前的 `before` 和 `b7d03c6`）。同一个浏览器里先量它，再量 `workbench`（当前源码的构建），其余条件相同。

改页面源码期间要和正在验收的构建比，可以把页面单独构建到别处（`npx vite build --outDir <目录> --emptyOutDir`），拷进一份 `dist/public`，不碰正在被验收的 `workbench/dist`。

**验收在跑的时候不要动它。** 只有一个驱动能对着验收用的浏览器和数据目录：另一个脚本连上同一个浏览器、关掉它的页面，正在跑的那一轮就作废了（2026-12-09 有一次就是这样作废的）。源码和文档可以改，`workbench/dist`、`experiments/phase1/*.mjs` 和那个浏览器、端口不要碰。

## 限制

- 无头浏览器是软件画的，没有真机的图形处理器；真机上 WebGL 快多少，这里量不出来。
- 替身不是 Claude Code：它按键后 1 毫秒就回显，真实 Claude Code 要 4 毫秒左右才画（见记录）。负责人的网络来回另算（2026-12-09 从内核的连接信息看是 10 毫秒上下）。
- 部署之后，页面每分钟把自己量到的按键时间写进工作台的日志（`perf from the page …`），真机上终端手感如何，从那里看。
