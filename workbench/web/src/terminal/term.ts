// One xterm.js terminal, for the session on screen. It is made when the first session is shown and
// kept for the life of the page; the page hands it from session to session. What the session before
// showed is let go, and the new session's screen arrives from the workbench (which keeps every
// session's screen) before the pane is shown. So a page with a hundred sessions costs what one
// terminal costs, where it used to hold a live terminal for every session ever looked at.
//
// React never reconciles this element: this class owns it, and only reports whether the session on
// screen has a screen to show. Carried over from the phase-1 page, where it was verified with real
// Claude Code; the one terminal and the drawing are new (2026-12-09, experiments/perf).
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { session } from "@/lib/api";
import { tell } from "@/state/store";

/** How the terminal is drawn. `webgl` draws every cell into one texture and is by far the faster
 *  where the browser has it; `dom` is the library's own drawing into the page's document. */
export type Renderer = "webgl" | "dom";
/** With `dom` in the browser's storage under this name, the library's own drawing is used (should
 *  WebGL misbehave on a machine); otherwise the faster one is tried first. */
const RENDERER_KEY = "banyan.terminal.renderer";
/** As much scrollback as the workbench keeps of a session's screen: that is what comes back when
 *  the session is shown again, so more would only hold what is never seen. */
const SCROLLBACK = 2000;

/** The session on screen and the one terminal that shows it. */
export interface Pane {
  id: string;
  root: HTMLElement;
  term: Terminal;
  renderer: Renderer;
  ws: WebSocket | null;
  size: { cols: number; rows: number };
  /** Whether anything of this session is on screen: a replayed screen or output that arrived. */
  screen: boolean;
  /** Whether the workbench's first answer about this session's screen has been written: until
   *  then there is nothing to show or say, and the pane stays out of sight. */
  ready: boolean;
}

/** Of a session shown before in this page, until it leaves the workbench. */
interface Remembered {
  /** Where the person had scrolled to, in lines from the bottom (0: at the bottom). */
  scroll: number;
  /** The screen as it last was, for troubleshooting and the automated browser driver. */
  text: string;
}

const NOTE = "\x1b[33m";
/** How long the screen of the session on screen may take to arrive after the workbench was reached.
 *  A session that is shown again gets it in a few milliseconds; when none has come in this time,
 *  something is stuck (the terminal library, or its drawing), and the terminal is made anew. */
const SCREEN_WITHIN_MS = 5000;
/** How often the page tells the workbench what a key cost, for its log. */
const REPORT_EVERY_MS = 60_000;
const REPORTED_KEYS = 240;

/** One key, as the person who typed it feels it: when it left the terminal, when the workbench's
 *  answer came (the program's echo: the workbench, the program and the network both ways), and when
 *  that answer was drawn in a frame. */
interface Pulse {
  sent: number;
  arrived?: number;
  drawn?: number;
}

const middle = (xs: number[], part: number): number | null => {
  if (!xs.length) return null;
  return Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * part))]!);
};

/** What is on the screen of the pane now: the rows the person sees. */
function screenOf(p: Pane): string {
  const b = p.term.buffer.active;
  const lines: string[] = [];
  for (let i = b.viewportY; i < b.viewportY + p.term.rows; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n");
}

export class Terminals {
  private host: HTMLElement | null = null;
  private pane: Pane | null = null;
  /** The terminal with no session on screen (the person is on the tree): kept for the next session,
   *  as making one costs a drawing context and the browser allows a few of them. */
  private idle: Pane | null = null;
  private fit: FitAddon | null = null;
  private observer: ResizeObserver | null = null;
  private seen = new Map<string, Remembered>();
  /** Sessions that left the workbench: nothing is shown or asked for them again. */
  private gone = new Set<string>();
  private listeners = new Set<() => void>();
  private osc52Writes: { node: string; length: number }[] = [];
  /** The keyboard cannot be given to a pane that is out of sight: when the person enters a session
   *  whose screen has yet to arrive, this says to give it as soon as the screen is there. */
  private focusWhenReady = false;
  /** Set when a screen did not arrive in time and the terminal was made anew for it: the library's
   *  own drawing is used from then on in this page, in case the faster one was the cause. */
  private avoidFastDrawing = false;
  private watchdog: number | null = null;
  private remade = new Set<string>();
  /** The key whose answer is awaited, the keys answered since the last report, and what the
   *  sessions drew since then: told to the workbench now and then, for its log. */
  private pulse: Pulse | null = null;
  private pulses: Pulse[] = [];
  private output = { messages: 0, bytes: 0 };
  /** Set when the workbench stopped accepting this page: sockets are then no longer reopened. */
  stopped = false;
  /** Lets the page keep some key chords for itself instead of the session's program. */
  onKey: ((e: KeyboardEvent) => boolean) | null = null;

  /** The element the terminal lives in. A pane already made is moved into it. */
  attach(host: HTMLElement): void {
    this.host = host;
    if (this.pane) host.append(this.pane.root);
  }

  detach(): void {
    this.host = null;
  }

  /** The pane, when it is the one on screen. */
  get(id: string): Pane | undefined {
    return this.pane?.id === id ? this.pane : undefined;
  }

  get activeId(): string | null {
    return this.pane?.id ?? null;
  }

  hasScreen(id: string | null | undefined): boolean {
    return !!id && this.pane?.id === id && this.pane.screen;
  }

  /** Whether the page knows what to show for a session: no pane is its (then there is nothing to
   *  show), or its screen has arrived. While false, the page waits without saying anything. */
  settled(id: string | null | undefined): boolean {
    return !id || this.pane?.id !== id ? true : this.pane.ready;
  }

  private setReady(p: Pane, value: boolean): void {
    if (p.ready === value) return;
    p.ready = value;
    if (value && this.watchdog !== null) {
      window.clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    p.root.classList.toggle("ready", value);
    // The person entered this session and started typing at once: the keyboard is theirs now.
    if (value && this.focusWhenReady && this.pane === p) {
      this.focusWhenReady = false;
      this.focus();
    }
    this.notify();
  }

  /** Tells when a session starts or stops having a screen, or being shown (React reads again). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  /** Shows a session in the one terminal, taking the place of the session shown before it (the
   *  workbench keeps that one's screen, so nothing of it is lost). With no session, the terminal is
   *  let go of the page and waits. */
  select(id: string | null, focus: boolean): void {
    if (id && this.gone.has(id)) return;
    if (id && this.pane?.id === id) {
      if (focus) {
        if (this.pane.ready) this.focus();
        else this.focusWhenReady = true;
      }
      return;
    }
    if (this.watchdog !== null) {
      window.clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    const before = this.pane;
    if (before) {
      this.remade.delete(before.id);
      // Let go of what it showed, keeping where the person had scrolled to and the screen as it was.
      const b = before.term.buffer.active;
      const earlier = this.seen.get(before.id);
      if (!this.gone.has(before.id)) {
        this.seen.set(before.id, {
          scroll: before.screen ? b.viewportY - b.baseY : (earlier?.scroll ?? 0),
          text: before.screen ? screenOf(before) : (earlier?.text ?? ""),
        });
      }
      if (before.ws) {
        before.ws.onclose = null;
        before.ws.close();
        before.ws = null;
      }
      before.id = "";
      before.root.dataset.node = "";
    }
    this.focusWhenReady = focus;
    if (!id || !this.host || this.stopped) {
      this.pane = null;
      if (before) {
        before.screen = false;
        before.ready = false;
        before.root.classList.remove("ready");
        before.root.remove();
        this.idle = before;
      }
      this.notify();
      return;
    }
    const p = before ?? this.idle ?? this.create();
    this.idle = null;
    this.pane = p;
    p.id = id;
    p.root.dataset.node = id;
    p.screen = false;
    this.setReady(p, false);
    this.host.append(p.root);
    this.refit(p);
    this.connect(p);
    this.notify();
  }

  private create(): Pane {
    if (!this.host) throw new Error("terminals have no host element yet");
    const root = document.createElement("div");
    root.className = "term-pane active";
    this.host.append(root);

    const term = new Terminal({
      cursorBlink: true,
      scrollback: SCROLLBACK,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
      fontSize: 14,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    this.fit = fit;
    term.open(root);
    const renderer = this.loadRenderer(term);

    const p: Pane = { id: "", root, term, renderer, ws: null, size: { cols: 0, rows: 0 }, screen: false, ready: false };

    term.onData((d) => {
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d }));
      // A key (a paste is longer): its answer is waited for.
      if (d.length <= 4) this.pulse = { sent: performance.now() };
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
        this.osc52Writes.push({ node: p.id, length: text.length });
        void navigator.clipboard.writeText(text).catch(() => undefined);
      } catch {
        /* malformed */
      }
      return true;
    });
    this.observer = new ResizeObserver(() => this.pane && this.sendSize(this.pane));
    this.observer.observe(root);
    return p;
  }

  /** The faster drawing, when the browser can do it; the person may have asked for the library's own. */
  private loadRenderer(term: Terminal): Renderer {
    let wanted: string | null = null;
    try {
      wanted = localStorage.getItem(RENDERER_KEY);
    } catch {
      /* the default */
    }
    if (wanted !== "dom" && !this.avoidFastDrawing) {
      try {
        const webgl = new WebglAddon();
        term.loadAddon(webgl);
        // When the browser takes its context away, the library goes back to drawing into the
        // document by itself once the add-on is let go.
        webgl.onContextLoss(() => webgl.dispose());
        return "webgl";
      } catch {
        /* no WebGL here: the document it is */
      }
    }
    return "dom";
  }

  /** Drops what is kept of sessions that left the workbench (a feature, a requirement or a project
   *  was deleted), and empties the terminal when one of them was on screen. Nothing is asked for
   *  them again: there is nothing left to reach. */
  forgetMissing(live: Set<string>): void {
    for (const id of this.seen.keys()) {
      if (live.has(id)) continue;
      this.seen.delete(id);
      this.gone.add(id);
    }
    if (this.pane && !live.has(this.pane.id)) {
      this.gone.add(this.pane.id);
      this.select(null, false);
    }
    this.notify();
  }

  /** Puts the keyboard into the session on screen. */
  focus(): void {
    this.pane?.term.focus();
  }

  /** The session whose terminal has the keyboard, if any. */
  focusedId(): string | null {
    return (document.activeElement?.closest(".term-pane") as HTMLElement | null)?.dataset.node || null;
  }

  private refit(p: Pane | undefined): void {
    if (!p) return;
    requestAnimationFrame(() => this.sendSize(p));
  }

  /** The size of the pane changed while it was hidden (the layout moved): measure again. */
  refitActive(): void {
    if (this.pane) this.refit(this.pane);
  }

  private sendSize(p: Pane): void {
    const dims = this.fit?.proposeDimensions();
    if (!dims || !dims.cols || !dims.rows) return;
    // The terminal is fitted whenever the space it has no longer matches it, which can happen
    // while it was hidden or when the page was zoomed. The session is told only when its size
    // differs from the one the workbench was last given, so that showing a pane does not touch it.
    if (dims.cols !== p.term.cols || dims.rows !== p.term.rows) this.fit?.fit();
    if (p.term.cols === p.size.cols && p.term.rows === p.size.rows) return;
    p.size = { cols: p.term.cols, rows: p.term.rows };
    if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "resize", cols: p.term.cols, rows: p.term.rows }));
  }

  private connect(p: Pane, attempt = 0): void {
    if (this.stopped || this.gone.has(p.id)) return;
    // With nothing shown of this session yet, the pane stays out of sight until the workbench has
    // said whether it has a screen. After a connection that dropped, what was on screen stays.
    if (!p.screen) this.setReady(p, false);
    // What the terminal still has to draw (of the session before, when this one takes its place)
    // is drawn first; then the screen is cleared (the library clears at once, it does not queue
    // that) and the workbench is asked for this session's.
    p.term.write("", () => {
      if (this.pane !== p || p.ws || this.stopped || this.gone.has(p.id)) return;
      if (!p.screen) p.term.reset();
      this.open(p, attempt);
    });
  }

  /** Ends a pane for good: its socket, its terminal and its element. */
  private dispose(p: Pane): void {
    if (p.ws) {
      p.ws.onclose = null;
      p.ws.close();
      p.ws = null;
    }
    p.term.dispose();
    p.root.remove();
  }

  /** The workbench was reached for this session: its screen must arrive now. */
  private expectScreen(p: Pane): void {
    if (this.watchdog !== null) window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => {
      this.watchdog = null;
      // Only a session whose screen is still owed, and only once for a session: when the workbench
      // is down the socket does not open, and reconnecting is the socket's own business.
      if (this.pane !== p || p.ready || this.remade.has(p.id) || !p.ws || p.ws.readyState !== WebSocket.OPEN) return;
      this.remade.add(p.id);
      console.error("Banyan: the screen of the session did not arrive; the terminal is made anew.");
      this.avoidFastDrawing = true;
      const id = p.id;
      const focus = this.focusWhenReady;
      this.dispose(p);
      this.pane = null;
      this.select(id, focus);
    }, SCREEN_WITHIN_MS);
  }

  private open(p: Pane, attempt: number): void {
    const ws = new WebSocket(`ws://${location.host}/ws/term/${p.id}`, ["banyan.v1", `banyan.auth.${session() ?? ""}`]);
    p.ws = ws;
    ws.onopen = () => {
      if (p.ws !== ws) return;
      attempt = 0;
      p.size = { cols: 0, rows: 0 };
      this.sendSize(p);
      this.expectScreen(p);
    };
    ws.onmessage = (ev) => {
      // Of a session the page has left already, nothing is drawn.
      if (p.ws !== ws) return;
      const msg = JSON.parse(String(ev.data));
      if (msg.t === "snapshot") {
        // A screen was on show (the connection had dropped and is back): it gives way to the
        // workbench's now, and the pane is out of sight for the moment in between.
        if (p.screen) {
          this.setReady(p, false);
          p.term.reset();
        }
        // The workbench has no screen for a session that has not run in it; the page then says so
        // in its own words instead.
        p.screen = !!msg.d;
        if (msg.d) {
          p.term.write(msg.d, () => {
            if (p.ws !== ws) return;
            // Back where the person had scrolled to in this session.
            const scroll = this.seen.get(p.id)?.scroll ?? 0;
            if (scroll) p.term.scrollLines(scroll);
            this.setReady(p, true);
          });
        } else this.setReady(p, true);
        this.notify();
      } else if (msg.t === "out") {
        if (!p.screen) {
          p.screen = true;
          this.notify();
        }
        this.output.messages++;
        this.output.bytes += msg.d.length;
        // The answer to the key typed last, if it is still waited for.
        const pulse = this.pulse;
        if (pulse && pulse.arrived === undefined) pulse.arrived = performance.now() - pulse.sent;
        p.term.write(msg.d, () => {
          if (pulse && pulse.arrived !== undefined && pulse.drawn === undefined) {
            // Drawn in the frame that follows its being parsed.
            requestAnimationFrame(() => {
              pulse.drawn = performance.now() - pulse.sent;
              this.pulses.push(pulse);
              if (this.pulses.length > REPORTED_KEYS) this.pulses.shift();
            });
          }
          if (p.ws === ws) this.setReady(p, true);
        });
      } else if (msg.t === "reset") {
        // A new run started in this session: its screen replaces what the previous run left, and
        // the page says that Claude Code is starting until the run has written something.
        p.term.reset();
        p.screen = false;
        this.notify();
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

  /** Tells the workbench what keys cost since the last time, for its log: how the terminal feels
   *  on the person's own machine, with their own network, can be read there. Only numbers. */
  report(): void {
    const pulses = this.pulses;
    const output = this.output;
    this.pulses = [];
    this.output = { messages: 0, bytes: 0 };
    if (!pulses.length && !output.messages) return;
    const arrived = pulses.filter((x) => x.arrived !== undefined).map((x) => x.arrived!);
    const drawn = pulses.filter((x) => x.drawn !== undefined).map((x) => x.drawn!);
    tell({
      t: "perf",
      renderer: this.pane?.renderer ?? null,
      keys: pulses.length,
      answerP50: middle(arrived, 0.5),
      answerP95: middle(arrived, 0.95),
      screenP50: middle(drawn, 0.5),
      screenP95: middle(drawn, 0.95),
      outputMessages: output.messages,
      outputBytes: output.bytes,
    });
  }

  /** Reopens the socket after the person entered again in this same page. */
  resume(): void {
    this.stopped = false;
    if (this.pane && !this.pane.ws) this.connect(this.pane);
  }

  /** Everything the session's terminal holds; for a session not on screen, the screen as it last was. */
  text(id: string): string {
    const p = this.pane?.id === id ? this.pane : undefined;
    if (!p) return this.seen.get(id)?.text ?? "";
    const b = p.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  /** Read-only access for an automated browser driver and for troubleshooting. */
  inspect() {
    const paneOf = (id: string) => (this.pane?.id === id ? this.pane : undefined);
    return {
      active: () => this.activeId,
      text: (id: string) => this.text(id),
      renderer: () => this.pane?.renderer ?? null,
      viewport: (id: string) => {
        const b = paneOf(id)?.term.buffer.active;
        return b ? { viewportY: b.viewportY, baseY: b.baseY, length: b.length } : null;
      },
      selection: (id: string) => paneOf(id)?.term.getSelection() ?? "",
      mouseMode: (id: string) => paneOf(id)?.term.modes.mouseTrackingMode ?? "none",
      size: (id: string) => ({ cols: paneOf(id)?.term.cols ?? 0, rows: paneOf(id)?.term.rows ?? 0 }),
      focusedNode: () => this.focusedId(),
      hasScreen: (id: string) => this.hasScreen(id),
      settled: (id: string) => this.settled(id),
      osc52: () => this.osc52Writes,
    };
  }
}

export const terminals = new Terminals();
window.setInterval(() => terminals.report(), REPORT_EVERY_MS);
