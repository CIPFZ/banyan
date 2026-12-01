// Browser side of the W-02 prototype. One xterm.js instance per node is created once and kept for
// the life of the page: switching or collapsing only hides it, so drafts, scrollback and the
// node's process are untouched.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

interface Attention {
  kind: "permission" | "question" | "elicitation";
  summary: string;
  since: string;
}
interface NodeInfo {
  id: string;
  name: string;
  parent: string | null;
  cwd: string;
  holder: string;
  status: "none" | "running" | "unverified" | "exited";
  agentState: string;
  attention: Attention | null;
  lastClear: { by: string; at: string; confirmed: boolean } | null;
  run: null | {
    runId: string;
    sessionId: string;
    pid: number;
    startedAt: string;
    resumedFrom: string | null;
    endedAt: string | null;
    exitCode: number | null;
    signal: number | null;
    endReason: string | null;
  };
  runCount: number;
}
interface OpRequest {
  id: string;
  source: string;
  parent: string;
  version: { commit: string; dirty: boolean };
  note: string;
  status: "pending" | "executed" | "cancelled";
  deliveryId?: string;
  decision?: { channel: string };
}
interface Delivery {
  id: string;
  request: string;
  source: string;
  parent: string;
  version: { commit: string };
  decision: { channel: string };
}
interface Pane {
  id: string;
  root: HTMLElement;
  status: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
  size: { cols: number; rows: number };
}

const SESSION_KEY = "banyan.session";
const panes = new Map<string, Pane>();
let nodes: NodeInfo[] = [];
let requests: OpRequest[] = [];
let deliveries: Delivery[] = [];
let activeId: string | null = null;
let connected = false;
let loggedOut = false;
const osc52Writes: { node: string; length: number }[] = [];

function $(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function session(): string | null {
  return localStorage.getItem(SESSION_KEY);
}

async function api(path: string, body?: unknown): Promise<any> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${session() ?? ""}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    localStorage.removeItem(SESSION_KEY);
    loggedOut = true;
    $("login-needed").hidden = false;
    render();
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

async function login(): Promise<boolean> {
  const m = /[#&]login=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    history.replaceState(null, "", location.pathname);
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: m[1] }),
    });
    if (res.ok) localStorage.setItem(SESSION_KEY, (await res.json()).session);
  }
  if (!session()) {
    $("login-needed").hidden = false;
    return false;
  }
  return true;
}

function wsUrl(path: string): string {
  return `ws://${location.host}${path}`;
}

function openSocket(path: string): WebSocket {
  return new WebSocket(wsUrl(path), ["banyan.v1", `banyan.auth.${session()}`]);
}

function describe(n: NodeInfo): string {
  const r = n.run;
  const sid = r ? r.sessionId.slice(0, 8) : "—";
  switch (n.status) {
    case "none":
      return "未启动";
    case "running":
      return `运行中 · ${n.holder} · pid ${r?.pid} · 会话 ${sid}${r?.resumedFrom ? "（恢复）" : ""} · Agent ${n.agentState}`;
    case "unverified":
      return `运行待核实 · 记录的 pid ${r?.pid} · 会话 ${sid}`;
    case "exited":
      return `已退出 · ${r?.signal ? `信号 ${r.signal}` : `退出码 ${r?.exitCode ?? "未知"}`} · ${r?.endReason ?? ""} · 会话 ${sid}（记录可用）`;
  }
}

function attentionText(a: Attention): string {
  const kind = a.kind === "permission" ? "等待工具授权" : a.kind === "question" ? "等待澄清回答" : "等待输入";
  return `${kind}：${a.summary}`;
}

function renderTree(): void {
  const tree = $("tree");
  tree.textContent = "";
  for (const n of nodes) {
    const el = document.createElement("div");
    el.className = `node${n.id === activeId ? " active" : ""}${n.parent ? " child" : ""}`;
    el.dataset.node = n.id;
    const title = document.createElement("div");
    title.textContent = n.name;
    if (n.attention) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "待处理";
      title.append(badge);
    }
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${n.cwd}`;
    el.append(title, meta);
    el.addEventListener("click", () => select(n.id, true));
    tree.append(el);
    for (const r of requests.filter((x) => x.source === n.id)) {
      const row = document.createElement("div");
      row.className = `request ${r.status}`;
      row.dataset.request = r.id;
      const label =
        r.status === "pending"
          ? `${r.id} 待人决定：交付 ${r.source}→${r.parent} @${r.version.commit.slice(0, 8)}${r.version.dirty ? "（另有未提交改动）" : ""}`
          : r.status === "executed"
            ? `${r.id} 已执行 → ${r.deliveryId}（${r.decision?.channel}）`
            : `${r.id} 已取消（${r.decision?.channel}）`;
      row.append(label);
      if (r.status === "pending") {
        const exec = document.createElement("button");
        exec.textContent = "执行";
        exec.dataset.action = "execute";
        exec.addEventListener("click", () => void api(`/api/requests/${r.id}/execute`, {}).catch((e: Error) => alert(e.message)));
        const cancel = document.createElement("button");
        cancel.textContent = "取消";
        cancel.dataset.action = "cancel";
        cancel.addEventListener("click", () => void api(`/api/requests/${r.id}/cancel`, {}).catch((e: Error) => alert(e.message)));
        row.append(" ", exec, " ", cancel);
      }
      tree.append(row);
    }
    for (const d of deliveries.filter((x) => x.parent === n.id)) {
      const row = document.createElement("div");
      row.className = "delivery";
      row.textContent = `收到 ${d.id}：来自 ${d.source} @${d.version.commit.slice(0, 8)}（${d.request}）`;
      tree.append(row);
    }
  }
}

function renderAttention(): void {
  const box = $("attention");
  box.textContent = "";
  for (const n of nodes) {
    if (!n.attention || n.id === activeId) continue;
    const item = document.createElement("div");
    item.className = "item";
    item.dataset.node = n.id;
    const text = document.createElement("span");
    text.textContent = `${n.name} ${attentionText(n.attention)}`;
    const go = document.createElement("button");
    go.type = "button";
    go.textContent = "前往";
    go.dataset.action = "goto";
    // Opening the notice only navigates; the answer is given in the node's own terminal.
    go.addEventListener("click", () => select(n.id, true));
    item.append(text, go);
    box.append(item);
  }
}

function renderStatus(): void {
  const banner = $("connection");
  banner.hidden = connected;
  banner.textContent = loggedOut
    ? "工作台会话无效或已过期，需要重新登录。以下为断开前的状态，不代表当前情况。"
    : "与 Banyan 服务的连接已断开，正在重连。以下为断开前的状态，不代表当前情况。";
  for (const n of nodes) {
    const p = panes.get(n.id);
    if (!p) continue;
    const unconfirmed = !n.attention && n.lastClear && !n.lastClear.confirmed ? " · 上一个提示已不在屏幕上（未收到 Claude Code 事件确认）" : "";
    p.status.textContent = `${n.name}：${describe(n)}${n.attention ? ` · ${attentionText(n.attention)}` : ""}${unconfirmed}`;
  }
}

function render(): void {
  renderTree();
  renderAttention();
  renderStatus();
}

function sendSize(p: Pane): void {
  if (!p.root.classList.contains("active") || $("terminals").classList.contains("collapsed")) return;
  const dims = p.fit.proposeDimensions();
  if (!dims || !dims.cols || !dims.rows) return;
  if (dims.cols === p.size.cols && dims.rows === p.size.rows) return;
  p.fit.fit();
  p.size = { cols: p.term.cols, rows: p.term.rows };
  p.ws?.readyState === WebSocket.OPEN && p.ws.send(JSON.stringify({ t: "resize", cols: p.term.cols, rows: p.term.rows }));
}

function connectTerm(p: Pane, attempt = 0): void {
  const ws = openSocket(`/ws/term/${p.id}`);
  p.ws = ws;
  ws.onopen = () => {
    attempt = 0;
    p.size = { cols: 0, rows: 0 };
    sendSize(p);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.t === "snapshot") {
      p.term.reset();
      p.term.write(msg.d);
    } else if (msg.t === "out") {
      p.term.write(msg.d);
    } else if (msg.t === "exit") {
      p.term.write("\r\n\x1b[33m[Banyan] 本次运行已结束，记录保留。\x1b[0m\r\n");
    }
  };
  ws.onclose = () => {
    if (p.ws !== ws) return;
    p.ws = null;
    if (!loggedOut) setTimeout(() => connectTerm(p, attempt + 1), Math.min(5000, 300 * 2 ** attempt));
  };
}

function button(label: string, action: () => Promise<unknown>): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", () => {
    action().catch((e: Error) => alert(e.message));
  });
  return b;
}

function createPane(n: NodeInfo): Pane {
  const root = document.createElement("div");
  root.className = "pane";
  root.dataset.node = n.id;
  const bar = document.createElement("div");
  bar.className = "bar";
  const status = document.createElement("span");
  status.className = "status";
  const stop = (method: string) => () => api(`/api/nodes/${n.id}/stop`, { method });
  bar.append(
    status,
    button("启动新会话", () => api(`/api/nodes/${n.id}/start`, {})),
    button("恢复原会话", () => api(`/api/nodes/${n.id}/resume`, {})),
    button("中断本轮 (Esc)", stop("esc")),
    button("Ctrl+C", stop("ctrl-c")),
    button("SIGTERM", stop("sigterm")),
    button("SIGKILL", stop("sigkill")),
    button("结束运行", stop("terminate")),
  );
  const host = document.createElement("div");
  host.className = "term";
  // Explicit Banyan command entry: handled once by the workbench, never sent to Claude Code.
  const cmd = document.createElement("form");
  cmd.className = "banyan-command";
  const cmdInput = document.createElement("input");
  cmdInput.placeholder = "Banyan 命令（不会送入 Claude Code），例如 deliver R-1 或 cancel R-1";
  const cmdOut = document.createElement("span");
  cmd.append("Banyan›", cmdInput, cmdOut);
  cmd.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = cmdInput.value;
    api("/api/command", { text })
      .then((r) => {
        cmdOut.textContent = r.delivery ? `已执行：${r.delivery.id}${r.repeated ? "（重试，返回原结果）" : ""}` : `已取消：${r.request.id}`;
        cmdInput.value = "";
      })
      .catch((err: Error) => (cmdOut.textContent = err.message));
  });
  root.append(bar, cmd, host);
  $("terminals").append(root);

  const term = new Terminal({
    cursorBlink: true,
    scrollback: 5000,
    fontFamily: 'Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
    fontSize: 14,
    allowProposedApi: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  const p: Pane = { id: n.id, root, status, term, fit, ws: null, size: { cols: 0, rows: 0 } };

  term.onData((d) => {
    if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d }));
  });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
    if (ctrl && e.shiftKey && e.code === "KeyC") {
      const sel = term.getSelection();
      if (sel) void navigator.clipboard.writeText(sel);
      e.preventDefault();
      return false;
    }
    if (ctrl && e.shiftKey && e.code === "KeyV") {
      e.preventDefault();
      void navigator.clipboard.readText().then((t) => term.paste(t));
      return false;
    }
    // xterm.js sends a bare CR for Shift+Enter, which Claude Code treats as submit. Send ESC CR
    // (Meta+Enter), which Claude Code treats as a newline.
    if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d: "\x1b\r" }));
      return false;
    }
    // Plain Ctrl+V: let the browser deliver a paste event (text only, via bracketed paste).
    if (ctrl && !e.shiftKey && e.code === "KeyV") return false;
    return true;
  });
  // OSC 52: programs in the node may ask to set the clipboard (Claude Code does this for its own
  // mouse selection). Writes are honoured; clipboard *reads* ("?") are always refused.
  term.parser.registerOscHandler(52, (data) => {
    const payload = data.slice(data.indexOf(";") + 1);
    if (payload === "?") return true;
    try {
      const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
      const text = new TextDecoder().decode(bytes);
      osc52Writes.push({ node: n.id, length: text.length });
      void navigator.clipboard.writeText(text).catch(() => undefined);
    } catch {
      /* malformed */
    }
    return true;
  });
  new ResizeObserver(() => sendSize(p)).observe(host);
  connectTerm(p);
  panes.set(n.id, p);
  return p;
}

function select(id: string, focus: boolean): void {
  activeId = id;
  for (const p of panes.values()) p.root.classList.toggle("active", p.id === id);
  const p = panes.get(id);
  if (p) {
    requestAnimationFrame(() => {
      p.size = { cols: 0, rows: 0 };
      sendSize(p);
      if (focus) p.term.focus();
    });
  }
  render();
}

function connectControl(attempt = 0): void {
  if (loggedOut) return;
  const ws = openSocket("/ws/control");
  ws.onopen = () => {
    attempt = 0;
    connected = true;
    render();
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.t !== "nodes") return;
    nodes = msg.nodes;
    requests = msg.requests ?? [];
    deliveries = msg.deliveries ?? [];
    for (const n of nodes) if (!panes.has(n.id)) createPane(n);
    if (!activeId && nodes[0]) select(nodes[0].id, false);
    // New attention only updates notices; it never moves focus or switches the visible node.
    render();
  };
  ws.onclose = () => {
    connected = false;
    render();
    // A rejected handshake gives no reason to the page; ask the API whether the session is valid.
    void api("/api/nodes").catch(() => undefined);
    setTimeout(() => connectControl(attempt + 1), Math.min(5000, 300 * 2 ** attempt));
  };
}

async function main(): Promise<void> {
  if (!(await login())) return;
  const info = await api("/api/nodes");
  $("holder").textContent = `终端持有方式：${info.holder}`;
  $("toggle-collapse").addEventListener("click", () => {
    const t = $("terminals");
    t.classList.toggle("collapsed");
    $("toggle-collapse").textContent = t.classList.contains("collapsed") ? "展开终端" : "收起终端";
    const p = activeId ? panes.get(activeId) : undefined;
    if (p && !t.classList.contains("collapsed")) requestAnimationFrame(() => sendSize(p));
  });
  connectControl();
}

// Test hook for the W-02 browser driver: read-only access to what each terminal shows.
(window as unknown as { __banyan: unknown }).__banyan = {
  active: () => activeId,
  text: (id: string) => {
    const p = panes.get(id);
    if (!p) return "";
    const b = p.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  },
  osc52: () => osc52Writes,
  viewport: (id: string) => {
    const b = panes.get(id)?.term.buffer.active;
    return b ? { viewportY: b.viewportY, baseY: b.baseY, length: b.length } : null;
  },
  selection: (id: string) => panes.get(id)?.term.getSelection() ?? "",
  mouseMode: (id: string) => panes.get(id)?.term.modes.mouseTrackingMode ?? "none",
  size: (id: string) => ({ cols: panes.get(id)?.term.cols ?? 0, rows: panes.get(id)?.term.rows ?? 0 }),
  focusedNode: () => (document.activeElement?.closest(".pane") as HTMLElement | null)?.dataset.node ?? null,
};

void main();
