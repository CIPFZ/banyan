// Prototype configuration. Values come from CLI flags; nothing here is a product decision.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type HolderKind = "direct" | "tmux";

export interface NodeSpec {
  id: string;
  name: string;
  parent: string | null;
  requirement: string;
  cwd: string;
}

export type NodeIdentity = "inherit" | "shared" | "per-node";
export type CredentialDelivery = "env" | "file" | "none";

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
  nodeIdentity: NodeIdentity;
  sharedUser: string;
  perNodeUserPrefix: string;
  nodeNamespaces: boolean;
  credential: CredentialDelivery;
  /** Settings file whose `env` holds the model gateway variables for nodes (values never logged). */
  modelEnvFrom: string | null;
  kitDir: string;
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
  const nodeIdentity = (flag(argv, "node-identity") ?? "inherit") as NodeIdentity;
  if (!["inherit", "shared", "per-node"].includes(nodeIdentity)) throw new Error("--node-identity must be inherit, shared or per-node");
  const credential = (flag(argv, "credential") ?? "file") as CredentialDelivery;
  if (!["env", "file", "none"].includes(credential)) throw new Error("--credential must be env, file or none");
  // dist/src/config.js -> prototype/kit
  const kitDefault = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "kit");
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
    nodeIdentity,
    sharedUser: flag(argv, "shared-user") ?? "banyan-w02",
    perNodeUserPrefix: flag(argv, "user-prefix") ?? "banyan-w02-",
    nodeNamespaces: argv.includes("--node-ns"),
    credential,
    modelEnvFrom: flag(argv, "model-env-from") ?? null,
    kitDir: resolve(flag(argv, "kit") ?? kitDefault),
    nodes: [
      { id: "a", name: "节点 A", parent: null, requirement: "r1", cwd: join(workspace, "node-a") },
      { id: "b", name: "节点 B", parent: "a", requirement: "r1", cwd: join(workspace, "node-b") },
    ],
  };
}
