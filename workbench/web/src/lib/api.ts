// What the workbench server reports and accepts, as the page sees it. The session token lives in
// localStorage (it is scoped to this origin, so other local pages on other ports never get it) and
// travels in the Authorization header or a WebSocket subprotocol.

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
  /** Set while the requirement is put aside: its tree and records stay, it leaves the list. */
  archivedAt?: string;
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
/** A session's task (任务书): what it was opened with, in its latest version; who wrote it, and whether the session has it. */
export interface TaskInfo {
  text: string;
  at: string;
  /** The session that wrote it (a node id), or null when the person did. */
  by: string | null;
  /** How many versions there are. */
  count: number;
  /** start: the session began with it; prompt: it was brought to the session afterwards; pending: not yet. */
  given: "start" | "prompt" | "pending";
}
export type RunStatus = "none" | "running" | "unverified" | "exited";
export type EndReason = "observed" | "previous-server" | "released" | "tmux-gone";
export interface RunInfo {
  runId: string;
  sessionId: string;
  pid: number;
  startedAt: string;
  prompts: number;
  resumedFrom: string | null;
  endedAt: string | null;
  exitCode: number | null;
  signal: number | null;
  endReason: EndReason | null;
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
export interface NodeInfo {
  id: string;
  requirementId: string;
  kind: "project" | "repo";
  name: string;
  parentId: string | null;
  featureId: string | null;
  repoId: string | null;
  openerId: string | null;
  entry: boolean;
  succeedsId: string | null;
  replacedBy: string | null;
  branch: string | null;
  baseCommit: string | null;
  brief: string | null;
  compacts: number;
  cwd: string;
  cwdExists: boolean;
  status: RunStatus;
  agentState: "unknown" | "working" | "waiting";
  attention: Attention | null;
  /** Something needs this person since they last opened the node. */
  unseen: boolean;
  lastStopAt: string | null;
  lastClear: { by: string; at: string; confirmed: boolean } | null;
  /** What other Claude Code sessions on this machine call this one. */
  sessionName: string;
  /** The latest message to or from another Claude Code session. */
  mail: Mail | null;
  /** The session it sent a message to and has not heard back from since (a node id). */
  waitingFor: string | null;
  /** The task the session was opened for, when it was. */
  task: TaskInfo | null;
  holder: string;
  run: RunInfo | null;
  runCount: number;
}
export interface LedgerMessage {
  id: string;
  requirementId: string;
  from: string | null;
  fromName: string;
  to: string | null;
  toName: string;
  text: string;
  at: string;
  status: "delivered" | "pending";
  deliveredAt?: string;
}
/** The whole workbench, pushed on every change. */
export interface State {
  t: "state";
  projects: Project[];
  repos: Repo[];
  requirements: Requirement[];
  features: Feature[];
  nodes: NodeInfo[];
  messages: LedgerMessage[];
}
export interface TimelineEntry {
  at: string;
  event: string;
  detail?: string;
  matched: boolean;
  effect: "raise" | "clear" | "info" | "ignored";
}

export const SESSION_KEY = "banyan.session";
const WS_PROTOCOL = "banyan.v1";

export function session(): string | null {
  return localStorage.getItem(SESSION_KEY);
}

export function setSession(token: string | null): void {
  if (token) localStorage.setItem(SESSION_KEY, token);
  else localStorage.removeItem(SESSION_KEY);
}

let authLostHandler: (() => void) | null = null;

/** Registers what to do when the workbench stops accepting this page's session. */
export function onAuthLost(fn: () => void): void {
  authLostHandler = fn;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function reasonFor(status: number): string {
  switch (status) {
    case 401:
      return "页面会话已失效，请重新进入";
    case 403:
      return "请求被拒绝：来源不可信";
    case 421:
      return "访问地址不是本机地址，被工作台拒绝";
    case 429:
      return "操作太频繁，请稍后再试";
    default:
      return `请求失败（${status}）`;
  }
}

/** Sends one request to the workbench. Failures are ApiError with a message for the person. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { authorization: `Bearer ${session() ?? ""}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "无法连接 Banyan 服务");
  }
  if (res.status === 401 && path !== "/api/login") {
    setSession(null);
    authLostHandler?.();
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; session?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? reasonFor(res.status));
  return data as T;
}

/** Reads with GET; anything with a body is a POST. */
export function api<T>(path: string, body?: unknown): Promise<T> {
  return request<T>(body === undefined ? "GET" : "POST", path, body);
}

export function authStatus(): Promise<{ configured: boolean }> {
  return fetch("/api/auth-status").then((r) => r.json() as Promise<{ configured: boolean }>);
}

/** Sends the entry passphrase; resolves to the session token the browser keeps from then on. */
export async function enter(passphrase: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase }),
    });
  } catch {
    throw new ApiError(0, "无法连接 Banyan 服务");
  }
  const data = (await res.json().catch(() => ({}))) as { session?: string; error?: string };
  if (!res.ok || !data.session) throw new ApiError(res.status, data.error ?? reasonFor(res.status));
  return data.session;
}

/** Subprotocols a workbench socket is opened with: the page's protocol and the session token. */
export function socketProtocols(): string[] {
  return [WS_PROTOCOL, `banyan.auth.${session() ?? ""}`];
}

export function nodesOf(state: State | null | undefined, requirementId: string | null): NodeInfo[] {
  if (!state || !requirementId) return [];
  return state.nodes.filter((n) => n.requirementId === requirementId);
}

export function nodeById(state: State | null | undefined, id: string | null | undefined): NodeInfo | null {
  return state?.nodes.find((n) => n.id === id) ?? null;
}

export function featureOf(state: State | null | undefined, node: NodeInfo | null): Feature | null {
  return (node?.featureId && state?.features.find((f) => f.id === node.featureId)) || null;
}

export function repoOf(state: State | null | undefined, id: string | null | undefined): Repo | null {
  return state?.repos.find((r) => r.id === id) ?? null;
}
