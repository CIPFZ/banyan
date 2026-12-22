// Everything Banyan remembers across restarts: projects, repositories, requirements, sessions,
// their runs, and the message ledger of each requirement. Terminal output, prompts and
// environment values are never written here.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Project {
  id: string;
  name: string;
  /** Working directory of the requirement-level sessions. */
  dir: string;
  createdAt: string;
}

export interface Repo {
  id: string;
  projectId: string;
  name: string;
  /** local: an existing checkout on this machine; git: an address Banyan clones into its data directory. */
  kind: "local" | "git";
  /** local: the repository root; git: the address given by the person. */
  location: string;
  /** What the repository is for, in the person's words. */
  note: string;
  cloneStatus: "none" | "pending" | "ready" | "error";
  cloneError: string | null;
  /** Shell command run in every new worktree of this repository before its session starts
   *  (for example `npm ci`); empty for none. */
  setup?: string;
  addedAt: string;
}

export interface Requirement {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  createdAt: string;
  /** Set while the requirement is put aside: its sessions and records stay, it leaves the list. */
  archivedAt?: string;
  /** The current entry session (the lead). Changes when the lead is handed over. */
  leadId: string;
}

/** A session in a requirement. The entry session is the person's lead; other sessions may have
 *  their own worktree and branch, or share the project directory when they have no repository. */
export interface Node {
  id: string;
  requirementId: string;
  /** The session's title, also the source of the name other Claude Code sessions call it. */
  name: string;
  /** Compatibility with the old page: entry sessions are "project", others "repo". */
  kind: "project" | "repo";
  entry: boolean;
  /** The session that opened this one, or null for the entry and human-opened top-level sessions. */
  openerId: string | null;
  repoId: string | null;
  cwd: string;
  branch: string | null;
  baseCommit: string | null;
  /** The brief the session was opened with, shown read-only. Not versioned. */
  brief: string | null;
  /** The session this one replaced, and the session that replaced it (handoff). */
  succeedsId: string | null;
  replacedBy: string | null;
  /** How many times Claude Code compacted this session's context. */
  compacts: number;
  /** The repository's setup command as run in this session's new worktree, and how it went. */
  setup?: SetupRun | null;
  createdAt: string;
}

export interface SetupRun {
  command: string;
  status: "running" | "ok" | "failed";
  exitCode: number | null;
  startedAt: string;
  endedAt?: string;
  /** Where its output is kept. */
  log: string;
  /** Why it failed when it did not run to an exit code (time limit, workbench restart). */
  reason?: string;
}

export type EndReason = "observed" | "previous-server" | "released" | "tmux-gone";

export interface Run {
  runId: string;
  /** Claude Code session id passed with --session-id (or resumed with --resume). */
  sessionId: string;
  holder: "direct" | "tmux";
  pid: number;
  /** Start time of the recorded process (clock ticks), to tell it from a reused pid. */
  pidStart: number | null;
  startedAt: string;
  resumedFrom?: string;
  /** Prompts submitted in this run (from the matching UserPromptSubmit hook). */
  prompts: number;
  /** What other Claude Code sessions on this machine address this run by (its --name). */
  sessionName?: string;
  endedAt?: string;
  exitCode?: number | null;
  signal?: number | null;
  /** How the end was established. */
  endReason?: EndReason;
}

/** One message between Claude Code sessions of a requirement. */
export interface Message {
  id: string;
  requirementId: string;
  /** Sending session id, or null when it came from outside this workbench. */
  from: string | null;
  fromName: string;
  /** Receiving session id (after alias resolution), or null when it is not a session of this requirement. */
  to: string | null;
  toName: string;
  text: string;
  at: string;
  /** pending: the recipient was not running; it is handed over when it starts or resumes. */
  status: "delivered" | "pending";
  deliveredAt?: string;
}

export interface StateFile {
  format: "banyan/2";
  projects: Project[];
  repos: Repo[];
  requirements: Requirement[];
  nodes: Node[];
  runs: Record<string, Run[]>;
  messages: Message[];
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** Short, URL-safe identifier such as `n_k7m2x9q4ab`. */
export function newId(prefix: string): string {
  const bytes = randomBytes(10);
  let id = prefix + "_";
  for (const b of bytes) id += ID_ALPHABET[b % ID_ALPHABET.length];
  return id;
}

export class StoreError extends Error {}

/** A store that is present but unreadable is refused, never replaced by an empty one. */
function parse(text: string, file: string): StateFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new StoreError(`Banyan 记录不是有效的 JSON：${file}。请从备份恢复，或移走该文件后重新开始。`);
  }
  const d = data as Partial<StateFile> | null;
  const list = (v: unknown) => Array.isArray(v);
  if (
    !d ||
    d.format !== "banyan/2" ||
    !list(d.projects) ||
    !list(d.repos) ||
    !list(d.requirements) ||
    !list(d.nodes) ||
    typeof d.runs !== "object" ||
    d.runs === null ||
    !list(d.messages)
  ) {
    throw new StoreError(`Banyan 记录的格式无法识别：${file}（format ${String(d?.format)}）`);
  }
  return d as StateFile;
}

export class Store {
  private file: string;
  data: StateFile;

  constructor(file: string) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (!existsSync(file)) {
      this.data = { format: "banyan/2", projects: [], repos: [], requirements: [], nodes: [], runs: {}, messages: [] };
      this.save();
      return;
    }
    this.data = parse(readFileSync(file, "utf8"), file);
  }

  save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  project(id: string): Project | undefined {
    return this.data.projects.find((p) => p.id === id);
  }

  repo(id: string): Repo | undefined {
    return this.data.repos.find((r) => r.id === id);
  }

  requirement(id: string): Requirement | undefined {
    return this.data.requirements.find((r) => r.id === id);
  }

  node(id: string): Node | undefined {
    return this.data.nodes.find((n) => n.id === id);
  }

  /** The requirement's current entry session. */
  root(requirementId: string): Node | undefined {
    const req = this.requirement(requirementId);
    return req ? this.node(req.leadId) ?? this.data.nodes.find((n) => n.requirementId === requirementId && n.entry) : undefined;
  }

  runs(nodeId: string): Run[] {
    return (this.data.runs[nodeId] ??= []);
  }

  lastRun(nodeId: string): Run | undefined {
    const runs = this.runs(nodeId);
    return runs[runs.length - 1];
  }

  /** Follows the replacement chain to the session that currently holds this position. */
  current(nodeId: string): Node | undefined {
    let n = this.node(nodeId);
    const seen = new Set<string>();
    while (n?.replacedBy && !seen.has(n.id)) {
      seen.add(n.id);
      n = this.node(n.replacedBy);
    }
    return n;
  }

  /** Finds a session of the requirement by id or by the name Claude Code calls it, following
   *  replacement aliases: a message addressed to a replaced session goes to its successor. */
  findByName(requirementId: string, nameOrId: string): Node | undefined {
    const direct = this.data.nodes.find((n) => n.requirementId === requirementId && (n.id === nameOrId || nodeName(n) === nameOrId));
    if (!direct) return undefined;
    return this.current(direct.id) ?? direct;
  }

  messagesFor(nodeId: string): Message[] {
    return this.data.messages.filter((m) => m.from === nodeId || m.to === nodeId);
  }

  /** Adds a message to the requirement's ledger and persists it. */
  addMessage(msg: Omit<Message, "id">): Message {
    const m: Message = { ...msg, id: newId("m") };
    this.data.messages.push(m);
    this.save();
    return m;
  }
}

/** What other Claude Code sessions call a session: its title as one word and the end of its id. */
export function nodeName(node: Node): string {
  const title = node.name.replace(/\s+/g, "-").replace(/[^\p{L}\p{N}._-]/gu, "").slice(0, 40);
  return `${title || "session"}-${node.id.replace(/^n_/, "").slice(-6)}`;
}
