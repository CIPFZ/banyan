// Banyan workbench server. Loopback only; every API request and WebSocket handshake is checked
// for Host, Origin and a workbench session before any data is read or any action is taken.
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, unlinkSync, chmodSync, rmSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { homedir, networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { Auth, WS_PROTOCOL, type Rejection } from "./auth.js";
import { loadConfig, paths, sessionToolsFile, type Config } from "./config.js";
import { buildBaseEnv } from "./env.js";
import { DirectHolder, TmuxHolder, type Holder } from "./holders.js";
import { NodeRuntime, procStart, type StopMethod } from "./nodes.js";
import { Store, newId, type Feature, type Node, type Project, type Repo } from "./store.js";
import {
  GitError,
  addWorktree,
  branchExists,
  branchSlug,
  checkBranchName,
  checkoutWorktree,
  clone,
  effectiveAddress,
  headCommit,
  remoteUrls,
  repoBasename,
  repoKey,
  repoRoot,
  worktreeInfo,
  type WorktreeInfo,
} from "./git.js";

const here = dirname(fileURLToPath(import.meta.url));
/** The page, built by Vite into `dist/public`. Its script and style files carry a hash in their
 *  names, so the server looks them up by extension instead of by name. */
const publicDir = join(here, "..", "public");
const PAGE_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** The file of the page that a request path names, or null: only these types, only below the page's directory. */
function pageFile(path: string): { file: string; type: string } | null {
  const relative = path === "/" ? "index.html" : path.slice(1);
  const parts = relative.split("/");
  if (!relative || parts.some((part) => !part || part === "." || part === ".." || !/^[A-Za-z0-9_.-]+$/.test(part))) return null;
  const type = PAGE_TYPES[extname(relative)];
  if (!type) return null;
  const file = join(publicDir, relative);
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  return { file, type };
}
const STOP_METHODS: StopMethod[] = ["esc", "ctrl-c", "sigint", "sigterm", "sigkill", "terminate"];
const SUMMARY_INTERVAL_MS = 8000;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface Running {
  cfg: Config;
  store: Store;
  nodes: Map<string, NodeRuntime>;
  close(): Promise<void>;
  url: string;
  address: { address: string; port: number };
}

function log(msg: string): void {
  process.stdout.write(`[banyan] ${new Date().toISOString()} ${msg}\n`);
}

/** How long a task (任务书) may be: what a session is opened with. */
const TASK_MAX = 20_000;

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** `~` at the start stands for the home directory; the path must then be absolute. */
function expandPath(v: unknown): string {
  const s = text(v, 4096);
  if (s === "~") return homedir();
  if (s.startsWith("~/")) return join(homedir(), s.slice(2));
  return s;
}

/**
 * What a browser may write in `Host`, besides the loopback names: the addresses of this machine
 * that the chosen listen address covers, and whatever the operator allowed with `--allow-host`.
 * Anything else is refused (DNS-rebinding defence).
 */
function furtherHosts(cfg: Config): string[] {
  const hosts = new Set<string>(cfg.extraHosts);
  const loopbackOnly = cfg.host === "127.0.0.1" || cfg.host === "::1";
  if (loopbackOnly) return [...hosts];
  const anyAddress = cfg.host === "0.0.0.0" || cfg.host === "::";
  for (const addresses of Object.values(networkInterfaces())) {
    for (const i of addresses ?? []) {
      if (i.internal) continue;
      // IPv6 addresses are served only when listening on `::`.
      if (i.family === "IPv6" && cfg.host !== "::") continue;
      if (i.family === "IPv4" && !anyAddress && cfg.host !== i.address) continue;
      hosts.add(i.family === "IPv6" ? `[${i.address}]:${cfg.port}` : `${i.address}:${cfg.port}`);
    }
  }
  return [...hosts];
}

/** The commit the workbench's sources are at, and whether they differ from it. */
function codeVersion(): string {
  try {
    const dir = join(here, "..", "..");
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const commit = git("rev-parse", "--short", "HEAD");
    return git("status", "--porcelain", "--", ".") ? `${commit}, with uncommitted changes under workbench/` : commit;
  } catch {
    return "unknown (not in a git repository)";
  }
}

function sameError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function startServer(cfg: Config): Promise<Running> {
  const p = paths(cfg);
  let staleLock = false;
  mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(cfg.dataDir, 0o700);
  // One workbench per data directory: two servers would share sockets and overwrite each other's
  // records. The lock names the holding process and its start time, so a lock left by a process
  // that is gone (even if its pid was since reused) is recognised as stale.
  const identity = `${process.pid} ${procStart(process.pid) ?? "-"}`;
  if (existsSync(p.lock)) {
    const [pidText, start] = readFileSync(p.lock, "utf8").trim().split(/\s+/);
    const other = Number(pidText);
    let alive = false;
    try {
      process.kill(other, 0);
      alive = Number.isInteger(other) && other > 0 && (start === undefined || start === "-" || procStart(other) === Number(start));
    } catch {
      alive = false;
    }
    if (alive) throw new Error(`已有 Banyan 服务（pid ${other}）正在使用数据目录 ${cfg.dataDir}；换一个 --data 目录，或先停止那个服务`);
    staleLock = true;
  }
  writeFileSync(p.lock, `${identity}\n`, { mode: 0o600, flag: staleLock ? "w" : "wx" });
  for (const d of [p.nodes, p.projects, p.clones, p.worktrees]) mkdirSync(d, { recursive: true, mode: 0o700 });

  const store = new Store(p.state);
  const url = `http://127.0.0.1:${cfg.port}/`;
  // Entering is by the passphrase the owner set, kept in the data directory as a hash only.
  const auth = new Auth(cfg.port, { passphrase: p.passphrase, sessions: p.sessions }, furtherHosts(cfg));
  if (auth.warning) log(`warning: ${auth.warning}`);
  /** Failed attempts to enter, by address. A passphrase can be guessed, so guessing is slowed down. */
  const entryAttempts = new Map<string, { failures: number; last: number; blockedUntil: number }>();
  const ENTRY_FREE = 5;
  const ENTRY_MAX_BLOCK_MS = 60 * 60 * 1000;
  const addressOf = (req: IncomingMessage) => req.socket.remoteAddress ?? "unknown";
  const entryWaitMs = (req: IncomingMessage) => Math.max(0, (entryAttempts.get(addressOf(req))?.blockedUntil ?? 0) - Date.now());
  const entryFailed = (req: IncomingMessage) => {
    const key = addressOf(req);
    const now = Date.now();
    // An hour after its last failure an address starts over.
    if (entryAttempts.size > 1000) for (const [k, a] of entryAttempts) if (now - a.last > 3_600_000) entryAttempts.delete(k);
    const a = entryAttempts.get(key) ?? { failures: 0, last: 0, blockedUntil: 0 };
    if (now - a.last > 3_600_000) a.failures = 0;
    a.failures += 1;
    a.last = now;
    if (a.failures > ENTRY_FREE) a.blockedUntil = now + Math.min(1000 * 2 ** (a.failures - ENTRY_FREE - 1), ENTRY_MAX_BLOCK_MS);
    entryAttempts.set(key, a);
  };
  const entrySucceeded = (req: IncomingMessage) => entryAttempts.delete(addressOf(req));
  const holder: Holder = cfg.holder === "tmux" ? new TmuxHolder(cfg.dataDir) : new DirectHolder();
  const baseEnv = buildBaseEnv(cfg.passEnv);
  const nodes = new Map<string, NodeRuntime>();
  const controlClients = new Set<WebSocket>();
  const cloning = new Set<string>();
  /** Last known state of each feature worktree (see git.worktreeInfo). */
  const worktrees = new Map<string, WorktreeInfo | null>();

  let timer: NodeJS.Timeout | null = null;
  /** The whole workbench state; small enough to send in full on every change. */
  const stateMessage = () => ({
    t: "state",
    projects: store.data.projects,
    repos: store.data.repos,
    requirements: store.data.requirements,
    features: store.data.features.map((f) => ({ ...f, worktree: worktrees.get(f.id) ?? null })),
    nodes: [...nodes.values()].map((n) => n.toJSON()),
  });
  const broadcast = () => {
    const msg = JSON.stringify(stateMessage());
    for (const c of controlClients) if (c.readyState === c.OPEN) c.send(msg);
  };
  /** Coalesces bursts of hook events into one state push. */
  const schedule = (): void => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      broadcast();
    }, 40);
    timer.unref();
  };

  const repoDir = (repo: Repo): string => (repo.kind === "local" ? repo.location : join(p.clones, repo.id));

  async function cloneRepo(repo: Repo): Promise<void> {
    if (cloning.has(repo.id)) return;
    cloning.add(repo.id);
    repo.cloneStatus = "pending";
    repo.cloneError = null;
    store.save();
    schedule();
    const dir = join(p.clones, repo.id);
    try {
      rmSync(dir, { recursive: true, force: true });
      await clone(repo.location, dir);
      repo.cloneStatus = "ready";
      log(`repo ${repo.id}: cloned ${repo.name}`);
    } catch (e) {
      repo.cloneStatus = "error";
      repo.cloneError = sameError(e);
      log(`repo ${repo.id}: clone failed (${repo.cloneError})`);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* a partial clone that cannot be removed now; the next attempt removes it */
      }
    } finally {
      cloning.delete(repo.id);
      store.save();
      schedule();
    }
  }

  let refreshing = false;
  /** Re-reads feature worktrees (branch, commits, uncommitted changes), a few at a time: each is
   *  two git programs, and a project with a hundred features must not queue them one behind the other. */
  async function refreshWorktrees(only?: Set<string>): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    let changed = false;
    try {
      const wanted = store.data.features.filter((f) => !only || only.has(f.id));
      // Features whose session is running go first: theirs are the ones that change.
      wanted.sort((a, b) => Number(isRunning(b.id)) - Number(isRunning(a.id)));
      const queue = [...wanted];
      const next = async () => {
        for (let f: Feature | undefined; (f = queue.shift()); ) {
          const info = await worktreeInfo(f.path, f.baseCommit);
          if (JSON.stringify(info) !== JSON.stringify(worktrees.get(f.id) ?? null)) {
            worktrees.set(f.id, info);
            changed = true;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, next));
    } finally {
      refreshing = false;
    }
    if (changed) schedule();
  }
  /** Whether the session of a feature is running in this workbench. */
  const isRunning = (featureId: string): boolean => [...nodes.values()].some((x) => x.node.featureId === featureId && x.status === "running");
  // What a page shows of each feature's worktree: re-read for the features whose sessions run
  // every few seconds (they are the ones that change), and for all of them now and then, since a
  // person may change a worktree with no session in it. It used to be all of them every time.
  let sweeps = 0;
  const ALL_EVERY = 8;
  const summaryTimer = setInterval(() => {
    if (!controlClients.size || !store.data.features.length) return;
    sweeps++;
    if (sweeps % ALL_EVERY === 0) return void refreshWorktrees();
    const running = new Set(store.data.features.filter((f) => isRunning(f.id)).map((f) => f.id));
    if (running.size) void refreshWorktrees(running);
  }, SUMMARY_INTERVAL_MS);
  summaryTimer.unref();

  const addNode = async (node: Node): Promise<NodeRuntime> => {
    const refresh = () => {
      const featureId = node.featureId;
      if (featureId) setTimeout(() => void refreshWorktrees(new Set([featureId])), 1500).unref();
    };
    // The other sessions of the requirement: the running ones are what a session is told of, all of
    // them are how a message is matched to the session it is for.
    const peersOf = () =>
      [...nodes.values()]
        .filter((x) => x.node.requirementId === node.requirementId && x.node.id !== node.id)
        .map((x) => ({ id: x.node.id, name: x.sessionName, title: x.node.name, kind: x.node.kind, cwd: x.node.cwd, socket: x.messagingSocket, running: x.status === "running" }));
    const n = new NodeRuntime(node, cfg, holder, store, baseEnv, schedule, refresh, peersOf, (op, args) => answer(op, args, n));
    await n.listen();
    nodes.set(node.id, n);
    return n;
  };

  // What gives every session its tools: an MCP server over stdio, loaded by Claude Code with
  // --mcp-config. It serves the session it runs in: the session's identity is in its environment.
  writeFileSync(sessionToolsFile(cfg), JSON.stringify({ mcpServers: { banyan: { command: process.execPath, args: [join(dirname(fileURLToPath(import.meta.url)), "node-tools.js")] } } }, null, 2), { mode: 0o600 });

  for (const node of store.data.nodes) {
    const n = await addNode(node);
    await n.reconcile();
  }
  for (const repo of store.data.repos) if (repo.kind === "git" && repo.cloneStatus === "pending") void cloneRepo(repo);

  /**
   * A project made with a directory that is itself a Git repository has that repository registered
   * as its own, named after what its remote points to (after the directory when there is none): a
   * project's sessions are opened in a repository. On 2026-12-11 the owner's Collie project, made with
   * its repository as the directory, had none registered, and its session could not open another
   * (the owner decided the same day to register such a directory). Only a project without any
   * repository gets one: what the person registered stays theirs to name. Existing projects get
   * theirs when the workbench starts again.
   */
  const registerOwnRepository = async (project: Project): Promise<Repo | null> => {
    if (store.data.repos.some((r) => r.projectId === project.id)) return null;
    let root: string;
    try {
      root = await repoRoot(project.dir);
    } catch {
      return null; // not a repository
    }
    // A directory inside a repository is not the project's own: only the repository itself.
    if (root !== realpathSync(project.dir)) return null;
    const remote = (await remoteUrls(project.dir).catch(() => [] as string[]))[0];
    const repo: Repo = {
      id: newId("r"),
      projectId: project.id,
      name: remote ? repoBasename(remote) : basename(project.dir),
      kind: "local",
      location: root,
      note: "项目自己的目录",
      cloneStatus: "none",
      cloneError: null,
      addedAt: new Date().toISOString(),
    };
    store.data.repos.push(repo);
    log(`repo ${repo.id}: ${repo.name} (${repo.location}), the project's own directory`);
    return repo;
  };
  let own = 0;
  for (const project of store.data.projects) if (await registerOwnRepository(project).catch(() => null)) own++;
  if (own) {
    store.save();
    log(`${own} project(s) with a repository as their directory: it is registered for them`);
  }

  /**
   * A node whose directory is gone can start again: a project directory is created empty, and a
   * feature worktree is checked out again from its branch. Uncommitted work that was in the
   * removed directory cannot be brought back.
   */
  async function restoreDirectory(n: NodeRuntime): Promise<string | undefined> {
    const feature = n.node.featureId ? store.feature(n.node.featureId) : undefined;
    const repo = feature ? store.repo(feature.repoId) : undefined;
    if (!feature || !repo) {
      mkdirSync(n.node.cwd, { recursive: true, mode: 0o700 });
      log(`node ${n.node.id}: recreated its empty working directory ${n.node.cwd}`);
      return undefined;
    }
    const dir = repoDir(repo);
    if (!existsSync(dir)) throw new HttpError(409, `工作目录不存在，仓库目录也不存在：${dir}`);
    if (!(await branchExists(dir, feature.branch))) {
      throw new HttpError(409, `工作目录不存在（${n.node.cwd}），分支 ${feature.branch} 也不存在，无法重建`);
    }
    await checkoutWorktree(dir, feature.path, feature.branch);
    log(`feature ${feature.id}: worktree ${feature.path} checked out again from ${feature.branch}`);
    return `工作目录曾被删除，已按分支 ${feature.branch} 重建；原目录里未提交的改动无法找回。`;
  }

  const node = (id: string): NodeRuntime => {
    const n = nodes.get(id);
    if (!n) throw new HttpError(404, "节点不存在");
    return n;
  };
  const featureOf = (repoId: string): Feature | undefined => store.data.features.find((f) => f.repoId === repoId);

  const kindLabel = (repo: Repo): string => (repo.kind === "local" ? "本地路径" : "Git 地址");

  /**
   * What tells a registered repository apart: its own address, and for a local checkout the
   * addresses of its remotes. A repository is added to a project once, whichever form is used,
   * so a later one is compared against these keys.
   */
  async function repoKeys(repo: Repo): Promise<Set<string>> {
    const keys = new Set<string>();
    keys.add(repoKey(repo.location));
    if (repo.kind === "git") {
      keys.add(repoKey(await effectiveAddress(undefined, repo.location)));
      return keys;
    }
    if (!existsSync(repo.location)) return keys;
    for (const url of await remoteUrls(repo.location).catch(() => [] as string[])) {
      keys.add(repoKey(url));
      keys.add(repoKey(await effectiveAddress(repo.location, url)));
    }
    return keys;
  }

  /** The registered repository in this project that is the same as the one being added, if any. */
  async function sameRepository(projectId: string, keys: Set<string>): Promise<Repo | undefined> {
    for (const other of store.data.repos.filter((r) => r.projectId === projectId)) {
      const known = await repoKeys(other);
      for (const key of keys) if (known.has(key)) return other;
    }
    return undefined;
  }

  /** POST /api/requirements/:id/features — a feature gets its own worktree and branch, and a node. */
  const createFeature = async (requirementId: string, body: { repoId?: unknown; title?: unknown; branch?: unknown; brief?: unknown; opener?: unknown }) => {
    const req = store.requirement(requirementId);
    if (!req) throw new HttpError(404, "需求不存在");
    const repo = typeof body.repoId === "string" ? store.repo(body.repoId) : undefined;
    if (!repo || repo.projectId !== req.projectId) throw new HttpError(400, "请选择本项目中的一个仓库");
    if (repo.kind === "git" && repo.cloneStatus !== "ready") {
      throw new HttpError(409, repo.cloneStatus === "pending" ? "仓库还在克隆，请稍后再试" : `仓库尚未克隆成功：${repo.cloneError ?? "未知原因"}`);
    }
    const title = text(body.title, 120);
    if (!title) throw new HttpError(400, "功能名称不能为空");
    const id = newId("f");
    const slug = branchSlug(title);
    let branch = text(body.branch, 200) || `banyan/${slug ? `${slug}-${id.slice(2, 8)}` : id.slice(2)}`;
    const bad = await checkBranchName(branch);
    if (bad) throw new HttpError(400, bad);
    const dir = repoDir(repo);
    if (!existsSync(dir)) throw new HttpError(409, `仓库目录不存在：${dir}`);
    const base = await headCommit(dir);
    let name = branch;
    for (let n = 2; await branchExists(dir, name); n++) name = `${branch}-${n}`;
    branch = name;
    const path = join(p.worktrees, req.projectId, id);
    if (existsSync(path)) throw new HttpError(409, `功能目录已存在：${path}`);
    await addWorktree(dir, path, branch);
    const now = new Date().toISOString();
    const feature: Feature = { id, requirementId: req.id, repoId: repo.id, title, branch, path, baseCommit: base, createdAt: now };
    // A session opened by another session of the requirement hangs from the one that opened it, as
    // one made from the tree hangs from the requirement's entry.
    const opener = typeof body.opener === "string" ? store.data.nodes.find((x) => x.id === body.opener && x.requirementId === req.id) : undefined;
    const brief = typeof body.brief === "string" ? body.brief.trim() : "";
    const repoNode: Node = {
      id: newId("n"),
      requirementId: req.id,
      kind: "repo",
      name: title,
      parentId: opener?.id ?? store.root(req.id)?.id ?? null,
      featureId: id,
      repoId: repo.id,
      cwd: path,
      createdAt: now,
      // The task the session is opened for; it is the session's first message, marked so once it is.
      ...(brief ? { task: { versions: [{ text: brief, at: now, by: opener?.id ?? null, given: "pending" as const }] } } : {}),
    };
    store.data.features.push(feature);
    store.data.nodes.push(repoNode);
    store.save();
    try {
      await addNode(repoNode);
    } catch (e) {
      // Without its runtime the node could not be reached; leave no half-made feature behind.
      store.data.features.pop();
      store.data.nodes.pop();
      store.save();
      rmSync(path, { recursive: true, force: true });
      throw e;
    }
    worktrees.set(id, { branch, commit: base, commits: 0, staged: 0, unstaged: 0, untracked: 0, dirty: false });
    log(`feature ${id}: worktree ${path} on branch ${branch} (repo ${repo.id}, requirement ${req.id})`);
    schedule();
    return repoNode;
  };

  /** What a session asks of its workbench through its tools (node-tools.ts): the answer is what
   *  the tool returns to the session. A session acts in its own requirement and nowhere else. */
  const answer = async (op: string, args: unknown, from: NodeRuntime): Promise<Record<string, unknown>> => {
    const requirement = store.requirement(from.node.requirementId);
    if (!requirement) return { ok: false, error: "这个会话所属的需求不在工作台里了" };
    const a = (args ?? {}) as Record<string, unknown>;
    const repositories = () =>
      store.data.repos
        .filter((r) => r.projectId === requirement.projectId)
        .map((r) => ({ id: r.id, name: r.name, note: r.note, ready: r.kind !== "git" || r.cloneStatus === "ready" }));
    // No repository yet (the person has not registered one for this project): say what is needed, so that a
    // session asked to open one can tell the person instead of guessing (2026-12-11, on the owner's Collie).
    if (op === "repositories") return { ok: true, repositories: repositories(), ...(repositories().length ? {} : { note: "项目里还没有登记仓库。要开一个新的会话，先请人在页面上登记：左侧“项目仓库”的 +，填本地路径或 Git 地址。" }) };
    if (op === "sessions") {
      return {
        ok: true,
        requirement: { id: requirement.id, title: requirement.title },
        sessions: [...nodes.values()]
          .filter((x) => x.node.requirementId === requirement.id)
          .map((x) => {
            const j = x.toJSON();
            return { id: j.id, name: j.sessionName, title: j.name, kind: j.kind, status: j.status, state: j.agentState, directory: j.cwd, task: !!j.task, yourself: j.id === from.node.id, openedByYou: j.parentId === from.node.id };
          }),
      };
    }
    if (op === "open-session") {
      const title = text(a.title, 120);
      if (!title) return { ok: false, error: "title 不能为空：新会话（功能）的名称，一个短语" };
      if (typeof a.brief !== "string" || !a.brief.trim()) return { ok: false, error: "brief 不能为空：任务书全文" };
      if (a.brief.length > TASK_MAX) return { ok: false, error: `任务书太长：最多 ${TASK_MAX} 个字符` };
      const key = text(a.repository, 120);
      const repo = store.data.repos.find((r) => r.projectId === requirement.projectId && (r.id === key || r.name === key));
      if (!repo)
        return {
          ok: false,
          error: repositories().length ? `项目里没有叫「${key || "（空）"}」的仓库` : `项目里还没有登记仓库，开不了新会话：先请人在页面上登记（左侧“项目仓库”的 +，填本地路径或 Git 地址）。`,
          repositories: repositories(),
        };
      if (repo.kind === "git" && repo.cloneStatus !== "ready") return { ok: false, error: "仓库还没有克隆好，稍后再开" };
      const made = await createFeature(requirement.id, { repoId: repo.id, title, brief: a.brief, opener: from.node.id });
      const n = nodes.get(made.id)!;
      log(`node ${made.id}: opened by node ${from.node.id} with a task (${a.brief.length} characters)`);
      try {
        await n.start({ prompt: a.brief });
      } catch (e) {
        // The session exists with its task, but it did not start: the person can start it from the page.
        return { ok: false, error: `新会话建好了，任务书也留着，但它没有启动：${(e as Error)?.message ?? e}`, session: { id: made.id, title, directory: made.cwd } };
      }
      return {
        ok: true,
        session: { id: made.id, name: n.sessionName, title, directory: made.cwd },
        told: `新会话「${n.sessionName}」已经以这份任务书开始，在同一需求里，目录 ${made.cwd}。要和它说话，SendMessage 的 to 填它的名字。`,
      };
    }
    // Another session of this requirement, by its id or by the name Claude Code's SendMessage uses.
    const other = (key: unknown): NodeRuntime | { error: string } => {
      const k = text(key, 120);
      const mine = [...nodes.values()].filter((x) => x.node.requirementId === requirement.id);
      const found = mine.find((x) => x.node.id === k || x.sessionName === k);
      if (found) return found;
      const names = mine.map((x) => x.sessionName);
      return { error: `这个需求里没有叫「${k || "（空）"}」的会话${names.length ? `，有：${names.join("、")}` : ""}` };
    };
    // The owner's decisions of 2026-12-14: a session ends others of its requirement, never itself nor
    // the session that opened it; and it does not ask the person first (the person is told on the tree,
    // and continues the session from its card when it was a mistake).
    if (op === "close-session") {
      const found = other(a.session);
      if (!("node" in found)) return { ok: false, error: found.error };
      const name = found.sessionName;
      if (found === from) return { ok: false, error: "一个会话不能结束自己。要结束你自己的会话，请人在页面上点“结束会话”。" };
      if (found.node.id === from.node.parentId) return { ok: false, error: `不能结束开你的那个会话「${name}」。要结束它，请人在页面上点“结束会话”。` };
      const session = { id: found.node.id, name, title: found.node.name, status: found.status };
      if (found.status === "unverified") return { ok: false, error: `工作台不确定「${name}」是否还在运行（它不是这次启动的工作台持有的），所以没有动它。请人在页面上确认它已结束。`, session };
      if (found.status !== "running") return { ok: true, session, told: `「${name}」本来就没有在运行，不用结束。要让它接着原来的对话运行，用 resume_session。` };
      await found.stop("terminate", from.sessionName);
      // As the page waits before it removes something: until the workbench has seen the run end.
      const status = () => found.status as string;
      for (let i = 0; i < 150 && status() === "running"; i++) await new Promise((r) => setTimeout(r, 100));
      if (status() !== "exited") return { ok: false, error: `「${name}」收到了结束的请求，但 15 秒内没有结束。可以请人在它的卡片上点“结束会话”。`, session };
      from.noteRequestDone(`close-session: ${name}`);
      log(`node ${found.node.id}: ended by node ${from.node.id} through its tools`);
      return {
        ok: true,
        session: { ...session, status: status() },
        told: `「${name}」已经结束：它的进程不再运行。工作目录、没有提交的改动和对话记录都保留，树上的卡片显示它已退出。要让它接着原来的对话运行，用 resume_session。`,
      };
    }
    if (op === "resume-session") {
      const found = other(a.session);
      if (!("node" in found)) return { ok: false, error: found.error };
      const name = found.sessionName;
      const session = { id: found.node.id, name, title: found.node.name, status: found.status };
      if (found.status === "running" || found.status === "unverified")
        return { ok: true, session, told: `「${name}」已经在运行，不用继续。要和它说话，SendMessage 的 to 填它的名字。` };
      if (!found.lastRun?.prompts)
        return { ok: false, error: `「${name}」上一次运行没有提交过消息，没有可继续的对话。它可以作为新会话启动（请人在页面上点“启动 Claude Code”），或者用 open_session 另开一个带着任务书的会话。`, session };
      // Its directory, when it has gone since (as "继续会话" on the page does).
      const restored = found.cwdExistsNow ? undefined : await restoreDirectory(found);
      try {
        await found.start({ resume: true });
      } catch (e) {
        return { ok: false, error: `没能继续「${name}」：${(e as Error)?.message ?? e}`, session };
      }
      from.noteRequestDone(`resume-session: ${name}`);
      log(`node ${found.node.id}: continued by node ${from.node.id} through its tools`);
      return {
        ok: true,
        session: { ...session, status: found.status },
        ...(restored ? { restored } : {}),
        told: `「${name}」已经接着原来的对话在运行，停在输入框等你开口：它不会自己开始做事。要它做什么，用 SendMessage 把话发给它（to 填它的名字）。`,
      };
    }
    return { ok: false, error: `没有叫 ${op} 的操作` };
  };

  /** A request that is answered without its body being read would leave bytes in a keep-alive connection; drain it first. */
  const reply = (req: IncomingMessage, res: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer) => {
    req.resume();
    res.writeHead(status, headers);
    res.end(body);
  };
  const reject = (res: ServerResponse, r: Rejection, req: IncomingMessage) => {
    log(`reject ${req.method} ${(req.url ?? "").split("?")[0]} ${r.status} ${r.reason}`);
    reply(req, res, r.status, { "content-security-policy": "default-src 'none'", "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify({ error: r.reason }));
  };

  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise((resolveBody, rejectBody) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 256 * 1024) {
          rejectBody(new HttpError(413, "请求内容过大"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        if (size === 0) return resolveBody({});
        try {
          resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          rejectBody(new HttpError(400, "请求内容不是有效的 JSON"));
        }
      });
      req.on("error", () => rejectBody(new HttpError(400, "请求中断")));
    });

  const json = (req: IncomingMessage, res: ServerResponse, status: number, body: unknown) => {
    reply(req, res, status, { "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify(body));
  };

  const wsHosts = [...auth.allowedHosts].flatMap((h) => [`ws://${h}`]).join(" ");
  const securityHeaders = {
    "content-security-policy": `default-src 'self'; connect-src 'self' ${wsHosts}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = (req.url ?? "/").split("?")[0]!;
    const hostBad = auth.checkHost(req);
    if (hostBad) return reject(res, hostBad, req);

    const page = req.method === "GET" ? pageFile(path) : null;
    if (page) {
      const originBad = auth.checkOrigin(req, false);
      if (originBad) return reject(res, originBad, req);
      return reply(req, res, 200, { "content-type": page.type, ...securityHeaders }, readFileSync(page.file));
    }
    if (!path.startsWith("/api/")) return reject(res, { status: 404, reason: "not found" }, req);

    const originBad = auth.checkOrigin(req, req.method !== "GET");
    if (originBad) return reject(res, originBad, req);

    if (path === "/api/login" && req.method === "POST") {
      if (!auth.configured) return reject(res, { status: 403, reason: "尚未设置进入口令" }, req);
      // A passphrase can be guessed, so an address that keeps failing waits longer each time.
      const wait = entryWaitMs(req);
      if (wait > 0) {
        log(`entry attempt refused: too many failures from ${addressOf(req)}`);
        return json(req, res, 429, { error: `尝试次数过多，请 ${Math.ceil(wait / 1000)} 秒后再试`, retryAfterSeconds: Math.ceil(wait / 1000) });
      }
      let body: unknown;
      try {
        body = await readBody(req);
      } catch (e) {
        return reject(res, { status: (e as HttpError).status, reason: (e as HttpError).message }, req);
      }
      const session = await auth.login((body as { passphrase?: unknown }).passphrase);
      if (!session) {
        entryFailed(req);
        log(`entry refused: wrong passphrase from ${addressOf(req)}`);
        return json(req, res, 401, { error: "进入口令不正确" });
      }
      entrySucceeded(req);
      log(`workbench session created for ${addressOf(req)}`);
      return json(req, res, 200, { session });
    }
    // Whether the owner has set an entry passphrase; the page says what to do when none is set.
    if (path === "/api/auth-status" && req.method === "GET") return json(req, res, 200, { configured: auth.configured });

    const sessionBad = auth.checkSession(req);
    if (sessionBad) return reject(res, sessionBad, req);

    try {
      if (path === "/api/logout" && req.method === "POST") {
        auth.logout(auth.sessionFromHeader(req)!);
        return json(req, res, 200, { ok: true });
      }
      if (path === "/api/state" && req.method === "GET") {
        return json(req, res, 200, stateMessage());
      }

      if (path === "/api/projects" && req.method === "POST") {
        const body = (await readBody(req)) as { name?: unknown; dir?: unknown };
        const name = text(body.name, 80);
        if (!name) throw new HttpError(400, "项目名称不能为空");
        const id = newId("p");
        let dir: string;
        const given = expandPath(body.dir);
        if (given) {
          dir = given;
          if (!isAbsolute(dir)) throw new HttpError(400, "项目目录请填写绝对路径，或留空使用默认目录");
          try {
            dir = realpathSync(dir);
          } catch {
            throw new HttpError(400, `项目目录不存在：${dir}`);
          }
          if (!statSync(dir).isDirectory()) throw new HttpError(400, `项目目录不是目录：${dir}`);
        } else {
          dir = join(p.projects, id);
          mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        const project = { id, name, dir, createdAt: new Date().toISOString() };
        store.data.projects.push(project);
        store.save();
        log(`project ${id}: ${name} (dir ${dir})`);
        // Its directory is a repository: that is the project's repository.
        const repo = await registerOwnRepository(project).catch(() => null);
        if (repo) store.save();
        schedule();
        return json(req, res, 200, { project, ...(repo ? { repo } : {}) });
      }

      let m = /^\/api\/projects\/([a-z0-9_]+)\/repos$/.exec(path);
      if (m && req.method === "POST") {
        const project = store.project(m[1]!);
        if (!project) throw new HttpError(404, "项目不存在");
        const body = (await readBody(req)) as { kind?: unknown; location?: unknown; name?: unknown; note?: unknown };
        const kind = body.kind === "git" ? "git" : body.kind === "local" ? "local" : null;
        if (!kind) throw new HttpError(400, "请选择仓库类型：本地路径或 Git 地址");
        let location = expandPath(body.location);
        if (!location) throw new HttpError(400, kind === "local" ? "请填写本地仓库路径" : "请填写 Git 地址");
        if (kind === "local") {
          if (!isAbsolute(location)) throw new HttpError(400, "本地仓库路径请填写绝对路径");
          try {
            location = await repoRoot(location);
          } catch (e) {
            throw new HttpError(400, sameError(e));
          }
        }
        // One repository, once: whether it is given as a checkout or as a Git address, and in
        // whichever of the forms Git accepts, it is recognised by what its remotes point to.
        const keys = new Set([repoKey(location)]);
        if (kind === "local") {
          for (const url of await remoteUrls(location).catch(() => [] as string[])) {
            keys.add(repoKey(url));
            keys.add(repoKey(await effectiveAddress(location, url)));
          }
        } else {
          keys.add(repoKey(await effectiveAddress(undefined, location)));
        }
        const already = await sameRepository(project.id, keys);
        if (already) {
          throw new HttpError(409, `这个仓库已经在项目里：${already.name}（${kindLabel(already)} ${already.location}）。一个仓库只需要添加一次。`);
        }
        const repo: Repo = {
          id: newId("r"),
          projectId: project.id,
          name: text(body.name, 80) || (kind === "local" ? basename(location) : repoBasename(location)),
          kind,
          location,
          note: text(body.note, 500),
          cloneStatus: "none",
          cloneError: null,
          addedAt: new Date().toISOString(),
        };
        store.data.repos.push(repo);
        store.save();
        log(`repo ${repo.id}: ${repo.name} (${kind}: ${location})`);
        if (kind === "git") void cloneRepo(repo);
        schedule();
        return json(req, res, 200, { repo });
      }

      m = /^\/api\/repos\/([a-z0-9_]+)(?:\/(clone))?$/.exec(path);
      if (m) {
        const repo = store.repo(m[1]!);
        if (!repo) throw new HttpError(404, "仓库不存在");
        if (req.method === "PATCH") {
          const body = (await readBody(req)) as { name?: unknown; note?: unknown };
          const name = text(body.name, 80);
          if (!name) throw new HttpError(400, "仓库名称不能为空");
          repo.name = name;
          repo.note = text(body.note, 500);
          store.save();
          schedule();
          return json(req, res, 200, { repo });
        }
        if (req.method === "DELETE") {
          if (featureOf(repo.id)) throw new HttpError(409, "这个仓库下已有功能在开发，不能移除");
          if (cloning.has(repo.id)) throw new HttpError(409, "仓库正在克隆，请稍后再试");
          store.data.repos = store.data.repos.filter((r) => r.id !== repo.id);
          store.save();
          if (repo.kind === "git") rmSync(join(p.clones, repo.id), { recursive: true, force: true });
          log(`repo ${repo.id}: removed`);
          schedule();
          return json(req, res, 200, { ok: true });
        }
        if (m[2] === "clone" && req.method === "POST") {
          if (repo.kind !== "git") throw new HttpError(400, "只有按 Git 地址登记的仓库需要克隆");
          if (featureOf(repo.id)) throw new HttpError(409, "这个仓库下已有功能在开发，不能重新克隆");
          void cloneRepo(repo);
          return json(req, res, 202, { ok: true });
        }
      }

      if (path === "/api/requirements" && req.method === "POST") {
        const body = (await readBody(req)) as { projectId?: unknown; title?: unknown; brief?: unknown };
        const project = typeof body.projectId === "string" ? store.project(body.projectId) : undefined;
        if (!project) throw new HttpError(404, "项目不存在");
        const title = text(body.title, 120);
        if (!title) throw new HttpError(400, "需求名称不能为空");
        const now = new Date().toISOString();
        const requirement = { id: newId("q"), projectId: project.id, title, brief: text(body.brief, 4000), createdAt: now };
        // The entry node exists from the start, so the simplest requirement keeps the entry-to-repository link.
        const root: Node = {
          id: newId("n"),
          requirementId: requirement.id,
          kind: "project",
          name: "项目 CC",
          parentId: null,
          featureId: null,
          repoId: null,
          cwd: project.dir,
          createdAt: now,
        };
        store.data.requirements.push(requirement);
        store.data.nodes.push(root);
        store.save();
        await addNode(root);
        log(`requirement ${requirement.id}: ${title} (project ${project.id}), entry node ${root.id}`);
        schedule();
        return json(req, res, 200, { requirement, root: nodes.get(root.id)!.toJSON() });
      }

      m = /^\/api\/requirements\/([a-z0-9_]+)\/features$/.exec(path);
      if (m && req.method === "POST") {
        const repoNode = await createFeature(m[1]!, (await readBody(req)) as { repoId?: unknown; title?: unknown; branch?: unknown });
        const feature = store.feature(repoNode.featureId!)!;
        return json(req, res, 200, { feature, node: nodes.get(repoNode.id)!.toJSON() });
      }

      // Removing a feature takes its session node and the feature's record out of the workbench.
      // The worktree, the branch and their commits stay: cleaning them up is a separate decision.
      m = /^\/api\/features\/([a-z0-9_]+)$/.exec(path);
      if (m && req.method === "DELETE") {
        const feature = store.feature(m[1]!);
        const rt = feature ? [...nodes.values()].find((x) => x.node.featureId === feature.id) : undefined;
        if (!feature || !rt) throw new HttpError(404, "功能不存在");
        if (rt.status === "running" || rt.status === "unverified") throw new HttpError(409, "这个功能的会话还在运行，先结束会话再移除");
        // Sessions that this one opened keep their place in the tree: they now hang from the one this one hung from.
        for (const other of store.data.nodes) {
          if (other.parentId !== rt.node.id) continue;
          other.parentId = rt.node.parentId ?? store.root(rt.node.requirementId)?.id ?? null;
          log(`node ${other.id}: its opener is removed; it now hangs from ${other.parentId ?? "nothing"}`);
        }
        const summary = await worktreeInfo(feature.path, feature.baseCommit);
        const lastSession = rt.lastRun?.sessionId ?? null;
        store.data.features = store.data.features.filter((f) => f.id !== feature.id);
        store.data.nodes = store.data.nodes.filter((n) => n.id !== rt.node.id);
        delete store.data.runs[rt.node.id];
        store.save();
        rt.close();
        nodes.delete(rt.node.id);
        worktrees.delete(feature.id);
        log(`feature ${feature.id}: removed from the workbench (worktree ${feature.path} and branch ${feature.branch} kept)`);
        schedule();
        return json(req, res, 200, { removed: feature.id, kept: { path: feature.path, branch: feature.branch, summary }, lastSession });
      }

      // ---- What the person created: rename, put aside, restore, delete ----
      // Taking something out of the workbench removes its records and nothing from disk: worktrees,
      // branches and commits stay where they are, and the reply says where. A session that is
      // running is ended first by the person, from the page; the workbench refuses while one runs.
      const runningIn = (requirementIds: Set<string>) =>
        [...nodes.values()].filter((x) => requirementIds.has(x.node.requirementId) && (x.status === "running" || x.status === "unverified"));
      /** Takes the features (and their sessions) of these requirements out of the workbench. */
      const takeFeaturesOut = async (requirementIds: Set<string>): Promise<{ feature: string; title: string; path: string; branch: string; summary: Awaited<ReturnType<typeof worktreeInfo>> }[]> => {
        const kept: { feature: string; title: string; path: string; branch: string; summary: Awaited<ReturnType<typeof worktreeInfo>> }[] = [];
        for (const feature of store.data.features.filter((f) => requirementIds.has(f.requirementId))) {
          const rt = [...nodes.values()].find((x) => x.node.featureId === feature.id);
          const summary = await worktreeInfo(feature.path, feature.baseCommit);
          kept.push({ feature: feature.id, title: feature.title, path: feature.path, branch: feature.branch, summary });
          store.data.features = store.data.features.filter((f) => f.id !== feature.id);
          if (rt) {
            store.data.nodes = store.data.nodes.filter((n) => n.id !== rt.node.id);
            delete store.data.runs[rt.node.id];
            rt.close();
            nodes.delete(rt.node.id);
          }
          worktrees.delete(feature.id);
        }
        return kept;
      };

      m = /^\/api\/projects\/([a-z0-9_]+)$/.exec(path);
      if (m) {
        const project = store.project(m[1]!);
        if (!project) throw new HttpError(404, "项目不存在");
        if (req.method === "PATCH") {
          const body = (await readBody(req)) as { name?: unknown; dir?: unknown };
          const name = text(body.name, 80);
          if (!name) throw new HttpError(400, "项目名称不能为空");
          project.name = name;
          const given = expandPath(body.dir);
          if (given) {
            // Only what is created from now on uses the new directory: a session that has run keeps
            // the directory its conversation is in.
            if (!isAbsolute(given)) throw new HttpError(400, "项目目录请填写绝对路径，或留空使用默认目录");
            try {
              const real = realpathSync(given);
              if (!statSync(real).isDirectory()) throw new Error("not a directory");
              project.dir = real;
            } catch {
              throw new HttpError(400, `项目目录不存在：${given}`);
            }
          }
          store.save();
          log(`project ${project.id}: edited (${project.name})`);
          schedule();
          return json(req, res, 200, { project });
        }
        if (req.method === "DELETE") {
          const own = new Set(store.data.requirements.filter((r) => r.projectId === project.id).map((r) => r.id));
          const running = runningIn(own);
          if (running.length) throw new HttpError(409, `项目里还有 ${running.length} 个会话在运行，先结束它们再删除`);
          const kept = await takeFeaturesOut(own);
          const clones: Repo[] = store.data.repos.filter((r) => r.projectId === project.id && r.kind === "git");
          for (const n of store.data.nodes.filter((x) => own.has(x.requirementId))) {
            nodes.get(n.id)?.close();
            nodes.delete(n.id);
            delete store.data.runs[n.id];
          }
          store.data.nodes = store.data.nodes.filter((n) => !own.has(n.requirementId));
          store.data.requirements = store.data.requirements.filter((r) => !own.has(r.id));
          store.data.repos = store.data.repos.filter((r) => r.projectId !== project.id);
          store.data.projects = store.data.projects.filter((p) => p.id !== project.id);
          store.save();
          // Banyan's own copies of cloned repositories go with the records, as when a repository is
          // removed on its own; directories of the person's own stay.
          for (const repo of clones) rmSync(join(p.clones, repo.id), { recursive: true, force: true });
          log(`project ${project.id}: removed from the workbench (${own.size} requirements, ${kept.length} features; directories kept)`);
          schedule();
          return json(req, res, 200, { removed: project.id, requirements: own.size, kept, clonesRemoved: clones.length });
        }
      }

      m = /^\/api\/requirements\/([a-z0-9_]+)(\/(archive|unarchive))?$/.exec(path);
      if (m) {
        const requirement = store.requirement(m[1]!);
        if (!requirement) throw new HttpError(404, "需求不存在");
        if (!m[3] && req.method === "PATCH") {
          const body = (await readBody(req)) as { title?: unknown; brief?: unknown };
          const title = text(body.title, 120);
          if (!title) throw new HttpError(400, "需求名称不能为空");
          requirement.title = title;
          requirement.brief = text(body.brief, 4000);
          store.save();
          log(`requirement ${requirement.id}: edited (${title})`);
          schedule();
          return json(req, res, 200, { requirement });
        }
        if (m[3] && req.method === "POST") {
          const running = runningIn(new Set([requirement.id]));
          if (m[3] === "archive") {
            // Putting a requirement aside is the person's decision once they have dealt with what
            // still runs in it; the tree and the records stay and can be opened again.
            if (running.length) throw new HttpError(409, `需求里还有 ${running.length} 个会话在运行，先结束它们再归档`);
            requirement.archivedAt = new Date().toISOString();
          } else {
            delete requirement.archivedAt;
          }
          store.save();
          log(`requirement ${requirement.id}: ${m[3] === "archive" ? "archived" : "taken out of the archive"}`);
          schedule();
          return json(req, res, 200, { requirement });
        }
        if (!m[3] && req.method === "DELETE") {
          const running = runningIn(new Set([requirement.id]));
          if (running.length) throw new HttpError(409, `需求里还有 ${running.length} 个会话在运行，先结束它们再删除`);
          const kept = await takeFeaturesOut(new Set([requirement.id]));
          for (const n of store.data.nodes.filter((x) => x.requirementId === requirement.id)) {
            nodes.get(n.id)?.close();
            nodes.delete(n.id);
            delete store.data.runs[n.id];
          }
          store.data.nodes = store.data.nodes.filter((n) => n.requirementId !== requirement.id);
          store.data.requirements = store.data.requirements.filter((r) => r.id !== requirement.id);
          store.save();
          log(`requirement ${requirement.id}: removed from the workbench (${kept.length} features; directories kept)`);
          schedule();
          return json(req, res, 200, { removed: requirement.id, kept });
        }
      }

      m = /^\/api\/features\/([a-z0-9_]+)$/.exec(path);
      if (m && req.method === "PATCH") {
        const feature = store.feature(m[1]!);
        if (!feature) throw new HttpError(404, "功能不存在");
        const body = (await readBody(req)) as { title?: unknown };
        // As long as a feature's name may be when it is created.
        const title = text(body.title, 120);
        if (!title) throw new HttpError(400, "功能名称不能为空");
        feature.title = title;
        // The session is named after its feature; the branch keeps the name it was given.
        for (const n of store.data.nodes) if (n.featureId === feature.id) n.name = title;
        store.save();
        log(`feature ${feature.id}: renamed (${title})`);
        schedule();
        return json(req, res, 200, { feature });
      }

      // What has happened in a requirement, across its sessions, newest last: the page shows the
      // latest of it under the requirement's tree. As long as this server process runs; it is not
      // written down.
      m = /^\/api\/requirements\/([a-z0-9_]+)\/timeline$/.exec(path);
      if (m && req.method === "GET") {
        const requirementId = m[1]!;
        if (!store.requirement(requirementId)) throw new HttpError(404, "需求不存在");
        const timeline = [...nodes.values()]
          .filter((n) => n.node.requirementId === requirementId)
          .flatMap((n) => n.timeline.map((e) => ({ ...e, node: n.node.id })))
          .sort((a, b) => a.at.localeCompare(b.at))
          .slice(-60);
        return json(req, res, 200, { timeline });
      }

      m = /^\/api\/nodes\/([a-z0-9_]+)\/(start|resume|stop|seen|release|timeline|task)$/.exec(path);
      if (m) {
        const n = node(m[1]!);
        if (m[2] === "timeline" && req.method === "GET") return json(req, res, 200, { timeline: n.timeline });
        if (m[2] === "task" && req.method === "GET") {
          const record = store.data.nodes.find((x) => x.id === n.node.id);
          return json(req, res, 200, { versions: (record?.task?.versions ?? []).map((v) => ({ text: v.text, at: v.at, by: v.by, given: v.given })) });
        }
        if (m[2] === "task" && req.method === "POST") {
          // A new version of the task, by the person. A running session gets it as context with its
          // next prompt; one that is not running when it starts again.
          const body = (await readBody(req)) as { text?: unknown };
          if (typeof body.text !== "string" || !body.text.trim()) throw new HttpError(400, "任务书不能为空");
          if (body.text.length > TASK_MAX) throw new HttpError(400, `任务书太长：最多 ${TASK_MAX} 个字符`);
          const record = store.data.nodes.find((x) => x.id === n.node.id);
          if (!record) throw new HttpError(404, "节点不存在");
          (record.task ??= { versions: [] }).versions.push({ text: body.text, at: new Date().toISOString(), by: null, given: "pending" });
          store.save();
          log(`node ${n.node.id}: a later version of its task by the person (${record.task.versions.length})`);
          schedule();
          return json(req, res, 200, { task: n.toJSON().task });
        }
        if (req.method !== "POST") throw new HttpError(405, "method not allowed");
        if (m[2] === "seen") {
          n.markSeen();
          return json(req, res, 200, { ok: true });
        }
        if (m[2] === "release") {
          n.release();
          return json(req, res, 200, { node: n.toJSON() });
        }
        const body = (await readBody(req)) as { mode?: string; method?: string };
        if (m[2] === "start" || m[2] === "resume") {
          const resume = m[2] === "resume" || body.mode === "resume";
          const restored = n.cwdExistsNow ? undefined : await restoreDirectory(n);
          const run = await n.start({ resume });
          log(`node ${n.node.id}: ${resume ? "resume" : "new"} run ${run.runId.slice(0, 8)}`);
          return json(req, res, 200, { node: n.toJSON(), restored });
        }
        const method = body.method as StopMethod;
        if (!STOP_METHODS.includes(method)) throw new HttpError(400, "unknown stop method");
        await n.stop(method);
        return json(req, res, 200, { ok: true });
      }
      throw new HttpError(404, "not found");
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof GitError ? 400 : 409;
      if (status >= 500) log(`error ${(req.url ?? "").split("?")[0]}: ${sameError(e)}`);
      return json(req, res, status, { error: sameError(e) });
    }
  };
  // A failure in one request must never end the sessions the workbench is holding for the others.
  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      log(`error ${(req.url ?? "").split("?")[0]}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      if (res.headersSent) return void res.end();
      reply(req, res, 500, { "content-type": "application/json", "cache-control": "no-store" }, JSON.stringify({ error: "工作台内部错误，详见服务日志" }));
    });
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const path = (req.url ?? "/").split("?")[0]!;
      const deny = (r: Rejection) => {
        log(`reject WS ${path} ${r.status} ${r.reason}`);
        socket.write(`HTTP/1.1 ${r.status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        socket.destroy();
      };
      const bad = auth.checkHost(req) ?? auth.checkOrigin(req, true) ?? auth.checkWebSocket(req);
      if (bad) return deny(bad);
      const term = /^\/ws\/term\/([a-z0-9_]+)$/.exec(path);
      const n = term ? nodes.get(term[1]!) : undefined;
      if (path !== "/ws/control" && !n) return deny({ status: 404, reason: "not found" });

      wss.handleUpgrade(req, socket, head, (ws) => {
        if (!n) {
          controlClients.add(ws);
          ws.on("close", () => controlClients.delete(ws));
          // The page says on connecting whether it was just loaded; the log keeps it, so that a
          // page that loads itself again can be told from one that only looks as if it did.
          ws.on("message", (raw) => {
            let msg: {
              t?: unknown;
              kind?: unknown;
              navigation?: unknown;
              afterSeconds?: unknown;
              loads?: unknown;
              route?: unknown;
              renderer?: unknown;
              keys?: unknown;
              answerP50?: unknown;
              answerP95?: unknown;
              screenP50?: unknown;
              screenP95?: unknown;
              parsedP50?: unknown;
              frameP50?: unknown;
              aside?: unknown;
              gpu?: unknown;
              outputMessages?: unknown;
              outputBytes?: unknown;
            };
            try {
              msg = JSON.parse(String(raw));
            } catch {
              return;
            }
            // What keys cost on the person's machine (terminal/term.ts): how the terminal feels
            // there, with their network, can be read from this log. Only numbers come with it.
            if (msg.t === "perf") {
              const ms = (k: unknown) => (typeof k === "number" ? `${Math.round(k)} ms` : "—");
              const n = (k: unknown) => (typeof k === "number" ? k : 0);
              // What each key was: when its answer reached the page (network and Claude Code), when the
              // terminal had parsed it, and when a frame showed it; how long a frame took just then;
              // how many keys were typed while the page was in the background or without the focus; and
              // what draws.
              log(
                `perf from the page at ${addressOf(req)}: ${n(msg.keys)} keys, to the workbench's answer p50 ${ms(msg.answerP50)}, p95 ${ms(msg.answerP95)}; held by the terminal p50 ${ms(msg.parsedP50)}; on screen p50 ${ms(msg.screenP50)}, p95 ${ms(msg.screenP95)}; a frame p50 ${ms(msg.frameP50)}; ${n(msg.aside)} typed with the page aside; output ${
                  typeof msg.outputBytes === "number" ? `${Math.round(msg.outputBytes / 1024)} kB` : "—"
                } in ${n(msg.outputMessages)} messages; drawn with ${typeof msg.renderer === "string" ? msg.renderer : "the document"}${typeof msg.gpu === "string" && msg.gpu ? ` on ${msg.gpu}` : ""}`,
              );
              return;
            }
            if (msg.t !== "hello" || typeof msg.route !== "string") return;
            const after = typeof msg.afterSeconds === "number" ? msg.afterSeconds : null;
            if (msg.kind === "again") {
              log(`page connected again from ${addressOf(req)}${after === null ? "" : ` after ${after} s without a connection`}`);
            } else if (msg.kind === "load") {
              const how = typeof msg.navigation === "string" ? msg.navigation : "unknown";
              const loads = typeof msg.loads === "number" ? msg.loads : 1;
              log(`page loaded from ${addressOf(req)} (${how}${after === null ? "" : `, ${after} s after the last load in that tab`}, load ${loads}) at ${msg.route.replace(/[?]/g, "")}`);
            }
          });
          ws.send(JSON.stringify(stateMessage()));
          void refreshWorktrees();
          return;
        }
        // Subscribe first so nothing the node writes is missed, then wait until the mirror has parsed
        // everything written so far. That snapshot already contains the output buffered meanwhile,
        // so only other events (such as the run ending) are sent after it.
        const buffered: { t?: string }[] = [];
        let waiting = true;
        const send = (msg: object) => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
        };
        const off = n.subscribe((msg) => {
          if (waiting) buffered.push(msg);
          else send(msg);
        });
        void n.whenSettled().then(() => {
          waiting = false;
          send({ t: "snapshot", d: n.snapshot(), node: n.toJSON() });
          for (const msg of buffered) if (msg.t !== "out") send(msg);
          buffered.length = 0;
        });
        ws.on("message", (raw) => {
          let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
          try {
            msg = JSON.parse(String(raw));
          } catch {
            return;
          }
          if (msg.t === "in" && typeof msg.d === "string") n.input(msg.d);
          else if (msg.t === "resize") n.resize(Number(msg.cols), Number(msg.rows));
        });
        ws.on("close", off);
      });
    } catch (e) {
      log(`error WS ${(req.url ?? "").split("?")[0]}: ${sameError(e)}`);
      socket.destroy();
    }
  });

  await new Promise<void>((r) => server.listen(cfg.port, cfg.host, r));
  const openAt = [...auth.allowedHosts].map((h) => `http://${h}/`).join("  ");
  log(`listening on ${cfg.host}:${cfg.port} (holder=${cfg.holder}); the page is at ${openAt}`);
  log(`node program=${cfg.claudeCommand} data=${cfg.dataDir} nodes=${nodes.size}`);
  log(`code ${codeVersion()} · node ${process.version}`);
  if (!pageFile("/")) log("warning: the page is not built; run `npm run build` in workbench and start again");

  return {
    cfg,
    store,
    nodes,
    url,
    address: server.address() as { address: string; port: number },
    async close() {
      if (timer) clearTimeout(timer);
      clearInterval(summaryTimer);
      for (const n of nodes.values()) await n.shutdown();
      // Give ending nodes a moment to report their exit, so the records say how the run ended.
      for (let i = 0; i < 40 && [...nodes.values()].some((n) => n.status === "running"); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => server.close(() => r()));
      for (const n of nodes.values()) n.close();
      auth.close();
      try {
        if (readFileSync(p.lock, "utf8").trim() === identity) unlinkSync(p.lock);
      } catch {
        /* lock already gone */
      }
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cfg = loadConfig();
  const running = await startServer(cfg);
  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    log(`${sig}: shutting down (holder=${cfg.holder})`);
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  // This process holds the terminals of every running Claude Code. An unexpected error is logged
  // loudly instead of ending them all; restart at the next convenient moment.
  process.on("unhandledRejection", (reason) => log(`unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`));
  process.on("uncaughtException", (err) => log(`uncaught exception (workbench keeps running): ${err.stack ?? err.message}`));
}
