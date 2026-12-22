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
import { sessionToolsFile } from "./config.js";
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
  "PreCompact",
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
/** Claude Code's question whether the session's folder is trusted (2.1.303). */
const TRUST_PROMPT = /Is this a project you created or one you trust[\s\S]*Yes, I trust this folder/;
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

/** What other Claude Code sessions on this machine call a session of the workbench: its title as one
 *  word (Chinese stays readable) and the end of its id, so that two sessions of one title, or
 *  sessions of two workbenches, are never one name. Given to Claude Code with --name. */
export function sessionName(node: Node): string {
  const title = node.name.replace(/\s+/g, "-").replace(/[^\p{L}\p{N}._-]/gu, "").slice(0, 40);
  return `${title || "session"}-${node.id.replace(/^n_/, "").slice(-6)}`;
}

/** Another session of the same requirement, as a session is told of it and as a message is matched to it. */
export interface Peer {
  id: string;
  /** What other Claude Code sessions call it. */
  name: string;
  title: string;
  kind: Node["kind"];
  cwd: string;
  /** Where it listens for the messages of other sessions, once its hooks have said so. */
  socket: string | null;
  /** Whether the session is running now; only running ones are told of as collaborators. */
  running: boolean;
}

/** A message between two Claude Code sessions (Claude Code's own SendMessage), as the tree shows it. */
export interface Mail {
  /** to: this session sent it; from: it came from another session. */
  dir: "to" | "from";
  /** The other session, when it is one of this workbench's. */
  node: string | null;
  /** How it was addressed, or who sent it: the session's name. */
  peer: string;
  text: string;
  at: string;
}

/** The prompt of a turn that a message of another Claude Code session started (UserPromptSubmit). */
const CROSS_SESSION = /^<cross-session-message\b([^>]*)>([\s\S]*)<\/cross-session-message>\s*$/;

/** What a session is told of the other sessions of its requirement, and of what it may ask its workbench for. */
function rosterText(
  requirement: string,
  self: Peer,
  others: Peer[],
  repositories: string[],
  opener: string | null,
  lead: string | null,
  entry: boolean,
): string {
  const line = (p: Peer) => `「${p.name}」（${p.kind === "project" ? "入口会话" : "成员会话"}，目录 ${p.cwd}）`;
  return [
    `[Banyan] 你在 Banyan 工作台的需求「${requirement}」里，这个会话的名字是「${self.name}」。`,
    entry ? "你是这个需求的入口负责人。" : opener ? `开你的会话是「${opener}」；你的进展和结果默认向它汇报，不要自动报给负责人，除非任务说明另有指定。` : "这个会话由人开启。",
    lead && !entry ? `这个需求的入口负责人是「${lead}」。` : "",
    others.length ? `同一需求里现在运行着的其他会话：${others.map(line).join("；")}。` : "同一需求里现在没有别的会话在运行。",
    "要和它们说话用 SendMessage，to 填它们的名字；看现在有哪些会话，用 banyan 的 sessions 工具；查看自己收发的消息和待送达消息，用 messages 工具。对方用 SendMessage 回你时，你会自动开始新的一轮：等汇报时结束这一轮就好，不要反复调用 messages 或 sessions 轮询。",
    `这个项目登记的仓库：${repositories.join("、") || "（还没有）"}。要开一个新的会话交给它一件事，用 banyan 的 open_session 工具（可以指定仓库和起始提交，任务说明一次写全）。`,
    "要结束或继续会话，用 close_session / resume_session；只能操作自己的子孙会话，不能结束自己。负责人长上下文需要换新会话接替时，用 handoff_session 写一份交接总结。",
  ].filter(Boolean).join(" ");
}

/** What a session is told when its workbench keeps it off the channel between sessions: no names
 *  and nobody to write to, but it can still use its tools. */
function toolsText(repositories: string[]): string {
  return `这个项目登记的仓库：${repositories.join("、") || "（还没有）"}。要开一个新的会话用 open_session，结束用 close_session，继续用 resume_session，查看消息用 messages；负责人需要换新会话接替时用 handoff_session。一个会话只能操作自己的子孙会话，不能结束自己。`;
}

/** The output of a hook that adds context to the session's next turn. */
const contextOutput = (event: "SessionStart" | "UserPromptSubmit", text: string) => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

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
  /** The name Claude Code gave this run, as its SessionStart hook reported it; else the one it was started with. */
  private peerName: string | null = null;
  /** Where this run listens for the messages of other Claude Code sessions, as its hooks report it. */
  private peerSocket: string | null = null;
  /** The list of the other sessions of the requirement last given to this one as context. */
  private rosterGiven = "";
  /** The latest message this session sent to or received from another Claude Code session. */
  mail: Mail | null = null;
  /** The session this one sent a message to and has not heard back from since. */
  waitingFor: string | null = null;
  /** The current turn began with a message of another session, so what it sends is an answer. */
  private turnFromPeer = false;
  /** The opening brief, sent once Claude Code has started and is waiting for input. */
  private pendingPrompt: string | null = null;
  /** Whether the folder-trust prompt of this run has been answered. */
  private trustAnswered = false;
  private trustTimer: NodeJS.Timeout | null = null;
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
    /** Called when a turn ends or a run ends, so the session's worktree can be re-read. */
    private onTurnEnd: () => void = () => undefined,
    /** The other sessions of the requirement, running or ended. */
    private peersOf: () => Peer[] = () => [],
    /** What a session asks its workbench for through the socket its hooks use (its tools). */
    private onOperation: ((op: string, args: unknown) => Promise<unknown>) | null = null,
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

  /** What other Claude Code sessions call this one now. */
  get sessionName(): string {
    return this.peerName ?? this.lastRun?.sessionName ?? sessionName(this.node);
  }

  get messagingSocket(): string | null {
    return this.peerSocket;
  }

  /** Serves hook events from this node's Claude Code on a socket only this user can reach. */
  async listen(): Promise<void> {
    mkdirSync(this.runDir, { recursive: true, mode: 0o700 });
    chmodSync(this.runDir, 0o700);
    const hook = { type: "command", command: `${this.cfg.python} -I ${join(this.cfg.kitDir, "hook-relay.py")}` };
    const hooks = Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook] }]]));
    // A workbench that is only for checks takes its sessions off the channel through which Claude
    // Code sessions of this user message each other.
    const settings: Record<string, unknown> = {
      hooks,
      permissions: {
        allow: [
          "mcp__banyan__open_session",
          "mcp__banyan__sessions",
          "mcp__banyan__close_session",
          "mcp__banyan__resume_session",
          "mcp__banyan__repositories",
          "mcp__banyan__messages",
          "mcp__banyan__handoff_session",
        ],
      },
    };
    if (!this.cfg.peerMessages) settings.env = { CLAUDE_CODE_HARBOR_KITE: "0" };
    writeFileSync(this.settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
    if (existsSync(this.hookSocket)) unlinkSync(this.hookSocket);
    this.hookServer = createServer({ allowHalfOpen: true }, (sock: Socket) => {
      let buf = "";
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => {
        buf += d;
        if (buf.length > 2_000_000) sock.destroy();
      });
      // Hooks answer at once; a request of the session itself (a call of one of its tools) is
      // answered when it is done. They never share a connection.
      sock.on("end", async () => {
        let reply = "";
        for (const line of buf.split("\n").filter(Boolean)) {
          let msg: { op?: unknown; node?: string; run?: string; socket?: unknown; payload?: Record<string, unknown> } | undefined;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (!msg) continue;
          try {
            reply = typeof msg.op === "string" ? await this.onRequest(msg) : (this.onHook(msg) ?? reply);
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
      // Re-attaching redraws only the screen: what scrolled off before is put back first, so that
      // the person can scroll back to what the session said before the workbench restarted.
      const earlier = (await this.holder.history?.(this.node.id, env)) ?? "";
      if (earlier.trim()) this.writeToMirror(earlier.replace(/\n$/, "").replace(/\n/g, "\r\n") + "\r\n");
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

  async start(opts: { resume?: boolean; prompt?: string } = {}): Promise<Run> {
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
    const name = sessionName(this.node);
    const args = [...this.cfg.claudeArgs, "--settings", this.settingsFile, "--name", name, "--mcp-config", sessionToolsFile(this.cfg)];
    args.push(...(opts.resume ? ["--resume", sessionId] : ["--session-id", sessionId]));
    // Every session runs with bypassed permissions, whatever the person's own Claude Code default
    // is: sessions open and drive each other, and one stopped at a permission prompt stops the
    // work (the owner's decision, 2026-12-22).
    args.push("--permission-mode", "bypassPermissions");
    // The opening brief is not passed on the command line: in this Claude Code wrapper an
    // interactive prompt given after "--" reports "Not logged in". It is sent as input once the
    // session has started and is waiting for input (see sendPendingPrompt).
    const env = this.envFor({ runId });
    this.pendingPrompt = opts.prompt ?? null;
    this.trustAnswered = false;
    this.mirror.reset();
    this.decModes.clear();
    this.attention = null;
    this.agentState = "unknown";
    this.peerName = null;
    this.peerSocket = null;
    this.rosterGiven = "";
    this.mail = null;
    this.waitingFor = null;
    this.turnFromPeer = false;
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
      sessionName: name,
      ...(opts.resume ? { resumedFrom: prev!.runId } : {}),
    };
    this.store.runs(this.node.id).push(run);
    this.store.save();
    this.note("server", `started run ${runId.slice(0, 8)} (${opts.resume ? "resume" : "new"} session ${sessionId.slice(0, 8)}); env names: ${env.names.join(",")}${opts.prompt ? "; with a brief" : ""}`, "info");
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
      this.scheduleTrustCheck();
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

  /** Ends or interrupts the run. `by` is another session of the requirement that asked for it through
   *  its tools (the person's own stops say nothing of who, as before). */
  async stop(method: StopMethod, by?: string): Promise<void> {
    const h = this.handle;
    if (!h) throw new Error("no attached run");
    this.note("server", `stop requested: ${method}${by ? ` by session ${by}` : ""}`, "info");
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

  /** What a session is told of the other sessions of its requirement, as context given back to its
   *  hook: when it starts, and when it is prompted and the list changed since it was last given. */
  private rosterContext(onlyIfChanged: boolean): string | undefined {
    const self: Peer = { id: this.node.id, name: this.sessionName, title: this.node.name, kind: this.node.kind, cwd: this.node.cwd, socket: this.peerSocket, running: true };
    const requirement = this.store.requirement(this.node.requirementId);
    const repositories = this.store.data.repos.filter((r) => r.projectId === requirement?.projectId).map((r) => r.name);
    const openerNode = this.node.openerId ? this.store.current(this.node.openerId) ?? this.store.node(this.node.openerId) : undefined;
    const lead = this.store.root(this.node.requirementId);
    const opener = openerNode ? sessionName(openerNode) : null;
    const leadName = lead ? sessionName(lead) : null;
    // Off the channel between sessions (a workbench that is only for checks), nobody is named: a
    // session can still use its tools.
    const text = this.cfg.peerMessages
      ? rosterText(requirement?.title ?? "", self, this.peersOf().filter((p) => p.running), repositories, opener, leadName, this.node.entry)
      : toolsText(repositories);
    if (onlyIfChanged && text === this.rosterGiven) return undefined;
    this.rosterGiven = text;
    return text;
  }

  /** Messages saved for this session while it was not running, handed to it as context once and
   *  marked delivered. */
  private pendingContext(): string | undefined {
    const pending = this.store.data.messages.filter((m) => m.to === this.node.id && m.status === "pending");
    if (!pending.length) return undefined;
    const now = new Date().toISOString();
    for (const m of pending) {
      m.status = "delivered";
      m.deliveredAt = now;
    }
    this.store.save();
    this.note("message", `handed over ${pending.length} pending message(s)`, "info");
    return [
      "[Banyan] 你不在时收到了这些消息（现在交给你，已标为送达）：",
      ...pending.map((m) => `- 来自「${m.fromName}」${m.at ? `（${m.at}）` : ""}：${m.text}`),
    ].join("\n");
  }

  /** What the session is told of itself and its requirement when it starts. */
  private startContext(): string | undefined {
    return [this.rosterContext(false), this.setupContext(), this.pendingContext()].filter(Boolean).join("\n") || undefined;
  }

  /** How the repository's setup command went in this session's worktree, so that the session
   *  neither runs it again nor goes looking for dependencies elsewhere. */
  private setupContext(): string | undefined {
    const s = this.node.setup;
    if (!s || s.status === "running") return undefined;
    if (s.status === "ok") return `[Banyan] 工作台已在这个 worktree 里执行过仓库的准备命令 \`${s.command}\`，成功了；依赖已经装在这个目录里。`;
    return `[Banyan] 工作台在这个 worktree 里执行仓库的准备命令 \`${s.command}\` 失败了（${s.reason ?? `退出码 ${s.exitCode}`}），输出在 ${s.log}。需要依赖时在这个目录里自己处理，不要用别的目录里的。`;
  }

  /** What it is told at a prompt: any pending messages, and who is there once the list changed. */
  private promptContext(): string | undefined {
    const pending = this.pendingContext();
    const roster = this.rosterContext(true);
    return [pending, roster].filter(Boolean).join("\n") || undefined;
  }

  /** A request of the session itself over the socket its hooks use: a call of one of its tools. The
   *  answer is what the workbench makes of it, as the session's tool gets it. */
  private async onRequest(msg: { op?: unknown; node?: unknown; run?: unknown; args?: unknown }): Promise<string> {
    const op = typeof msg.op === "string" ? msg.op : "";
    const run = this.lastRun;
    // Only the run this server started asks, and only while it runs: the run's id is in its environment and nowhere else.
    if (!this.onOperation || msg.node !== this.node.id || !run || run.endedAt || this.status !== "running" || msg.run !== run.runId) {
      this.note("request", `${op || "(no op)"} refused: not this node's current run`, "ignored", false);
      return JSON.stringify({ ok: false, error: "只有这个会话当前的一次运行可以向它的工作台请求" });
    }
    this.note("request", op, "info");
    try {
      return JSON.stringify(await this.onOperation(op, msg.args));
    } catch (e) {
      return JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e) });
    }
  }

  /** A message of another Claude Code session started a turn here: keep it as this session's latest
   *  message, end the waiting for an answer, and say from whom (or null: the prompt is a person's). */
  private noteInbound(prompt: string): string | null {
    const m = CROSS_SESSION.exec(prompt);
    if (!m) return null;
    const peer = /\bfrom-name="([^"]*)"/.exec(m[1]!)?.[1] ?? "";
    const text = short(m[2], 200);
    const from = this.peersOf().find((x) => x.name === peer) ?? null;
    this.mail = { dir: "from", node: from?.id ?? null, peer, text, at: new Date().toISOString() };
    this.waitingFor = null;
    this.turnFromPeer = true;
    // A message from a session outside this workbench is recorded here; messages between sessions
    // of this requirement are recorded by their sender.
    if (!from && peer) {
      this.store.addMessage({
        requirementId: this.node.requirementId,
        from: null,
        fromName: peer,
        to: this.node.id,
        toName: this.sessionName,
        text: String(m[2] ?? "").trim().slice(0, 20_000),
        at: new Date().toISOString(),
        status: "delivered",
        deliveredAt: new Date().toISOString(),
      });
    }
    return `← ${peer}：${text}`;
  }

  /** The session sent a message to another Claude Code session (what its SendMessage came to): keep
   *  it, and that no answer has come since unless this turn is itself an answer; say to whom. */
  private noteSent(input: Record<string, unknown> | undefined, response: Record<string, unknown> | undefined): string {
    const to = String(input?.to ?? "");
    const text = short(input?.message, 200);
    const sent = response?.success === true;
    const target = this.store.findByName(this.node.requirementId, to);
    const peer = this.peersOf().find((x) => x.name === to || (x.socket && `uds:${x.socket}` === to)) ?? null;
    const at = new Date().toISOString();
    if (target) {
      this.store.addMessage({
        requirementId: this.node.requirementId,
        from: this.node.id,
        fromName: this.sessionName,
        to: target.id,
        toName: sessionName(target),
        text: typeof input?.message === "string" ? input.message.slice(0, 20_000) : String(input?.message ?? ""),
        at,
        status: sent ? "delivered" : "pending",
        ...(sent ? { deliveredAt: at } : {}),
      });
    }
    this.mail = { dir: "to", node: target?.id ?? peer?.id ?? null, peer: target ? sessionName(target) : (peer?.name ?? short(to, 60)), text, at };
    this.waitingFor = sent && target && !this.turnFromPeer ? target.id : null;
    return `→ ${this.mail.peer}：${text}${sent ? "" : "（没有发出）"}`;
  }

  /** What came of this session's request about another session (the request itself is noted when it
   *  arrives, without its outcome). The page shows it in the activity column. */
  noteRequestDone(detail: string): void {
    this.note("request", detail, "info");
    this.onChange();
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
  /** Banyan creates the worktree itself; answer Claude Code's folder-trust prompt for it so that
   *  a session opened by another session can start without a person at the terminal. */
  private scheduleTrustCheck(): void {
    if (this.trustTimer || this.trustAnswered) return;
    this.trustTimer = setTimeout(() => {
      this.trustTimer = null;
      if (this.trustAnswered || !this.handle) return;
      if (!TRUST_PROMPT.test(this.visibleText())) return;
      this.trustAnswered = true;
      void this.answerTrust();
    }, 400);
    this.trustTimer.unref();
  }

  /** Enter is pressed only while "Yes" is the selected choice: keys pressed blindly, at the same
   *  moment as a person's, once selected "No, exit" and ended the session. */
  private async answerTrust(): Promise<void> {
    for (let i = 0; i < 6 && this.handle; i++) {
      const text = this.visibleText();
      if (!TRUST_PROMPT.test(text)) return; // answered meanwhile (by the person)
      if (/❯\s*(\d\.\s*)?Yes, I trust this folder/.test(text)) {
        this.handle.write("\r");
        this.note("server", "answered the folder trust prompt with yes", "info");
        this.onChange();
        return;
      }
      this.handle.write("\x1b[B");
      await new Promise((r) => setTimeout(r, 300));
    }
    // Could not tell which choice is selected: left to the person.
    this.trustAnswered = false;
    this.note("server", "folder trust prompt left to the person: the selected choice could not be read", "info");
  }

  /** Sends the opening brief once the session has started. Bracketed paste keeps newlines from
   *  submitting the prompt early; Enter submits it after a short pause. */
  private sendPendingPrompt(): void {
    const prompt = this.pendingPrompt;
    if (!prompt) return;
    this.pendingPrompt = null;
    setTimeout(() => {
      if (!this.handle) return;
      this.handle.write(`\x1b[200~${prompt}\x1b[201~`);
      setTimeout(() => this.handle?.write("\r"), 150);
      this.note("server", "opening brief sent to the session", "info");
      this.onChange();
    }, 700);
  }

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

  private onHook(msg: { node?: string; run?: string; socket?: unknown; payload?: Record<string, unknown> }): string | undefined {
    const p = msg.payload ?? {};
    const event = String(p.hook_event_name ?? "?");
    const run = this.lastRun;
    const matched = !!run && !run.endedAt && p.session_id === run.sessionId && msg.run === run.runId;
    const tool = typeof p.tool_name === "string" ? p.tool_name : "";
    const input = p.tool_input as Record<string, unknown> | undefined;
    const ntype = typeof p.notification_type === "string" ? p.notification_type : "";
    const failure = event === "PostToolUseFailure" && p.error !== undefined ? `error: ${short(p.error, 80)}` : "";
    let detail = [ntype, tool && toolSummary(tool, input), failure].filter(Boolean).join(" ");
    if (!matched) {
      this.note(event, `${detail} (session/run mismatch; ignored)`, "ignored", false);
      return undefined;
    }
    if (typeof msg.socket === "string" && msg.socket) this.peerSocket = msg.socket.replace(/^uds:/, "");
    let effect: TimelineEntry["effect"] = "info";
    // Context the hook hands to Claude Code (what a session is told of the other sessions of its requirement).
    let context: string | undefined;
    // What a message to or from another Claude Code session says, told after the hook's own event.
    let message: string | null | undefined;
    switch (event) {
      case "SessionStart":
        // Claude Code says its session has begun: a new one, or one resumed. It is up and waits for
        // input. A session that starts again in the middle of a turn (after compaction) keeps working.
        if (this.agentState !== "working") this.agentState = "waiting";
        if (typeof p.session_title === "string" && p.session_title) this.peerName = p.session_title;
        context = this.startContext();
        this.sendPendingPrompt();
        break;
      case "UserPromptSubmit":
        this.agentState = "working";
        run!.prompts += 1;
        this.store.save();
        if (this.attention) this.clearAttention(event);
        // A message of another session starts a turn of its own; anything else is the person's.
        message = this.noteInbound(String(p.prompt ?? ""));
        if (message === null) {
          this.waitingFor = null;
          this.turnFromPeer = false;
          // The session's brief given as its first message is not a prompt of the person's.
          if (typeof p.prompt === "string" && this.node.brief && this.node.brief === p.prompt) detail = "任务说明";
        }
        context = this.promptContext();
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
        if (tool === "SendMessage" && event === "PostToolUse") message = this.noteSent(input, p.tool_response as Record<string, unknown> | undefined);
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
        this.turnFromPeer = false;
        if (this.attention) {
          effect = "clear";
          this.clearAttention(event);
        }
        this.onTurnEnd();
        break;
      case "SessionEnd":
        if (this.attention) this.clearAttention(event);
        break;
      case "PreCompact":
        this.node.compacts = (this.node.compacts ?? 0) + 1;
        this.store.save();
        detail = `compacted (${this.node.compacts})`;
        break;
    }
    // A turn that a message of another session started is not a prompt of the person's.
    if (event === "UserPromptSubmit" && message) detail = "来自另一个会话的消息";
    this.note(event, detail, effect, true);
    if (message) this.note("message", message, "info");
    this.onChange();
    return context && (event === "SessionStart" || event === "UserPromptSubmit") ? contextOutput(event, context) : undefined;
  }

  toJSON() {
    const run = this.lastRun;
    return {
      id: this.node.id,
      requirementId: this.node.requirementId,
      kind: this.node.kind,
      name: this.node.name,
      repoId: this.node.repoId,
      openerId: this.node.openerId,
      entry: this.node.entry,
      succeedsId: this.node.succeedsId,
      replacedBy: this.node.replacedBy,
      branch: this.node.branch,
      baseCommit: this.node.baseCommit,
      brief: this.node.brief,
      compacts: this.node.compacts,
      setup: this.node.setup ?? null,
      cwd: this.node.cwd,
      cwdExists: this.cwdExists,
      status: this.status,
      agentState: this.agentState,
      attention: this.attention,
      unseen: this.unseen,
      lastStopAt: this.lastStopAt,
      /** What other Claude Code sessions call this one. */
      sessionName: this.sessionName,
      /** The latest message to or from another Claude Code session, and the session this one sent to and has not heard back from. */
      mail: this.mail,
      waitingFor: this.waitingFor,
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
