// One xterm.js instance per viewed session, created once and kept for the life of the page.
// Switching or collapsing only hides it, so what the person typed, the scrollback and the node's
// process are untouched. React never reconciles these elements: this class owns them, and only
// reports whether a session has a screen to show.
// Carried over from the phase-1 page, where it was verified with real Claude Code.
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { session } from "@/lib/api";

export interface Pane {
  id: string;
  root: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  /** Keeps the terminal fitted to its pane's size; stopped when the pane is dropped. */
  observer: ResizeObserver;
  ws: WebSocket | null;
  size: { cols: number; rows: number };
  /** Whether anything of this session is on screen: a replayed screen or output that arrived. */
  screen: boolean;
  /** Whether the workbench's first answer about this session's screen has been written: until
   *  then there is nothing to show or say, and the pane stays out of sight. */
  ready: boolean;
}

const NOTE = "\x1b[33m";

export class Terminals {
  private host: HTMLElement | null = null;
  private panes = new Map<string, Pane>();
  private active: string | null = null;
  /** Sessions that left the workbench: their sockets are not reopened, and no pane is made for them. */
  private gone = new Set<string>();
  private osc52Writes: { node: string; length: number }[] = [];
  private listeners = new Set<() => void>();
  /** Set when the workbench stopped accepting this page: sockets are then no longer reopened. */
  stopped = false;
  /** Lets the page keep some key chords for itself instead of the session's program. */
  onKey: ((e: KeyboardEvent) => boolean) | null = null;

  /** The element the sessions' terminals live in. Panes already open are moved into it. */
  attach(host: HTMLElement): void {
    this.host = host;
    for (const p of this.panes.values()) host.append(p.root);
    for (const p of this.panes.values()) if (p.id === this.active) this.refit(p);
  }

  detach(): void {
    this.host = null;
  }

  get(id: string): Pane | undefined {
    return this.panes.get(id);
  }

  get activeId(): string | null {
    return this.active;
  }

  hasScreen(id: string | null | undefined): boolean {
    return (id && this.panes.get(id)?.screen) || false;
  }

  /** Whether the page knows what to show for a session: no pane was made for it, or its screen
   *  has arrived. While false, the page waits without saying anything. */
  settled(id: string | null | undefined): boolean {
    const p = id ? this.panes.get(id) : undefined;
    return !p || p.ready;
  }

  private setReady(p: Pane, value: boolean): void {
    if (p.ready === value) return;
    p.ready = value;
    p.root.classList.toggle("ready", value);
    this.notify();
  }

  /** Tells when a session starts or stops having a screen (React reads hasScreen again). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  ensure(id: string): Pane {
    const existing = this.panes.get(id);
    if (existing) return existing;
    if (!this.host) throw new Error("terminals have no host element yet");

    const root = document.createElement("div");
    root.className = "term-pane";
    root.dataset.node = id;
    this.host.append(root);

    const term = new Terminal({
      cursorBlink: true,
      scrollback: 5000,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
      fontSize: 14,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(root);
    const p: Pane = { id, root, term, fit, observer: new ResizeObserver(() => this.sendSize(p)), ws: null, size: { cols: 0, rows: 0 }, screen: false, ready: false };
    this.panes.set(id, p);

    term.onData((d) => {
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d }));
    });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // Chords the page keeps for itself (switching sessions, opening panels).
      if (this.onKey?.(e)) {
        e.preventDefault();
        return false;
      }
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
    // OSC 52: programs in the session may ask to set the clipboard (Claude Code does this for its
    // own mouse selection). Writes are honoured; clipboard *reads* ("?") are always refused.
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
    p.observer.observe(root);
    this.connect(p);
    return p;
  }

  /** Drops the panes of sessions that are no longer in the workbench (a feature, a requirement or a
   *  project was deleted). Their sockets are closed and not reopened: there is nothing left to reach. */
  forgetMissing(live: Set<string>): void {
    for (const [id, p] of this.panes) {
      if (live.has(id)) continue;
      this.gone.add(id);
      p.observer.disconnect();
      if (p.ws) {
        p.ws.onclose = null;
        p.ws.close();
      }
      p.ws = null;
      if (this.active === id) this.active = null;
      p.term.dispose();
      p.root.remove();
      this.panes.delete(id);
    }
    this.notify();
  }

  /** Shows one session's pane and hides the others without touching them. */
  select(id: string | null, focus: boolean): void {
    this.active = id;
    for (const p of this.panes.values()) p.root.classList.toggle("active", p.id === id);
    if (!id) return;
    this.refit(this.panes.get(id));
    if (focus) this.focus();
  }

  private refit(p: Pane | undefined): void {
    if (!p) return;
    requestAnimationFrame(() => this.sendSize(p));
  }

  /** The size of a pane changed while it was hidden (the layout moved): measure again. */
  refitActive(): void {
    if (this.active) this.refit(this.panes.get(this.active));
  }

  focus(): void {
    if (this.active) this.panes.get(this.active)?.term.focus();
  }

  focusedId(): string | null {
    return (document.activeElement?.closest(".term-pane") as HTMLElement | null)?.dataset.node ?? null;
  }

  private sendSize(p: Pane): void {
    if (!p.root.classList.contains("active")) return;
    const dims = p.fit.proposeDimensions();
    if (!dims || !dims.cols || !dims.rows) return;
    // The terminal is fitted whenever the space it has no longer matches it, which can happen
    // while it was hidden or when the page was zoomed. The session is told only when its size
    // differs from the one the workbench was last given, so showing a pane does not touch it.
    if (dims.cols !== p.term.cols || dims.rows !== p.term.rows) p.fit.fit();
    if (p.term.cols === p.size.cols && p.term.rows === p.size.rows) return;
    p.size = { cols: p.term.cols, rows: p.term.rows };
    if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "resize", cols: p.term.cols, rows: p.term.rows }));
  }

  private connect(p: Pane, attempt = 0): void {
    if (this.stopped || this.gone.has(p.id)) return;
    // A session whose screen the page never received stays out of sight until it arrives. One
    // the page already shows stays as it is while the connection is gone.
    if (!p.screen) this.setReady(p, false);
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
        // The workbench has no screen for a session that has not run in it; the page then
        // says so in its own words instead.
        this.setScreen(p, !!msg.d);
        if (msg.d) p.term.write(msg.d, () => this.setReady(p, true));
        else this.setReady(p, true);
      } else if (msg.t === "out") {
        this.setScreen(p, true);
        p.term.write(msg.d, () => this.setReady(p, true));
      } else if (msg.t === "reset") {
        // A new run started in this session: its screen replaces what the previous run left, and
        // the page says that Claude Code is starting until the run has written something.
        p.term.reset();
        this.setScreen(p, false);
      } else if (msg.t === "exit") {
        this.setReady(p, true);
        p.term.write(`\r\n${NOTE}[Banyan] 本次运行已结束，记录和工作目录保留。\x1b[0m\r\n`);
        this.notify();
      }
    };
    ws.onclose = () => {
      if (p.ws !== ws) return;
      p.ws = null;
      if (!this.stopped && !this.gone.has(p.id)) setTimeout(() => this.connect(p, attempt + 1), Math.min(5000, 300 * 2 ** attempt));
    };
  }

  private setScreen(p: Pane, value: boolean): void {
    if (p.screen === value) return;
    p.screen = value;
    this.notify();
  }

  /** Reopens sockets after the person entered again in this same page. */
  resume(): void {
    this.stopped = false;
    for (const p of this.panes.values()) {
      if (!p.ws) this.connect(p);
    }
  }

  text(id: string): string {
    const p = this.panes.get(id);
    if (!p) return "";
    const b = p.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  /** Read-only access for an automated browser driver and for troubleshooting. */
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
      focusedNode: () => this.focusedId(),
      hasScreen: (id: string) => this.hasScreen(id),
      settled: (id: string) => this.settled(id),
      osc52: () => this.osc52Writes,
    };
  }
}

export const terminals = new Terminals();
