// One node: a Claude Code session's runs, its terminal stream, and what the hooks report about it.
// The terminal, mirror and hook handling are carried over from the W-02 prototype, where they were
// verified with real Claude Code (docs/w02-report.md).
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import type { Config } from "./config.js";
import type { Holder, RunHandle, ExitInfo } from "./holders.js";
import type { NodeEnv } from "./env.js";
import { withNodeVars } from "./env.js";
import type { Store, Node, Run, EndReason } from "./store.js";
import { Tap } from "./tap.js";

const { Terminal } = headless;
const { SerializeAddon } = serialize;

export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "Notification",
  "Elicitation",
  "ElicitationResult",
  "Stop",
  "StopFailure",
  "SessionEnd",
] as const;

/** none: never started; running: this server holds the terminal; unverified: a recorded process
 *  exists but its terminal is not held by this server; exited: the last run ended. */
export type RunStatus = "none" | "running" | "unverified" | "exited";
export type AgentState = "unknown" | "working" | "waiting";

export interface Attention {
  kind: "permission" | "question" | "elicitation";
  summary: string;
  since: string;
  source: string;
}

export interface TimelineEntry {
  at: string;
  event: string;
  detail?: string;
  /** Whether the hook's session_id matched the run this server started. */
  matched: boolean;
  effect: "raise" | "clear" | "info" | "ignored";
}

export type StopMethod = "esc" | "ctrl-c" | "sigint" | "sigterm" | "sigkill" | "terminate";

type Listener = (msg: object) => void;

const DIALOG_FOOTER = /Esc to cancel/;
const MAX_SOCKET_PATH = 100;

function short(s: unknown, n = 90): string {
  const t = typeof s === "string" ? s : JSON.stringify(s ?? "");
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function toolSummary(tool: string, input: Record<string, unknown> | undefined): string {
  if (!input) return tool;
  if (tool === "Bash") return `Bash(${short(input.command, 70)})`;
  if (typeof input.file_path === "string") return `${tool}(${input.file_path.split("/").slice(-2).join("/")})`;
  return tool;
}

function questionAttention(input: Record<string, unknown> | undefined, source: string): Omit<Attention, "since"> {
  const qs = (input?.questions as { question?: string }[] | undefined) ?? [];
  return { kind: "question", summary: short(qs[0]?.question ?? "clarifying question"), source };
}

/** Start time (clock ticks since boot) of a process, to tell it from a later process with the same pid. */
export function procStart(pid: number): number | null {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const n = Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[19]);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export class NodeRuntime {
  handle: RunHandle | null = null;
  status: RunStatus = "none";
  attention: Attention | null = null;
  /** How the most recent notice ended; `confirmed` is false when only the screen fallback saw it. */
  lastClear: { by: string; at: string; confirmed: boolean } | null = null;
  agentState: AgentState = "unknown";
  lastStopAt: string | null = null;
  /** When a person last opened this node; replies and prompts since then are reported as unseen. */
  private seenAt: string;
  /** Hook timeline of this server process. In memory only. */
  timeline: TimelineEntry[] = [];
  readonly hookSocket: string;
  readonly runDir: string;
  private settingsFile: string;
  private hookServer: Server | null = null;
  private screenTimer: NodeJS.Timeout | null = null;
  /** Last value of each DEC private mode the node set (e.g. 1006 SGR mouse), for replay. */
  private decModes = new Map<number, boolean>();
  private mirror = new Terminal({ cols: 120, rows: 32, scrollback: 2000, allowProposedApi: true });
  private serializer = new SerializeAddon();
  private size = { cols: 120, rows: 32 };
  private termListeners = new Set<Listener>();
  /** Chunks written to the mirror but not parsed by it yet (xterm.js parses a tick later). */
  private unparsed = 0;
  private settled: (() => void)[] = [];
  /** The stream written down for measurements; only when the workbench was started with --tap. */
  private tap: Tap | null;

  constructor(
    readonly node: Node,
    private cfg: Config,
    private holder: Holder,
    private store: Store,
    private baseEnv: NodeEnv,
    private onChange: () => void,
    /** Called when a turn ends or a run ends, so the feature's worktree can be re-read. */
    private onTurnEnd: () => void = () => undefined,
  ) {
    this.mirror.loadAddon(this.serializer);
    this.runDir = join(cfg.dataDir, "nodes", node.id);
    this.tap = cfg.tapDir ? new Tap(cfg.tapDir, node.id) : null;
    this.seenAt = node.createdAt;
    if (this.runDir.length + "/hooks.sock".length > MAX_SOCKET_PATH) {
      throw new Error(`数据目录过长，无法创建节点的 Unix 套接字：${this.runDir}`);
    }
    this.hookSocket = join(this.runDir, "hooks.sock");
    this.settingsFile = join(this.runDir, "settings.json");
  }

  private cwdCheckedAt = 0;
  private cwdThere = false;

  /** Whether the session's directory is there. Every state the pages get says so of every session,
   *  so the answer is kept for a moment rather than asked of the disk each time. */
  get cwdExists(): boolean {
    const now = Date.now();
    if (now - this.cwdCheckedAt > 1000) {
      this.cwdCheckedAt = now;
      this.cwdThere = existsSync(this.node.cwd);
    }
    return this.cwdThere;
  }

  /** Of now, for the one moment it matters (before a session is started): asked of the disk again. */
  get cwdExistsNow(): boolean {
    this.cwdCheckedAt = 0;
    return this.cwdExists;
  }

  get lastRun(): Run | undefined {
    return this.store.lastRun(this.node.id);
  }

  /** Serves hook events from this node's Claude Code on a socket only this user can reach. */
  async listen(): Promise<void> {
    mkdirSync(this.runDir, { recursive: true, mode: 0o700 });
    chmodSync(this.runDir, 0o700);
    const hook = { type: "command", command: `${this.cfg.python} -I ${join(this.cfg.kitDir, "hook-relay.py")}` };
    const hooks = Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook] }]]));
    writeFileSync(this.settingsFile, JSON.stringify({ hooks }, null, 2), { mode: 0o600 });
    if (existsSync(this.hookSocket)) unlinkSync(this.hookSocket);
    this.hookServer = createServer({ allowHalfOpen: true }, (sock: Socket) => {
      let buf = "";
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => {
        buf += d;
        if (buf.length > 2_000_000) sock.destroy();
      });
      sock.on("end", () => {
        let reply = "";
        for (const line of buf.split("\n").filter(Boolean)) {
          try {
            reply = this.onHook(JSON.parse(line)) ?? reply;
          } catch {
            /* malformed */
          }
        }
        sock.end(reply);
      });
      sock.on("error", () => undefined);
    });
    await new Promise<void>((res, rej) => {
      this.hookServer!.once("error", rej);
      this.hookServer!.listen(this.hookSocket, () => {
        this.hookServer!.off("error", rej);
        res();
      });
    });
    chmodSync(this.hookSocket, 0o600);
  }

  close(): void {
    if (this.screenTimer) clearTimeout(this.screenTimer);
    this.hookServer?.close();
    if (existsSync(this.hookSocket)) unlinkSync(this.hookSocket);
  }

  /** Reconciles the last run after a server (re)start. */
  async reconcile(): Promise<void> {
    const run = this.lastRun;
    if (!run || run.endedAt) {
      this.status = run ? "exited" : "none";
      return;
    }
    if (run.holder === "tmux" && this.holder.kind === "tmux") {
      const env = this.envFor(run).env;
      const handle = await this.holder.reattach(this.node.id, run.runId, this.size.cols, this.size.rows, env);
      if (handle) {
        this.adopt(handle, run);
        this.note("server", "re-attached to tmux-held run", "info");
        return;
      }
      this.finish(run, { exitCode: this.holder.recordedExit(run.runId), signal: null, kind: "exited" }, "tmux-gone");
      return;
    }
    // Direct runs cannot be re-attached. Check whether the recorded process is still the same one.
    let same = false;
    try {
      process.kill(run.pid, 0);
      same = run.pidStart === null || procStart(run.pid) === run.pidStart;
    } catch {
      same = false;
    }
    if (same) {
      this.status = "unverified";
      this.note("server", `recorded pid ${run.pid} still exists but its terminal is not held by this server`, "info");
    } else {
      this.finish(run, { exitCode: null, signal: null, kind: "exited" }, "previous-server");
    }
  }

  private envFor(run: { runId: string }): NodeEnv {
    return withNodeVars(this.baseEnv, {
      BANYAN_NODE_ID: this.node.id,
      BANYAN_RUN_ID: run.runId,
      BANYAN_HOOK_SOCK: this.hookSocket,
    });
  }

  async start(opts: { resume?: boolean } = {}): Promise<Run> {
    if (this.status === "running" || this.status === "unverified") throw new Error("这个节点已有运行中的会话");
    // Starting is the one moment the answer must be of now: a directory may have come back or gone.
    this.cwdCheckedAt = 0;
    if (!this.cwdExists) throw new Error(`工作目录不存在：${this.node.cwd}`);
    const prev = this.lastRun;
    if (opts.resume) {
      if (!prev) throw new Error("没有可继续的会话");
      if (!prev.prompts) throw new Error("上一次运行没有提交过消息，没有可继续的对话；请启动新会话");
    }
    const runId = randomUUID();
    const sessionId = opts.resume ? prev!.sessionId : randomUUID();
    const args = [...this.cfg.claudeArgs, "--settings", this.settingsFile];
    args.push(...(opts.resume ? ["--resume", sessionId] : ["--session-id", sessionId]));
    if (this.cfg.permissionMode) args.push("--permission-mode", this.cfg.permissionMode);
    const env = this.envFor({ runId });
    this.mirror.reset();
    this.decModes.clear();
    this.attention = null;
    this.agentState = "unknown";
    const handle = await this.holder.start({
      nodeId: this.node.id,
      runId,
      cwd: this.node.cwd,
      command: this.cfg.claudeCommand,
      args,
      env: env.env,
      cols: this.size.cols,
      rows: this.size.rows,
    });
    const run: Run = {
      runId,
      sessionId,
      holder: this.holder.kind,
      pid: handle.pid,
      pidStart: procStart(handle.pid),
      startedAt: new Date().toISOString(),
      prompts: 0,
      ...(opts.resume ? { resumedFrom: prev!.runId } : {}),
    };
    this.store.runs(this.node.id).push(run);
    this.store.save();
    this.note("server", `started run ${runId.slice(0, 8)} (${opts.resume ? "resume" : "new"} session ${sessionId.slice(0, 8)}); env names: ${env.names.join(",")}`, "info");
    this.tap?.run(runId);
    // Pages drop what they showed of the previous run; the new run's first output follows on the same stream.
    for (const l of this.termListeners) l({ t: "reset", run: runId });
    this.adopt(handle, run);
    return run;
  }

  private adopt(handle: RunHandle, run: Run): void {
    this.handle = handle;
    this.status = "running";
    handle.onData((d) => {
      this.tap?.program(d);
      this.writeToMirror(d);
      this.trackModes(d);
      if (this.attention) this.scheduleScreenCheck();
      for (const l of this.termListeners) l({ t: "out", d });
    });
    handle.onExit((info) => {
      if (this.handle !== handle) return;
      this.handle = null;
      if (info.kind === "detached") {
        this.status = "unverified";
        this.note("server", "terminal client detached; run may still be alive", "info");
      } else {
        this.finish(run, info, "observed");
      }
      this.onChange();
    });
    this.onChange();
  }

  private finish(run: Run, info: ExitInfo, reason: EndReason): void {
    run.endedAt = new Date().toISOString();
    run.exitCode = info.exitCode;
    run.signal = info.signal;
    run.endReason = reason;
    this.store.save();
    this.tap?.ended();
    this.status = "exited";
    this.agentState = "unknown";
    if (this.attention) this.clearAttention("run ended");
    for (const l of this.termListeners) l({ t: "exit", run });
    this.onTurnEnd();
    this.onChange();
  }

  input(data: string): void {
    this.handle?.write(data);
    this.tap?.person(data);
    // An Esc key from the person may interrupt the turn, and Claude Code sends no event for that.
    // Whether it is still working is then no longer known; say so rather than keep "working".
    if (data === "\x1b") this.interruptedFromHere();
  }

  /** Current size of the node's terminal (what the last attached page asked for). */
  get terminalSize(): { cols: number; rows: number } {
    return { ...this.size };
  }

  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 20 || rows < 5 || cols > 500 || rows > 200) return;
    this.size = { cols, rows };
    this.tap?.size(cols, rows);
    this.mirror.resize(cols, rows);
    this.handle?.resize(cols, rows);
  }

  /**
   * The mirror parses what it is given on a later tick. Counting unparsed chunks lets a page wait
   * until the screen shows everything the node has written so far.
   */
  private writeToMirror(d: string): void {
    this.unparsed += 1;
    this.mirror.write(d, () => {
      this.unparsed -= 1;
      if (this.unparsed === 0) for (const done of this.settled.splice(0)) done();
    });
  }

  /**
   * Resolves when the mirror shows every chunk the node has written so far. At that moment the
   * mirror holds exactly what has been forwarded to pages, so a snapshot can replace the chunks
   * a page buffered while waiting, with nothing lost or sent twice.
   */
  whenSettled(): Promise<void> {
    if (this.unparsed === 0) return Promise.resolve();
    return new Promise((resolve) => this.settled.push(resolve));
  }

  /** Current screen and scrollback, from the in-memory mirror. Never written to disk. */
  snapshot(): string {
    // SerializeAddon restores only some modes (it omits 1006 SGR mouse encoding, for example), so
    // re-apply every DEC private mode the node has set, except screen-buffer switches.
    const modes = [...this.decModes]
      .filter(([m]) => ![47, 1047, 1049].includes(m))
      .map(([m, on]) => `\x1b[?${m}${on ? "h" : "l"}`)
      .join("");
    return this.serializer.serialize({ scrollback: 2000 }) + modes;
  }

  private trackModes(d: string): void {
    // Sequences split across chunks are missed; acceptable (see the W-02 report).
    for (const m of d.matchAll(/\x1b\[\?([\d;]+)([hl])/g)) {
      for (const n of m[1]!.split(";")) if (n) this.decModes.set(Number(n), m[2] === "h");
    }
  }

  subscribe(l: Listener): () => void {
    this.termListeners.add(l);
    return () => this.termListeners.delete(l);
  }

  async stop(method: StopMethod): Promise<void> {
    const h = this.handle;
    if (!h) throw new Error("no attached run");
    this.note("server", `stop requested: ${method}`, "info");
    switch (method) {
      case "esc":
        this.interruptedFromHere();
        return h.write("\x1b");
      case "ctrl-c":
        this.interruptedFromHere();
        return h.write("\x03");
      case "sigint":
        return h.signal("SIGINT");
      case "sigterm":
        return h.signal("SIGTERM");
      case "sigkill":
        return h.signal("SIGKILL");
      case "terminate":
        return h.terminate();
    }
  }

  private interruptedFromHere(): void {
    if (this.agentState === "working") {
      this.agentState = "unknown";
      this.onChange();
    }
  }

  /** Workbench shutdown: tmux-held runs keep going; directly held runs are ended. */
  async shutdown(): Promise<void> {
    if (!this.handle) return;
    if (this.holder.kind === "tmux") return this.handle.detach();
    await this.handle.terminate();
  }

  /**
   * The person confirmed that an unverified run counts as ended. The recorded process is not
   * signalled: the workbench does not hold its terminal and cannot tell what it is.
   */
  release(): void {
    const run = this.lastRun;
    if (this.status !== "unverified" || !run) throw new Error("只有运行待核实的节点可以标记为已结束");
    this.note("server", "run marked ended by a person; process not signalled", "info");
    this.finish(run, { exitCode: null, signal: null, kind: "exited" }, "released");
  }

  /** A person opened this node in the workbench. */
  markSeen(): void {
    this.seenAt = new Date().toISOString();
    this.onChange();
  }

  /** Whether something needs this person since they last opened the node. */
  get unseen(): boolean {
    const at = this.attention ? this.attention.since : this.status === "running" ? this.lastStopAt : null;
    return !!at && at > this.seenAt;
  }

  private note(event: string, detail: string, effect: TimelineEntry["effect"], matched = true): void {
    this.timeline.push({ at: new Date().toISOString(), event, detail, matched, effect });
    if (this.timeline.length > 500) this.timeline.shift();
  }

  private raise(a: Omit<Attention, "since">): void {
    this.attention = { ...a, since: new Date().toISOString() };
    this.onChange();
  }

  private clearAttention(by: string, confirmed = true): void {
    if (!this.attention) return;
    this.note("attention", `cleared by ${by}${confirmed ? "" : " (unconfirmed)"}`, "clear");
    this.attention = null;
    this.lastClear = { by, at: new Date().toISOString(), confirmed };
    this.onChange();
  }

  /**
   * Fallback for prompts that end without any hook event (Claude Code 2.1.331 sends none when the
   * user picks "No" or presses Esc). It can only clear a notice raised by a hook, never raise one,
   * and the clear is recorded as unconfirmed. The footer text is version-specific.
   */
  private scheduleScreenCheck(): void {
    if (this.screenTimer) return;
    this.screenTimer = setTimeout(() => {
      this.screenTimer = null;
      if (!this.attention) return;
      if (Date.now() - Date.parse(this.attention.since) < 1500) return this.scheduleScreenCheck();
      if (DIALOG_FOOTER.test(this.visibleText())) return;
      // Give Claude Code a moment to send a confirming event (PostToolUse etc.) first.
      const since = this.attention.since;
      setTimeout(() => {
        if (this.attention?.since === since && !DIALOG_FOOTER.test(this.visibleText())) {
          this.clearAttention("screen: dialog no longer visible, no Claude Code event", false);
        }
      }, 3000);
    }, 500);
  }

  private visibleText(): string {
    const b = this.mirror.buffer.active;
    const lines: string[] = [];
    for (let i = b.viewportY; i < b.viewportY + this.mirror.rows; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  private onHook(msg: { node?: string; run?: string; payload?: Record<string, unknown> }): string | undefined {
    const p = msg.payload ?? {};
    const event = String(p.hook_event_name ?? "?");
    const run = this.lastRun;
    const matched = !!run && !run.endedAt && p.session_id === run.sessionId && msg.run === run.runId;
    const tool = typeof p.tool_name === "string" ? p.tool_name : "";
    const input = p.tool_input as Record<string, unknown> | undefined;
    const ntype = typeof p.notification_type === "string" ? p.notification_type : "";
    const failure = event === "PostToolUseFailure" && p.error !== undefined ? `error: ${short(p.error, 80)}` : "";
    const detail = [ntype, tool && toolSummary(tool, input), failure].filter(Boolean).join(" ");
    if (!matched) {
      this.note(event, `${detail} (session/run mismatch; ignored)`, "ignored", false);
      return undefined;
    }
    let effect: TimelineEntry["effect"] = "info";
    switch (event) {
      case "SessionStart":
        // Claude Code says its session has begun: a new one, or one resumed. It is up and waits for
        // input. A session that starts again in the middle of a turn (after compaction) keeps working.
        if (this.agentState !== "working") this.agentState = "waiting";
        break;
      case "UserPromptSubmit":
        this.agentState = "working";
        run!.prompts += 1;
        this.store.save();
        if (this.attention) this.clearAttention(event);
        break;
      case "PermissionRequest":
        effect = "raise";
        if (tool === "AskUserQuestion") {
          // AskUserQuestion is shown through the permission flow; keep it classified as a question.
          if (this.attention?.kind !== "question") this.raise(questionAttention(input, event));
        } else {
          this.raise({ kind: "permission", summary: toolSummary(tool, input), source: event });
        }
        break;
      case "PreToolUse":
        if (tool === "AskUserQuestion") {
          effect = "raise";
          this.raise(questionAttention(input, event));
        }
        break;
      case "Notification":
        if (ntype === "permission_prompt" && !this.attention) {
          effect = "raise";
          this.raise({ kind: "permission", summary: short(p.message ?? "permission needed"), source: `${event}:${ntype}` });
        } else if (ntype.startsWith("elicitation") && ntype !== "elicitation_complete" && ntype !== "elicitation_response") {
          effect = "raise";
          this.raise({ kind: "elicitation", summary: short(p.message ?? "input requested"), source: `${event}:${ntype}` });
        }
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionDenied":
      case "ElicitationResult":
        if (this.attention) {
          effect = "clear";
          this.clearAttention(`${event}${tool ? `(${tool})` : ""}`);
        } else if (this.lastClear && !this.lastClear.confirmed) {
          // A late event confirms a notice that the screen fallback had already cleared.
          this.lastClear = { ...this.lastClear, confirmed: true, by: `${this.lastClear.by}; confirmed by ${event}` };
          this.note("attention", `earlier screen clear confirmed by ${event}`, "clear");
        }
        break;
      case "Stop":
      case "StopFailure":
        this.agentState = "waiting";
        this.lastStopAt = new Date().toISOString();
        if (this.attention) {
          effect = "clear";
          this.clearAttention(event);
        }
        this.onTurnEnd();
        break;
      case "SessionEnd":
        if (this.attention) this.clearAttention(event);
        break;
    }
    this.note(event, detail, effect, true);
    this.onChange();
    return undefined;
  }

  toJSON() {
    const run = this.lastRun;
    return {
      id: this.node.id,
      requirementId: this.node.requirementId,
      kind: this.node.kind,
      name: this.node.name,
      parentId: this.node.parentId,
      featureId: this.node.featureId,
      repoId: this.node.repoId,
      cwd: this.node.cwd,
      cwdExists: this.cwdExists,
      status: this.status,
      agentState: this.agentState,
      attention: this.attention,
      unseen: this.unseen,
      lastStopAt: this.lastStopAt,
      lastClear: this.lastClear,
      holder: this.holder.kind,
      run: run
        ? {
            runId: run.runId,
            sessionId: run.sessionId,
            pid: run.pid,
            startedAt: run.startedAt,
            prompts: run.prompts,
            resumedFrom: run.resumedFrom ?? null,
            endedAt: run.endedAt ?? null,
            exitCode: run.exitCode ?? null,
            signal: run.signal ?? null,
            endReason: run.endReason ?? null,
          }
        : null,
      runCount: this.store.runs(this.node.id).length,
    };
  }
}
