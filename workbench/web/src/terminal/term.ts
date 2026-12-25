// One terminal, for the session on screen. The page holds no other: a session that is not on
// screen has no terminal here (the workbench keeps every session's screen), so a page with a
// hundred sessions costs what one terminal costs, where it used to hold a live terminal for every
// session ever looked at, each parsing and drawing in the background.
//
// Making a terminal, and its drawing, is the costlier part of entering a session, so the terminal
// is kept for the next session shown in its place, and let go of only when its screen has to start
// over in a way that may not be trusted (the watch below). Nothing of the session shown before
// reaches the next one: before a new screen the terminal is given its full reset (RIS), written
// like anything else, so that it comes after whatever was still waiting to be drawn. That this is
// so is looked at by `modes.mjs` of the measurements (keys go out plainly, text wraps, mouse
// tracking and character sets are off).
//
// React never reconciles this element: this class owns it, and only reports whether the session on
// screen has a screen to show. Carried over from the phase-1 page, where it was verified with real
// Claude Code; the one terminal and the drawing are new (2026-12-09, experiments/perf).
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { session } from "@/lib/api";
import { copyText, hasClipboardApi, isMac } from "@/lib/clipboard";
import { tell } from "@/state/store";
import { getTheme, onTheme, type Theme } from "@/state/theme";
import { toast } from "sonner";

/** How the terminal is drawn. `webgl` draws every cell into one texture and is by far the faster
 *  where the browser has it; `dom` is the library's own drawing into the page's document. */
export type Renderer = "webgl" | "dom";
/** With `dom` in the browser's storage under this name, the library's own drawing is used (should
 *  WebGL misbehave on a machine); otherwise the faster one is tried first. */
const RENDERER_KEY = "banyan.terminal.renderer";
/** As much scrollback as the workbench keeps of a session's screen: that is what comes back when
 *  the session is shown again, so more would only hold what is never seen. */
const SCROLLBACK = 2000;
/** How long the screen of the session on screen may take to arrive after the workbench was reached.
 *  A session that is shown again gets it in a few tens of milliseconds; when none has come in this
 *  time something is stuck, and the terminal is made anew. */
const SCREEN_WITHIN_MS = 5000;
/** How often the page tells the workbench what a key cost, for its log. */
const REPORT_EVERY_MS = 60_000;
const REPORTED_KEYS = 240;
/** How long after a program asked to copy the copy chord copies that again (when no key came between). */
const COPY_AGAIN_MS = 60_000;

/** Tells the person what reached the clipboard: Claude Code's own line says a tmux buffer, which is
 *  not where the page puts it. */
function copied(text: string, ok: boolean): void {
  const chord = isMac() ? "⌘C" : "Ctrl+C";
  if (ok) toast(`已复制 ${[...text].length} 个字`, { id: "terminal-copy", duration: 2000 });
  else toast.error("浏览器没让页面写剪贴板", { id: "terminal-copy", description: `按 ${chord} 复制刚选中的文字。`, duration: 8000 });
}

/** The terminal's colours, VS Code's terminal in the page's theme (state/theme.ts). Dark: the
 *  owner's choice, 2026-12-25 (pure white on black was too bright to look at), the background as the
 *  owner's VS Code has it. Light: VS Code's light theme, its panel background. */
const THEMES: Record<Theme, ITheme> = {
  dark: {
    background: "#191a1b",
    foreground: "#cccccc",
    cursor: "#aeafad",
    cursorAccent: "#191a1b",
    selectionBackground: "#264f78",
    black: "#000000",
    red: "#cd3131",
    green: "#0dbc79",
    yellow: "#e5e510",
    blue: "#2472c8",
    magenta: "#bc3fbc",
    cyan: "#11a8cd",
    white: "#e5e5e5",
    brightBlack: "#666666",
    brightRed: "#f14c4c",
    brightGreen: "#23d18b",
    brightYellow: "#f5f543",
    brightBlue: "#3b8eea",
    brightMagenta: "#d670d6",
    brightCyan: "#29b8db",
    brightWhite: "#e5e5e5",
  },
  light: {
    background: "#f8f8f8",
    foreground: "#3b3b3b",
    cursor: "#000000",
    cursorAccent: "#f8f8f8",
    selectionBackground: "#add6ff",
    black: "#000000",
    red: "#cd3131",
    green: "#107c10",
    yellow: "#949800",
    blue: "#0451a5",
    magenta: "#bc05bc",
    cyan: "#0598bc",
    white: "#555555",
    brightBlack: "#666666",
    brightRed: "#cd3131",
    brightGreen: "#14ce14",
    brightYellow: "#b5ba00",
    brightBlue: "#0451a5",
    brightMagenta: "#bc05bc",
    brightCyan: "#0598bc",
    brightWhite: "#a5a5a5",
  },
};
/** Claude Code picks its own colours for a dark terminal unless told otherwise: on the light one the
 *  terminal darkens what would be too faint, as VS Code's terminal does (its contrast of 4.5). */
const CONTRAST: Record<Theme, number> = { dark: 1, light: 4.5 };

/** A session on screen and the terminal that shows it. */
export interface Pane {
  id: string;
  root: HTMLElement;
  /** The terminal showing this session; kept when the showing ends, for the session shown next. */
  term: Terminal;
  fit: FitAddon;
  renderer: Renderer;
  observer: ResizeObserver;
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

/** One key, as the person who typed it feels it: when it left the terminal, when the workbench's
 *  answer came (the program's echo: the workbench, the program and the network both ways), and when
 *  that answer was drawn in a frame. */
interface Pulse {
  sent: number;
  arrived?: number;
  /** When the terminal had the answer parsed: the write's callback, which comes with the frame that drew it. */
  parsed?: number;
  drawn?: number;
  /** Between the two frames after the answer came: how fast frames come on this machine just then. */
  frame?: number;
  /** The page was in the background, or had not the focus, when the key was typed: then its frames wait. */
  aside: boolean;
}

const NOTE = "\x1b[33m";
/** The terminal's own full reset: everything a program set is as it was when the terminal was
 *  made. Being written, not called, it keeps its place in the order of what is written. */
const RESET = "\x1bc";

/** What draws with WebGL in this browser, as it names it: SwiftShader or llvmpipe in the name
 *  means there is no graphics processor behind it, and frames are slow. Asked once, with a context of
 *  its own that is let go at once. Shortened, for the log. */
function gpuOf(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "no WebGL2";
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = info ? (gl.getParameter(info.UNMASKED_RENDERER_WEBGL) as string) : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name ? name.slice(0, 80) : "WebGL2";
  } catch {
    return "unknown";
  }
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
  /** The pane let go of most recently, with its terminal: kept for the session shown next. */
  private spare: Pane | null = null;
  private seen = new Map<string, Remembered>();
  /** Sessions that left the workbench: nothing is shown or asked for them again. */
  private gone = new Set<string>();
  private listeners = new Set<() => void>();
  private osc52Writes: { node: string; length: number; ok: boolean }[] = [];
  /** What a program in the session last asked to copy (Claude Code, for a drag in its fullscreen
   *  view), until the next key: the copy chord then copies it, within the key itself. */
  private lastCopy: { text: string; at: number } | null = null;
  /** Ends the wait for the page to come to the foreground when the watch of a screen is paused by it. */
  private watchVisible: (() => void) | null = null;
  /** The keyboard cannot be given to a pane that is out of sight: when the person enters a session
   *  whose screen has yet to arrive, this says to give it as soon as the screen is there. */
  private focusWhenReady = false;
  /** What draws with WebGL, as the browser names it; read once, for the log. */
  private gpu: string | null = null;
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

  constructor() {
    // The terminals take the page's colours when the person switches them.
    onTheme(() => {
      for (const p of [this.pane, this.spare]) {
        if (!p?.term) continue;
        p.term.options.theme = THEMES[getTheme()];
        p.term.options.minimumContrastRatio = CONTRAST[getTheme()];
      }
    });
  }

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
    if (value) this.stopWatching();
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
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }

  /** Shows a session in the one place the page has for a terminal, in the place of the session
   *  shown before it (the workbench keeps that one's screen, so nothing of it is lost). With no
   *  session, nothing is held. */
  select(id: string | null, focus: boolean): void {
    if (id && this.gone.has(id)) return;
    if (id && this.pane?.id === id) {
      if (focus) {
        if (this.pane.ready) this.focus();
        else this.focusWhenReady = true;
      }
      return;
    }
    this.stopWatching();
    const before = this.pane;
    if (before) {
      this.remade.delete(before.id);
      // Where the person had scrolled to, and the screen as it was, are kept for when the session
      // is shown again.
      const b = before.term.buffer.active;
      const earlier = this.seen.get(before.id);
      if (!this.gone.has(before.id)) {
        this.seen.set(before.id, {
          scroll: before.screen ? b.viewportY - b.baseY : (earlier?.scroll ?? 0),
          text: before.screen ? screenOf(before) : (earlier?.text ?? ""),
        });
      }
      // Hidden and kept, with its terminal, for the session shown next. There is one such pane at
      // most: the one kept is taken by the session shown next.
      this.spare = null;
      this.release(before);
      this.spare = before;
      this.pane = null;
    }
    this.focusWhenReady = focus;
    if (!id || !this.host || this.stopped) {
      this.notify();
      return;
    }
    const kept = this.spare;
    const p = kept ?? this.create();
    this.spare = null;
    this.pane = p;
    p.id = id;
    p.root.dataset.node = id;
    this.host.append(p.root);
    p.observer.observe(p.root);
    // Nothing of what the terminal showed before is kept, and the pane stays out of sight until
    // the workbench's screen of this session is written.
    if (kept) this.startOver(p, true);
    this.sendSize(p);
    this.connect(p);
    this.notify();
  }

  /** A new pane with its terminal, shown to nobody yet. */
  private create(): Pane {
    if (!this.host) throw new Error("terminals have no host element yet");
    const root = document.createElement("div");
    root.className = "term-pane active";
    this.host.append(root);
    const p: Pane = { id: "", root, term: undefined as unknown as Terminal, fit: undefined as unknown as FitAddon, renderer: "dom", observer: new ResizeObserver(() => this.pane === p && this.sendSize(p)), ws: null, size: { cols: 0, rows: 0 }, screen: false, ready: false };
    p.observer.observe(root);
    this.mount(p);
    // Fitted before anything is written: a screen is drawn for the size the session has, and would
    // come out wrapped at the terminal's starting width until it was fitted.
    this.sendSize(p);
    return p;
  }

  /** The terminal in a pane, with all that is attached to it: made for a pane that has none, it
   *  lives as long as the page shows sessions in it. */
  private mount(p: Pane): void {
    const term = new Terminal({
      cursorBlink: true,
      scrollback: SCROLLBACK,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", "Noto Sans Mono CJK SC", monospace',
      fontSize: 14,
      allowProposedApi: true,
      theme: THEMES[getTheme()],
      minimumContrastRatio: CONTRAST[getTheme()],
      // Claude Code holds the mouse; ⌥ (Alt elsewhere: Shift) while dragging selects in the terminal itself.
      macOptionClickForcesSelection: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(p.root);
    p.term = term;
    p.fit = fit;
    p.renderer = this.loadRenderer(term);

    term.onData((d) => {
      if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d }));
      // A key (a paste is longer): its answer is waited for, and noted with where the page was: in
      // the background, or without the focus, its frames wait.
      if (d.length <= 4) this.pulse = { sent: performance.now(), aside: document.visibilityState !== "visible" || !document.hasFocus() };
    });
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      // Chords the page keeps for itself (switching sessions, opening panels).
      if (this.onKey?.(e)) {
        e.preventDefault();
        return false;
      }
      // Copy: Ctrl+Shift+C (⌘⇧C), and the usual chord with something selected: ⌘C on a Mac, Ctrl+C
      // elsewhere (with nothing selected, Ctrl+C is the program's own interrupt).
      // Claude Code holds the mouse, so a drag selects in Claude Code, not in the terminal: what it
      // last asked to copy is copied again by the same chord, now with the key in hand (a browser
      // may have refused the copy that came with no key; on a Mac nothing else reaches ⌘C).
      if (["Control", "Meta", "Shift", "Alt"].includes(e.key)) return true;
      const recent = this.lastCopy && performance.now() - this.lastCopy.at < COPY_AGAIN_MS ? this.lastCopy.text : "";
      this.lastCopy = null;
      if (e.code === "KeyC" && (e.ctrlKey || e.metaKey) && !e.altKey) {
        const sel = (term.hasSelection() ? term.getSelection() : "") || recent;
        if (sel && (e.shiftKey || (e.metaKey && isMac()) || (e.ctrlKey && !e.metaKey && !isMac()))) {
          e.preventDefault();
          void copyText(sel).then((ok) => copied(sel, ok));
          return false;
        }
      }
      // Paste: Ctrl+V (⌘V) and with Shift. Where the browser has the Clipboard API the text is read
      // and pasted; elsewhere the browser itself pastes into the terminal's field, and the terminal
      // library sends that the same way (bracketed paste). (On the owner's page, opened by http,
      // there is no Clipboard API: this used to throw and nothing was pasted.)
      if (e.code === "KeyV" && (e.ctrlKey || e.metaKey) && !e.altKey) {
        if (hasClipboardApi()) {
          e.preventDefault();
          void navigator.clipboard
            .readText()
            .then((t) => t && term.paste(t))
            .catch(() => undefined);
        }
        return false;
      }
      // xterm.js sends a bare CR for Shift+Enter, which Claude Code treats as submit. Send ESC CR
      // (Meta+Enter), which Claude Code treats as a newline.
      if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "in", d: "\x1b\r" }));
        return false;
      }
      return true;
    });
    // OSC 52: programs in the session may ask to set the clipboard (Claude Code does this for its
    // own mouse selection). Writes are honoured, also where the browser has no Clipboard API;
    // clipboard *reads* ("?") are always refused.
    term.parser.registerOscHandler(52, (data) => {
      const payload = data.slice(data.indexOf(";") + 1);
      if (payload === "?") return true;
      try {
        const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
        const text = new TextDecoder().decode(bytes);
        // Under tmux the same request comes twice (in its passthrough, and from its own buffer).
        const again = this.lastCopy?.text === text && performance.now() - this.lastCopy.at < 2000;
        this.lastCopy = { text, at: performance.now() };
        void copyText(text).then((ok) => {
          this.osc52Writes.push({ node: p.id, length: text.length, ok });
          if (!again) copied(text, ok);
        });
      } catch {
        /* malformed */
      }
      return true;
    });
  }

  /** A pane that is not shown any more: its socket is closed and its element leaves the page. Its
   *  terminal stays, to show the next session in. */
  private release(p: Pane): void {
    p.observer.disconnect();
    if (p.ws) {
      p.ws.onclose = null;
      p.ws.close();
      p.ws = null;
    }
    this.setReady(p, false);
    p.root.remove();
  }

  /** Ends a pane for good, its terminal with it. */
  private dispose(p: Pane): void {
    this.release(p);
    // The add-ons (the fitting, the drawing) are let go of with it; the drawing gives up its
    // context at once, which the browser would otherwise count against its few.
    p.term.dispose();
    p.screen = false;
  }

  /** The screen of the pane starts over: nothing of what was shown is kept. With `hidden`, the pane
   *  stays out of sight until something new has been written (another session is to be shown here;
   *  the connection had dropped and the workbench's screen is about to come); without it, what the
   *  page says of a session that has no screen is shown at once (a new run is starting in it). */
  private startOver(p: Pane, hidden: boolean): void {
    p.term.write(RESET);
    p.term.clearSelection();
    p.screen = false;
    this.setReady(p, !hidden);
  }

  /** The faster drawing, when the browser can do it; the person may have asked for the library's own. */
  private loadRenderer(term: Terminal): Renderer {
    let wanted: string | null = null;
    try {
      wanted = localStorage.getItem(RENDERER_KEY);
    } catch {
      /* the default */
    }
    if (this.gpu === null) this.gpu = gpuOf();
    if (wanted !== "dom" && !this.avoidFastDrawing) {
      try {
        const webgl = new WebglAddon();
        term.loadAddon(webgl);
        // When the browser takes its context away, the library goes back to drawing into the
        // document by itself once the add-on is let go.
        webgl.onContextLoss(() => webgl.dispose());
        this.gpu = this.gpu ?? gpuOf();
        return "webgl";
      } catch {
        /* no WebGL here: the document it is */
      }
    }
    return "dom";
  }

  /** Drops what is kept of sessions that left the workbench (a requirement or a project was
   *  deleted), and shows nothing when one of them was on screen. Nothing is asked for them
   *  again: there is nothing left to reach. */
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
    requestAnimationFrame(() => this.pane === p && this.sendSize(p));
  }

  /** The size of the pane changed while it was hidden (the layout moved): measure again. */
  refitActive(): void {
    if (this.pane) this.refit(this.pane);
  }

  private sendSize(p: Pane): void {
    const dims = p.fit.proposeDimensions();
    if (!dims || !dims.cols || !dims.rows) return;
    // The terminal is fitted whenever the space it has no longer matches it, which can happen
    // while it was hidden or when the page was zoomed. The session is told only when its size
    // differs from the one the workbench was last given, so that showing a pane does not touch it.
    if (dims.cols !== p.term.cols || dims.rows !== p.term.rows) p.fit.fit();
    if (p.term.cols === p.size.cols && p.term.rows === p.size.rows) return;
    p.size = { cols: p.term.cols, rows: p.term.rows };
    if (p.ws?.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify({ t: "resize", cols: p.term.cols, rows: p.term.rows }));
  }

  /** Asks the workbench for the session's screen. With nothing shown of this session yet, the pane
   *  stays out of sight until the workbench has said whether it has a screen; after a connection
   *  that dropped, what was on screen stays until the answer comes. */
  private connect(p: Pane, attempt = 0): void {
    if (this.stopped || this.gone.has(p.id)) return;
    if (!p.screen) this.setReady(p, false);
    this.open(p, attempt);
  }

  /** Ends the watch of the screen of the session on screen, and the wait for the page to come to the foreground. */
  private stopWatching(): void {
    if (this.watchdog !== null) {
      window.clearTimeout(this.watchdog);
      this.watchdog = null;
    }
    if (this.watchVisible) {
      document.removeEventListener("visibilitychange", this.watchVisible);
      this.watchVisible = null;
    }
  }

  /** The workbench was reached for this session: its screen must arrive now, or once the page is in
   *  the foreground. */
  private expectScreen(p: Pane): void {
    const watch = () => {
      this.watchdog = window.setTimeout(() => {
        this.watchdog = null;
        // Only a session whose screen is still owed, and only once for a session: when the workbench
        // is down the socket does not open, and reconnecting is the socket's own business.
        if (this.pane !== p || p.ready || this.remade.has(p.id) || !p.ws || p.ws.readyState !== WebSocket.OPEN) return;
        // A page in the background (its tab hidden or its window covered) gets no frames, so nothing
        // of the terminal is drawn and the screen does not count as arrived until it is looked at
        // again: on 2026-12-10 the watch took that for a stuck screen and remade the terminal. The
        // five seconds start when the page is in the foreground.
        if (document.hidden) {
          this.watchVisible = () => {
            this.watchVisible = null;
            if (!document.hidden) watch();
            else this.expectScreen(p);
          };
          document.addEventListener("visibilitychange", this.watchVisible);
          return;
        }
        this.remade.add(p.id);
      console.error("Banyan: the screen of the session did not arrive; the terminal is made anew.");
        this.avoidFastDrawing = true;
        const id = p.id;
        const focus = this.focusWhenReady;
        this.dispose(p);
        this.pane = null;
        this.select(id, focus);
      }, SCREEN_WITHIN_MS);
    };
    this.stopWatching();
    watch();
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
        // A screen was on show (the connection had dropped and is back): the workbench's now takes
        // its place, and the pane is out of sight for the moment in between.
        if (p.screen) this.startOver(p, true);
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
            pulse.parsed = performance.now() - pulse.sent;
            // Two more frames: the first shows what was parsed, and the time to the second says how
            // fast frames come just then (on 2026-12-09 and 10 the owner's page took some 190 to 270 ms
            // to the first frame when the session was idle, and one frame when it was writing).
            requestAnimationFrame((t1) =>
              requestAnimationFrame((t2) => {
                pulse.frame = t2 - t1;
                pulse.drawn = performance.now() - pulse.sent;
                this.pulses.push(pulse);
                if (this.pulses.length > REPORTED_KEYS) this.pulses.shift();
              }),
            );
          }
          if (p.ws === ws) this.setReady(p, true);
        });
      } else if (msg.t === "reset") {
        // A new run started in this session: its screen replaces what the previous run left, and
        // the page says that Claude Code is starting until the run has written something.
        this.startOver(p, false);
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
      if (!this.stopped && !this.gone.has(p.id)) setTimeout(() => this.pane === p && this.connect(p, attempt + 1), Math.min(5000, 300 * 2 ** attempt));
    };
  }

  /** Tells the workbench what keys cost since the last time, for its log: how the terminal feels
   *  on the person's own machine, with their own network, can be read there. Numbers, and what
   *  the browser says of what draws. */
  report(): void {
    const pulses = this.pulses;
    const output = this.output;
    this.pulses = [];
    this.output = { messages: 0, bytes: 0 };
    if (!pulses.length && !output.messages) return;
    const arrived = pulses.filter((x) => x.arrived !== undefined).map((x) => x.arrived!);
    const drawn = pulses.filter((x) => x.drawn !== undefined).map((x) => x.drawn!);
    const parsed = pulses.filter((x) => x.parsed !== undefined).map((x) => x.parsed!);
    const frames = pulses.filter((x) => x.frame !== undefined).map((x) => x.frame!);
    tell({
      t: "perf",
      renderer: this.pane?.renderer ?? null,
      keys: pulses.length,
      answerP50: middle(arrived, 0.5),
      answerP95: middle(arrived, 0.95),
      screenP50: middle(drawn, 0.5),
      screenP95: middle(drawn, 0.95),
      parsedP50: middle(parsed, 0.5),
      frameP50: middle(frames, 0.5),
      aside: pulses.filter((x) => x.aside).length,
      gpu: this.gpu,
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
