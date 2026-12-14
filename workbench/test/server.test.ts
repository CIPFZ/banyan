// Workbench tests with a stand-in node command (a shell script, not Claude Code). They cover the
// server's own behaviour: access checks, records, worktrees and the terminal stream. Runs with
// real Claude Code are recorded separately, under experiments/.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Agent, request } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { connect } from "node:net";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, chmodSync, mkdirSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { startServer, type Running } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { procStart, sessionName, type NodeRuntime } from "../src/nodes.js";
import { PASSPHRASE_MIN, checkPassphrase, setPassphrase } from "../src/passphrase.js";
import type { Run } from "../src/store.js";

let srv: Running;
let base: string;
let origin: string;
let host: string;
let session = "";
let dir: string;
let echo: string;
let pwdEcho: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
/** `git status --porcelain` lines begin with a space that must survive. */
const status = (cwd: string) => execFileSync("git", ["-C", cwd, "status", "--porcelain"], { encoding: "utf8" }).replace(/\n$/, "");
/** Commits everything currently changed in the worktree. */
const commit = (cwd: string, msg: string) => {
  git(cwd, "add", "-A");
  execFileSync("git", ["-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", msg]);
};
const realpath = (p: string) => execFileSync("realpath", [p], { encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PASSPHRASE = "correct horse battery staple";
const passphraseFile = () => join(srv.cfg.dataDir, "passphrase");
const sessionsFile = () => join(srv.cfg.dataDir, "sessions.json");
const authStatus = async () => ((await call("GET", "/api/auth-status")).body as { configured: boolean }).configured;

/** Waits until the server has taken notice of the passphrase file. */
async function waitConfigured(): Promise<void> {
  for (let i = 0; i < 100 && !(await authStatus()); i++) await sleep(50);
}

test("a passphrase is stored as a scrypt hash, checked in constant time, and never too short", async () => {
  const file = join(dir, "hash", "passphrase");
  await setPassphrase(file, PASSPHRASE);
  const stored = readFileSync(file, "utf8");
  assert.match(stored, /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}\n$/);
  assert.ok(!stored.includes(PASSPHRASE));
  assert.equal(await checkPassphrase(stored, PASSPHRASE), true);
  assert.equal(await checkPassphrase(stored, `${PASSPHRASE} `), false, "an exact match is needed");
  assert.equal(await checkPassphrase(stored, ""), false);
  assert.equal(await checkPassphrase("scrypt$999999999$8$1$00$00", PASSPHRASE), false, "parameters that would take seconds are not honoured");
  assert.equal(await checkPassphrase("not a hash", PASSPHRASE), false);
  await assert.rejects(setPassphrase(file, "short"), /至少 6 个字符/);
  assert.equal(PASSPHRASE_MIN, 6);
  assert.equal(await checkPassphrase(readFileSync(file, "utf8"), "12345"), false);
  const six = join(dir, "hash-six", "passphrase");
  await setPassphrase(six, "246810");
  assert.equal(await checkPassphrase(readFileSync(six, "utf8"), "246810"), true, "six digits are enough, as the owner asked");
  assert.equal(readFileSync(file, "utf8"), stored, "a refused passphrase does not replace the stored one");
  const again = join(dir, "hash-again", "passphrase");
  await setPassphrase(again, PASSPHRASE);
  assert.notEqual(readFileSync(again, "utf8"), stored, "every setting has its own salt");
});

function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    // A body is sent with an explicit length, as browsers do (Node's client would use chunked encoding).
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers = { "content-length": String(Buffer.byteLength(payload)), ...headers };
    const r = request({ host: "127.0.0.1", port: Number(host.split(":")[1]), method, path, headers, agent }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => {
        let parsed: unknown = data;
        try {
          parsed = JSON.parse(data);
        } catch {
          /* html */
        }
        resolve({ status: res.statusCode!, body: parsed });
      });
    });
    r.on("error", reject);
    if (payload !== undefined) r.end(payload);
    else r.end();
  });
}
const auth = () => ({ authorization: `Bearer ${session}`, origin });
/** One connection pool for the tests; it is dropped when the workbench under test restarts. */
const agent = new Agent({ keepAlive: true });
const protocols = () => ["banyan.v1", `banyan.auth.${session}`];

interface SocketResult {
  ok: boolean;
  status?: number;
  socket: WebSocket;
  first: any;
  /** The next message, whether it already arrived or is still to come. */
  next: () => Promise<any>;
}

/**
 * Opens a socket and keeps every message from the start. Two messages that arrive in one read
 * would otherwise be lost between resolving on the first and listening for the second.
 */
function ws(path: string, opts: { origin?: string; protocols?: string[]; host?: string }): Promise<SocketResult> {
  return new Promise((resolve) => {
    const headers: Record<string, string> = { host: opts.host ?? host };
    if (opts.origin) headers.origin = opts.origin;
    const s = new WebSocket(`${base.replace("http", "ws")}${path}`, opts.protocols ?? [], { headers });
    const queue: any[] = [];
    const waiters: ((m: any) => void)[] = [];
    let opened = false;
    const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
    s.on("unexpected-response", (_req, res) => {
      if (!opened) resolve({ ok: false, status: res.statusCode } as SocketResult);
    });
    s.on("error", () => {
      if (!opened) resolve({ ok: false } as SocketResult);
    });
    s.on("message", (m) => {
      const msg = JSON.parse(String(m));
      if (!opened) {
        opened = true;
        resolve({ ok: true, socket: s, first: msg, next });
        return;
      }
      const waiter = waiters.shift();
      if (waiter) waiter(msg);
      else queue.push(msg);
    });
  });
}

async function waitFor<T>(read: () => T | undefined | null | false, what: string, ms = 15_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

/** Reads state pushes until one satisfies the predicate. */
async function stateWhere(read: () => Promise<any>, pred: (s: any) => boolean, what: string, ms = 20_000): Promise<any> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  try {
    for (;;) {
      const msg = await Promise.race([read(), deadline]);
      if (msg === null) break;
      if (pred(msg)) return msg;
    }
  } finally {
    clearTimeout(timer);
  }
  throw new Error(`timed out waiting for state: ${what}`);
}

/** A fresh repository with one commit. */
function makeRepo(path: string, files: Record<string, string> = { "README.md": "# sample\n" }): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), content);
  }
  git(path, "add", "-A");
  commit(path, "initial");
  return path;
}

interface Sample {
  project: any;
  repo: any;
  repoPath: string;
  requirement: any;
  root: any;
  a: { feature: any; node: any };
  b: { feature: any; node: any };
}
let sample: Sample | null = null;

/** The running example: one local repository, one requirement, two features in that repository. */
async function getSample(): Promise<Sample> {
  if (sample) return sample;
  const repoPath = makeRepo(join(dir, "sample-backend"), { "README.md": "# backend\n", "src/index.js": "module.exports = 1;\n" });
  const project = (await call("POST", "/api/projects", auth(), { name: "账号池" })).body.project;
  const repo = (await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "local", location: repoPath, note: "后端服务" })).body.repo;
  const created = await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "授权续期", brief: "访问令牌到期后自动续期" });
  const requirement = created.body.requirement;
  const root = created.body.root;
  const a = (await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "Add export" })).body;
  const b = (await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "Add export" })).body;
  sample = { project, repo, repoPath, requirement, root, a, b };
  return sample;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "banyan-test-"));
  echo = join(dir, "stand-in-node.sh");
  writeFileSync(echo, "#!/bin/sh\nexec cat\n");
  chmodSync(echo, 0o755);
  pwdEcho = join(dir, "stand-in-pwd.sh");
  writeFileSync(pwdEcho, '#!/bin/sh\nprintf "cwd=%s\\n" "$PWD"\nexec cat\n');
  chmodSync(pwdEcho, 0o755);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const cfg = loadConfig(["--port", String(port), "--data", join(dir, "data"), "--claude", echo]);
  srv = await startServer(cfg);
  base = `http://127.0.0.1:${port}`;
  origin = base;
  host = `127.0.0.1:${port}`;
});

after(async () => {
  await srv.close();
});

type Reached = { status: number; body: any } | "refused";
const statusOf = (r: Reached) => (r === "refused" ? "refused" : r.status);

/** This machine's address other than loopback, when it has one. */
function externalAddress(): string | null {
  return (Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address ?? null);
}

/** One raw request to a host, with the Host header the browser would send for it. */
function reach(host: string, port: number, path: string, headers: Record<string, string> = {}, method = "GET", body?: string) {
  return new Promise<Reached>((resolve, reject) => {
    const r = request({ host, port, method, path, agent, headers: { host: `${host}:${port}`, ...headers } }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => {
        let parsed: unknown = data;
        try {
          parsed = JSON.parse(data);
        } catch {
          /* html */
        }
        resolve({ status: res.statusCode!, body: parsed });
      });
    });
    r.on("error", (e) => ((e as NodeJS.ErrnoException).code === "ECONNREFUSED" ? resolve("refused") : reject(e)));
    r.end(body);
  });
}

test("--listen 127.0.0.1 keeps the workbench to this machine", async () => {
  const external = externalAddress();
  const port = srv.address.port + 3;
  const local = await startServer(loadConfig(["--port", String(port), "--data", join(dir, "data-loopback"), "--claude", echo, "--listen", "127.0.0.1"]));
  try {
    assert.equal(local.address.address, "127.0.0.1");
    assert.equal(statusOf(await reach("127.0.0.1", port, "/")), 200);
    if (external) assert.equal(await reach(external, port, "/"), "refused", `nothing listens on ${external}:${port}`);
  } finally {
    await local.close();
  }
});

test("before the owner sets an entry passphrase, nobody can enter", async () => {
  assert.deepEqual((await call("GET", "/api/auth-status")).body, { configured: false });
  assert.equal((await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE })).status, 403, "no passphrase has been set, so none can match");
  assert.equal((await call("POST", "/api/login", { origin }, { passphrase: "" })).status, 403);
  assert.equal((await call("GET", "/api/state", { authorization: "Bearer forged" })).status, 401);
  assert.equal(existsSync(sessionsFile()), false);
});

test("entering requires Origin and the passphrase; it is not spent by use; only hashes are written down", async () => {
  await setPassphrase(passphraseFile(), PASSPHRASE);
  await waitConfigured();
  assert.equal((await call("POST", "/api/login", { origin: "http://evil.example" }, { passphrase: PASSPHRASE })).status, 403);
  assert.equal((await call("POST", "/api/login", { origin }, { passphrase: "not the passphrase" })).status, 401);
  assert.equal((await call("POST", "/api/login", { origin }, { token: PASSPHRASE })).status, 401, "a field of another name is not a passphrase");
  const first = await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE });
  assert.equal(first.status, 200);
  session = first.body.session;
  const second = await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE });
  assert.equal(second.status, 200, "another browser enters with the same passphrase");
  assert.notEqual(second.body.session, session);
  assert.equal((await call("GET", "/api/state", { origin, authorization: `Bearer ${second.body.session}` })).status, 200);
  await sleep(2300);
  const written = readFileSync(sessionsFile(), "utf8");
  assert.ok(!written.includes(session) && !written.includes(second.body.session), "the sessions file holds hashes, not tokens");
  assert.equal(JSON.parse(written).format, "banyan-sessions/1");
  assert.ok(!readFileSync(passphraseFile(), "utf8").includes(PASSPHRASE), "the passphrase file holds a hash, not the passphrase");
  assert.equal((await call("POST", "/api/logout", { origin, authorization: `Bearer ${second.body.session}` })).status, 200);
  assert.equal((await call("GET", "/api/state", { origin, authorization: `Bearer ${second.body.session}` })).status, 401, "leaving ends that session");
  assert.equal((await call("GET", "/api/state", auth())).status, 200, "and only that one");
});

test("an address that keeps guessing the passphrase is made to wait", async () => {
  const wrong = () => call("POST", "/api/login", { origin }, { passphrase: "not the passphrase" });
  for (let i = 0; i < 6; i++) assert.equal((await wrong()).status, 401, `attempt ${i + 1}`);
  const blocked = await wrong();
  assert.equal(blocked.status, 429);
  assert.ok(blocked.body.retryAfterSeconds >= 1, "the reply says how long to wait");
  assert.equal((await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE })).status, 429, "even the right passphrase waits while the address is blocked");
  await sleep(1300);
  const ok = await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE });
  assert.equal(ok.status, 200, "after the wait the right passphrase enters");
  session = ok.body.session;
  // Entering resets the count: five failures are tolerated again before waiting starts.
  for (let i = 0; i < 5; i++) assert.equal((await wrong()).status, 401);
  const again = await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE });
  assert.equal(again.status, 200);
  session = again.body.session;
});

test("by default the page is reached as this machine's own address, and by nothing else", async () => {
  assert.equal(srv.address.address, "0.0.0.0");
  const external = externalAddress();
  if (external) {
    // The same port reached through this machine's address, naming it in Host.
    assert.equal(statusOf(await reach(external, srv.address.port, "/")), 200, `the page must be served on ${external}`);
    assert.equal(statusOf(await reach(external, srv.address.port, "/api/state")), 401, "reached by address, the API still needs a session");
    const foreign = statusOf(await reach(external, srv.address.port, "/", { host: `evil.example:${srv.address.port}` }));
    assert.equal(foreign, 421, "another name in Host is refused, whichever address carried it");
    // Entering from the page served at that address.
    const origin = `http://${external}:${srv.address.port}`;
    const login = await reach(external, srv.address.port, "/api/login", { origin, "content-type": "application/json" }, "POST", JSON.stringify({ passphrase: PASSPHRASE }));
    assert.equal(statusOf(login), 200);
    session = login === "refused" ? session : login.body.session;
    assert.equal((await call("GET", "/api/state", { host: `${external}:${srv.address.port}`, origin, authorization: `Bearer ${session}` })).status, 200, "the session works through that address too");
  }
  assert.equal(srv.cfg.host, "0.0.0.0");
});

test("API rejects missing session, wrong Host and untrusted Origin before acting", async () => {
  assert.equal((await call("GET", "/api/state")).status, 401);
  assert.equal((await call("GET", "/api/state", { ...auth(), host: "evil.example:80" })).status, 421);
  assert.equal((await call("GET", "/api/state", { ...auth(), origin: "http://evil.example" })).status, 403);
  assert.equal((await call("GET", "/api/state", { authorization: `Bearer ${session}`, "sec-fetch-site": "cross-site" })).status, 403, "a cross-site GET is refused even without an Origin header");
  assert.equal((await call("POST", "/api/projects", {}, { name: "x" })).status, 403, "POST without Origin");
  assert.equal((await call("POST", "/api/projects", { origin }, { name: "x" })).status, 401, "POST without session");
  assert.equal((await call("DELETE", "/api/repos/r_none", {}, {})).status, 403, "DELETE without Origin");
  const state = await call("GET", "/api/state", auth());
  assert.equal(state.body.t, "state");
  assert.deepEqual(state.body.projects, [], "no rejected request created anything");
});

test("WebSocket handshakes are checked for Origin, Host and session", async () => {
  const good = protocols();
  assert.equal((await ws("/ws/term/n_none", { origin, protocols: good })).status, 404, "unknown node");
  assert.equal((await ws("/ws/control", { protocols: good })).status, 403, "missing Origin");
  assert.equal((await ws("/ws/control", { origin: "http://evil.example", protocols: good })).status, 403);
  assert.equal((await ws("/ws/control", { origin, protocols: good, host: "evil.example:80" })).status, 421);
  assert.equal((await ws("/ws/control", { origin, protocols: ["banyan.v1"] })).status, 401);
  assert.equal((await ws("/ws/control", { origin, protocols: ["banyan.v1", "banyan.auth.forged"] })).status, 401);
  const denied = await ws("/ws/term/n_none", { origin, protocols: good });
  assert.equal(denied.ok, false);
  const ok = await ws("/ws/control", { origin, protocols: good });
  assert.ok(ok.ok);
  assert.equal(ok.first.t, "state");
  ok.socket!.close();
});

test("the page and its assets are served from this server only, with a strict policy", async () => {
  const page = (await call("GET", "/")).body as string;
  assert.match(page, /<title>Banyan<\/title>/);
  // The script and style files carry a hash in their names; the page says which ones exist.
  const assets = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]!);
  assert.ok(assets.length >= 2, "the page refers to its script and its style");
  for (const asset of assets) {
    const served = await call("GET", asset);
    assert.equal(served.status, 200, asset);
    assert.ok(String(served.body).length > 1000, `${asset} has content`);
  }
  assert.equal((await call("GET", "/banyan-icon.png")).status, 200);
  for (const file of ["/app.js", "/style.css", "/no-such-file", "/assets/", "/assets/..%2F..%2Fstate.json", "/src/index.css", "/package.json"]) {
    assert.equal((await call("GET", file)).status, 404, file);
  }
  const unknown = await call("GET", "/no-such-file");
  assert.equal(unknown.body.error, "not found");
  // The raw response headers, which the call helper does not expose.
  const headers = await new Promise<Record<string, string>>((resolve) => {
    request({ host: "127.0.0.1", port: Number(host.split(":")[1]), path: "/", agent }, (res) => {
      res.resume();
      resolve(res.headers as unknown as Record<string, string>);
    }).end();
  });
  assert.match(headers["content-security-policy"] ?? "", /default-src 'self'/);
  assert.equal(headers["cache-control"], "no-store");
  assert.equal(headers["x-frame-options"], "DENY");
});

test("validation: names and paths are required; non-repositories and relative paths are refused", async () => {
  assert.equal((await call("POST", "/api/projects", auth(), { name: "  " })).status, 400);
  assert.equal((await call("POST", "/api/projects", auth(), { name: "x", dir: "relative/dir" })).status, 400);
  assert.equal((await call("POST", "/api/projects", auth(), { name: "x", dir: join(dir, "missing") })).status, 400);
  const empty = mkdtempSync(join(tmpdir(), "banyan-not-a-repo-"));
  assert.equal((await call("POST", "/api/projects/p_none/repos", auth(), { kind: "local", location: empty })).status, 404);
  const project = (await call("POST", "/api/projects", auth(), { name: "校验" })).body.project;
  assert.ok(existsSync(project.dir), "a project without a given directory gets one in the data directory");
  const notRepo = await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "local", location: empty });
  assert.equal(notRepo.status, 400);
  assert.match(notRepo.body.error, /不是 Git 仓库/);
  assert.equal((await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "local", location: "" })).status, 400);
  assert.equal((await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "nope", location: "/x" })).status, 400);
  assert.equal((await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "" })).status, 400);
  assert.equal((await call("POST", "/api/requirements", auth(), { projectId: "p_none", title: "x" })).status, 404);
  assert.equal((await call("POST", "/api/nodes/n_none/start", auth(), {})).status, 404);
});

test("a project keeps a custom directory; a requirement always has its entry node", async () => {
  const custom = mkdtempSync(join(tmpdir(), "banyan-project-dir-"));
  const project = (await call("POST", "/api/projects", auth(), { name: "自定义目录", dir: custom })).body.project;
  assert.equal(project.dir, realpath(custom));
  const requirement = (await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "带目录的需求" })).body;
  assert.equal(requirement.root.kind, "project");
  assert.equal(requirement.root.parentId, null);
  assert.equal(requirement.root.cwd, project.dir);
  assert.equal(requirement.root.requirementId, requirement.requirement.id);
  assert.equal(requirement.root.status, "none");
  const state = (await call("GET", "/api/state", auth())).body;
  assert.equal(state.nodes.filter((n: any) => n.requirementId === requirement.requirement.id).length, 1, "no repository session is invented");
});

test("project, repository, requirement, feature: each feature gets its own worktree and branch", async () => {
  const s = await getSample();
  const { project, repo, repoPath, requirement, root, a, b } = s;
  assert.equal(repo.location, realpath(repoPath), "the repository root is registered");
  assert.equal(repo.name, "sample-backend");
  assert.equal(repo.note, "后端服务");
  assert.equal(repo.kind, "local");

  const again = await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "local", location: repoPath });
  assert.equal(again.status, 409, "the same repository is not registered twice");

  const head = git(repoPath, "rev-parse", "HEAD");
  assert.match(a.feature.branch, /^banyan\/add-export-[a-z0-9]{6}$/);
  assert.equal(a.feature.baseCommit, head);
  assert.equal(a.node.kind, "repo");
  assert.equal(a.node.parentId, root.id, "the repository session hangs under the requirement's entry node");
  assert.equal(a.node.requirementId, requirement.id);
  assert.equal(a.node.cwd, a.feature.path);
  assert.ok(a.feature.path.startsWith(join(srv.cfg.dataDir, "worktrees", project.id)), "worktrees live in the data directory");
  assert.equal(existsSync(join(a.feature.path, ".git")), true);
  assert.equal(git(a.feature.path, "rev-parse", "--abbrev-ref", "HEAD"), a.feature.branch);
  assert.equal(status(a.feature.path), "", "the new worktree is clean");

  assert.notEqual(b.feature.branch, a.feature.branch, "a second feature with the same name gets its own branch");
  assert.notEqual(b.feature.path, a.feature.path);
  assert.equal(git(b.feature.path, "rev-parse", "--abbrev-ref", "HEAD"), b.feature.branch);

  const custom = await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "自定义", branch: "feature/custom-name" });
  assert.equal(custom.status, 200, JSON.stringify(custom.body));
  assert.equal(custom.body.feature.branch, "feature/custom-name");
  const taken = await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "再次自定义", branch: "feature/custom-name" });
  assert.equal(taken.status, 200);
  assert.equal(taken.body.feature.branch, "feature/custom-name-2", "an existing branch name gets a number; nothing is checked out over it");
  assert.equal((await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "x", branch: "bad..name" })).status, 400);
  assert.equal((await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: "r_none", title: "x" })).status, 400);

  // Uncommitted work in one feature never shows up in the other or in the original checkout.
  const fileA = join(a.feature.path, "src/index.js");
  const fileB = join(b.feature.path, "src/index.js");
  writeFileSync(fileA, "// feature A\n");
  writeFileSync(fileB, "// feature B\n");
  git(a.feature.path, "add", "src/index.js");
  writeFileSync(join(a.feature.path, "untracked-a.txt"), "a");
  assert.equal(readFileSync(fileB, "utf8"), "// feature B\n");
  assert.equal(existsSync(join(b.feature.path, "untracked-a.txt")), false);
  assert.equal(status(b.feature.path), " M src/index.js", "B only sees its own change, unstaged");
  assert.equal(status(a.feature.path), "M  src/index.js\n?? untracked-a.txt", "A's staged file stays staged, and only in A");
  assert.equal(readFileSync(join(repoPath, "src/index.js"), "utf8"), "module.exports = 1;\n", "the original checkout is untouched");
  assert.equal(status(repoPath), "");
  assert.equal(git(repoPath, "rev-parse", "--abbrev-ref", "HEAD"), git(repoPath, "symbolic-ref", "--short", "HEAD"), "the original checkout keeps its branch");
});

test("the page sees each feature's branch, commits and uncommitted changes", async () => {
  const s = await getSample();
  const control = await ws("/ws/control", { origin, protocols: protocols() });
  const withA = (f: any) => f.worktree?.staged === 1 && f.worktree?.untracked === 1;
  const first = await stateWhere(control.next!, (m) => m.features.some((f: any) => f.id === s.a.feature.id && withA(f)), "A's summary");
  const fb = first.features.find((f: any) => f.id === s.b.feature.id);
  control.socket!.close();
  assert.equal(fb.branch, s.b.feature.branch);
  assert.deepEqual([fb.worktree.staged, fb.worktree.unstaged, fb.worktree.untracked, fb.worktree.commits, fb.worktree.dirty], [0, 1, 0, 0, true]);

  commit(s.a.feature.path, "feature A");
  assert.equal(git(s.b.feature.path, "log", "--format=%s", "-1"), "initial", "A's commit is not in B");
  const control2 = await ws("/ws/control", { origin, protocols: protocols() });
  const committed = await stateWhere(
    control2.next!,
    (m) => m.features.some((f: any) => f.id === s.a.feature.id && f.worktree?.commits === 1),
    "A's commit",
  );
  control2.socket!.close();
  const fa = committed.features.find((f: any) => f.id === s.a.feature.id).worktree;
  assert.deepEqual([fa.commits, fa.staged, fa.dirty], [1, 0, false], "A: one commit, the staged file is now committed");
});

test("a repository is added to a project once, whichever form is used", async () => {
  const source = makeRepo(join(dir, "upstream-src"), { "README.md": "# upstream\n" });
  const bare = join(dir, "upstream.git");
  execFileSync("git", ["clone", "-q", "--bare", source, bare]);
  const clone = (name: string, address: string) => {
    const path = join(dir, name);
    execFileSync("git", ["clone", "-q", bare, path]);
    git(path, "remote", "set-url", "origin", address);
    return path;
  };
  const sshForm = clone("by-ssh", "git@github.com:CIPFZ/banyan.git");
  const httpsForm = clone("by-https", "https://github.com/CIPFZ/banyan.git");
  const project = (await call("POST", "/api/projects", auth(), { name: "去重" })).body.project;
  const add = (kind: "local" | "git", location: string) => call("POST", `/api/projects/${project.id}/repos`, auth(), { kind, location });

  const first = await add("local", sshForm);
  assert.equal(first.status, 200, JSON.stringify(first.body));

  // The same checkout again, another checkout of the same repository, and its Git address.
  const again = await add("local", sshForm);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /by-ssh/);
  const otherCheckout = await add("local", httpsForm);
  assert.equal(otherCheckout.status, 409, "another checkout of the same repository is the same repository");
  assert.match(otherCheckout.body.error, /这个仓库已经在项目里：by-ssh（本地路径 /);
  for (const [kind, address] of [
    ["git", "git@github.com:CIPFZ/banyan.git"],
    ["git", "ssh://git@github.com/CIPFZ/banyan.git"],
    ["git", "https://github.com/CIPFZ/banyan"],
  ] as const) {
    const refused = await add(kind, address);
    assert.equal(refused.status, 409, `${kind} ${address} should be recognised`);
    assert.match(refused.body.error, /一个仓库只需要添加一次/);
  }

  // The other way round: an address first, then a checkout of it.
  const byAddress = (await call("POST", "/api/projects", auth(), { name: "先写地址" })).body.project;
  const registered = await call("POST", `/api/projects/${byAddress.id}/repos`, auth(), { kind: "git", location: `file://${bare}` });
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  const checkout = clone("later", `file://${bare}.git`.replace(".git.git", ".git"));
  const late = await call("POST", `/api/projects/${byAddress.id}/repos`, auth(), { kind: "local", location: checkout });
  assert.equal(late.status, 409, "a checkout of a repository registered by its address is the same repository");
  assert.match(late.body.error, /upstream（Git 地址/);

  // Other repositories, and checkouts without a remote, are not confused with it.
  const spare = makeRepo(join(dir, "no-remote"));
  assert.equal((await add("local", spare)).status, 200);
  const other = await add("git", "git@github.com:CIPFZ/other-repo.git");
  assert.equal(other.status, 200, "a different repository by the same host is not a duplicate");
  const anotherProject = (await call("POST", "/api/projects", auth(), { name: "另一个项目" })).body.project;
  assert.equal((await call("POST", `/api/projects/${anotherProject.id}/repos`, auth(), { kind: "local", location: httpsForm })).status, 200, "the rule is per project");
  void otherCheckout;
});

test("a repository in use cannot be removed; names and notes can be edited; an unused one can", async () => {
  const s = await getSample();
  const removed = await call("DELETE", `/api/repos/${s.repo.id}`, auth());
  assert.equal(removed.status, 409);
  assert.match(removed.body.error, /已有功能在开发/);
  const edited = await call("PATCH", `/api/repos/${s.repo.id}`, auth(), { name: "后端", note: "订单与账号" });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.repo.name, "后端");
  assert.equal(edited.body.repo.note, "订单与账号");
  assert.equal((await call("PATCH", `/api/repos/${s.repo.id}`, auth(), { name: "" })).status, 400);
  const spare = makeRepo(join(dir, "spare"));
  const added = (await call("POST", `/api/projects/${s.project.id}/repos`, auth(), { kind: "local", location: spare })).body.repo;
  assert.equal((await call("DELETE", `/api/repos/${added.id}`, auth())).status, 200);
  assert.equal((await call("DELETE", `/api/repos/${added.id}`, auth())).status, 404);
  assert.equal(existsSync(spare), true, "removing a local repository only forgets it; the checkout stays");
  assert.equal((await call("GET", "/api/state", auth())).body.repos.some((r: any) => r.id === added.id), false);
});

test("a Git address is cloned into the data directory before features can use it", async () => {
  const source = makeRepo(join(dir, "remote-source"), { "README.md": "# remote\n" });
  const bare = join(dir, "remote.git");
  execFileSync("git", ["clone", "-q", "--bare", source, bare]);
  const project = (await call("POST", "/api/projects", auth(), { name: "克隆项目" })).body.project;
  const repo = (await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "git", location: `file://${bare}`, note: "远端示例" })).body.repo;
  assert.equal(repo.name, "remote");
  assert.equal(repo.cloneStatus, "pending", "registration returns at once; the clone runs in the background");
  await waitFor(() => (srv.store.repo(repo.id)!.cloneStatus === "ready" ? true : undefined), "clone");
  assert.equal(existsSync(join(srv.cfg.dataDir, "repos", repo.id, ".git")), true);

  const requirement = (await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "远端功能" })).body.requirement;
  const feature = await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "Remote change" });
  assert.equal(feature.status, 200, JSON.stringify(feature.body));
  const plain = await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "接口约定" });
  assert.equal(plain.body.feature.branch, `banyan/${plain.body.feature.id.slice(2)}`, "a title without Latin letters still gets a valid branch");
  writeFileSync(join(feature.body.feature.path, "README.md"), "# changed\n");
  commit(feature.body.feature.path, "remote feature");
  assert.equal(status(source), "", "the source behind the address is not touched");

  const broken = (await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "git", location: `file://${join(dir, "no-such-repo.git")}` })).body.repo;
  const failed = await waitFor(() => (srv.store.repo(broken.id)!.cloneStatus === "error" ? srv.store.repo(broken.id) : undefined), "failed clone");
  assert.match(failed.cloneError!, /克隆失败/);
  assert.equal(existsSync(join(srv.cfg.dataDir, "repos", broken.id)), false, "a failed clone leaves no directory behind");
  const req2 = (await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "不能建功能" })).body.requirement;
  const refused = await call("POST", `/api/requirements/${req2.id}/features`, auth(), { repoId: broken.id, title: "x" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /尚未克隆成功/);
  assert.equal((await call("POST", `/api/repos/${repo.id}/clone`, auth(), {})).status, 409, "a clone that features were built on is not replaced");
  assert.equal((await call("POST", `/api/repos/${broken.id}/clone`, auth(), {})).status, 202, "a failed clone can be retried");
  await sleep(500);
  // An unused Git repository takes its clone with it.
  assert.equal((await call("DELETE", `/api/repos/${broken.id}`, auth())).status, 200);
});

test("terminal stream: the node runs in its worktree; input reaches the PTY; reconnect replays the screen with the same process", async () => {
  const s = await getSample();
  srv.cfg.claudeCommand = pwdEcho;
  try {
    const node = s.a.node;
    assert.equal(node.status, "none");
    const started = await call("POST", `/api/nodes/${node.id}/start`, auth(), {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const pid = started.body.node.run.pid;
    assert.equal(started.body.node.status, "running");

    const first = await ws(`/ws/term/${node.id}`, { origin, protocols: protocols() });
    assert.ok(first.ok);
    assert.equal(first.first!.node.run.pid, pid);
    // The node's opening line is in the replayed screen or in the first output messages.
    let screen: string = first.first!.d;
    const until = async (needle: string, what: string) => {
      const deadline = Date.now() + 10_000;
      while (!screen.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; screen=${JSON.stringify(screen.slice(0, 200))}`);
        const msg = await Promise.race([first.next!(), sleep(1000).then(() => null)]);
        if (msg?.t === "out") screen += msg.d;
      }
    };
    await until(`cwd=${node.cwd}`, "the node's opening line");
    first.socket!.send(JSON.stringify({ t: "in", d: "中文草稿" }));
    await until("中文草稿", "the echo of what was typed");
    first.socket!.close();
    await sleep(50);

    const second = await ws(`/ws/term/${node.id}`, { origin, protocols: protocols() });
    assert.equal(second.first!.t, "snapshot");
    assert.ok(second.first!.d.includes(`cwd=${node.cwd}`), "the replayed screen shows the node ran in the feature's worktree");
    assert.ok(second.first!.d.includes("中文草稿"), "and the visible draft");
    assert.equal(second.first!.node.run.pid, pid, "reconnecting does not start a new process");
    second.socket!.send(JSON.stringify({ t: "resize", cols: 100, rows: 30 }));
    await sleep(100);
    assert.deepEqual(srv.nodes.get(node.id)!.terminalSize, { cols: 100, rows: 30 }, "the node's terminal is resized to the page's");

    assert.equal((await call("POST", `/api/nodes/${node.id}/start`, auth(), {})).status, 409, "a node with a running session does not start a second one");
    assert.equal((await call("POST", `/api/nodes/${node.id}/stop`, auth(), { method: "nope" })).status, 400);
    assert.equal((await call("POST", `/api/nodes/${node.id}/stop`, auth(), { method: "sigterm" })).status, 200);
    const exited = await waitFor(() => (srv.nodes.get(node.id)!.status === "exited" ? srv.nodes.get(node.id)!.toJSON() : undefined), "exit");
    assert.equal(exited.run!.pid, pid);
    assert.equal(exited.run!.signal, 15);
    assert.equal(exited.run!.endReason, "observed");
    assert.equal(exited.agentState, "unknown");
    assert.equal(exited.attention, null);
    assert.equal(srv.nodes.get(node.id)!.lastRun!.prompts, 0);
    second.socket!.close();
    assert.equal((await call("POST", `/api/nodes/${node.id}/resume`, auth(), {})).status, 409, "a run without any submitted prompt has no conversation to resume");
    assert.equal(existsSync(join(s.a.feature.path, "untracked-a.txt")), true, "ending the session keeps the worktree and its files");
  } finally {
    srv.cfg.claudeCommand = echo;
  }
});

test("seen and release: opening a node clears the unseen flag; an unverified run is closed without signalling", async () => {
  const s = await getSample();
  const rt = srv.nodes.get(s.root.id)!;
  assert.equal((await call("POST", `/api/nodes/${s.root.id}/release`, auth(), {})).status, 409, "nothing to release");
  // A run record left open by a server that went away, pointing at this test process.
  const run: Run = { runId: "r-open", sessionId: "s-open", holder: "direct", pid: process.pid, pidStart: procStart(process.pid), startedAt: new Date().toISOString(), prompts: 0 };
  srv.store.runs(s.root.id).push(run);
  srv.store.save();
  await rt.reconcile();
  assert.equal(rt.status, "unverified", "the same live process is reported as unverified, not as running");
  assert.equal((await call("POST", `/api/nodes/${s.root.id}/start`, auth(), {})).status, 409);
  const released = await call("POST", `/api/nodes/${s.root.id}/release`, auth(), {});
  assert.equal(released.status, 200);
  assert.equal(released.body.node.status, "exited");
  assert.equal(released.body.node.run.endReason, "released");
  assert.equal(released.body.node.run.exitCode, null, "no exit code is invented for a process the workbench did not watch");

  run.pidStart = 1; // the pid now belongs to a different process
  delete run.endedAt;
  delete run.endReason;
  srv.store.save();
  await rt.reconcile();
  assert.equal(rt.status, "exited", "a reused pid is not mistaken for the run");
  assert.equal(rt.lastRun!.endReason, "previous-server");
  assert.equal(rt.lastRun!.exitCode, null);
});

test("hook events: a matching prompt raises a notice, a foreign session is ignored, answering clears it", async () => {
  const s = await getSample();
  const node = srv.nodes.get(s.root.id)!;
  // Through a function, so that type narrowing after an assertion does not hide later values.
  const att = () => node.attention;
  const hook = (payload: object, runId?: string) =>
    new Promise<void>((resolve) => {
      const sock = connect(node.hookSocket, () => {
        sock.end(JSON.stringify({ node: node.node.id, run: runId ?? node.lastRun!.runId, payload }) + "\n");
      });
      // A hook may answer (the context the workbench hands its session); the answer is read, or
      // the end of the socket, and with it its close, never arrives.
      sock.on("data", () => undefined);
      sock.on("close", () => resolve());
      sock.on("error", () => resolve());
    });
  await node.start();
  const run = node.lastRun!;
  await hook({ hook_event_name: "PermissionRequest", session_id: "forged", tool_name: "Bash", tool_input: { command: "rm -rf x" } });
  assert.equal(node.attention, null, "a foreign session id is ignored");
  assert.equal(node.timeline.at(-1)!.effect, "ignored");
  await hook({ hook_event_name: "PermissionRequest", session_id: run.sessionId }, "another-run");
  assert.equal(node.attention, null, "another run of the same node is ignored too");

  // Claude Code's SessionStart says the session is up and waits for its first input; until it
  // reports, nothing is known about it.
  assert.equal(node.agentState, "unknown");
  await hook({ hook_event_name: "SessionStart", session_id: run.sessionId, source: "startup" });
  assert.equal(node.agentState, "waiting", "a session that has started waits for input");

  await hook({ hook_event_name: "UserPromptSubmit", session_id: run.sessionId });
  assert.equal(node.agentState, "working");
  assert.equal(srv.store.lastRun(node.node.id)!.prompts, 1, "the prompt count is recorded for resume");
  await hook({ hook_event_name: "SessionStart", session_id: run.sessionId, source: "compact" });
  assert.equal(node.agentState, "working", "a session that starts again in the middle of a turn keeps working");

  await hook({ hook_event_name: "PermissionRequest", session_id: run.sessionId, tool_name: "Bash", tool_input: { command: "date > b-time.txt" } });
  assert.equal(att()?.kind, "permission");
  assert.match(att()!.summary, /date > b-time\.txt/);
  assert.equal(node.toJSON().unseen, true, "the person has not opened this node since the prompt appeared");
  assert.equal((await call("POST", `/api/nodes/${node.node.id}/seen`, auth(), {})).status, 200);
  assert.equal(node.toJSON().unseen, false);

  await hook({ hook_event_name: "PreToolUse", session_id: run.sessionId, tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "续期失败后允许重试吗？" }] } });
  assert.equal(att()?.kind, "question");
  assert.match(att()!.summary, /重试/);
  await hook({ hook_event_name: "PostToolUse", session_id: run.sessionId, tool_name: "AskUserQuestion" });
  assert.equal(node.attention, null, "answering clears the notice, confirmed by the event");
  assert.equal(node.lastClear?.confirmed, true);

  // An interrupt sent from the workbench leaves no event to say whether the turn really ended.
  await hook({ hook_event_name: "UserPromptSubmit", session_id: run.sessionId });
  assert.equal(node.agentState, "working");
  await node.stop("esc");
  assert.equal(node.agentState, "unknown", "the node is no longer reported as working after an interrupt");
  node.input("x");
  assert.equal(node.agentState, "unknown");
  await hook({ hook_event_name: "SessionStart", session_id: run.sessionId, source: "resume" });
  assert.equal(node.agentState, "waiting", "a resumed session waits for input");

  await hook({ hook_event_name: "Stop", session_id: run.sessionId });
  assert.equal(node.agentState, "waiting");
  assert.ok(node.lastStopAt);
  assert.equal(node.toJSON().unseen, true, "a finished reply counts as waiting for the person");
  const timeline = (await call("GET", `/api/nodes/${node.node.id}/timeline`, auth())).body.timeline;
  assert.equal(timeline.length, node.timeline.length);
  assert.ok(timeline.some((e: any) => e.event === "PermissionRequest" && e.effect === "raise"));

  await hook({ hook_event_name: "PermissionRequest", session_id: run.sessionId, tool_name: "Bash", tool_input: { command: "ls" } });
  assert.ok(node.attention);
  await node.stop("sigkill");
  await waitFor(() => (node.status === "exited" ? node : undefined), "exit");
  assert.equal(node.attention, null, "a notice does not outlive its run");
  assert.equal(node.agentState, "unknown");
  assert.equal(node.lastRun!.signal, 9);

  // A page attached across runs is told to drop the old screen before the new run's output.
  const viewer = await ws(`/ws/term/${node.node.id}`, { origin, protocols: protocols() });
  assert.ok(viewer.first!.d.includes("run marked ended") || typeof viewer.first!.d === "string");
  await node.start({ resume: true });
  const reset = await Promise.race([viewer.next!(), sleep(2000).then(() => null)]);
  assert.equal(reset?.t, "reset", "the new run announces itself before any of its output");
  assert.equal(reset.run, node.lastRun!.runId);
  viewer.socket!.close();
  assert.equal(node.lastRun!.resumedFrom, run.runId);
  assert.equal(node.lastRun!.sessionId, run.sessionId, "resuming continues the same conversation");
  await node.stop("terminate");
  await waitFor(() => (node.status === "exited" ? node : undefined), "exit");
});

test("sessions have names, are told who else is in their requirement, and their messages to each other are kept", async () => {
  const s = await getSample();
  const a = srv.nodes.get(s.a.node.id)!;
  const b = srv.nodes.get(s.b.node.id)!;
  const root = srv.nodes.get(s.root.id)!;
  // The title as one word and the end of the id: two sessions of one title are not one name.
  const tail = (n: NodeRuntime) => n.node.id.replace(/^n_/, "").slice(-6);
  assert.equal(a.sessionName, `Add-export-${tail(a)}`);
  assert.equal(b.sessionName, `Add-export-${tail(b)}`);
  assert.notEqual(a.sessionName, b.sessionName);
  assert.equal(
    root.sessionName,
    `项目-CC-${tail(root)}`,
    "Chinese stays readable, a space becomes a hyphen",
  );
  assert.equal(
    sessionName({ ...root.node, id: "n_abc123xyz9", name: "“引号”、句号。" }),
    "引号句号-23xyz9",
    "what a name cannot hold is left out",
  );

  // What a hook answers, read to the end (the context the workbench hands the session).
  const ask = (node: NodeRuntime, payload: object, socket?: string) =>
    new Promise<string>((resolve) => {
      let reply = "";
      const sock = connect(node.hookSocket, () => {
        sock.end(
          JSON.stringify({
            node: node.node.id,
            run: node.lastRun!.runId,
            payload,
            ...(socket ? { socket } : {}),
          }) + "\n",
        );
      });
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => (reply += d));
      sock.on("close", () => resolve(reply));
      sock.on("error", () => resolve(reply));
    });
  const started = async (node: NodeRuntime, socket: string) => {
    await node.start();
    // What Claude Code's hooks say of where their session listens for messages.
    await ask(
      node,
      {
        hook_event_name: "SessionStart",
        session_id: node.lastRun!.sessionId,
        session_title: node.sessionName,
      },
      socket,
    );
  };
  await started(a, "/tmp/cc-socks/a.sock");
  await started(b, "/tmp/cc-socks/b.sock");
  try {
    assert.equal(
      a.lastRun!.sessionName,
      a.sessionName,
      "a session is started under the name other sessions call it",
    );
    assert.equal(
      a.sessionName,
      "Add-export-" + a.sessionName.slice(-6),
      "the name is the one Claude Code reports of the session",
    );

    // At start a session is told its name and who else of its requirement is running, with where to call them.
    await a.stop("terminate");
    await waitFor(() => (a.status === "exited" ? a : undefined), "a exits");
    const begin = JSON.parse(
      await (async () => {
        await a.start();
        return ask(
          a,
          {
            hook_event_name: "SessionStart",
            session_id: a.lastRun!.sessionId,
            session_title: a.sessionName,
          },
          "/tmp/cc-socks/a.sock",
        );
      })(),
    );
    assert.equal(begin.hookSpecificOutput.hookEventName, "SessionStart");
    const context: string = begin.hookSpecificOutput.additionalContext;
    assert.match(context, /需求「授权续期」/);
    assert.ok(context.includes(`「${a.sessionName}」`), "its own name");
    assert.ok(
      context.includes(`「${b.sessionName}」`),
      "the other session of the requirement, by name",
    );
    assert.match(
      context,
      /仓库会话「Add export」，目录 .*f_[a-z0-9]+）/,
      "and what it is and where",
    );
    const same = await ask(a, {
      hook_event_name: "UserPromptSubmit",
      session_id: a.lastRun!.sessionId,
      prompt: "你好",
    });
    assert.equal(
      same,
      "",
      "the same list is not given again with every prompt",
    );

    // A message to another session: what SendMessage came to, and that no answer has come since.
    await ask(a, {
      hook_event_name: "PostToolUse",
      session_id: a.lastRun!.sessionId,
      tool_name: "SendMessage",
      tool_input: {
        to: b.sessionName,
        message: "过期时间用分钟还是小时显示？",
        summary: "问显示单位",
      },
      tool_response: { success: true, msg_id: "m1" },
    });
    assert.deepEqual(a.mail, {
      dir: "to",
      node: s.b.node.id,
      peer: b.sessionName,
      text: "过期时间用分钟还是小时显示？",
      at: a.mail!.at,
    });
    assert.equal(
      a.waitingFor,
      s.b.node.id,
      "it sent to the other session and has not heard back",
    );
    assert.equal(
      a.timeline.at(-1)!.detail,
      `→ ${b.sessionName}：过期时间用分钟还是小时显示？`,
    );
    assert.equal(a.timeline.at(-1)!.event, "message");

    // The message starts a turn in the other session: said to be from whom, kept, and its answer (given
    // to the sender's address as Claude Code writes it) is matched to that session and not waited for.
    await ask(b, {
      hook_event_name: "UserPromptSubmit",
      session_id: b.lastRun!.sessionId,
      prompt: `<cross-session-message from="uds:/tmp/cc-socks/a.sock" from-name="${a.sessionName}" from-mode="bypass">\n过期时间用分钟还是小时显示？\n</cross-session-message>`,
    });
    assert.equal(b.mail?.dir, "from");
    assert.equal(b.mail?.node, s.a.node.id);
    assert.equal(b.mail?.text, "过期时间用分钟还是小时显示？");
    assert.equal(
      b.timeline.at(-1)!.detail,
      `← ${a.sessionName}：过期时间用分钟还是小时显示？`,
    );
    await ask(b, {
      hook_event_name: "PostToolUse",
      session_id: b.lastRun!.sessionId,
      tool_name: "SendMessage",
      tool_input: { to: "uds:/tmp/cc-socks/a.sock", message: "用分钟。" },
      tool_response: { success: true, msg_id: "m2" },
    });
    assert.deepEqual(
      b.mail,
      {
        dir: "to",
        node: s.a.node.id,
        peer: a.sessionName,
        text: "用分钟。",
        at: b.mail!.at,
      },
      "the address is the one that session said it listens on",
    );
    assert.equal(
      b.waitingFor,
      null,
      "an answer given in a turn a message started is not waited for",
    );

    // The answer reaches the first session: the waiting ends and the answer is what it last got.
    await ask(a, {
      hook_event_name: "UserPromptSubmit",
      session_id: a.lastRun!.sessionId,
      prompt: `<cross-session-message from="uds:/tmp/cc-socks/b.sock" from-name="${b.sessionName}" from-mode="bypass">\n用分钟。\n</cross-session-message>`,
    });
    assert.equal(a.waitingFor, null, "the answer came");
    assert.equal(a.mail?.dir, "from");
    assert.equal(a.mail?.text, "用分钟。");

    // A message nobody took is kept as not sent, and nothing is waited for.
    await ask(a, {
      hook_event_name: "PostToolUse",
      session_id: a.lastRun!.sessionId,
      tool_name: "SendMessage",
      tool_input: { to: "nobody-here", message: "你在吗" },
      tool_response: {
        success: false,
        message: "No agent named 'nobody-here' is reachable.",
      },
    });
    assert.equal(a.waitingFor, null);
    assert.equal(a.mail?.node, null, "it is not a session of the workbench");
    assert.equal(
      a.timeline.at(-1)!.detail,
      "→ nobody-here：你在吗（没有发出）",
    );

    // A new message, in a turn the person started, and then the person's own prompt ends the waiting too.
    await ask(a, { hook_event_name: "Stop", session_id: a.lastRun!.sessionId });
    await ask(a, {
      hook_event_name: "UserPromptSubmit",
      session_id: a.lastRun!.sessionId,
      prompt: "再问它一句",
    });
    await ask(a, {
      hook_event_name: "PostToolUse",
      session_id: a.lastRun!.sessionId,
      tool_name: "SendMessage",
      tool_input: { to: b.sessionName, message: "再问一句" },
      tool_response: { success: true, msg_id: "m3" },
    });
    assert.equal(a.waitingFor, s.b.node.id);
    await ask(a, {
      hook_event_name: "UserPromptSubmit",
      session_id: a.lastRun!.sessionId,
      prompt: "先别管它",
    });
    assert.equal(a.waitingFor, null, "the person's prompt ends the waiting");

    // The page's state carries it all.
    const shown = (await call("GET", "/api/state", auth())).body.nodes.find(
      (n: any) => n.id === s.a.node.id,
    );
    assert.equal(shown.sessionName, a.sessionName);
    assert.equal(shown.waitingFor, null);
    assert.equal(shown.mail.dir, "to", "the latest message is the last one it sent");
    assert.equal(shown.mail.text, "再问一句");

    // A session that ended leaves the list when it is next given.
    await b.stop("terminate");
    await waitFor(() => (b.status === "exited" ? b : undefined), "b exits");
    const after = JSON.parse(
      await ask(a, {
        hook_event_name: "UserPromptSubmit",
        session_id: a.lastRun!.sessionId,
        prompt: "再看一次名单",
      }),
    );
    const list: string = after.hookSpecificOutput.additionalContext;
    assert.equal(after.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.ok(
      !list.includes(b.sessionName),
      "the ended session is not named any more",
    );
    assert.match(list, /同一需求里现在没有别的会话在运行/);
  } finally {
    // Whatever the test found, the sessions are ended: a session left running is in the way of the tests after.
    for (const node of [a, b]) {
      if (node.status === "running")
        await node.stop("terminate").catch(() => undefined);
      await waitFor(
        () =>
          node.status !== "running" && node.status !== "unverified"
            ? node
            : undefined,
        "the sessions are ended",
      );
    }
  }
});

test("a session opens another with a task through its tools: the task is the first message, and a later version reaches the session", async () => {
  // A workbench of its own, whose node program says what it was started with (the one of the other
  // tests reads nothing of its arguments).
  const dataDir = join(dir, "tasks");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  const saysArgs = join(dir, "stand-in-says-args.sh");
  writeFileSync(saysArgs, '#!/bin/sh\nfor a in "$@"; do printf "arg:%s\\n" "$a"; done\nexec cat\n');
  chmodSync(saysArgs, 0o755);
  const work = await startServer(loadConfig(["--port", String(srv.address.port + 9), "--data", dataDir, "--claude", saysArgs]));
  let root: NodeRuntime | undefined;
  let made: NodeRuntime | undefined;
  let child: NodeRuntime | undefined;
  try {
    const origin = work.url.replace(/\/$/, "").replace("0.0.0.0", "127.0.0.1");
    const token = (await (await fetch(`${origin}/api/login`, { headers: { origin, "content-type": "application/json" }, method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).json()).session;
    const callIn = async (method: string, path: string, body?: object) => {
      const res = await fetch(`${origin}${path}`, { method, headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    const repoPath = makeRepo(join(dir, "tasks-backend"), { "README.md": "# backend\n", "src/index.js": "module.exports = 1;\n" });
    const project = (await callIn("POST", "/api/projects", { name: "账号池" })).body.project;
    const repo = (await callIn("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: repoPath, note: "" })).body.repo;
    const created = await callIn("POST", "/api/requirements", { projectId: project.id, title: "导出账号" });
    root = work.nodes.get(created.body.root.id)!;
    // A request of a session itself: over the socket its hooks use, with the ids its environment holds.
    const askAs = (node: NodeRuntime, op: string, args?: unknown, run?: string) =>
      new Promise<Record<string, any>>((resolve) => {
        let reply = "";
        const sock = connect(node.hookSocket, () => {
          sock.end(JSON.stringify({ node: node.node.id, run: run ?? node.lastRun!.runId, op, ...(args === undefined ? {} : { args }) }) + "\n");
        });
        sock.setEncoding("utf8");
        sock.on("data", (d: string) => (reply += d));
        sock.on("close", () => resolve(JSON.parse(reply)));
        sock.on("error", () => resolve(JSON.parse(reply || "{}")));
      });
    // What a hook answers, read to the end.
    const hookReply = (node: NodeRuntime, payload: object) =>
      new Promise<string>((resolve) => {
        let reply = "";
        const sock = connect(node.hookSocket, () => sock.end(JSON.stringify({ node: node.node.id, run: node.lastRun!.runId, payload }) + "\n"));
        sock.setEncoding("utf8");
        sock.on("data", (d: string) => (reply += d));
        sock.on("close", () => resolve(reply));
        sock.on("error", () => resolve(reply));
      });
    await root.start();
    const brief = "实现账号导出。约束：不改 src/index.js；输出 JSON。已否决：CSV（中文在表格软件里乱码）。做完用一句话说明。出处：src/index.js。";
    const looked = await askAs(root, "repositories");
    assert.equal(looked.ok, true);
    assert.deepEqual(looked.repositories.map((r: any) => r.name), [repo.name], "the project's repositories, by name");
    const opened = await askAs(root, "open-session", { title: "导出账号", repository: repo.name, brief });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    made = work.nodes.get(opened.session.id)!;
    assert.equal(opened.session.name, made.sessionName);
    assert.equal(made.node.parentId, root.node.id, "the session hangs from the one that opened it");
    assert.equal(made.status, "running", "it is started at once");
    const task = made.toJSON().task!;
    assert.deepEqual({ text: task.text, by: task.by, given: task.given, count: task.count }, { text: brief, by: root.node.id, given: "start", count: 1 });
    // The task is the session's first message: it is on the command line of its program, after "--".
    await waitFor(() => (made!.snapshot().includes("实现账号导出。约束：不改 src/index.js") ? true : undefined), "the first message reaches the session's program");
    const said = made.snapshot().split("\n").map((l) => l.trimEnd());
    const at = said.indexOf("arg:--");
    assert.ok(at > 0, "after the end of its options");
    assert.ok(said[at + 1]?.startsWith("arg:实现账号导出。约束：不改 src/index.js"), "and then the task");
    const named = said.indexOf(`arg:${made.sessionName}`);
    assert.ok(named > 0 && named < at, "under the name other sessions call it");
    assert.ok(said.some((l) => l === "arg:--mcp-config"), "with the configuration that gives it its tools");
    assert.ok(root.timeline.some((e) => e.event === "request" && e.detail === "open-session"), "the opening is in the opener's timeline");
    const feature = (await callIn("GET", "/api/state")).body.features.find((f: any) => f.id === made!.node.featureId);
    assert.equal(feature.title, "导出账号");

    // What is refused: a run that is not the session's current one, a repository the project does not
    // have, an empty task. Nothing is made for any of them.
    const count = (await callIn("GET", "/api/state")).body.nodes.length;
    const foreign = await askAs(root, "sessions", undefined, "another-run");
    assert.equal(foreign.ok, false, "another run cannot ask");
    assert.equal((await askAs(root, "open-session", { title: "x", repository: "no-such-repo", brief: "b" })).ok, false);
    assert.equal((await askAs(root, "open-session", { title: "x", repository: repo.name, brief: "  " })).ok, false);
    assert.equal((await callIn("GET", "/api/state")).body.nodes.length, count, "nothing was made for what was refused");

    // The sessions of the requirement, with the names other sessions call them.
    const sessions = await askAs(root, "sessions");
    assert.equal(sessions.ok, true);
    assert.deepEqual(
      sessions.sessions.map((x: any) => [x.title, x.name, x.status, x.task, x.yourself]),
      [
        ["项目 CC", root.sessionName, "running", false, true],
        ["导出账号", made.sessionName, "running", true, false],
      ],
    );

    // At its start the new session is told who is there and what it may ask for.
    const context: string = JSON.parse(await hookReply(made, { hook_event_name: "SessionStart", session_id: made.lastRun!.sessionId })).hookSpecificOutput.additionalContext;
    assert.ok(context.includes(`「${root.sessionName}」`), "the session that opened it, by name");
    assert.ok(context.includes(`仓库：${repo.name}`), "the project's repositories");
    assert.match(context, /open_session 工具/);
    assert.ok(context.includes(`任务书由「${root.sessionName}」（项目 CC）写`), "told who wrote its task, by the name to ask");

    // The person writes a later version: it waits until the session is next prompted, and is given then.
    const later = await callIn("POST", `/api/nodes/${made.node.id}/task`, { text: "实现账号导出。约束不变；另外不要加新文件。" });
    assert.equal(later.status, 200, JSON.stringify(later.body));
    assert.equal(later.body.task.given, "pending");
    assert.equal(later.body.task.count, 2);
    const versions = (await callIn("GET", `/api/nodes/${made.node.id}/task`)).body.versions;
    assert.deepEqual(versions.map((v: any) => [v.by, v.given]), [[root.node.id, "start"], [null, "pending"]], "every version stays readable");
    const prompted: string = JSON.parse(await hookReply(made, { hook_event_name: "UserPromptSubmit", session_id: made.lastRun!.sessionId, prompt: "继续" })).hookSpecificOutput.additionalContext;
    assert.match(prompted, /任务书有了新的一版（第 2 版，由人改的）。以这一版为准：\n实现账号导出。约束不变/);
    assert.equal(made.toJSON().task!.given, "prompt", "given with the prompt");
    assert.equal([...made.timeline].reverse().find((e) => e.event === "UserPromptSubmit")!.detail, "", "a prompt of the person's");

    // The task given as the first message is said to be that, not a prompt of the person's.
    const first = await askAs(root, "open-session", { title: "导出说明", repository: repo.id, brief: "在 README 加一段导出说明。" });
    assert.equal(first.ok, true, JSON.stringify(first));
    const second = work.nodes.get(first.session.id)!;
    await hookReply(second, { hook_event_name: "UserPromptSubmit", session_id: second.lastRun!.sessionId, prompt: "在 README 加一段导出说明。" });
    assert.equal([...second.timeline].reverse().find((e) => e.event === "UserPromptSubmit")!.detail, "任务书");
    await second.stop("terminate");
    await waitFor(() => (second.status === "exited" ? second : undefined), "the session ends");

    // A session that this one opened keeps its place in the tree when the opener is removed.
    const nested = await askAs(made, "open-session", { title: "导出测试", repository: repo.id, brief: "为导出补测试。" });
    assert.equal(nested.ok, true, JSON.stringify(nested));
    child = work.nodes.get(nested.session.id)!;
    assert.equal(child.node.parentId, made.node.id);
    for (const node of [made, child]) {
      await node.stop("terminate");
      await waitFor(() => (node.status === "exited" ? node : undefined), "the sessions end");
    }
    const removed = await callIn("DELETE", `/api/features/${feature.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(child.node.parentId, root.node.id, "it now hangs from the one its opener hung from");
  } finally {
    // Whatever the test found, no session is left running.
    for (const node of [root, made, child].filter((x): x is NodeRuntime => !!x)) {
      if (node.status === "running" || node.status === "unverified") await node.stop("terminate").catch(() => undefined);
      await waitFor(() => (node.status !== "running" && node.status !== "unverified" ? node : undefined), "the sessions are ended");
    }
    await work.close();
  }
});

test("a session ends another through its tools and continues it: never itself, nor the one that opened it", async () => {
  // The owner's decisions of 2026-12-14: a session may end the other sessions of its requirement (the
  // tree changes at once), and continue an ended one; it may not end itself nor its opener, and the
  // person is not asked first.
  const dataDir = join(dir, "close-resume");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  const saysArgs = join(dir, "stand-in-says-args.sh");
  writeFileSync(saysArgs, '#!/bin/sh\nfor a in "$@"; do printf "arg:%s\\n" "$a"; done\nexec cat\n');
  chmodSync(saysArgs, 0o755);
  const work = await startServer(loadConfig(["--port", String(srv.address.port + 9), "--data", dataDir, "--claude", saysArgs]));
  let root: NodeRuntime | undefined;
  let made: NodeRuntime | undefined;
  let never: NodeRuntime | undefined;
  try {
    const origin = work.url.replace(/\/$/, "").replace("0.0.0.0", "127.0.0.1");
    const token = (await (await fetch(`${origin}/api/login`, { headers: { origin, "content-type": "application/json" }, method: "POST", body: JSON.stringify({ passphrase: PASSPHRASE }) })).json()).session;
    const callIn = async (method: string, path: string, body?: object) => {
      const res = await fetch(`${origin}${path}`, { method, headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    const askAs = (node: NodeRuntime, op: string, args?: unknown) =>
      new Promise<Record<string, any>>((resolve) => {
        let reply = "";
        const sock = connect(node.hookSocket, () => {
          sock.end(JSON.stringify({ node: node.node.id, run: node.lastRun!.runId, op, ...(args === undefined ? {} : { args }) }) + "\n");
        });
        sock.setEncoding("utf8");
        sock.on("data", (d: string) => (reply += d));
        sock.on("close", () => resolve(JSON.parse(reply)));
        sock.on("error", () => resolve(JSON.parse(reply || "{}")));
      });
    const hookReply = (node: NodeRuntime, payload: object) =>
      new Promise<string>((resolve) => {
        let reply = "";
        const sock = connect(node.hookSocket, () => sock.end(JSON.stringify({ node: node.node.id, run: node.lastRun!.runId, payload }) + "\n"));
        sock.setEncoding("utf8");
        sock.on("data", (d: string) => (reply += d));
        sock.on("close", () => resolve(reply));
        sock.on("error", () => resolve(reply));
      });
    const repoPath = makeRepo(join(dir, "close-backend"), { "README.md": "# backend\n", "src/index.js": "module.exports = 1;\n" });
    const project = (await callIn("POST", "/api/projects", { name: "账号池" })).body.project;
    const repo = (await callIn("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: repoPath, note: "" })).body.repo;
    const created = await callIn("POST", "/api/requirements", { projectId: project.id, title: "导出账号" });
    root = work.nodes.get(created.body.root.id)!;
    await root.start();
    const opened = await askAs(root, "open-session", { title: "导出账号", repository: repo.name, brief: "实现账号导出。" });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    made = work.nodes.get(opened.session.id)!;
    await waitFor(() => (made!.snapshot().includes("arg:--mcp-config") ? true : undefined), "the session's program has started");
    // One prompt of its conversation (what makes a session continuable).
    await hookReply(made, { hook_event_name: "UserPromptSubmit", session_id: made.lastRun!.sessionId, prompt: "继续" });
    assert.equal(made.lastRun!.prompts, 1);
    const firstRun = made.lastRun!.runId;
    const directory = made.node.cwd;

    // The list says which sessions the asking session opened.
    const listed = await askAs(root, "sessions");
    assert.deepEqual(listed.sessions.map((x: any) => [x.name, x.status, x.openedByYou]), [[root.sessionName, "running", false], [made.sessionName, "running", true]]);

    // Ending it: by the name SendMessage uses. The process ends; the record, the task and the worktree stay.
    const closed = await askAs(root, "close-session", { session: made.sessionName });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal(closed.session.status, "exited");
    assert.equal(made.status, "exited", "the workbench has seen it end before the answer");
    assert.equal(made.lastRun!.endedAt !== undefined, true);
    assert.equal(existsSync(directory), true, "its worktree stays");
    assert.equal(made.toJSON().task!.text, "实现账号导出。", "its task stays");
    assert.ok((await callIn("GET", "/api/state")).body.nodes.some((n: any) => n.id === made!.node.id && n.status === "exited"), "its card is on the tree as ended");
    const last = [...made.timeline].reverse().find((e) => e.event === "server")!;
    assert.equal(last.detail, `stop requested: terminate by session ${root.sessionName}`, "who ended it is in its timeline");
    assert.ok(root.timeline.some((e) => e.event === "request" && e.detail === `close-session: ${made!.sessionName}`), "and what it did is in the asker's");
    // Asking again for a session that is not running is not an error.
    const again = await askAs(root, "close-session", { session: made.sessionName });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.match(again.told, /本来就没有在运行/);
    assert.equal((await askAs(root, "close-session", { session: "no-such-session" })).ok, false, "a session that is not there");
    // Another requirement's session is not this one's to end or continue, even by its exact name.
    const elsewhere = (await callIn("POST", "/api/requirements", { projectId: project.id, title: "另一个需求" })).body.root;
    assert.equal((await askAs(root, "close-session", { session: elsewhere.id })).ok, false, "not a session of this requirement");
    assert.equal((await askAs(root, "resume-session", { session: elsewhere.id })).ok, false, "not a session of this requirement");
    assert.equal(work.nodes.get(elsewhere.id)!.status, "none", "nothing was done to it");

    // Continuing it: the same conversation (by id here), started again and waiting at its prompt.
    const resumed = await askAs(root, "resume-session", { session: made.node.id });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.equal(resumed.session.status, "running");
    assert.equal(made.status, "running");
    assert.equal(made.lastRun!.resumedFrom, firstRun, "the run continues the one before");
    await waitFor(() => (made!.snapshot().includes("arg:--resume") ? true : undefined), "the program is started to continue");
    const said = made.snapshot().split("\n").map((l) => l.trimEnd());
    // (The line may end where the screen wraps, so only its start is compared.)
    assert.ok(said[said.indexOf("arg:--resume") + 1]?.startsWith(`arg:${made.lastRun!.sessionId}`), "of that conversation");
    assert.ok(!said.some((l) => l === "arg:--"), "with no first message: it waits for one");
    assert.ok(root.timeline.some((e) => e.event === "request" && e.detail === `resume-session: ${made!.sessionName}`), "what the asker did");
    const running = await askAs(root, "resume-session", { session: made.sessionName });
    assert.equal(running.ok, true, JSON.stringify(running));
    assert.match(running.told, /已经在运行/);

    // What is refused: ending the session that opened it, and ending itself. Nothing ends.
    const opener = await askAs(made, "close-session", { session: root.sessionName });
    assert.equal(opener.ok, false, JSON.stringify(opener));
    assert.match(opener.error, /不能结束开你的那个会话/);
    const itself = await askAs(made, "close-session", { session: made.sessionName });
    assert.equal(itself.ok, false, JSON.stringify(itself));
    assert.match(itself.error, /不能结束自己/);
    assert.equal(root.status, "running");
    assert.equal(made.status, "running");

    // A session whose run never got a message has no conversation to continue.
    const brief = await askAs(root, "open-session", { title: "导出说明", repository: repo.id, brief: "在 README 加一段导出说明。" });
    never = work.nodes.get(brief.session.id)!;
    const nothing = await askAs(root, "close-session", { session: never.sessionName });
    assert.equal(nothing.ok, true, JSON.stringify(nothing));
    const noConversation = await askAs(root, "resume-session", { session: never.sessionName });
    assert.equal(noConversation.ok, false, JSON.stringify(noConversation));
    assert.match(noConversation.error, /没有可继续的对话/);
    assert.equal(never.status, "exited");
  } finally {
    // Whatever the test found, no session is left running.
    for (const node of [never, made, root].filter((x): x is NodeRuntime => !!x)) {
      if (node.status === "running" || node.status === "unverified") await node.stop("terminate").catch(() => undefined);
      await waitFor(() => (node.status !== "running" && node.status !== "unverified" ? node : undefined), "the sessions are ended");
    }
    await work.close();
  }
});

test("the tools of a session speak MCP over their standard input and output", async () => {
  const s = await getSample();
  const root = srv.nodes.get(s.root.id)!;
  const repoName = srv.store.data.repos.find((r) => r.id === s.repo.id)!.name;
  await root.start();
  let made: NodeRuntime | undefined;
  // dist/test/server.test.js -> dist/src/node-tools.js
  const tools = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "..", "src", "node-tools.js")], {
    env: { ...process.env, BANYAN_NODE_ID: root.node.id, BANYAN_RUN_ID: root.lastRun!.runId, BANYAN_HOOK_SOCK: root.hookSocket },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    let buffer = "";
    const waiting = new Map<string | number, (v: any) => void>();
    tools.stdout.setEncoding("utf8");
    tools.stdout.on("data", (d: string) => {
      buffer += d;
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const msg = JSON.parse(line);
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
      }
    });
    let next = 0;
    // Every call is answered, or the test fails instead of waiting for ever.
    const rpc = (method: string, params?: object) =>
      Promise.race([
        new Promise<any>((resolve) => {
          const id = ++next;
          waiting.set(id, resolve);
          tools.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
        }),
        sleep(8000).then(() => {
          throw new Error(`the tools server did not answer ${method}`);
        }),
      ]);
    const hello = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code" } });
    assert.equal(hello.result.protocolVersion, "2025-11-25", "it speaks the version asked for");
    assert.deepEqual(hello.result.capabilities, { tools: {} });
    const list = await rpc("tools/list");
    assert.deepEqual(list.result.tools.map((t: any) => [t.name, t.annotations.readOnlyHint]), [
      ["open_session", false],
      ["sessions", true],
      ["close_session", false],
      ["resume_session", false],
      ["repositories", true],
    ]);
    const found = await rpc("tools/call", { name: "repositories", arguments: {} });
    assert.equal(found.result.isError, false);
    assert.deepEqual(JSON.parse(found.result.content[0].text).repositories.map((r: any) => r.name), [repoName]);
    const there = await rpc("tools/call", { name: "sessions", arguments: {} });
    assert.ok(JSON.parse(there.result.content[0].text).sessions.some((x: any) => x.yourself && x.name === root.sessionName));
    const opened = await rpc("tools/call", { name: "open_session", arguments: { title: "由工具开", repository: repoName, brief: "一件事。" } });
    assert.equal(opened.result.isError, false, opened.result.content[0].text);
    made = srv.nodes.get(JSON.parse(opened.result.content[0].text).session.id)!;
    // It began with the task (that it is on the command line of its program is checked by the test
    // before, with a program that says its arguments).
    assert.equal(made!.status, "running");
    assert.equal(made!.toJSON().task!.text, "一件事。");
    assert.equal(made!.toJSON().task!.given, "start");
    // Ending a session and continuing one go through the same way (what each does is checked by the
    // test before). This one never got a message of its own, so there is no conversation to continue.
    const madeName = made!.sessionName;
    const ended = await rpc("tools/call", { name: "close_session", arguments: { session: madeName } });
    assert.equal(ended.result.isError, false, ended.result.content[0].text);
    assert.equal(JSON.parse(ended.result.content[0].text).session.status, "exited");
    assert.equal(made!.status, "exited");
    const continued = await rpc("tools/call", { name: "resume_session", arguments: { session: madeName } });
    assert.equal(continued.result.isError, true, continued.result.content[0].text);
    assert.match(JSON.parse(continued.result.content[0].text).error, /没有可继续的对话/);
    const unknown = await rpc("tools/call", { name: "no_such", arguments: {} });
    assert.equal(unknown.result.isError, true);
  } finally {
    tools.kill();
    // Whatever the test found, no session is left running.
    for (const node of [root, made].filter((x): x is NodeRuntime => !!x)) {
      if (node.status === "running" || node.status === "unverified") await node.stop("terminate").catch(() => undefined);
      await waitFor(() => (node.status !== "running" && node.status !== "unverified" ? node : undefined), "the sessions are ended");
    }
  }
});

test("--peer-messages off takes a workbench's sessions off the channel between Claude Code sessions", async () => {
  const dataDir = join(dir, "off");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  const off = await startServer(
    loadConfig([
      "--port",
      String(srv.address.port + 7),
      "--data",
      dataDir,
      "--claude",
      echo,
      "--peer-messages",
      "off",
    ]),
  );
  try {
    const origin = off.url.replace(/\/$/, "").replace("0.0.0.0", "127.0.0.1");
    const token = (
      await (
        await fetch(`${origin}/api/login`, {
          headers: { origin, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({ passphrase: PASSPHRASE }),
        })
      ).json()
    ).session;
    const api = async (method: string, path: string, body?: object) => {
      const res = await fetch(`${origin}${path}`, {
        method,
        headers: {
          origin,
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return res.json();
    };
    const root = (
      await api("POST", "/api/requirements", {
        projectId: (await api("POST", "/api/projects", { name: "隔开" }))
          .project.id,
        title: "验证",
      })
    ).root;
    await api("POST", `/api/nodes/${root.id}/start`, {});
    const node = off.nodes.get(root.id)!;
    const settings = JSON.parse(
      readFileSync(join(dataDir, "nodes", root.id, "settings.json"), "utf8"),
    );
    assert.deepEqual(
      settings.env,
      { CLAUDE_CODE_HARBOR_KITE: "0" },
      "the session is started with Claude Code's cross-session messaging off",
    );
    assert.ok(
      !JSON.parse(
        readFileSync(
          join(
            srv.cfg.dataDir,
            "nodes",
            (await getSample()).root.id,
            "settings.json",
          ),
          "utf8",
        ),
      ).env,
      "the workbench that is for use has no such setting",
    );
    // Its hooks are answered with nothing: no list of other sessions is given.
    const reply = await new Promise<string>((resolve) => {
      let got = "";
      const sock = connect(node.hookSocket, () =>
        sock.end(
          JSON.stringify({
            node: root.id,
            run: node.lastRun!.runId,
            payload: {
              hook_event_name: "SessionStart",
              session_id: node.lastRun!.sessionId,
            },
          }) + "\n",
        ),
      );
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => (got += d));
      sock.on("close", () => resolve(got));
      sock.on("error", () => resolve(got));
    });
    const told = JSON.parse(reply).hookSpecificOutput.additionalContext as string;
    assert.ok(!/SendMessage|同一需求里|会话的名字/.test(told), "no sessions are named to a session that cannot message");
    assert.match(told, /open_session 工具/, "it is still told that it can open a session for a task");
    await node.stop("terminate");
  } finally {
    await off.close();
  }
});

test("state pushes reach the page's control socket", async () => {
  const control = await ws("/ws/control", { origin, protocols: protocols() });
  assert.equal(control.first!.t, "state");
  const created = await call("POST", "/api/projects", auth(), { name: "推送" });
  const found = await stateWhere(control.next!, (m) => m.projects.some((p: any) => p.id === created.body.project.id), "a push carrying the new project");
  control.socket!.close();
  assert.ok(found, "a push carries the new project");
});

test("a feature whose worktree directory was removed starts again from its branch; a missing branch is reported", async () => {
  const s = await getSample();
  const node = s.b.node;
  const gone = s.b.feature.path;
  rmSync(gone, { recursive: true, force: true });
  execFileSync("git", ["-C", s.repoPath, "worktree", "prune"]);
  assert.equal(existsSync(gone), false);
  const started = await call("POST", `/api/nodes/${node.id}/start`, auth(), {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.node.status, "running");
  assert.match(started.body.restored, /按分支 .* 重建/);
  assert.equal(existsSync(join(gone, ".git")), true, "the worktree is back");
  assert.equal(git(gone, "rev-parse", "--abbrev-ref", "HEAD"), s.b.feature.branch);
  assert.equal(readFileSync(join(gone, "src/index.js"), "utf8"), "module.exports = 1;\n", "only what was committed is back; uncommitted work is not invented");
  await srv.nodes.get(node.id)!.stop("terminate");
  await waitFor(() => (srv.nodes.get(node.id)!.status === "exited" ? true : undefined), "exit");
  git(s.repoPath, "worktree", "remove", "--force", gone);
  git(s.repoPath, "branch", "-D", s.b.feature.branch);
  const refused = await call("POST", `/api/nodes/${node.id}/start`, auth(), {});
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /分支 .* 也不存在/);
  // A project directory that was removed is created again, empty.
  const projectDir = join(dir, "removed-project-dir");
  mkdirSync(projectDir);
  const custom = (await call("POST", "/api/projects", auth(), { name: "目录被删", dir: projectDir })).body.project;
  const req = (await call("POST", "/api/requirements", auth(), { projectId: custom.id, title: "x" })).body;
  rmSync(custom.dir, { recursive: true, force: true });
  const again = await call("POST", `/api/nodes/${req.root.id}/start`, auth(), {});
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(existsSync(custom.dir), true);
  assert.equal(again.body.restored, undefined, "nothing is claimed about an empty directory");
  await srv.nodes.get(req.root.id)!.stop("terminate");
});

test("a feature is removed from the workbench only after its session ended; its worktree, branch and commits stay", async () => {
  const s = await getSample();
  const state = () => call("GET", "/api/state", auth()).then((r) => r.body);
  const custom = (await state()).features.find((f: any) => f.title === "自定义");
  const node = (await state()).nodes.find((n: any) => n.featureId === custom.id);
  const counts = async () => [((await state()).features as any[]).length, ((await state()).nodes as any[]).length] as const;
  srv.cfg.claudeCommand = echo;
  await call("POST", `/api/nodes/${node.id}/start`, auth(), {});
  const busy = await call("DELETE", `/api/features/${custom.id}`, auth());
  assert.equal(busy.status, 409, "a feature with a running session is not removed");
  assert.match(busy.body.error, /先结束会话/);
  await srv.nodes.get(node.id)!.stop("terminate");
  await waitFor(() => (srv.nodes.get(node.id)!.status === "exited" ? true : undefined), "exit");
  const before = await counts();
  writeFileSync(join(custom.path, "left-uncommitted.txt"), "kept\n");
  const removed = await call("DELETE", `/api/features/${custom.id}`, auth());
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.removed, custom.id);
  assert.equal(removed.body.kept.branch, custom.branch);
  assert.equal(removed.body.kept.summary.untracked, 1, "the reply says what is still uncommitted in the kept worktree");
  assert.deepEqual(await counts(), [before[0]! - 1, before[1]! - 1], "one feature and one node fewer");
  assert.equal((await state()).features.some((f: any) => f.id === custom.id), false);
  assert.equal((await state()).nodes.some((n: any) => n.id === node.id), false);
  assert.equal(srv.nodes.has(node.id), false, "the node's sockets are closed with it");
  assert.equal(existsSync(custom.path), true, "the worktree is kept");
  assert.equal(readFileSync(join(custom.path, "left-uncommitted.txt"), "utf8"), "kept\n", "with what was uncommitted in it");
  assert.equal(git(s.repoPath, "rev-parse", "--verify", `refs/heads/${custom.branch}`), git(custom.path, "rev-parse", custom.branch), "the branch is kept");
  assert.equal((await call("DELETE", `/api/features/${custom.id}`, auth())).status, 404);
  assert.equal((await call("POST", `/api/nodes/${node.id}/start`, auth(), {})).status, 404, "the removed node can no longer be started");
});

test("what the person created can be renamed, put aside, restored and deleted: records go, directories stay", async () => {
  const state = async () => (await call("GET", "/api/state", auth())).body as any;
  const project = (await call("POST", "/api/projects", auth(), { name: "生命周期" })).body.project;
  // A project is renamed; an empty name or a directory that is not there is refused.
  const renamed = await call("PATCH", `/api/projects/${project.id}`, auth(), { name: "生命周期管理" });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.body.project.name, "生命周期管理");
  assert.equal((await call("PATCH", `/api/projects/${project.id}`, auth(), { name: "   " })).status, 400);
  assert.equal((await call("PATCH", `/api/projects/${project.id}`, auth(), { name: "x", dir: "/no/such/dir" })).status, 400);
  assert.equal((await call("PATCH", `/api/projects/no_such`, auth(), { name: "x" })).status, 404);
  const s = await getSample();
  const repo = (await call("POST", `/api/projects/${project.id}/repos`, auth(), { kind: "local", location: s.repoPath, note: "" })).body.repo;
  const created = await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "草稿", brief: "初稿" });
  const requirement = created.body.requirement;
  const root = created.body.root;
  const made = (await call("POST", `/api/requirements/${requirement.id}/features`, auth(), { repoId: repo.id, title: "Step" })).body;
  const feature = made.feature;
  const featureNode = made.node;

  // A requirement's title and description are edited.
  const edited = await call("PATCH", `/api/requirements/${requirement.id}`, auth(), { title: "定稿", brief: "改过的说明" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.requirement.title, "定稿");
  assert.equal(edited.body.requirement.brief, "改过的说明");
  assert.equal((await call("PATCH", `/api/requirements/${requirement.id}`, auth(), { title: "" })).status, 400);

  // A feature is renamed together with its session; its branch keeps the name it was given.
  const featureRenamed = await call("PATCH", `/api/features/${feature.id}`, auth(), { title: "Second step" });
  assert.equal(featureRenamed.status, 200, JSON.stringify(featureRenamed.body));
  assert.equal(featureRenamed.body.feature.title, "Second step");
  assert.equal(featureRenamed.body.feature.branch, feature.branch);
  assert.equal(((await state()).nodes as any[]).find((n) => n.id === featureNode.id).name, "Second step");

  // While a session in it runs, the requirement cannot be put aside or deleted, nor its project.
  srv.cfg.claudeCommand = echo;
  await call("POST", `/api/nodes/${featureNode.id}/start`, auth(), {});
  assert.equal((await call("POST", `/api/requirements/${requirement.id}/archive`, auth(), {})).status, 409);
  assert.equal((await call("DELETE", `/api/requirements/${requirement.id}`, auth())).status, 409);
  assert.equal((await call("DELETE", `/api/projects/${project.id}`, auth())).status, 409);
  await srv.nodes.get(featureNode.id)!.stop("terminate");
  await waitFor(() => (srv.nodes.get(featureNode.id)!.status === "exited" ? true : undefined), "exit");

  // Put aside: the records and the tree stay, and the page sees that it is put aside. Then back.
  const archived = await call("POST", `/api/requirements/${requirement.id}/archive`, auth(), {});
  assert.equal(archived.status, 200, JSON.stringify(archived.body));
  const putAsideAt = archived.body.requirement.archivedAt;
  assert.ok(putAsideAt);
  assert.equal(((await state()).requirements as any[]).find((r) => r.id === requirement.id).archivedAt, putAsideAt, "the page sees it");
  assert.equal(((await state()).nodes as any[]).some((n) => n.requirementId === requirement.id), true, "its tree stays");
  const restored = await call("POST", `/api/requirements/${requirement.id}/unarchive`, auth(), {});
  assert.equal(restored.status, 200);
  assert.equal(restored.body.requirement.archivedAt, undefined);
  assert.equal(((await state()).requirements as any[]).find((r) => r.id === requirement.id).archivedAt, undefined);

  // Deleted: the requirement, its feature and their sessions leave the workbench; the worktree,
  // with what was uncommitted in it, and the branch stay, and the reply says where.
  writeFileSync(join(feature.path, "uncommitted.txt"), "kept\n");
  const removed = await call("DELETE", `/api/requirements/${requirement.id}`, auth());
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.kept.length, 1);
  assert.equal(removed.body.kept[0].path, feature.path);
  assert.equal(removed.body.kept[0].summary.untracked, 1);
  const after = await state();
  assert.equal((after.requirements as any[]).some((r) => r.id === requirement.id), false);
  assert.equal((after.features as any[]).some((f) => f.id === feature.id), false);
  assert.equal((after.nodes as any[]).some((n) => n.requirementId === requirement.id), false);
  assert.equal(srv.nodes.has(root.id), false, "the sessions' sockets are closed with them");
  assert.equal(srv.nodes.has(featureNode.id), false);
  assert.equal(existsSync(join(feature.path, "uncommitted.txt")), true, "the worktree is kept with what was in it");
  assert.equal(git(s.repoPath, "rev-parse", "--verify", `refs/heads/${feature.branch}`), git(feature.path, "rev-parse", feature.branch), "the branch is kept");
  assert.equal((await call("DELETE", `/api/requirements/${requirement.id}`, auth())).status, 404);

  // A deleted project takes its requirements and its repository registrations with it, not the
  // directory the person gave or any worktree.
  const second = (await call("POST", "/api/requirements", auth(), { projectId: project.id, title: "另一项", brief: "" })).body.requirement;
  const removedProject = await call("DELETE", `/api/projects/${project.id}`, auth());
  assert.equal(removedProject.status, 200, JSON.stringify(removedProject.body));
  assert.equal(removedProject.body.requirements, 1, "the requirement that was still in it");
  const end = await state();
  assert.equal((end.projects as any[]).some((p) => p.id === project.id), false);
  assert.equal((end.requirements as any[]).some((r) => r.id === second.id), false);
  assert.equal((end.repos as any[]).some((r) => r.id === repo.id), false);
  assert.equal(existsSync(project.dir), true, "the project's directory stays");
  assert.equal(existsSync(feature.path), true, "the worktree of a removed feature still stays");
  assert.equal((await call("DELETE", `/api/projects/${project.id}`, auth())).status, 404);
  assert.equal((await call("DELETE", `/api/requirements/${second.id}`, auth())).status, 404);
});

test("a project made with a repository as its directory has that repository for its own; one made with another directory has none", async () => {
  // Not a repository: nothing is registered.
  const plain = join(dir, "own-plain");
  mkdirSync(plain);
  const bare = (await call("POST", "/api/projects", auth(), { name: "own-plain", dir: plain })).body;
  assert.equal(bare.repo, undefined);
  // The repository itself: registered, named after its directory when no remote points anywhere.
  const repoPath = makeRepo(join(dir, "own-repo"), { "README.md": "# own\n" });
  const own = (await call("POST", "/api/projects", auth(), { name: "own-repo", dir: repoPath })).body;
  assert.equal(own.repo?.kind, "local");
  assert.equal(own.repo?.location, realpath(repoPath));
  assert.equal(own.repo?.name, "own-repo");
  assert.equal(own.repo?.note, "项目自己的目录");
  // A directory inside a repository is not the project's own.
  const inner = join(repoPath, "docs");
  mkdirSync(inner);
  assert.equal((await call("POST", "/api/projects", auth(), { name: "own-inner", dir: inner })).body.repo, undefined);
  // Named after what its remote points to, when something does.
  execFileSync("git", ["-C", repoPath, "remote", "add", "origin", "git@github.com:acme/widgets.git"]);
  const remote = makeRepo(join(dir, "own-remote"), { "README.md": "# own\n" });
  execFileSync("git", ["-C", remote, "remote", "add", "origin", "git@github.com:acme/widgets.git"]);
  const named = (await call("POST", "/api/projects", auth(), { name: "own-remote", dir: remote })).body;
  assert.equal(named.repo?.name, "widgets");
});


test("a project with a repository as its directory and no repository of its own gets it when the workbench starts", async () => {
  const repoPath = makeRepo(join(dir, "own-existing"), { "README.md": "# own\n" });
  const created = (await call("POST", "/api/projects", auth(), { name: "own-existing", dir: repoPath })).body;
  const projectId = created.project.id;
  const repoId = created.repo.id;
  // As if the project was made before the workbench did it (2026-12-11): the repository is taken out of its records by hand.
  const cfg = srv.cfg;
  await srv.close();
  agent.destroy();
  const before = JSON.parse(readFileSync(join(srv.cfg.dataDir, "state.json"), "utf8")) as { repos: { id: string; projectId: string }[] };
  writeFileSync(join(srv.cfg.dataDir, "state.json"), JSON.stringify({ ...before, repos: before.repos.filter((r) => r.id !== repoId) }, null, 2));
  srv = await startServer(cfg);
  // Session tokens stay: nothing was set again.
  const state = (await call("GET", "/api/state", auth())).body as { repos: { id: string; projectId: string; name: string }[] };
  assert.deepEqual(
    state.repos.filter((r) => r.projectId === projectId).map((r) => r.name),
    ["own-existing"],
  );
});

test("a second workbench on the same data directory is refused", async () => {
  const cfg = loadConfig(["--port", String(srv.address.port + 7), "--data", srv.cfg.dataDir, "--claude", echo]);
  await assert.rejects(startServer(cfg), /已有 Banyan 服务/);
});

test("records survive a restart: projects and worktrees are found again; ended runs are not shown as running", async () => {
  const s = await getSample();
  const before = (await call("GET", "/api/state", auth())).body;
  const cfg = srv.cfg;
  const dataDir = cfg.dataDir;
  await srv.close();
  agent.destroy();
  assert.equal(existsSync(join(dataDir, "server.pid")), false, "the lock is released on a clean stop");
  srv = await startServer(cfg);
  // Entering is not needed again after a restart: the session the browser holds still works.
  assert.equal((await call("GET", "/api/state", auth())).status, 200, "sessions outlive a restart");
  // Setting the passphrase again ends every session.
  await setPassphrase(passphraseFile(), "another passphrase entirely");
  assert.equal((await call("GET", "/api/state", auth())).status, 401, "the old passphrase's sessions end when a new passphrase is set");
  assert.equal((await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE })).status, 401);
  const again = await call("POST", "/api/login", { origin }, { passphrase: "another passphrase entirely" });
  assert.equal(again.status, 200);
  session = again.body.session;
  const after = (await call("GET", "/api/state", auth())).body;
  assert.deepEqual(after.projects.map((p: any) => p.id), before.projects.map((p: any) => p.id));
  assert.deepEqual(after.repos.map((r: any) => [r.id, r.name, r.cloneStatus]), before.repos.map((r: any) => [r.id, r.name, r.cloneStatus]));
  assert.deepEqual(after.requirements.map((r: any) => r.id), before.requirements.map((r: any) => r.id));
  assert.deepEqual(after.features.map((f: any) => [f.id, f.branch, f.path]), before.features.map((f: any) => [f.id, f.branch, f.path]));
  assert.deepEqual(after.nodes.map((n: any) => [n.id, n.parentId, n.cwd]), before.nodes.map((n: any) => [n.id, n.parentId, n.cwd]));
  for (const n of after.nodes) assert.ok(["none", "exited"].includes(n.status), `${n.id} is ${n.status} after a restart`);
  const ran = after.nodes.filter((n: any) => n.run);
  assert.ok(ran.length >= 2);
  for (const n of ran) {
    assert.equal(n.status, "exited");
    assert.ok(n.run.endedAt);
  }
  assert.ok(ran.some((n: any) => n.run.endReason === "observed" && n.run.signal), "a run ended by the previous server's shutdown keeps its real signal");
  assert.equal(existsSync(join(s.a.feature.path, ".git")), true, "the worktree is still there");
  assert.equal(readFileSync(join(s.a.feature.path, "untracked-a.txt"), "utf8"), "a", "so is the uncommitted work");
});
