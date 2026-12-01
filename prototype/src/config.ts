// Prototype configuration. Values come from CLI flags; nothing here is a product decision.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type HolderKind = "direct" | "tmux";

export interface NodeSpec {
  id: string;
  name: string;
  parent: string | null;
  cwd: string;
}

export interface Config {
  port: number;
  /** Fixed loopback bind address. Not configurable on purpose (requirement 8.2). */
  host: "127.0.0.1";
  holder: HolderKind;
  runtimeDir: string;
  workspace: string;
  claudeCommand: string;
  claudeArgs: string[];
  /** Extra environment variable NAMES copied from the server environment into nodes. */
  passEnv: string[];
  permissionMode: string | null;
  autoStart: boolean;
  nodes: NodeSpec[];
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1];
  const prefixed = argv.find((a) => a.startsWith(`--${name}=`));
  return prefixed?.slice(name.length + 3);
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const port = Number(flag(argv, "port") ?? 7680);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`invalid --port`);
  const holder = (flag(argv, "holder") ?? "direct") as HolderKind;
  if (holder !== "direct" && holder !== "tmux") throw new Error(`--holder must be direct or tmux`);
  const runtimeDir = resolve(flag(argv, "runtime") ?? join(homedir(), ".banyan-proto", `run-${port}`));
  const workspace = resolve(flag(argv, "workspace") ?? join(homedir(), ".banyan-proto", "work"));
  const passEnv = (flag(argv, "pass-env") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const extra = flag(argv, "claude-args");
  return {
    port,
    host: "127.0.0.1",
    holder,
    runtimeDir,
    workspace,
    claudeCommand: flag(argv, "claude") ?? "claude",
    claudeArgs: extra ? extra.split(" ").filter(Boolean) : [],
    passEnv,
    permissionMode: flag(argv, "permission-mode") ?? null,
    autoStart: argv.includes("--auto-start"),
    nodes: [
      { id: "a", name: "节点 A", parent: null, cwd: join(workspace, "node-a") },
      { id: "b", name: "节点 B", parent: "a", cwd: join(workspace, "node-b") },
    ],
  };
}
