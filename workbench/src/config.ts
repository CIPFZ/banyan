// Workbench configuration. Values come from CLI flags.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isIP } from "node:net";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type HolderKind = "direct" | "tmux";

export interface Config {
  port: number;
  /** Address the workbench listens on. All addresses by default, so that the page is reached as
   *  this machine's address (the owner's decision, 2026-12-04); `127.0.0.1` keeps it to this machine. */
  host: string;
  holder: HolderKind;
  /** Where Banyan keeps its records, node sockets, clones and session worktrees. */
  dataDir: string;
  claudeCommand: string;
  claudeArgs: string[];
  /** Extra environment variable NAMES copied from the server environment into nodes. */
  passEnv: string[];
  /** Interpreter that runs the hook relay inside nodes. */
  python: string;
  /** Other Host header values the workbench answers to, besides its own addresses. */
  extraHosts: string[];
  /** Where every session's terminal stream is written down for measurements (experiments/perf); null when off. */
  tapDir: string | null;
  /** Whether sessions may message other Claude Code sessions of this user on this machine, as Claude
   *  Code lets them with SendMessage. `--peer-messages off` takes this workbench's sessions off that
   *  channel: for instances used only to check things, so that their sessions cannot message the
   *  owner's (the channel is the whole user's; the owner keeps it as it is, 2026-12-10). */
  peerMessages: boolean;
  /** How many sessions of one requirement may run at once, and how many levels sessions may open
   *  under the lead; open_session refuses beyond them. */
  maxSessions: number;
  maxDepth: number;
  kitDir: string;
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const prefixed = argv.find((a) => a.startsWith(`--${name}=`));
  return prefixed?.slice(name.length + 3);
}

function flags(argv: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) out.push(argv[++i]!);
    else if (argv[i]!.startsWith(`--${name}=`)) out.push(argv[i]!.slice(name.length + 3));
  }
  return out;
}

function onPath(command: string): boolean {
  if (command.includes("/")) return existsSync(command);
  try {
    execFileSync("sh", ["-c", `command -v -- ${JSON.stringify(command)}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Default node program: the company wrapper when it is installed, otherwise upstream Claude Code. */
export function defaultClaude(): string {
  if (onPath("tclaude")) return "tclaude";
  if (onPath("claude")) return "claude";
  throw new Error("找不到 tclaude 或 claude，请用 --claude <程序路径> 指定 Claude Code");
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const port = Number(flag(argv, "port") ?? 7680);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("invalid --port");
  // tmux by default, so that sessions outlive a restart of the workbench (the owner's decision,
  // 2026-12-22); held directly where tmux is not installed.
  const holder = (flag(argv, "holder") ?? (onPath("tmux") ? "tmux" : "direct")) as HolderKind;
  if (holder !== "direct" && holder !== "tmux") throw new Error("--holder must be direct or tmux");
  if (holder === "tmux" && !onPath("tmux")) throw new Error("--holder tmux 需要本机装有 tmux");
  const host = flag(argv, "listen") ?? "0.0.0.0";
  if (!isIP(host)) throw new Error("--listen must be an IP address, for example 127.0.0.1 or 0.0.0.0");
  const passEnv = (flag(argv, "pass-env") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const extra = flag(argv, "claude-args");
  // dist/src/config.js -> workbench/kit
  const kitDefault = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "kit");
  const cfg: Config = {
    port,
    host,
    holder,
    dataDir: resolve(flag(argv, "data") ?? join(homedir(), ".banyan")),
    claudeCommand: flag(argv, "claude") ?? defaultClaude(),
    claudeArgs: extra ? extra.split(" ").filter(Boolean) : [],
    passEnv,
    python: flag(argv, "python") ?? "/usr/bin/python3",
    extraHosts: flags(argv, "allow-host"),
    kitDir: resolve(flag(argv, "kit") ?? kitDefault),
    tapDir: flag(argv, "tap") ? resolve(flag(argv, "tap")!) : null,
    peerMessages: flag(argv, "peer-messages") !== "off",
    maxSessions: Number(flag(argv, "max-sessions") ?? 8),
    maxDepth: Number(flag(argv, "max-depth") ?? 3),
  };
  for (const [name, value] of [["max-sessions", cfg.maxSessions], ["max-depth", cfg.maxDepth]] as const) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} 要一个正整数`);
  }
  if (flag(argv, "permission-mode") !== undefined) throw new Error("Banyan 的会话一律以 bypassPermissions 运行，不接受 --permission-mode");
  if (!onPath(cfg.claudeCommand)) throw new Error(`找不到节点程序 ${cfg.claudeCommand}（--claude）`);
  if (!existsSync(cfg.python)) throw new Error(`找不到 hook 用的 Python：${cfg.python}（--python）`);
  if (!existsSync(join(cfg.kitDir, "hook-relay.py"))) throw new Error(`找不到 hook-relay.py：${cfg.kitDir}（--kit）`);
  return cfg;
}

/** Where the workbench writes the configuration that gives each session its tools: an MCP server
 *  over stdio that learns which session it serves from the session's environment. */
export function sessionToolsFile(cfg: Config): string {
  return join(cfg.dataDir, "session-tools.json");
}

/** Directories Banyan uses inside the data directory. */
export function paths(cfg: Config) {
  const d = cfg.dataDir;
  return {
    state: join(d, "state.json"),
    /** The hash of the entry passphrase; absent until the owner sets one. */
    passphrase: join(d, "passphrase"),
    /** Hashes of the browser sessions, so that entering is not needed again after a restart. */
    sessions: join(d, "sessions.json"),
    lock: join(d, "server.pid"),
    nodes: join(d, "nodes"),
    projects: join(d, "projects"),
    clones: join(d, "repos"),
    worktrees: join(d, "worktrees"),
  };
}
