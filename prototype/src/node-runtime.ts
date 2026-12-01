// One workbench node: its runs, its terminal stream, and what the hooks report about it.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync, chmodSync, chownSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import type { Config, NodeSpec } from "./config.js";
import type { Holder, RunHandle, ExitInfo } from "./holders.js";
import type { NodeEnv } from "./env.js";
import { withNodeVars } from "./env.js";
import type { RunRecord, StateStore } from "./state.js";
import { AgentApi } from "./agent-api.js";
import { accountFor, loadModelEnv, nodeRunDir, own, ownTree, type Account } from "./identity.js";
import type { RecordStore } from "./records.js";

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

export type RunStatus = "none" | "running" | "unverified" | "exited";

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

export class NodeRuntime {
  handle: RunHandle | null = null;
  status: RunStatus = "none";
  attention: Attention | null = null;
  /** How the most recent notice ended; `confirmed` is false when only the screen fallback saw it. */
  lastClear: { by: string; at: string; confirmed: boolean } | null = null;
  private screenTimer: NodeJS.Timeout | null = null;
  /** Last value of each DEC private mode the node set (e.g. 1006 SGR mouse), for replay. */
  private decModes = new Map<number, boolean>();
  agentState: "unknown" | "working" | "waiting" = "unknown";
  /** Material notices waiting for the next prompt the person submits in this node (T0.8). */
  pendingContext: { id: string; text: string; queuedAt: string; handedAt?: string }[] = [];
  timeline: TimelineEntry[] = [];
  readonly hookSocket: string;
  readonly agentSocket: string;
  readonly runDir: string;
  readonly account: Account | null;
  readonly agentApi: AgentApi;
  private settingsFile: string;
  private tokenFile: string;
  /** Node credential of the current run. Cleared (revoked) when the run ends. */
  private credential: { runId: string; token: string } | null = null;
  private hookServer: Server | null = null;
  private mirror = new Terminal({ cols: 120, rows: 32, scrollback: 2000, allowProposedApi: true });
  private serializer = new SerializeAddon();
  private size = { cols: 120, rows: 32 };
  private termListeners = new Set<Listener>();

  constructor(
    readonly spec: NodeSpec,
    private cfg: Config,
    private holder: Holder,
    private store: StateStore,
    private baseEnv: NodeEnv,
    records: RecordStore,
    private onChange: () => void,
  ) {
    this.mirror.loadAddon(this.serializer);
    this.account = accountFor(cfg, spec.id);
    this.runDir = nodeRunDir(cfg, spec.id);
    own(this.runDir, this.account);
    this.hookSocket = join(this.runDir, "hooks.sock");
    this.agentSocket = join(this.runDir, "agent.sock");
    this.settingsFile = join(this.runDir, "settings.json");
    this.tokenFile = join(this.runDir, "token");
    mkdirSync(spec.cwd, { recursive: true, mode: 0o700 });
    own(spec.cwd, this.account);
    ownTree(spec.cwd, this.account);
    if (this.account) {
      own(join(this.runDir, "home"), this.account);
      own(join(this.runDir, "claude-config"), this.account);
      own(join(this.runDir, "tmp"), this.account);
    }
    const hook = { type: "command", command: `/usr/bin/python3 -I ${join(cfg.kitDir, "hook-relay.py")}` };
    const hooks = Object.fromEntries(HOOK_EVENTS.map((e) => [e, [{ hooks: [hook] }]]));
    // The model gateway variables (if any) go into this node-private settings file, never into
    // logs. Claude Code applies settings `env` to its own process and the tools it starts.
    const env = loadModelEnv(cfg.modelEnvFrom);
    const settings = Object.keys(env).length ? { hooks, env } : { hooks };
    writeFileSync(this.settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 });
    if (this.account) chownSync(this.settingsFile, this.account.uid, this.account.gid);
    this.agentApi = new AgentApi(
      this.agentSocket,
      {
        nodeId: spec.id,
        requirement: spec.requirement,
        parent: spec.parent,
        cwd: spec.cwd,
        current: () => this.credential,
        credentialRequired: cfg.credential !== "none",
        onChange: () => this.onChange(),
        note: (d) => this.note("agent-api", d, "info"),
      },
      records,
      join(cfg.runtimeDir, "materials"),
    );
  }

  get modelEnvNames(): string[] {
    return Object.keys(loadModelEnv(this.cfg.modelEnvFrom)).sort();
  }

  get lastRun(): RunRecord | undefined {
    return this.store.last(this.spec.id);
  }

  async listenHooks(): Promise<void> {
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
    await new Promise<void>((res) => this.hookServer!.listen(this.hookSocket, res));
    chmodSync(this.hookSocket, 0o600);
    if (this.account) chownSync(this.hookSocket, this.account.uid, this.account.gid);
    await this.agentApi.listen(this.account);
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
      const handle = await this.holder.reattach(this.spec.id, run.runId, this.size.cols, this.size.rows, env);
      if (handle) {
        this.adopt(handle, run);
        this.note("server", "re-attached to tmux-held run", "info");
        return;
      }
      this.finish(run, { exitCode: this.holder.recordedExit(run.runId), signal: null, kind: "exited" }, "ended while server was down (tmux session gone)");
      return;
    }
    // Direct runs cannot be re-attached. Check whether the recorded PID is still a live process.
    let alive = false;
    try {
      process.kill(run.pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (alive) {
      this.status = "unverified";
      this.note("server", `recorded pid ${run.pid} still exists but its PTY is not held by this server`, "info");
    } else {
      this.finish(run, { exitCode: null, signal: null, kind: "exited" }, "ended with previous server (PTY closed); exit code unknown");
    }
  }

  private envFor(run: { runId: string }, token?: string): NodeEnv {
    const vars: Record<string, string> = {
      BANYAN_NODE_ID: this.spec.id,
      BANYAN_RUN_ID: run.runId,
      BANYAN_HOOK_SOCK: this.hookSocket,
      BANYAN_AGENT_SOCK: this.agentSocket,
      PATH: `${this.cfg.kitDir}:${this.baseEnv.env.PATH ?? "/usr/bin:/bin"}`,
    };
    if (this.cfg.credential === "file") vars.BANYAN_TOKEN_FILE = this.tokenFile;
    if (this.cfg.credential === "env" && token) vars.BANYAN_NODE_TOKEN = token;
    if (this.account) {
      vars.HOME = join(this.runDir, "home");
      vars.CLAUDE_CONFIG_DIR = join(this.runDir, "claude-config");
      // A private temp directory: a shared one leaks between nodes, and inside a user namespace
      // directories created by the real root appear as owned by nobody.
      vars.TMPDIR = join(this.runDir, "tmp");
      vars.CLAUDE_CODE_TMPDIR = join(this.runDir, "tmp");
      vars.USER = this.account.name;
      vars.LOGNAME = this.account.name;
    }
    return withNodeVars(this.baseEnv, vars);
  }

  /** Issues a fresh credential for a new run; the previous one stops working immediately. */
  private issueCredential(runId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.credential = { runId, token };
    if (this.cfg.credential === "file") {
      writeFileSync(this.tokenFile, token, { mode: 0o600 });
      if (this.account) chownSync(this.tokenFile, this.account.uid, this.account.gid);
    }
    return token;
  }

  private revokeCredential(): void {
    this.credential = null;
    rmSync(this.tokenFile, { force: true });
  }

  async start(opts: { resume?: boolean } = {}): Promise<RunRecord> {
    if (this.status === "running" || this.status === "unverified") throw new Error("node already has a run");
    const prev = this.lastRun;
    if (opts.resume && !prev) throw new Error("no previous run to resume");
    const runId = randomUUID();
    const sessionId = opts.resume ? prev!.sessionId : randomUUID();
    const args = [...this.cfg.claudeArgs, "--settings", this.settingsFile];
    args.push(...(opts.resume ? ["--resume", sessionId] : ["--session-id", sessionId]));
    if (this.cfg.permissionMode) args.push("--permission-mode", this.cfg.permissionMode);
    const token = this.issueCredential(runId);
    const env = this.envFor({ runId }, token);
    this.mirror.reset();
    this.decModes.clear();
    this.attention = null;
    this.agentState = "unknown";
    let command = this.cfg.claudeCommand;
    let launchArgs = args;
    if (this.account && !this.cfg.nodeNamespaces) {
      // node-pty's uid/gid options keep the server's supplementary groups (observed: group 0 leaked
      // into nodes), so drop privileges with setpriv, which also clears groups and sets no_new_privs.
      command = "setpriv";
      launchArgs = [
        "--reuid", String(this.account.uid), "--regid", String(this.account.gid), "--clear-groups", "--no-new-privs",
        "--", this.cfg.claudeCommand, ...args,
      ];
    }
    if (this.cfg.nodeNamespaces) {
      if (!this.account) throw new Error("--node-ns needs a non-inherited node identity");
      // Configuration 1: unprivileged user + mount namespace; the launcher hides other nodes and the
      // service data, then drops all capabilities before starting Claude Code.
      command = "setpriv";
      launchArgs = [
        "--reuid", String(this.account.uid), "--regid", String(this.account.gid), "--clear-groups", "--",
        "unshare", "--user", "--map-root-user", "--mount", "--propagation", "private", "--",
        join(this.cfg.kitDir, "ns-launch.sh"), this.cfg.workspace, this.spec.cwd, this.cfg.runtimeDir, this.runDir,
        "--", this.cfg.claudeCommand, ...args,
      ];
    }
    let handle: RunHandle;
    try {
      handle = await this.holder.start({
        nodeId: this.spec.id,
        runId,
        cwd: this.spec.cwd,
        command,
        args: launchArgs,
        env: env.env,
        cols: this.size.cols,
        rows: this.size.rows,
      });
    } catch (e) {
      this.revokeCredential();
      throw e;
    }
    const run: RunRecord = {
      runId,
      sessionId,
      holder: this.holder.kind,
      pid: handle.pid,
      startedAt: new Date().toISOString(),
      ...(opts.resume ? { resumedFrom: prev!.runId } : {}),
    };
    this.store.runs(this.spec.id).push(run);
    this.store.save();
    this.note("server", `started run ${runId.slice(0, 8)} (${opts.resume ? "resume" : "new"} session ${sessionId.slice(0, 8)}); env names: ${env.names.join(",")}`, "info");
    this.adopt(handle, run);
    return run;
  }

  private adopt(handle: RunHandle, run: RunRecord): void {
    this.handle = handle;
    this.status = "running";
    handle.onData((d) => {
      this.mirror.write(d);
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
        this.finish(run, info, "observed by server");
      }
      this.onChange();
    });
    this.onChange();
  }

  private finish(run: RunRecord, info: ExitInfo, reason: string): void {
    run.endedAt = new Date().toISOString();
    run.exitCode = info.exitCode;
    run.signal = info.signal;
    run.endReason = reason;
    this.store.save();
    this.revokeCredential();
    this.status = "exited";
    this.agentState = "unknown";
    if (this.attention) this.clearAttention("run ended");
    for (const l of this.termListeners) l({ t: "exit", run });
  }

  input(data: string): void {
    this.handle?.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 20 || rows < 5 || cols > 500 || rows > 200) return;
    this.size = { cols, rows };
    this.mirror.resize(cols, rows);
    this.handle?.resize(cols, rows);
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
    // Sequences split across chunks are missed; acceptable for the prototype (see W-02 report).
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
        return h.write("\x1b");
      case "ctrl-c":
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

  /** Server shutdown: tmux runs keep going; direct runs lose their PTY. */
  detachForShutdown(): void {
    this.handle?.detach();
    this.hookServer?.close();
    this.agentApi.close();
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

  queueContext(id: string, text: string): void {
    this.pendingContext.push({ id, text, queuedAt: new Date().toISOString() });
    this.note("context", `queued ${id} for the next submitted prompt`, "info");
    this.onChange();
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
    let output: string | undefined;
    switch (event) {
      case "UserPromptSubmit": {
        this.agentState = "working";
        if (this.attention) this.clearAttention(event);
        const due = this.pendingContext.filter((c) => !c.handedAt);
        if (due.length) {
          const at = new Date().toISOString();
          for (const c of due) c.handedAt = at;
          output = JSON.stringify({
            hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: due.map((c) => c.text).join("\n\n") },
          });
          this.note("context", `handed ${due.map((c) => c.id).join(",")} to Claude Code as additionalContext`, "info");
        }
        break;
      }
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
        if (this.attention) {
          effect = "clear";
          this.clearAttention(event);
        }
        break;
      case "SessionEnd":
        if (this.attention) this.clearAttention(event);
        break;
    }
    this.note(event, detail, effect, true);
    this.onChange();
    return output;
  }

  toJSON() {
    const run = this.lastRun;
    return {
      id: this.spec.id,
      name: this.spec.name,
      parent: this.spec.parent,
      cwd: this.spec.cwd,
      holder: this.holder.kind,
      status: this.status,
      agentState: this.agentState,
      attention: this.attention,
      lastClear: this.lastClear,
      pendingContext: this.pendingContext.map(({ id, queuedAt, handedAt }) => ({ id, queuedAt, handedAt: handedAt ?? null })),
      termModes: { mouse: this.mirror.modes.mouseTrackingMode, dec: Object.fromEntries(this.decModes) },
      run: run
        ? {
            runId: run.runId,
            sessionId: run.sessionId,
            pid: run.pid,
            startedAt: run.startedAt,
            resumedFrom: run.resumedFrom ?? null,
            endedAt: run.endedAt ?? null,
            exitCode: run.exitCode ?? null,
            signal: run.signal ?? null,
            endReason: run.endReason ?? null,
          }
        : null,
      runCount: this.store.runs(this.spec.id).length,
    };
  }
}
