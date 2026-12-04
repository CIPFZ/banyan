// One xterm.js instance per viewed node, created once and kept for the life of the page: switching
// or collapsing only hides it, so what the person typed, the scrollback and the node's process are
// untouched. On reconnect the workbench replays the node's screen from its in-memory mirror.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { session, type NodeInfo } from "./api.ts";

export interface Pane {
  id: string;
  root: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
  size: { cols: number; rows: number };
}

const NOTE = "\x1b[33m";

export class TermManager {
  private panes = new Map<string, Pane>();
  private active: string | null = null;
  private osc52Writes: { node: string; length: number }[] = [];
  collapsed = false;
  /** Set when the workbench stopped accepting this page: sockets are then no longer reopened. */
  stopped = false;

  constructor(
    private host: HTMLElement,
    /** A line to print when the workbench has no screen to replay for a node. It receives the
     *  node as the workbench reports it with the screen, not what this page showed before. */
    private noteFor: (node: NodeInfo) => string | null,
  ) {}

  get(id: string): Pane | undefined {
    return this.panes.get(id);
  }

  get activeId(): string | null {
    return this.active;
  }

  ensure(id: string): Pane {
    const existing = this.panes.get(id);
    if (existing) return existing;

    const root = document.createElement("div");
    root.className = "pane";
    root.dataset.node = id;
    this.host.append(root);

    const term = new Terminal({
      cursorBlink: true,
      scrollback: 5000,
      fontFamily: 'Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
      fontSize: 14,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(root);
    const p: Pane = { id, root, term, fit, ws: null, size: { cols: 0, rows: 0 } };
    this.panes.set(id, p);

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
        this.osc52Writes.push({ node: id, length: text.length });
        void navigator.clipboard.writeText(text).catch(() => undefined);
      } catch {
        /* malformed */
      }
      return true;
    });
    new ResizeObserver(() => this.sendSize(p)).observe(root);
    this.connect(p);
    return p;
  }

  /** Shows one node's pane and hides the others without touching them. */
  select(id: string | null, focus: boolean): void {
    this.active = id;
    for (const p of this.panes.values()) p.root.classList.toggle("active", p.id === id);
    const p = id ? this.panes.get(id) : undefined;
    if (!p) return;
    requestAnimationFrame(() => {
      p.size = { cols: 0, rows: 0 };
      this.sendSize(p);
      if (focus && !this.collapsed) p.term.focus();
    });
  }

  focus(): void {
    const p = this.active ? this.panes.get(this.active) : undefined;
    if (p && !this.collapsed) p.term.focus();
  }

  refit(): void {
    const p = this.active ? this.panes.get(this.active) : undefined;
    if (p) requestAnimationFrame(() => this.sendSize(p));
  }

  private sendSize(p: Pane): void {
    if (!p.root.classList.contains("active") || this.collapsed) return;
    const dims = p.fit.proposeDimensions();
    if (!dims || !dims.cols || !dims.rows) return;
    if (dims.cols === p.size.cols && dims.rows === p.size.rows) return;
    p.fit.fit();
    p.size = { cols: p.term.cols, rows: p.term.rows };
    if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "resize", cols: p.term.cols, rows: p.term.rows }));
  }

  private connect(p: Pane, attempt = 0): void {
    if (this.stopped) return;
    const ws = new WebSocket(`ws://${location.host}/ws/term/${p.id}`, ["banyan.v1", `banyan.auth.${session() ?? ""}`]);
    p.ws = ws;
    ws.onopen = () => {
      attempt = 0;
      p.size = { cols: 0, rows: 0 };
      this.sendSize(p);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.t === "snapshot") {
        p.term.reset();
        if (msg.d) p.term.write(msg.d);
        else if (msg.node && msg.node.status !== "running") {
          const note = this.noteFor(msg.node as NodeInfo);
          if (note) p.term.write(`${NOTE}[Banyan] ${note}\x1b[0m\r\n`);
        }
      } else if (msg.t === "out") {
        p.term.write(msg.d);
      } else if (msg.t === "reset") {
        // A new run started in this node: its screen replaces what the previous run left.
        p.term.reset();
      } else if (msg.t === "exit") {
        p.term.write(`\r\n${NOTE}[Banyan] 本次运行已结束，记录和工作目录保留。\x1b[0m\r\n`);
      }
    };
    ws.onclose = () => {
      if (p.ws !== ws) return;
      p.ws = null;
      if (!this.stopped) setTimeout(() => this.connect(p, attempt + 1), Math.min(5000, 300 * 2 ** attempt));
    };
  }

  /** Reopens sockets after the person logged in again in this same page. */
  resume(): void {
    this.stopped = false;
    for (const p of this.panes.values()) if (!p.ws) this.connect(p);
  }

  text(id: string): string {
    const p = this.panes.get(id);
    if (!p) return "";
    const b = p.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  /** Read-only access for an automated browser driver; it never writes to a node. */
  inspect() {
    return {
      active: () => this.active,
      text: (id: string) => this.text(id),
      viewport: (id: string) => {
        const b = this.panes.get(id)?.term.buffer.active;
        return b ? { viewportY: b.viewportY, baseY: b.baseY, length: b.length } : null;
      },
      selection: (id: string) => this.panes.get(id)?.term.getSelection() ?? "",
      mouseMode: (id: string) => this.panes.get(id)?.term.modes.mouseTrackingMode ?? "none",
      size: (id: string) => ({ cols: this.panes.get(id)?.term.cols ?? 0, rows: this.panes.get(id)?.term.rows ?? 0 }),
      focusedNode: () => (document.activeElement?.closest(".pane") as HTMLElement | null)?.dataset.node ?? null,
      osc52: () => this.osc52Writes,
    };
  }
}
