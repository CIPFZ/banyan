// Banyan workbench server. Loopback only; every API request and WebSocket handshake is checked
// for Host, Origin and a workbench session before any data is read or any action is taken.
import { execFileSync, spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, unlinkSync, chmodSync, rmSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { homedir, networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { Auth, WS_PROTOCOL, type Rejection } from "./auth.js";
import { loadConfig, paths, sessionToolsFile, type Config } from "./config.js";
import { buildBaseEnv } from "./env.js";
import { DirectHolder, TmuxHolder, type Holder } from "./holders.js";
import { NodeRuntime, procStart, sessionName, type StopMethod } from "./nodes.js";
import { Store, newId, type Node, type Project, type Repo, type Requirement, type SetupRun } from "./store.js";
import {
  GitError,
  addWorktreeAt,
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
  resolveCommit,
  sessionWork,
  uncommittedFiles,
  type SessionWork,
} from "./git.js";

const here = dirname(fileURLToPath(import.meta.url));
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
const BRIEF_MAX = 20_000;
const SETUP_MAX = 2000;
/** What the lead is told when the person asks it to hand over. */
const HANDOFF_ASK =
  "请把当前工作交接给一个新会话：先总结——需求目标与当前要求、已定和已否决的方案及理由、各子会话在做什么和最近进展、未决问题、下一步、关键出处（文件、提交、会话名）——用你自己的话写，简洁完整；然后调用 banyan 的 handoff_session，summary 填这份总结。交接后不用再做别的。";
/** How long a repository's setup command may run in a new worktree. */
const SETUP_LIMIT_MS = 20 * 60_000;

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

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function expandPath(v: unknown): string {
  const s = text(v, 4096);
  if (s === "~") return homedir();
  if (s.startsWith("~/")) return join(homedir(), s.slice(2));
  return s;
}

function furtherHosts(cfg: Config): string[] {
  const hosts = new Set<string>(cfg.extraHosts);
  const loopbackOnly = cfg.host === "127.0.0.1" || cfg.host === "::1";
  if (loopbackOnly) return [...hosts];
  const anyAddress = cfg.host === "0.0.0.0" || cfg.host === "::";
  for (const addresses of Object.values(networkInterfaces())) {
    for (const i of addresses ?? []) {
      if (i.internal) continue;
      if (i.family === "IPv6" && cfg.host !== "::") continue;
      if (i.family === "IPv4" && !anyAddress && cfg.host !== i.address) continue;
      hosts.add(i.family === "IPv6" ? `[${i.address}]:${cfg.port}` : `${i.address}:${cfg.port}`);
    }
  }
  return [...hosts];
}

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
  const auth = new Auth(cfg.port, { passphrase: p.passphrase, sessions: p.sessions }, furtherHosts(cfg));
  if (auth.warning) log(`warning: ${auth.warning}`);
  const entryAttempts = new Map<string, { failures: number; last: number; blockedUntil: number }>();
  const ENTRY_FREE = 5;
  const ENTRY_MAX_BLOCK_MS = 60 * 60 * 1000;
  const addressOf = (req: IncomingMessage) => req.socket.remoteAddress ?? "unknown";
  const entryWaitMs = (req: IncomingMessage) => Math.max(0, (entryAttempts.get(addressOf(req))?.blockedUntil ?? 0) - Date.now());
  const entryFailed = (req: IncomingMessage) => {
    const key = addressOf(req);
    const now = Date.now();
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

  /** What each session with a branch has made: its commits since its base and what is not committed. */
  const work = new Map<string, SessionWork | null>();

  let timer: NodeJS.Timeout | null = null;
  const stateMessage = () => ({
    t: "state",
    projects: store.data.projects,
    repos: store.data.repos,
    requirements: store.data.requirements,
    nodes: [...nodes.values()].map((n) => ({ ...n.toJSON(), work: work.get(n.node.id) ?? null })),
    messages: store.data.messages,
  });
  const broadcast = () => {
    const msg = JSON.stringify(stateMessage());
    for (const c of controlClients) if (c.readyState === c.OPEN) c.send(msg);
  };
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
        /* ignored */
      }
    } finally {
      cloning.delete(repo.id);
      store.save();
      schedule();
    }
  }

  /** Re-reads what these sessions (all with a branch, when none are named) have made, a few at a
   *  time; the page is told only when something changed. */
  let reading = false;
  const readWork = async (only?: string[]): Promise<void> => {
    if (reading && !only) return;
    if (!only) reading = true;
    let changed = false;
    try {
      const queue = [...nodes.values()].filter((x) => x.node.branch && x.node.baseCommit && (!only || only.includes(x.node.id)));
      const next = async () => {
        for (let x: NodeRuntime | undefined; (x = queue.shift()); ) {
          const read = await sessionWork(x.node.cwd, x.node.baseCommit!);
          if (JSON.stringify(read) !== JSON.stringify(work.get(x.node.id) ?? null)) {
            work.set(x.node.id, read);
            changed = true;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, next));
    } finally {
      if (!only) reading = false;
    }
    if (changed) schedule();
  };
  // Running sessions are the ones that change: every few seconds. All of them now and then, since a
  // person may commit in a worktree with no session running. Also with no page open: the sessions'
  // own `sessions` tool reports it.
  let sweeps = 0;
  const workTimer = setInterval(() => {
    sweeps++;
    if (sweeps % 8 === 0) return void readWork();
    const running = [...nodes.values()].filter((x) => x.status === "running" && x.node.branch).map((x) => x.node.id);
    if (running.length) void readWork(running);
  }, 8000);
  workTimer.unref();

  const addNode = async (node: Node): Promise<NodeRuntime> => {
    const peersOf = () =>
      [...nodes.values()]
        .filter((x) => x.node.requirementId === node.requirementId && x.node.id !== node.id)
        .map((x) => ({ id: x.node.id, name: x.sessionName, title: x.node.name, kind: x.node.kind, cwd: x.node.cwd, socket: x.messagingSocket, running: x.status === "running" }));
    // A turn or a run that ended is when commits appear: read the session's work again then.
    const turnEnded = () => void readWork([node.id]);
    const n = new NodeRuntime(node, cfg, holder, store, baseEnv, schedule, turnEnded, peersOf, (op, args) => answer(op, args, n));
    await n.listen();
    nodes.set(node.id, n);
    return n;
  };

  writeFileSync(sessionToolsFile(cfg), JSON.stringify({ mcpServers: { banyan: { command: process.execPath, args: [join(dirname(fileURLToPath(import.meta.url)), "node-tools.js")] } } }, null, 2), { mode: 0o600 });

  for (const node of store.data.nodes) {
    if (node.setup?.status === "running") {
      node.setup = { ...node.setup, status: "failed" as const, endedAt: new Date().toISOString(), reason: "工作台在它执行时停止了" };
      store.save();
    }
    const n = await addNode(node);
    await n.reconcile();
  }
  for (const repo of store.data.repos) if (repo.kind === "git" && repo.cloneStatus === "pending") void cloneRepo(repo);
  // What the sessions made is known again at once after a restart, not only once a page connects.
  void readWork();

  const registerOwnRepository = async (project: Project): Promise<Repo | null> => {
    if (store.data.repos.some((r) => r.projectId === project.id)) return null;
    let root: string;
    try {
      root = await repoRoot(project.dir);
    } catch {
      return null;
    }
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

  async function restoreDirectory(n: NodeRuntime): Promise<string | undefined> {
    const repo = n.node.repoId ? store.repo(n.node.repoId) : undefined;
    if (!repo || !n.node.branch) {
      mkdirSync(n.node.cwd, { recursive: true, mode: 0o700 });
      log(`node ${n.node.id}: recreated its empty working directory ${n.node.cwd}`);
      return undefined;
    }
    const dir = repoDir(repo);
    if (!existsSync(dir)) throw new HttpError(409, `工作目录不存在，仓库目录也不存在：${dir}`);
    if (!(await branchExists(dir, n.node.branch))) {
      throw new HttpError(409, `工作目录不存在（${n.node.cwd}），分支 ${n.node.branch} 也不存在，无法重建`);
    }
    await checkoutWorktree(dir, n.node.cwd, n.node.branch);
    log(`node ${n.node.id}: worktree ${n.node.cwd} checked out again from ${n.node.branch}`);
    return `工作目录曾被删除，已按分支 ${n.node.branch} 重建；原目录里未提交的改动无法找回。`;
  }

  const node = (id: string): NodeRuntime => {
    const n = nodes.get(id);
    if (!n) throw new HttpError(404, "节点不存在");
    return n;
  };

  const kindLabel = (repo: Repo): string => (repo.kind === "local" ? "本地路径" : "Git 地址");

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

  async function sameRepository(projectId: string, keys: Set<string>): Promise<Repo | undefined> {
    for (const other of store.data.repos.filter((r) => r.projectId === projectId)) {
      const known = await repoKeys(other);
      for (const key of keys) if (known.has(key)) return other;
    }
    return undefined;
  }

  const findRepo = (projectId: string, key: string): Repo | undefined =>
    store.data.repos.find((r) => r.projectId === projectId && (r.id === key || r.name === key));

  const runningIn = (requirementId: string): NodeRuntime[] =>
    [...nodes.values()].filter((x) => x.node.requirementId === requirementId && (x.status === "running" || x.status === "unverified"));

  const isDescendant = (actorId: string, targetId: string): boolean => {
    let cur = store.node(targetId);
    const seen = new Set<string>();
    while (cur?.openerId && !seen.has(cur.id)) {
      seen.add(cur.id);
      const parent = store.current(cur.openerId) ?? store.node(cur.openerId);
      if (!parent) return false;
      if (parent.id === actorId) return true;
      cur = parent;
    }
    return false;
  };

  const runningDescendants = (targetId: string): { id: string; name: string; status: string }[] =>
    [...nodes.values()]
      .filter((x) => x.node.id !== targetId && isDescendant(targetId, x.node.id) && (x.status === "running" || x.status === "unverified"))
      .map((x) => ({ id: x.node.id, name: x.sessionName, status: x.status }));

  const depthOf = (n: Node): number => {
    let depth = 0;
    let cur: Node | undefined = n;
    const seen = new Set<string>();
    while (cur?.openerId && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = store.current(cur.openerId) ?? store.node(cur.openerId);
      depth += 1;
    }
    return depth;
  };

  /** Setup commands still running, by session: starting such a session waits for its setup. */
  const preparing = new Map<string, Promise<void>>();

  /** Runs the repository's setup command in a session's new worktree and records how it went. */
  const runSetup = (rt: NodeRuntime, command: string): Promise<void> => {
    const logFile = join(p.nodes, rt.node.id, "setup.log");
    const run: SetupRun = { command, status: "running", exitCode: null, startedAt: new Date().toISOString(), log: logFile };
    rt.node.setup = run;
    store.save();
    schedule();
    log(`node ${rt.node.id}: setup command started in ${rt.node.cwd}`);
    const done = new Promise<void>((resolve) => {
      const out = createWriteStream(logFile, { mode: 0o600 });
      const child = spawn("bash", ["-c", command], { cwd: rt.node.cwd, env: baseEnv.env, stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.pipe(out, { end: false });
      child.stderr.pipe(out, { end: false });
      const limit = setTimeout(() => {
        run.reason = `超过 ${SETUP_LIMIT_MS / 60_000} 分钟，被结束`;
        child.kill("SIGKILL");
      }, SETUP_LIMIT_MS);
      const finish = (code: number | null, reason?: string) => {
        clearTimeout(limit);
        out.end();
        run.exitCode = code;
        run.status = code === 0 ? "ok" : "failed";
        if (reason) run.reason = reason;
        run.endedAt = new Date().toISOString();
        store.save();
        schedule();
        log(`node ${rt.node.id}: setup command ${run.status} (exit ${code ?? "none"})`);
        resolve();
      };
      child.on("error", (e) => finish(null, `没能执行：${e.message}`));
      child.on("close", (code) => finish(code));
    });
    preparing.set(rt.node.id, done);
    void done.then(() => preparing.delete(rt.node.id));
    return done;
  };

  const createSession = async (
    requirement: Requirement,
    opts: { title: string; repo?: Repo; brief?: string; base?: string; opener?: NodeRuntime; entry?: boolean; start?: boolean },
  ): Promise<NodeRuntime> => {
    const id = newId("n");
    const now = new Date().toISOString();
    let cwd: string;
    let branch: string | null = null;
    let baseCommit: string | null = null;
    if (opts.repo) {
      const dir = repoDir(opts.repo);
      if (!existsSync(dir)) throw new HttpError(409, `仓库目录不存在：${dir}`);
      let commit: string;
      if (opts.base) commit = await resolveCommit(dir, opts.base);
      else if (opts.opener && opts.opener.node.repoId && opts.opener.node.branch && existsSync(opts.opener.node.cwd)) commit = await headCommit(opts.opener.node.cwd);
      else commit = await headCommit(dir);
      const slug = branchSlug(opts.title);
      let branchName = `banyan/${slug ? `${slug}-${id.slice(2, 8)}` : id.slice(2)}`;
      const bad = await checkBranchName(branchName);
      if (bad) throw new HttpError(400, bad);
      for (let n = 2; await branchExists(dir, branchName); n++) branchName = `${branchName}-${n}`;
      const path = join(p.worktrees, requirement.projectId, id);
      if (existsSync(path)) throw new HttpError(409, `会话目录已存在：${path}`);
      await addWorktreeAt(dir, path, branchName, commit);
      cwd = path;
      branch = branchName;
      baseCommit = commit;
    } else {
      const project = store.project(requirement.projectId);
      if (!project) throw new HttpError(404, "项目不存在");
      cwd = project.dir;
    }
    const session: Node = {
      id,
      requirementId: requirement.id,
      name: opts.title,
      kind: opts.entry ? "project" : "repo",
      entry: !!opts.entry,
      openerId: opts.opener?.node.id ?? null,
      repoId: opts.repo?.id ?? null,
      cwd,
      branch,
      baseCommit,
      brief: opts.brief ?? null,
      succeedsId: null,
      replacedBy: null,
      compacts: 0,
      createdAt: now,
    };
    store.data.nodes.push(session);
    store.save();
    let rt: NodeRuntime;
    try {
      rt = await addNode(session);
    } catch (e) {
      store.data.nodes = store.data.nodes.filter((n) => n.id !== id);
      store.save();
      if (branch) rmSync(cwd, { recursive: true, force: true });
      throw e;
    }
    const startIt = async () => {
      if (!opts.brief || opts.start === false) return;
      try {
        await rt.start({ prompt: opts.brief });
      } catch (e) {
        log(`node ${id}: created but did not start: ${sameError(e)}`);
      }
    };
    // A new worktree of a repository with a setup command is prepared first; the session starts
    // after it, whatever the outcome (it is told how the setup went).
    if (branch && opts.repo?.setup) void runSetup(rt, opts.repo.setup).then(startIt);
    else await startIt();
    if (branch) void readWork([id]);
    schedule();
    return rt;
  };

  /** A new session takes the lead's place with this summary as its first message: it inherits the
   *  lead's position, its sessions' management, its messages and its name as an alias; the old
   *  lead is ended and kept read-only. The tool and the person's handover both come here. */
  const handOver = async (from: NodeRuntime, requirement: Requirement, summary: string): Promise<NodeRuntime> => {
    const old = from.node;
    const id = newId("n");
    const now = new Date().toISOString();
    const successor: Node = {
      id,
      requirementId: old.requirementId,
      name: old.name,
      kind: old.kind,
      entry: true,
      openerId: old.openerId,
      repoId: old.repoId,
      cwd: old.cwd,
      branch: old.branch,
      baseCommit: old.baseCommit,
      brief: summary,
      succeedsId: old.id,
      replacedBy: null,
      compacts: 0,
      createdAt: now,
    };
    old.replacedBy = id;
    old.entry = false;
    requirement.leadId = id;
    for (const m of store.data.messages) {
      if (m.from === old.id) m.from = id;
      if (m.to === old.id) m.to = id;
    }
    store.data.nodes.push(successor);
    store.save();
    let rt: NodeRuntime;
    try {
      rt = await addNode(successor);
    } catch (e) {
      store.data.nodes = store.data.nodes.filter((n) => n.id !== id);
      old.replacedBy = null;
      old.entry = true;
      requirement.leadId = old.id;
      store.save();
      throw new HttpError(409, `没能建立接替会话：${sameError(e)}`);
    }
    try {
      await rt.start({ prompt: summary });
    } catch (e) {
      log(`node ${id}: handoff successor created but did not start: ${sameError(e)}`);
    }
    try {
      if (from.status === "running" || from.status === "unverified") await from.stop("terminate", rt.sessionName);
    } catch {
      /* the old session may already be gone */
    }
    schedule();
    log(`node ${old.id}: handed over to node ${id}`);
    return rt;
  };

  const answer = async (op: string, args: unknown, from: NodeRuntime): Promise<Record<string, unknown>> => {
    const requirement = store.requirement(from.node.requirementId);
    if (!requirement) return { ok: false, error: "这个会话所属的需求不在工作台里了" };
    const a = (args ?? {}) as Record<string, unknown>;
    const repositories = () =>
      store.data.repos
        .filter((r) => r.projectId === requirement.projectId)
        .map((r) => ({ id: r.id, name: r.name, note: r.note, ready: r.kind !== "git" || r.cloneStatus === "ready" }));
    // What a session with a branch has made, once the workbench has read it.
    const workInfo = (x: NodeRuntime) => {
      const w = x.node.branch ? work.get(x.node.id) : undefined;
      if (!w) return {};
      const last = w.commits[0];
      return { work: { ahead: w.ahead, lastCommit: last ? { hash: last.hash.slice(0, 8), subject: last.subject } : null, uncommitted: w.uncommitted.length } };
    };
    const sessionInfo = (x: NodeRuntime) => {
      const j = x.toJSON();
      const opener = x.node.openerId ? store.current(x.node.openerId) ?? store.node(x.node.openerId) : undefined;
      return {
        id: j.id,
        name: j.sessionName,
        title: j.name,
        entry: j.entry,
        status: j.status,
        state: j.agentState,
        directory: j.cwd,
        repoId: j.repoId,
        branch: j.branch,
        opener: opener ? sessionName(opener) : null,
        succeeds: x.node.succeedsId ? store.node(x.node.succeedsId)?.name ?? null : null,
        replacedBy: x.node.replacedBy ? store.node(x.node.replacedBy)?.name ?? null : null,
        ...(x.node.setup ? { setup: { command: x.node.setup.command, status: x.node.setup.status } } : {}),
        ...workInfo(x),
        yourself: j.id === from.node.id,
        openedByYou: x.node.openerId === from.node.id,
      };
    };
    if (op === "repositories") {
      return {
        ok: true,
        repositories: repositories(),
        ...(repositories().length ? {} : { note: "项目里还没有登记仓库。要开一个新的会话，先请人在页面上登记。" }),
      };
    }
    if (op === "sessions") {
      return {
        ok: true,
        requirement: { id: requirement.id, title: requirement.title },
        sessions: [...nodes.values()].filter((x) => x.node.requirementId === requirement.id).map(sessionInfo),
      };
    }
    if (op === "messages") {
      const limit = typeof a.limit === "number" && a.limit > 0 ? Math.min(500, Math.floor(a.limit)) : 50;
      const msgs = store.messagesFor(from.node.id).slice(-limit).map((m) => ({
        id: m.id,
        from: m.fromName,
        to: m.toName,
        text: m.text,
        at: m.at,
        status: m.status,
        ...(m.deliveredAt ? { deliveredAt: m.deliveredAt } : {}),
      }));
      return { ok: true, messages: msgs };
    }
    if (op === "open-session") {
      const title = text(a.title, 120);
      if (!title) return { ok: false, error: "title 不能为空：新会话的名称" };
      if (typeof a.brief !== "string" || !a.brief.trim()) return { ok: false, error: "brief 不能为空：任务说明全文" };
      if (a.brief.length > BRIEF_MAX) return { ok: false, error: `任务说明太长：最多 ${BRIEF_MAX} 个字符` };
      const key = text(a.repository, 120);
      let repo: Repo | undefined;
      if (key) {
        repo = findRepo(requirement.projectId, key);
        if (!repo) return { ok: false, error: repositories().length ? `项目里没有叫「${key}」的仓库` : "项目里还没有登记仓库，开不了带仓库的新会话；先请人在页面上登记。" };
        if (repo.kind === "git" && repo.cloneStatus !== "ready") return { ok: false, error: "仓库还没有克隆好，稍后再开" };
      }
      const depth = depthOf(from.node) + 1;
      if (depth > cfg.maxDepth) return { ok: false, error: `开启层级最多 ${cfg.maxDepth} 层，不能再往下开了（人可以用 --max-depth 调高）` };
      const running = [...nodes.values()].filter((x) => x.node.requirementId === requirement.id && x.status === "running").length;
      if (running >= cfg.maxSessions) return { ok: false, error: `这个需求同时运行的会话最多 ${cfg.maxSessions} 个，先结束一些再开（人可以用 --max-sessions 调高）` };
      try {
        const made = await createSession(requirement, { title, repo, brief: a.brief, base: typeof a.base === "string" ? a.base : undefined, opener: from });
        return {
          ok: true,
          session: { id: made.node.id, name: made.sessionName, title, directory: made.node.cwd, branch: made.node.branch, baseCommit: made.node.baseCommit },
          told: made.node.setup?.status === "running"
            ? `新会话「${made.sessionName}」建好了，目录 ${made.node.cwd}。工作台先在里面执行仓库的准备命令（${made.node.setup.command}），完成后它以这份任务说明开始。要和它说话，SendMessage 的 to 填它的名字。`
            : `新会话「${made.sessionName}」已经以这份任务说明开始，在同一需求里，目录 ${made.node.cwd}。要和它说话，SendMessage 的 to 填它的名字。`,
        };
      } catch (e) {
        return { ok: false, error: sameError(e) };
      }
    }
    const other = (key: unknown): NodeRuntime | { error: string } => {
      const k = text(key, 160);
      const mine = [...nodes.values()].filter((x) => x.node.requirementId === requirement.id);
      const found = mine.find((x) => x.node.id === k || x.sessionName === k || x.node.name === k);
      if (found) return found;
      const names = mine.map((x) => x.sessionName);
      return { error: `这个需求里没有叫「${k || "（空）"}」的会话${names.length ? `，有：${names.join("、")}` : ""}` };
    };
    if (op === "close-session") {
      const found = other(a.session);
      if (!("node" in found)) return { ok: false, error: found.error };
      const name = found.sessionName;
      const session = { id: found.node.id, name, title: found.node.name, status: found.status };
      if (found === from) return { ok: false, error: "一个会话不能结束自己。要结束你自己，请人在页面上操作。" };
      if (found.node.replacedBy) return { ok: false, error: `「${name}」已经由「${store.node(found.node.replacedBy)?.name ?? "新会话"}」接替，不能再操作。`, session };
      if (!isDescendant(from.node.id, found.node.id)) return { ok: false, error: `不能结束「${name}」：只能结束或继续自己开启的子孙会话。`, session };
      const descendants = runningDescendants(found.node.id);
      const uncommitted = await uncommittedFiles(found.node.cwd);
      if (found.status === "unverified") return { ok: false, error: `工作台不确定「${name}」是否还在运行，请人在页面上确认。`, session, descendants, uncommitted };
      if (found.status !== "running") return { ok: true, session, descendants, uncommitted, told: `「${name}」本来就没有在运行。要让它接着原来的对话运行，用 resume_session。` };
      await found.stop("terminate", from.sessionName);
      const statusNow = (): string => found.status;
      for (let i = 0; i < 150 && statusNow() === "running"; i++) await new Promise((r) => setTimeout(r, 100));
      if (statusNow() !== "exited") return { ok: false, error: `「${name}」收到了结束的请求，但 15 秒内没有结束。`, session, descendants, uncommitted };
      from.noteRequestDone(`close-session: ${name}`);
      log(`node ${found.node.id}: ended by node ${from.node.id} through its tools`);
      return {
        ok: true,
        session: { ...session, status: found.status },
        descendants,
        uncommitted,
        told: `「${name}」已经结束：工作目录、未提交改动和对话记录都保留。${descendants.length ? `它开启的 ${descendants.length} 个会话仍在运行：${descendants.map((d) => d.name).join("、")}。` : ""}${uncommitted.length ? `工作目录有未提交改动：${uncommitted.join("、")}。` : ""}`,
      };
    }
    if (op === "resume-session") {
      const found = other(a.session);
      if (!("node" in found)) return { ok: false, error: found.error };
      const name = found.sessionName;
      const session = { id: found.node.id, name, title: found.node.name, status: found.status };
      if (found.node.replacedBy) return { ok: false, error: `「${name}」已经由「${store.node(found.node.replacedBy)?.name ?? "新会话"}」接替，不能再继续。`, session };
      if (!isDescendant(from.node.id, found.node.id)) return { ok: false, error: `不能继续「${name}」：只能结束或继续自己开启的子孙会话。`, session };
      if (found.status === "running" || found.status === "unverified") return { ok: true, session, told: `「${name}」已经在运行。要和它说话，SendMessage 的 to 填它的名字。` };
      if (!found.lastRun?.prompts) return { ok: false, error: `「${name}」上一次运行没有提交过消息，没有可继续的对话。`, session };
      const restored = found.cwdExistsNow ? undefined : await restoreDirectory(found);
      try {
        await found.start({ resume: true });
      } catch (e) {
        return { ok: false, error: `没能继续「${name}」：${sameError(e)}`, session };
      }
      from.noteRequestDone(`resume-session: ${name}`);
      log(`node ${found.node.id}: continued by node ${from.node.id} through its tools`);
      return { ok: true, session: { ...session, status: found.status }, ...(restored ? { restored } : {}), told: `「${name}」已经接着原来的对话在运行，停在输入框。要它做什么，用 SendMessage 发给它。` };
    }
    if (op === "handoff-session") {
      if (!from.node.entry) return { ok: false, error: "只有入口负责人可以用 handoff_session 接替自己。" };
      const summary = typeof a.summary === "string" ? a.summary.trim() : "";
      if (!summary) return { ok: false, error: "summary 不能为空：请先总结当前工作再交接。" };
      if (summary.length > BRIEF_MAX) return { ok: false, error: `交接总结太长：最多 ${BRIEF_MAX} 个字符` };
      try {
        const rt = await handOver(from, requirement, summary);
        return { ok: true, session: { id: rt.node.id, name: rt.sessionName, title: rt.node.name, directory: rt.node.cwd }, told: `新负责人「${rt.sessionName}」已经以这份交接总结开始，接替你的位置；旧会话随即结束。` };
      } catch (e) {
        return { ok: false, error: sameError(e) };
      }
    }
    return { ok: false, error: `没有叫 ${op} 的操作` };
  };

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

  const removeRequirementData = (requirementId: string): void => {
    for (const n of store.data.nodes.filter((x) => x.requirementId === requirementId)) {
      nodes.get(n.id)?.close();
      nodes.delete(n.id);
      delete store.data.runs[n.id];
    }
    store.data.nodes = store.data.nodes.filter((n) => n.requirementId !== requirementId);
    store.data.requirements = store.data.requirements.filter((r) => r.id !== requirementId);
    store.data.messages = store.data.messages.filter((m) => m.requirementId !== requirementId);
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
    if (path === "/api/auth-status" && req.method === "GET") return json(req, res, 200, { configured: auth.configured });

    const sessionBad = auth.checkSession(req);
    if (sessionBad) return reject(res, sessionBad, req);

    try {
      if (path === "/api/logout" && req.method === "POST") {
        auth.logout(auth.sessionFromHeader(req)!);
        return json(req, res, 200, { ok: true });
      }
      if (path === "/api/state" && req.method === "GET") return json(req, res, 200, stateMessage());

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
        const project: Project = { id, name, dir, createdAt: new Date().toISOString() };
        store.data.projects.push(project);
        store.save();
        log(`project ${id}: ${name} (dir ${dir})`);
        const repo = await registerOwnRepository(project).catch(() => null);
        if (repo) store.save();
        schedule();
        return json(req, res, 200, { project, ...(repo ? { repo } : {}) });
      }

      let m = /^\/api\/projects\/([a-z0-9_]+)\/repos$/.exec(path);
      if (m && req.method === "POST") {
        const project = store.project(m[1]!);
        if (!project) throw new HttpError(404, "项目不存在");
        const body = (await readBody(req)) as { kind?: unknown; location?: unknown; name?: unknown; note?: unknown; setup?: unknown };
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
        if (already) throw new HttpError(409, `这个仓库已经在项目里：${already.name}（${kindLabel(already)} ${already.location}）。一个仓库只需要添加一次。`);
        const repo: Repo = {
          id: newId("r"),
          projectId: project.id,
          name: text(body.name, 80) || (kind === "local" ? basename(location) : repoBasename(location)),
          kind,
          location,
          note: text(body.note, 500),
          setup: text(body.setup, SETUP_MAX),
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
          const body = (await readBody(req)) as { name?: unknown; note?: unknown; setup?: unknown };
          const name = text(body.name, 80);
          if (!name) throw new HttpError(400, "仓库名称不能为空");
          repo.name = name;
          repo.note = text(body.note, 500);
          if (body.setup !== undefined) repo.setup = text(body.setup, SETUP_MAX);
          store.save();
          schedule();
          return json(req, res, 200, { repo });
        }
        if (req.method === "DELETE") {
          if (store.data.nodes.some((n) => n.repoId === repo.id)) throw new HttpError(409, "这个仓库下还有会话，不能移除");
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
          if (store.data.nodes.some((n) => n.repoId === repo.id)) throw new HttpError(409, "这个仓库下还有会话，不能重新克隆");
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
        const requirement: Requirement = { id: newId("q"), projectId: project.id, title, brief: text(body.brief, 4000), createdAt: now, leadId: "" };
        const lead: Node = {
          id: newId("n"),
          requirementId: requirement.id,
          name: "负责人",
          kind: "project",
          entry: true,
          openerId: null,
          repoId: null,
          cwd: project.dir,
          branch: null,
          baseCommit: null,
          brief: null,
          succeedsId: null,
          replacedBy: null,
          compacts: 0,
          createdAt: now,
        };
        requirement.leadId = lead.id;
        store.data.requirements.push(requirement);
        store.data.nodes.push(lead);
        store.save();
        await addNode(lead);
        log(`requirement ${requirement.id}: ${title} (project ${project.id}), lead node ${lead.id}`);
        schedule();
        return json(req, res, 200, { requirement, root: nodes.get(lead.id)!.toJSON() });
      }

      m = /^\/api\/requirements\/([a-z0-9_]+)\/sessions$/.exec(path);
      if (m && req.method === "POST") {
        const requirement = store.requirement(m[1]!);
        if (!requirement) throw new HttpError(404, "需求不存在");
        const body = (await readBody(req)) as { title?: unknown; repository?: unknown; repoId?: unknown; brief?: unknown; base?: unknown };
        const title = text(body.title, 120);
        if (!title) throw new HttpError(400, "会话名称不能为空");
        const key = text(body.repoId ?? body.repository, 120);
        let repo: Repo | undefined;
        if (key) {
          repo = findRepo(requirement.projectId, key);
          if (!repo) throw new HttpError(400, `项目里没有叫「${key}」的仓库`);
          if (repo.kind === "git" && repo.cloneStatus !== "ready") throw new HttpError(409, "仓库还没有克隆好");
        }
        const brief = typeof body.brief === "string" ? body.brief.trim() : "";
        if (brief.length > BRIEF_MAX) throw new HttpError(400, `任务说明太长：最多 ${BRIEF_MAX} 个字符`);
        const rt = await createSession(requirement, { title, repo, brief: brief || undefined, base: typeof body.base === "string" ? body.base : undefined, start: !!brief });
        return json(req, res, 200, { node: rt.toJSON() });
      }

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
          const reqs = store.data.requirements.filter((r) => r.projectId === project.id);
          const running = reqs.flatMap((r) => runningIn(r.id));
          if (running.length) throw new HttpError(409, `项目里还有 ${running.length} 个会话在运行，先结束它们再删除`);
          const clones = store.data.repos.filter((r) => r.projectId === project.id && r.kind === "git");
          for (const r of reqs) removeRequirementData(r.id);
          store.data.repos = store.data.repos.filter((r) => r.projectId !== project.id);
          store.data.projects = store.data.projects.filter((p) => p.id !== project.id);
          store.save();
          for (const repo of clones) rmSync(join(p.clones, repo.id), { recursive: true, force: true });
          log(`project ${project.id}: removed from the workbench (directories kept)`);
          schedule();
          return json(req, res, 200, { removed: project.id, requirements: reqs.length, clonesRemoved: clones.length });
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
          const running = runningIn(requirement.id);
          if (m[3] === "archive") {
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
          const running = runningIn(requirement.id);
          if (running.length) throw new HttpError(409, `需求里还有 ${running.length} 个会话在运行，先结束它们再删除`);
          removeRequirementData(requirement.id);
          store.save();
          log(`requirement ${requirement.id}: removed from the workbench (directories kept)`);
          schedule();
          return json(req, res, 200, { removed: requirement.id });
        }
      }

      m = /^\/api\/requirements\/([a-z0-9_]+)\/(timeline|messages)$/.exec(path);
      if (m && req.method === "GET") {
        const requirementId = m[1]!;
        if (!store.requirement(requirementId)) throw new HttpError(404, "需求不存在");
        if (m[2] === "messages") {
          return json(req, res, 200, { messages: store.data.messages.filter((x) => x.requirementId === requirementId) });
        }
        const timeline = [...nodes.values()]
          .filter((n) => n.node.requirementId === requirementId)
          .flatMap((n) => n.timeline.map((e) => ({ ...e, node: n.node.id })))
          .sort((a, b) => a.at.localeCompare(b.at))
          .slice(-60);
        return json(req, res, 200, { timeline });
      }

      // The person hands the lead over (AT-09): with a summary of their own the new lead starts with
      // it at once (for a lead that cannot answer); without one, a running and idle lead is asked to
      // summarise and call handoff_session itself.
      m = /^\/api\/nodes\/([a-z0-9_]+)\/handoff$/.exec(path);
      if (m && req.method === "POST") {
        const n = node(m[1]!);
        const requirement = store.requirement(n.node.requirementId);
        if (!requirement || !n.node.entry || n.node.replacedBy) throw new HttpError(409, "只有当前的入口负责人可以接替");
        const body = (await readBody(req)) as { summary?: unknown };
        const summary = typeof body.summary === "string" ? body.summary.trim() : "";
        if (summary) {
          if (summary.length > BRIEF_MAX) throw new HttpError(400, `交接说明太长：最多 ${BRIEF_MAX} 个字符`);
          const rt = await handOver(n, requirement, summary);
          return json(req, res, 200, { handedOver: true, node: rt.toJSON() });
        }
        if (n.status !== "running") throw new HttpError(409, "负责人没有在运行，没法请它总结：请自己写一份交接说明");
        if (n.attention || n.agentState === "working") throw new HttpError(409, "负责人正在处理或在等你回应，等它这一轮结束再请它交接，或者自己写交接说明");
        n.input(`\x1b[200~${HANDOFF_ASK}\x1b[201~`);
        setTimeout(() => n.input("\r"), 150);
        n.noteRequestDone("handoff-asked");
        log(`node ${n.node.id}: the person asked it to hand over`);
        return json(req, res, 200, { asked: true });
      }

      m = /^\/api\/nodes\/([a-z0-9_]+)\/(start|resume|stop|seen|release|timeline)$/.exec(path);
      if (m) {
        const n = node(m[1]!);
        if (m[2] === "timeline" && req.method === "GET") return json(req, res, 200, { timeline: n.timeline });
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
          if (n.node.replacedBy) throw new HttpError(409, "这个会话已经由新会话接替，只能查看它的对话，不能再运行");
          await preparing.get(n.node.id);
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
          ws.on("message", (raw) => {
            let msg: { t?: unknown; kind?: unknown; route?: unknown; afterSeconds?: unknown };
            try {
              msg = JSON.parse(String(raw));
            } catch {
              return;
            }
            if (msg.t === "hello" && typeof msg.route === "string") {
              const after = typeof msg.afterSeconds === "number" ? msg.afterSeconds : null;
              log(`page connected from ${addressOf(req)}${msg.kind === "again" && after !== null ? ` after ${after} s without a connection` : ""} at ${msg.route}`);
            }
          });
          ws.send(JSON.stringify(stateMessage()));
          void readWork();
          return;
        }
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
      clearInterval(workTimer);
      for (const n of nodes.values()) await n.shutdown();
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
  process.on("unhandledRejection", (reason) => log(`unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`));
  process.on("uncaughtException", (err) => log(`uncaught exception (workbench keeps running): ${err.stack ?? err.message}`));
}
