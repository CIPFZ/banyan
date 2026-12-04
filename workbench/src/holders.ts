// Two ways of holding a node's terminal (T0.5):
// - direct: the server process owns the PTY master (node-pty). If the server dies, the master closes
//   and the node receives SIGHUP.
// - tmux:   a separate tmux server owns the PTY; the Banyan server only owns a tmux *client* PTY.
//   The node survives a server restart and the new server re-attaches.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import * as pty from "node-pty";

const execFileP = promisify(execFile);

export interface LaunchSpec {
  nodeId: string;
  runId: string;
  cwd: string;
  command: string;
  args: string[];
  /** Full environment of the node process. Values never leave the server; only names are logged. */
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** Run the node as this system identity (direct holder only). */
  uid?: number;
  gid?: number;
}

export interface ExitInfo {
  exitCode: number | null;
  signal: number | null;
  /** "exited": the node process ended. "detached": only our view of it ended (tmux client). */
  kind: "exited" | "detached";
}

export interface RunHandle {
  /** PID of the process started for the node (the wrapper, or `sh` inside tmux). */
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (info: ExitInfo) => void): void;
  signal(sig: NodeJS.Signals): void;
  /** Ends the whole run (process and, for tmux, the session). */
  terminate(): Promise<void>;
  /** Drops only our attachment; the run keeps going. Used on server shutdown. */
  detach(): void;
}

export interface Holder {
  readonly kind: "direct" | "tmux";
  start(spec: LaunchSpec): Promise<RunHandle>;
  /** Re-attaches to a run that outlived the previous server. Null when nothing is alive. */
  reattach(nodeId: string, runId: string, cols: number, rows: number, env: Record<string, string>): Promise<RunHandle | null>;
  /** Exit code of a run that ended while nobody was attached, if the holder recorded one. */
  recordedExit(runId: string): number | null;
}

export function childPids(pid: number): number[] {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

function killQuietly(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(pid, sig);
    return true;
  } catch {
    return false;
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

class PtyHandle implements RunHandle {
  private exitCbs: ((info: ExitInfo) => void)[] = [];
  private exited = false;
  constructor(
    readonly pid: number,
    private term: pty.IPty,
    private classify: (code: number, signal: number | undefined) => Promise<ExitInfo>,
    private terminateFn: () => Promise<void>,
    private signalFn: (sig: NodeJS.Signals) => void,
  ) {
    term.onExit(({ exitCode, signal }) => {
      void this.classify(exitCode, signal).then((info) => {
        this.exited = true;
        for (const cb of this.exitCbs) cb(info);
      });
    });
  }
  write(data: string): void {
    if (!this.exited) this.term.write(data);
  }
  resize(cols: number, rows: number): void {
    if (!this.exited) this.term.resize(Math.max(20, cols), Math.max(5, rows));
  }
  onData(cb: (data: string) => void): void {
    this.term.onData(cb);
  }
  onExit(cb: (info: ExitInfo) => void): void {
    this.exitCbs.push(cb);
  }
  signal(sig: NodeJS.Signals): void {
    this.signalFn(sig);
  }
  terminate(): Promise<void> {
    return this.terminateFn();
  }
  detach(): void {
    try {
      this.term.kill("SIGHUP");
    } catch {
      /* already gone */
    }
  }
}

export class DirectHolder implements Holder {
  readonly kind = "direct" as const;
  async start(spec: LaunchSpec): Promise<RunHandle> {
    const term = pty.spawn(spec.command, spec.args, {
      name: "xterm-256color",
      cols: spec.cols,
      rows: spec.rows,
      cwd: spec.cwd,
      env: spec.env,
      ...(spec.uid !== undefined ? { uid: spec.uid, gid: spec.gid } : {}),
    });
    return new PtyHandle(
      term.pid,
      term,
      async (code, signal) => ({ exitCode: code, signal: signal ?? null, kind: "exited" }),
      async () => {
        killQuietly(-term.pid, "SIGTERM");
      },
      // node-pty makes the child a session leader, so -pid is the foreground process group.
      (sig) => killQuietly(-term.pid, sig) || killQuietly(term.pid, sig),
    );
  }
  async reattach(): Promise<RunHandle | null> {
    return null; // The PTY master died with the previous server.
  }
  recordedExit(): number | null {
    return null;
  }
}

export class TmuxHolder implements Holder {
  readonly kind = "tmux" as const;
  readonly socket: string;
  private conf: string;

  constructor(private runtimeDir: string) {
    this.socket = join(runtimeDir, "tmux.sock");
    this.conf = join(runtimeDir, "tmux.conf");
    writeFileSync(
      this.conf,
      [
        'set -g default-terminal "xterm-256color"',
        "set -g status off",
        "set -g escape-time 0",
        "set -g history-limit 5000",
        "set -g mouse off",
        "set -g remain-on-exit off",
        "setw -g aggressive-resize on",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
  }

  private session(nodeId: string): string {
    return `node-${nodeId}`;
  }

  private exitFile(runId: string): string {
    return join(this.runtimeDir, `exit-${runId}`);
  }

  private tmux(args: string[], env: Record<string, string>) {
    return execFileP("tmux", ["-S", this.socket, "-f", this.conf, ...args], { env });
  }

  async alive(nodeId: string, env: Record<string, string>): Promise<boolean> {
    try {
      await this.tmux(["has-session", "-t", this.session(nodeId)], env);
      return true;
    } catch {
      return false;
    }
  }

  async panePid(nodeId: string, env: Record<string, string>): Promise<number> {
    const { stdout } = await this.tmux(["list-panes", "-t", this.session(nodeId), "-F", "#{pane_pid}"], env);
    return Number(stdout.trim().split("\n")[0]);
  }

  async start(spec: LaunchSpec): Promise<RunHandle> {
    if (spec.uid !== undefined) throw new Error("the tmux holder does not support separate node identities in this prototype");
    // Node-specific variables go on the command line through `env`; only non-secret names/values
    // (node id, run id, socket path) are placed there. The tmux server itself inherits spec.env.
    const perNode = Object.entries(spec.env)
      .filter(([k]) => k.startsWith("BANYAN_"))
      .map(([k, v]) => `${k}=${shellQuote(v)}`)
      .join(" ");
    const inner = [spec.command, ...spec.args].map(shellQuote).join(" ");
    const shell = `env ${perNode} ${inner}; echo $? > ${shellQuote(this.exitFile(spec.runId))}`;
    await this.tmux(
      ["new-session", "-d", "-s", this.session(spec.nodeId), "-x", String(spec.cols), "-y", String(spec.rows), "-c", spec.cwd, shell],
      spec.env,
    );
    const handle = await this.reattach(spec.nodeId, spec.runId, spec.cols, spec.rows, spec.env);
    if (!handle) throw new Error("tmux session ended immediately");
    return handle;
  }

  async reattach(nodeId: string, runId: string, cols: number, rows: number, env: Record<string, string>): Promise<RunHandle | null> {
    if (!(await this.alive(nodeId, env))) return null;
    const panePid = await this.panePid(nodeId, env);
    const term = pty.spawn("tmux", ["-S", this.socket, "-f", this.conf, "attach-session", "-t", this.session(nodeId)], {
      name: "xterm-256color",
      cols,
      rows,
      env,
    });
    return new PtyHandle(
      panePid,
      term,
      async () => {
        // The tmux client ended. Either the node ended (session gone) or only our client did.
        if (await this.alive(nodeId, env)) return { exitCode: null, signal: null, kind: "detached" };
        return { exitCode: this.recordedExit(runId), signal: null, kind: "exited" };
      },
      async () => {
        try {
          await this.tmux(["kill-session", "-t", this.session(nodeId)], env);
        } catch {
          /* already gone */
        }
      },
      // The pane process is `sh -c '...; echo $? > exit-file'`; signal its children so that sh
      // survives to record the exit code.
      (sig) => {
        for (const child of childPids(panePid)) killQuietly(child, sig);
      },
    );
  }

  recordedExit(runId: string): number | null {
    const file = this.exitFile(runId);
    if (!existsSync(file)) return null;
    const n = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(n) ? n : null;
  }
}
