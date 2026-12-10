// Everything Banyan remembers across restarts: projects, repositories, requirements, features,
// nodes and their runs. Terminal output, prompts and environment values are never written here.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Project {
  id: string;
  name: string;
  /** Working directory of the requirement-level (project) Claude Code sessions. */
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
  addedAt: string;
}

export interface Requirement {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  createdAt: string;
  /** Set while the requirement is put aside: its tree and records stay, it leaves the list. */
  archivedAt?: string;
}

/** A unit of development in one repository. It owns one worktree and one branch. */
export interface Feature {
  id: string;
  requirementId: string;
  repoId: string;
  title: string;
  branch: string;
  path: string;
  /** Commit the branch started from. */
  baseCommit: string;
  createdAt: string;
}

export interface Node {
  id: string;
  requirementId: string;
  /** project: the requirement's entry session (discusses the plan, one per requirement);
   *  repo: a session working on a feature in a repository. */
  kind: "project" | "repo";
  name: string;
  parentId: string | null;
  featureId: string | null;
  repoId: string | null;
  cwd: string;
  createdAt: string;
  /** Set when the session was opened for a task (任务书): the brief, in its versions. */
  task?: Task;
}

/** One version of a session's task (任务书): what the session is to do, with constraints, the
 *  decisions and the rejected options and their reasons, and where they come from. */
export interface TaskVersion {
  text: string;
  at: string;
  /** The session that wrote it (a node id), or null when the person did. */
  by: string | null;
  /** Whether the session has it: with its start, with a prompt after it changed, or not yet. */
  given: "start" | "prompt" | "pending";
}

/** What a session was opened with. Every version stays readable. */
export interface Task {
  versions: TaskVersion[];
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
  /** Prompts the person submitted in this run (from the matching UserPromptSubmit hook). */
  prompts: number;
  /** What other Claude Code sessions on this machine address this run by (its --name). */
  sessionName?: string;
  endedAt?: string;
  exitCode?: number | null;
  signal?: number | null;
  /** How the end was established: "observed" (seen by the workbench), "previous-server" (inferred
   *  after a restart), "released" (a person marked an unverified run ended), "tmux-gone". */
  endReason?: EndReason;
}

export interface StateFile {
  format: "banyan/1";
  projects: Project[];
  repos: Repo[];
  requirements: Requirement[];
  features: Feature[];
  nodes: Node[];
  runs: Record<string, Run[]>;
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
    d.format !== "banyan/1" ||
    !list(d.projects) ||
    !list(d.repos) ||
    !list(d.requirements) ||
    !list(d.features) ||
    !list(d.nodes) ||
    typeof d.runs !== "object" ||
    d.runs === null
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
      this.data = { format: "banyan/1", projects: [], repos: [], requirements: [], features: [], nodes: [], runs: {} };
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

  feature(id: string): Feature | undefined {
    return this.data.features.find((f) => f.id === id);
  }

  node(id: string): Node | undefined {
    return this.data.nodes.find((n) => n.id === id);
  }

  /** The requirement's entry node; every requirement has exactly one. */
  root(requirementId: string): Node | undefined {
    return this.data.nodes.find((n) => n.requirementId === requirementId && n.kind === "project");
  }

  runs(nodeId: string): Run[] {
    return (this.data.runs[nodeId] ??= []);
  }

  lastRun(nodeId: string): Run | undefined {
    const runs = this.runs(nodeId);
    return runs[runs.length - 1];
  }
}
