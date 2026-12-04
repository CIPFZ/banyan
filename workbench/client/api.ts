// Typed access to the workbench API. The session token lives in localStorage (origin-scoped, so it
// is not sent to other local web services) and travels in the Authorization header.
export interface Project {
  id: string;
  name: string;
  dir: string;
  createdAt: string;
}
export interface Repo {
  id: string;
  projectId: string;
  name: string;
  kind: "local" | "git";
  location: string;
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
}
export interface WorktreeInfo {
  branch: string;
  commit: string;
  commits: number;
  staged: number;
  unstaged: number;
  untracked: number;
  dirty: boolean;
}
export interface Feature {
  id: string;
  requirementId: string;
  repoId: string;
  title: string;
  branch: string;
  path: string;
  baseCommit: string;
  createdAt: string;
  worktree: WorktreeInfo | null;
}
export interface Attention {
  kind: "permission" | "question" | "elicitation";
  summary: string;
  since: string;
  source: string;
}
export type RunStatus = "none" | "running" | "unverified" | "exited";
export interface NodeInfo {
  id: string;
  requirementId: string;
  kind: "project" | "repo";
  name: string;
  parentId: string | null;
  featureId: string | null;
  repoId: string | null;
  cwd: string;
  cwdExists: boolean;
  status: RunStatus;
  agentState: "unknown" | "working" | "waiting";
  attention: Attention | null;
  /** Something needs this person since they last opened the node. */
  unseen: boolean;
  lastStopAt: string | null;
  lastClear: { by: string; at: string; confirmed: boolean } | null;
  holder: string;
  run: null | {
    runId: string;
    sessionId: string;
    pid: number;
    startedAt: string;
    prompts: number;
    resumedFrom: string | null;
    endedAt: string | null;
    exitCode: number | null;
    signal: number | null;
    endReason: "observed" | "previous-server" | "released" | "tmux-gone" | null;
  };
  runCount: number;
}
export interface State {
  t: "state";
  projects: Project[];
  repos: Repo[];
  requirements: Requirement[];
  features: Feature[];
  nodes: NodeInfo[];
}
export interface TimelineEntry {
  at: string;
  event: string;
  detail?: string;
  matched: boolean;
  effect: "raise" | "clear" | "info" | "ignored";
}

export const SESSION_KEY = "banyan.session";

let authLost: (() => void) | null = null;

/** Registers what to show when the workbench no longer accepts this page's session. */
export function onAuthLost(fn: () => void): void {
  authLost = fn;
}

export function session(): string | null {
  return localStorage.getItem(SESSION_KEY);
}

/** GET when no body is given, POST otherwise. */
export function api<T = any>(path: string, body?: unknown): Promise<T> {
  return request<T>(body === undefined ? "GET" : "POST", path, body);
}

export async function request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${session() ?? ""}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && path !== "/api/login") {
    localStorage.removeItem(SESSION_KEY);
    authLost?.();
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as T;
}
