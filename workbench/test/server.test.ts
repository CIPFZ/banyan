// Workbench tests with a stand-in node command (a shell script, not Claude Code). They cover the
// new model's server behaviour: requirements and leads, sessions and worktrees, tools and
// permissions, the message ledger, and handoff.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Agent, request } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { connect } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer, type Running } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { NodeRuntime } from "../src/nodes.js";
import { setPassphrase } from "../src/passphrase.js";

let srv: Running;
let base: string;
let origin: string;
let session = "";
let dir: string;
let echo: string;

const PASSPHRASE = "correct horse battery staple";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const commit = (cwd: string, msg: string) => {
  git(cwd, "add", "-A");
  execFileSync("git", ["-C", cwd, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", msg]);
};
const makeRepo = (path: string, files: Record<string, string> = { "README.md": "# sample\n" }): string => {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), content);
  }
  git(path, "add", "-A");
  commit(path, "initial");
  return path;
};
const agent = new Agent({ keepAlive: true });
function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers = { "content-length": String(Buffer.byteLength(payload)), ...headers };
    const r = request({ host: "127.0.0.1", port: srv.address.port, method, path, headers, agent }, (res) => {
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
const api = async (method: string, path: string, body?: unknown) => {
  const r = await call(method, path, auth(), body);
  if (r.status >= 400) throw new Error(`${method} ${path} -> ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
async function waitFor<T>(read: () => T | undefined | null | false, what: string, ms = 15_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(30);
  }
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "banyan-new-test-"));
  echo = join(dir, "stand-in-node.sh");
  writeFileSync(echo, "#!/bin/sh\nexec cat\n");
  chmodSync(echo, 0o755);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const dataDir = join(dir, "data");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  srv = await startServer(loadConfig(["--port", String(port), "--data", dataDir, "--claude", echo, "--listen", "127.0.0.1"]));
  base = `http://127.0.0.1:${port}`;
  origin = base;
  const login = await call("POST", "/api/login", { origin }, { passphrase: PASSPHRASE });
  assert.equal(login.status, 200);
  session = login.body.session;
});

after(async () => {
  await srv.close();
  // tmux holds the sessions by default: the tmux servers the tests started are ended too.
  for (const sock of execFileSync("find", [dir, "-name", "tmux.sock"], { encoding: "utf8" }).split("\n").filter(Boolean)) {
    try {
      execFileSync("tmux", ["-S", sock, "kill-server"], { stdio: "ignore" });
    } catch {
      /* none left */
    }
  }
});

async function freshWorkflow(name = "需求") {
  const repoPath = makeRepo(join(dir, `${name}-repo-${Math.random().toString(36).slice(2, 7)}`), { "README.md": "# backend\n" });
  const project = (await api("POST", "/api/projects", { name })).project;
  const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: repoPath, note: "" })).repo;
  const created = await api("POST", "/api/requirements", { projectId: project.id, title: name, brief: "一个测试需求" });
  const root = srv.nodes.get(created.root.id)!;
  return { project, repo, requirement: created.requirement, root };
}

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

const hookReply = (node: NodeRuntime, payload: object) =>
  new Promise<string>((resolve) => {
    let reply = "";
    const sock = connect(node.hookSocket, () => sock.end(JSON.stringify({ node: node.node.id, run: node.lastRun!.runId, payload }) + "\n"));
    sock.setEncoding("utf8");
    sock.on("data", (d: string) => (reply += d));
    sock.on("close", () => resolve(reply));
    sock.on("error", () => resolve(reply));
  });

const hook = (node: NodeRuntime, event: string, extra: Record<string, unknown> = {}) =>
  hookReply(node, { hook_event_name: event, session_id: node.lastRun!.sessionId, ...extra });

const stopAll = async (...list: (NodeRuntime | undefined)[]) => {
  for (const n of list) {
    if (!n) continue;
    if (n.status === "running" || n.status === "unverified") await n.stop("terminate").catch(() => undefined);
    await waitFor(() => (n.status !== "running" && n.status !== "unverified" ? n : undefined), "a session to end");
  }
};

test("access is refused without a session; a requirement creates a lead record that starts on demand", async () => {
  assert.equal((await call("GET", "/api/state")).status, 401);
  const repoPath = makeRepo(join(dir, "lead-repo"), { "README.md": "# lead\n" });
  const project = (await api("POST", "/api/projects", { name: "负责人" })).project;
  const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: repoPath, note: "" })).repo;
  assert.equal(repo.name, "lead-repo");
  const created = await api("POST", "/api/requirements", { projectId: project.id, title: "第一需求", brief: "说明" });
  const root = srv.nodes.get(created.root.id)!;
  assert.equal(root.node.entry, true);
  assert.equal(root.node.openerId, null);
  assert.equal(root.status, "none");
  assert.equal(root.node.cwd, project.dir);
  const state = await api("GET", "/api/state");
  assert.equal(state.nodes.find((n: any) => n.id === root.node.id).status, "none");
  await api("POST", `/api/nodes/${root.node.id}/start`, {});
  assert.equal(root.status, "running");
  await stopAll(root);
});

test("open_session creates a worktree session with a brief and default/explicit base; settings preauthorize tools and register PreCompact", async () => {
  const { repo, root } = await freshWorkflow("开会话");
  await root.start();
  let child: NodeRuntime | undefined;
  let grandchild: NodeRuntime | undefined;
  let explicit: NodeRuntime | undefined;
  try {
    const firstBase = git(repo.location, "rev-parse", "HEAD");
    const brief = "在 README 里加一行，完成后向开启者报告。";
    const opened = await askAs(root, "open-session", { title: "实现一", repository: repo.name, brief });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    child = srv.nodes.get(opened.session.id)!;
    assert.equal(child.node.openerId, root.node.id);
    assert.equal(child.node.repoId, repo.id);
    assert.equal(child.node.brief, brief);
    assert.match(child.node.branch!, /^banyan\//);
    assert.equal(child.node.baseCommit, firstBase, "default base is the repository HEAD when the opener has no worktree");
    assert.ok(existsSync(child.node.cwd), "the worktree exists");
    assert.equal(child.status, "running");
    const settings = JSON.parse(readFileSync(join(srv.cfg.dataDir, "nodes", child.node.id, "settings.json"), "utf8"));
    assert.ok(settings.permissions.allow.includes("mcp__banyan__open_session"));
    assert.ok(settings.hooks.PreCompact, "PreCompact is registered");
    await hook(child, "PreCompact");
    assert.equal(child.node.compacts, 1);

    // A commit in the child worktree becomes the default base for its own child.
    writeFileSync(join(child.node.cwd, "new.txt"), "hello\n");
    commit(child.node.cwd, "work in child");
    // Not committed: it stays in the opener's directory.
    writeFileSync(join(child.node.cwd, "draft.txt"), "not committed\n");
    const secondBase = git(child.node.cwd, "rev-parse", "HEAD");
    assert.notEqual(secondBase, firstBase);
    const nested = await askAs(child, "open-session", { title: "实现二", repository: repo.name, brief: "子任务" });
    assert.equal(nested.ok, true, JSON.stringify(nested));
    grandchild = srv.nodes.get(nested.session.id)!;
    assert.ok(existsSync(join(grandchild.node.cwd, "new.txt")), "what the opener committed is there");
    assert.ok(!existsSync(join(grandchild.node.cwd, "draft.txt")), "what it did not commit is not");
    assert.equal(grandchild.node.baseCommit, secondBase, "default base follows the opener's current commit");
    assert.equal(grandchild.node.openerId, child.node.id);
    const pinned = await askAs(child, "open-session", { title: "验证", repository: repo.name, brief: "固定旧提交", base: firstBase });
    assert.equal(pinned.ok, true, JSON.stringify(pinned));
    explicit = srv.nodes.get(pinned.session.id)!;
    assert.equal(explicit.node.baseCommit, firstBase, "explicit base is honoured");
  } finally {
    await stopAll(explicit, grandchild, child, root);
  }
});

test("a repository's setup command runs in a new worktree before the session starts, and the session is told how it went", async () => {
  const { repo, root } = await freshWorkflow("准备");
  await root.start();
  const made: NodeRuntime[] = [];
  try {
    // It succeeds: the worktree has what it made before the session starts.
    await api("PATCH", `/api/repos/${repo.id}`, { name: repo.name, note: "", setup: "sleep 0.5; echo prepared > prepared.txt" });
    const ok = await askAs(root, "open-session", { title: "准备成功", repository: repo.name, brief: "开始" });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.match(ok.told, /准备命令/, "the opener is told the session starts after the setup");
    const a = srv.nodes.get(ok.session.id)!;
    made.push(a);
    assert.equal(a.node.setup?.status, "running");
    assert.equal(a.status, "none", "not started while the setup runs");
    await waitFor(() => (a.status === "running" ? true : undefined), "the session to start after its setup");
    assert.equal(a.node.setup?.status, "ok");
    assert.ok(existsSync(join(a.node.cwd, "prepared.txt")), "the setup ran in the worktree");
    const told = JSON.parse(await hook(a, "SessionStart")).hookSpecificOutput.additionalContext as string;
    assert.match(told, /准备命令 `sleep 0.5; echo prepared > prepared.txt`，成功了/);

    // It fails: the session still starts, and is told where the output is.
    await api("PATCH", `/api/repos/${repo.id}`, { name: repo.name, note: "", setup: "echo broken >&2; exit 3" });
    const bad = await askAs(root, "open-session", { title: "准备失败", repository: repo.name, brief: "开始" });
    const b = srv.nodes.get(bad.session.id)!;
    made.push(b);
    await waitFor(() => (b.status === "running" ? true : undefined), "the session to start after a failed setup");
    assert.deepEqual([b.node.setup?.status, b.node.setup?.exitCode], ["failed", 3]);
    assert.match(readFileSync(b.node.setup!.log, "utf8"), /broken/);
    const toldBad = JSON.parse(await hook(b, "SessionStart")).hookSpecificOutput.additionalContext as string;
    assert.match(toldBad, /失败了（退出码 3）/);

    // A session made from the page without a brief: starting it waits for its setup.
    await api("PATCH", `/api/repos/${repo.id}`, { name: repo.name, note: "", setup: "sleep 0.5; echo later > later.txt" });
    const fromPage = (await api("POST", `/api/requirements/${root.node.requirementId}/sessions`, { title: "人开的", repoId: repo.id })).node;
    const c = srv.nodes.get(fromPage.id)!;
    made.push(c);
    await api("POST", `/api/nodes/${c.node.id}/start`, {});
    assert.ok(existsSync(join(c.node.cwd, "later.txt")), "the setup had finished when the session started");
    assert.equal(c.node.setup?.status, "ok");
    // A repository without one: nothing runs.
    await api("PATCH", `/api/repos/${repo.id}`, { name: repo.name, note: "", setup: "" });
    const none = await askAs(root, "open-session", { title: "不准备", repository: repo.name, brief: "开始" });
    const d = srv.nodes.get(none.session.id)!;
    made.push(d);
    assert.equal(d.node.setup ?? null, null);
    assert.equal(d.status, "running");
  } finally {
    await stopAll(...made, root);
  }
});

test("what a session made is in the state and in sessions: its commits since its base and its uncommitted files", async () => {
  const { repo, root } = await freshWorkflow("成果");
  await root.start();
  let child: NodeRuntime | undefined;
  try {
    const opened = await askAs(root, "open-session", { title: "做事", repository: repo.name, brief: "提交一次" });
    child = srv.nodes.get(opened.session.id)!;
    const workOf = async () => (await api("GET", "/api/state")).nodes.find((n: any) => n.id === child!.node.id)?.work;
    // A new session has nothing yet.
    const first = await (async () => {
      for (let i = 0; i < 100; i++) {
        const w = await workOf();
        if (w) return w;
        await sleep(50);
      }
      return null;
    })();
    assert.deepEqual(first && { ahead: first.ahead, commits: first.commits.length, uncommitted: first.uncommitted.length }, { ahead: 0, commits: 0, uncommitted: 0 });
    const sessionsWork = async (n: NodeRuntime) => (await askAs(root, "sessions")).sessions.find((s: any) => s.id === n.node.id);
    assert.deepEqual((await sessionsWork(child)).work, { ahead: 0, lastCommit: null, uncommitted: 0 }, "sessions shows a new session has made nothing");

    writeFileSync(join(child.node.cwd, "a.txt"), "a\n");
    commit(child.node.cwd, "add a");
    writeFileSync(join(child.node.cwd, "b.txt"), "b\n");
    commit(child.node.cwd, "add b");
    writeFileSync(join(child.node.cwd, "dirty.txt"), "x\n");
    // The turn ends: the workbench reads the worktree again.
    await hook(child, "Stop");
    let read: any = null;
    for (let i = 0; i < 100 && !(read?.ahead === 2); i++) {
      read = await workOf();
      await sleep(50);
    }
    assert.equal(read.ahead, 2);
    assert.deepEqual(read.commits.map((c: any) => c.subject), ["add b", "add a"], "newest first, with their subjects");
    assert.equal(read.commits[0].hash, git(child.node.cwd, "rev-parse", "HEAD"));
    assert.deepEqual(read.uncommitted, ["?? dirty.txt"]);
    // The lead has no branch, so nothing is read for it.
    assert.equal((await api("GET", "/api/state")).nodes.find((n: any) => n.id === root.node.id).work, null);
    // The sessions tool tells the same: how many commits, the newest one's short hash and subject, how many files are not committed.
    const head = git(child.node.cwd, "rev-parse", "HEAD");
    writeFileSync(join(child.node.cwd, "README.md"), "# changed\n");
    await hook(child, "Stop");
    let listed: any = null;
    for (let i = 0; i < 100 && !(listed?.work?.uncommitted === 2); i++) {
      listed = await sessionsWork(child);
      await sleep(50);
    }
    assert.deepEqual(listed.work, { ahead: 2, lastCommit: { hash: head.slice(0, 8), subject: "add b" }, uncommitted: 2 });
    assert.ok(!("work" in (await sessionsWork(root))), "a session without a branch has no work in sessions");
  } finally {
    await stopAll(child, root);
  }
});

test("close/resume permissions use descendants; closing does not end descendants and reports them and uncommitted work", async () => {
  const { repo, root } = await freshWorkflow("权限");
  await root.start();
  let a: NodeRuntime | undefined;
  let b: NodeRuntime | undefined;
  let c: NodeRuntime | undefined;
  try {
    const madeA = await askAs(root, "open-session", { title: "A", repository: repo.name, brief: "做 A" });
    a = srv.nodes.get(madeA.session.id)!;
    const madeB = await askAs(a, "open-session", { title: "B", repository: repo.name, brief: "做 B" });
    b = srv.nodes.get(madeB.session.id)!;
    const madeC = await askAs(root, "open-session", { title: "C", repository: repo.name, brief: "做 C" });
    c = srv.nodes.get(madeC.session.id)!;
    await hook(b, "UserPromptSubmit", { prompt: "你好" });
    assert.ok(b.lastRun!.prompts >= 1);

    // A can end and continue its own child B.
    const closedB = await askAs(a, "close-session", { session: b.sessionName });
    assert.equal(closedB.ok, true, JSON.stringify(closedB));
    assert.equal(b.status, "exited");
    const resumedB = await askAs(a, "resume-session", { session: b.sessionName });
    assert.equal(resumedB.ok, true, JSON.stringify(resumedB));
    assert.equal(b.status, "running");

    // Not self, not ancestors, not siblings.
    assert.equal((await askAs(root, "close-session", { session: root.sessionName })).ok, false);
    assert.equal((await askAs(a, "close-session", { session: root.sessionName })).ok, false);
    assert.equal((await askAs(a, "close-session", { session: c.sessionName })).ok, false);

    // Root closes A: A has a running descendant B and an uncommitted file.
    writeFileSync(join(a.node.cwd, "dirty.txt"), "x\n");
    const closedA = await askAs(root, "close-session", { session: a.sessionName });
    assert.equal(closedA.ok, true, JSON.stringify(closedA));
    assert.equal(a.status, "exited");
    assert.ok(closedA.descendants.some((d: any) => d.name === b!.sessionName), "running descendants are reported");
    assert.ok(closedA.uncommitted.includes("dirty.txt"), "uncommitted files are reported");
    assert.equal(b.status, "running", "closing A did not end B");

    // Root can still end B, a descendant through A.
    const closedBByRoot = await askAs(root, "close-session", { session: b.sessionName });
    assert.equal(closedBByRoot.ok, true, JSON.stringify(closedBByRoot));
    assert.equal(b.status, "exited");

    // A person can end any session from the page.
    await api("POST", `/api/nodes/${c.node.id}/stop`, { method: "terminate" });
    await waitFor(() => (c!.status !== "running" ? true : undefined), "human stop");
  } finally {
    await stopAll(c, b, a, root);
  }
});

test("messages from SendMessage are kept; a message to an ended session is pending and delivered when it resumes", async () => {
  const { root } = await freshWorkflow("消息");
  await root.start();
  let child: NodeRuntime | undefined;
  try {
    const opened = await askAs(root, "open-session", { title: "收件人", brief: "只回复已启动" });
    child = srv.nodes.get(opened.session.id)!;
    await hook(child, "UserPromptSubmit", { prompt: "开始" });
    await askAs(root, "close-session", { session: child.sessionName });
    assert.equal(child.status, "exited");

    // Claude Code reports SendMessage failure through PostToolUse with success:false.
    await hook(root, "PostToolUse", {
      tool_name: "SendMessage",
      tool_input: { to: child.sessionName, message: "你不在时的消息" },
      tool_response: { success: false },
    });
    const pending = srv.store.data.messages.find((m) => m.text === "你不在时的消息")!;
    assert.equal(pending.status, "pending");
    assert.equal(pending.to, child.node.id);
    assert.equal(pending.from, root.node.id);

    // Another session sees none of the messages between these two.
    const third = srv.nodes.get((await askAs(root, "open-session", { title: "旁观", brief: "旁观" })).session.id)!;
    const seenByThird = await askAs(third, "messages", { limit: 50 });
    assert.equal(seenByThird.ok, true);
    assert.ok(!seenByThird.messages.some((m: any) => m.text === "你不在时的消息"), "messages are only of their sender and receiver");
    await stopAll(third);
    const listedByRoot = await askAs(root, "messages", { limit: 10 });
    assert.ok(listedByRoot.messages.some((m: any) => m.text === "你不在时的消息" && m.status === "pending"));

    const resumed = await askAs(root, "resume-session", { session: child.sessionName });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    assert.equal(child.status, "running");
    const reply = await hook(child, "SessionStart");
    const context = JSON.parse(reply).hookSpecificOutput.additionalContext as string;
    assert.match(context, /你不在时的消息/);
    const delivered = srv.store.data.messages.find((m) => m.text === "你不在时的消息")!;
    assert.equal(delivered.status, "delivered");
    assert.ok(delivered.deliveredAt);
    // Not delivered twice: another start has nothing pending to hand over.
    const again = await hook(child, "SessionStart");
    assert.ok(!again.includes("你不在时的消息"));
  } finally {
    await stopAll(child, root);
  }
});

test("handoff_session replaces the lead, inherits descendants and aliases, and only the lead may call it", async () => {
  const { requirement, root } = await freshWorkflow("接替");
  await root.start();
  let child: NodeRuntime | undefined;
  let lead: NodeRuntime | undefined;
  try {
    const opened = await askAs(root, "open-session", { title: "成员", brief: "做事" });
    child = srv.nodes.get(opened.session.id)!;
    // A non-lead cannot hand itself off.
    const refused = await askAs(child, "handoff-session", { summary: "不能" });
    assert.equal(refused.ok, false);
    // A message to the old lead is recorded before the handoff.
    await hook(child, "PostToolUse", {
      tool_name: "SendMessage",
      tool_input: { to: root.sessionName, message: "给旧负责人的报告" },
      tool_response: { success: true },
    });
    const oldName = root.sessionName;
    const oldId = root.node.id;
    const done = await askAs(root, "handoff-session", { summary: "需求目标、进展、下一步。" });
    assert.equal(done.ok, true, JSON.stringify(done));
    lead = srv.nodes.get(done.session.id)!;
    assert.equal(lead.node.entry, true);
    assert.equal(lead.node.succeedsId, oldId);
    assert.equal(root.node.replacedBy, lead.node.id);
    assert.equal(requirement.id, srv.store.requirement(requirement.id)!.id);
    assert.equal(srv.store.requirement(requirement.id)!.leadId, lead.node.id);
    assert.equal(lead.node.brief, "需求目标、进展、下一步。");
    await waitFor(() => (root.status !== "running" ? true : undefined), "old lead to end");
    // The old message thread now belongs to the new lead.
    assert.ok(srv.store.messagesFor(lead.node.id).some((m) => m.text === "给旧负责人的报告"));
    // Sending to the old name fails and becomes a pending message for the new lead.
    await hook(child, "PostToolUse", {
      tool_name: "SendMessage",
      tool_input: { to: oldName, message: "发给旧名字的消息" },
      tool_response: { success: false },
    });
    const pending = srv.store.data.messages.find((m) => m.text === "发给旧名字的消息")!;
    assert.equal(pending.status, "pending");
    assert.equal(pending.to, lead.node.id);
    const ctx = JSON.parse(await hook(lead, "UserPromptSubmit", { prompt: "继续" })).hookSpecificOutput.additionalContext as string;
    assert.match(ctx, /发给旧名字的消息/);
    assert.equal(srv.store.data.messages.find((m) => m.text === "发给旧名字的消息")!.status, "delivered");
    // The new lead inherits management of the old lead's children.
    const closed = await askAs(lead, "close-session", { session: child.sessionName });
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal(child.status, "exited");
  } finally {
    await stopAll(lead, child, root);
  }
});

test("the folder trust prompt is answered with Enter only while Yes is selected, also when a person presses keys too", async () => {
  // A stand-in for Claude Code's trust question: Down moves the selection, Enter takes it.
  const trustStandIn = join(dir, "stand-in-trust.mjs");
  writeFileSync(
    trustStandIn,
    `#!/usr/bin/env node
let sel = 0;
const draw = () => process.stdout.write("\\x1b[2J\\x1b[HAccessing workspace:\\r\\nQuick safety check: Is this a project you created or one you trust?\\r\\n" + (sel === 0 ? "❯ No, exit\\r\\n  Yes, I trust this folder" : "  No, exit\\r\\n❯ Yes, I trust this folder") + "\\r\\nEnter to confirm · Esc to cancel\\r\\n");
process.stdin.setRawMode(true);
draw();
process.stdin.on("data", (d) => {
  const s = d.toString();
  if (s.includes("\\x1b[B")) { sel = 1 - sel; draw(); }
  if (s.includes("\\r")) {
    if (sel === 1) { process.stdout.write("\\x1b[2J\\x1b[HTRUSTED\\r\\n"); process.stdin.removeAllListeners("data"); process.stdin.on("data", () => {}); }
    else { process.stdout.write("EXITED\\r\\n"); process.exit(1); }
  }
});
`,
  );
  chmodSync(trustStandIn, 0o755);
  const dataDir = join(dir, "trust-data");
  const work = await startServer(loadConfig(["--port", String(srv.address.port + 11), "--data", dataDir, "--claude", trustStandIn, "--listen", "127.0.0.1"]));
  const nodes: NodeRuntime[] = [];
  try {
    for (const personToo of [false, true]) {
      const projDir = mkdtempSync(join(tmpdir(), "banyan-trust-"));
      const p = { id: "p_trust" + (personToo ? "b" : "a"), name: "信任", dir: projDir, createdAt: new Date().toISOString() };
      work.store.data.projects.push(p);
      work.store.data.requirements.push({ id: `q_trust${personToo ? "b" : "a"}`, projectId: p.id, title: "信任", brief: "", createdAt: p.createdAt, leadId: `n_trust${personToo ? "b" : "a"}` });
      const node = {
        id: `n_trust${personToo ? "b" : "a"}`,
        requirementId: `q_trust${personToo ? "b" : "a"}`,
        name: "负责人",
        kind: "project" as const,
        entry: true,
        openerId: null,
        repoId: null,
        cwd: projDir,
        branch: null,
        baseCommit: null,
        brief: null,
        succeedsId: null,
        replacedBy: null,
        compacts: 0,
        createdAt: p.createdAt,
      };
      work.store.data.nodes.push(node);
      const rt = new NodeRuntime(node, work.cfg, new (await import("../src/holders.js")).DirectHolder(), work.store, { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, names: [] }, () => undefined);
      await rt.listen();
      nodes.push(rt);
      await rt.start();
      await waitFor(() => (rt.snapshot().includes("Yes, I trust this folder") ? true : undefined), "the trust prompt");
      // A person presses Down at the same moment the workbench is about to answer.
      if (personToo) rt.input("\x1b[B");
      await waitFor(() => (rt.snapshot().includes("TRUSTED") || rt.snapshot().includes("EXITED") || rt.status === "exited" ? true : undefined), "an answer");
      assert.ok(rt.snapshot().includes("TRUSTED"), `the folder is trusted${personToo ? " even with the person's key" : ""}`);
      assert.equal(rt.status, "running");
    }
  } finally {
    for (const rt of nodes) {
      if (rt.status === "running") await rt.stop("terminate").catch(() => undefined);
      await waitFor(() => (rt.status !== "running" ? true : undefined), "the stand-in to end");
      rt.close();
    }
    await work.close();
  }
});

test("every session is started with bypassed permissions, and another permission mode is refused", async () => {
  assert.throws(() => loadConfig(["--claude", echo, "--permission-mode", "default"]), /bypassPermissions/);
  // A stand-in that says what it was started with.
  const saysArgs = join(dir, "stand-in-says-args.sh");
  writeFileSync(saysArgs, '#!/bin/sh\nfor a in "$@"; do printf "arg:%s\\n" "$a"; done\nexec cat\n');
  chmodSync(saysArgs, 0o755);
  const work = await startServer(loadConfig(["--port", String(srv.address.port + 13), "--data", join(dir, "bypass-data"), "--claude", saysArgs, "--listen", "127.0.0.1"]));
  try {
    const projDir = mkdtempSync(join(tmpdir(), "banyan-bypass-"));
    const now = new Date().toISOString();
    work.store.data.projects.push({ id: "p_bypass", name: "bypass", dir: projDir, createdAt: now });
    work.store.data.requirements.push({ id: "q_bypass", projectId: "p_bypass", title: "bypass", brief: "", createdAt: now, leadId: "n_bypass" });
    const node = { id: "n_bypass", requirementId: "q_bypass", name: "负责人", kind: "project" as const, entry: true, openerId: null, repoId: null, cwd: projDir, branch: null, baseCommit: null, brief: null, succeedsId: null, replacedBy: null, compacts: 0, createdAt: now };
    work.store.data.nodes.push(node);
    const rt = new NodeRuntime(node, work.cfg, new (await import("../src/holders.js")).DirectHolder(), work.store, { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, names: [] }, () => undefined);
    await rt.listen();
    try {
      await rt.start();
      await waitFor(() => (rt.snapshot().includes("arg:--session-id") ? true : undefined), "the stand-in's arguments");
      // The serialized screen carries cursor movements; only the text matters here.
      const said = rt.snapshot().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "\n").split("\n").map((l) => l.trim());
      const at = said.indexOf("arg:--permission-mode");
      assert.ok(at >= 0, "the session is given a permission mode");
      assert.equal(said[at + 1], "arg:bypassPermissions");
    } finally {
      if (rt.status === "running") await rt.stop("terminate").catch(() => undefined);
      await waitFor(() => (rt.status !== "running" ? true : undefined), "the stand-in to end");
      rt.close();
    }
  } finally {
    await work.close();
  }
});

test("with --holder tmux a session outlives the workbench: the same process is held again after a restart", async () => {
  const dataDir = join(dir, "tmux-data");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  const port = srv.address.port + 15;
  const args = ["--port", String(port), "--data", dataDir, "--claude", echo, "--listen", "127.0.0.1", "--holder", "tmux"];
  const o = `http://127.0.0.1:${port}`;
  const login = async () => (await (await fetch(`${o}/api/login`, { method: "POST", headers: { origin: o, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json()).session as string;
  const call = async (t: string, method: string, path: string, body?: unknown) =>
    (await fetch(`${o}${path}`, { method, headers: { origin: o, authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
  let first: Running | undefined = await startServer(loadConfig(args));
  let second: Running | undefined;
  try {
    const t = await login();
    const project = (await call(t, "POST", "/api/projects", { name: "tmux" })).project;
    const { root } = await call(t, "POST", "/api/requirements", { projectId: project.id, title: "挺过重启" });
    await call(t, "POST", `/api/nodes/${root.id}/start`, {});
    const before = first.nodes.get(root.id)!;
    const pid = before.lastRun!.pid;
    // More than a screen of lines, so that the first ones scroll off before the restart.
    for (let i = 1; i <= 40; i++) before.input(`early-${String(i).padStart(2, "0")}\r`);
    before.input("before-restart\r");
    await waitFor(() => (before.snapshot().includes("before-restart") ? true : undefined), "the input echoed");

    // A message in the ledger before the restart.
    await new Promise<void>((resolve) => {
      const sock = connect(before.hookSocket, () =>
        sock.end(JSON.stringify({ node: before.node.id, run: before.lastRun!.runId, payload: { hook_event_name: "PostToolUse", session_id: before.lastRun!.sessionId, tool_name: "SendMessage", tool_input: { to: before.sessionName, message: "重启前的消息" }, tool_response: { success: true } } }) + "\n"),
      );
      sock.on("close", () => resolve());
    });
    assert.ok(first.store.data.messages.some((m) => m.text === "重启前的消息"));
    await first.close();
    first = undefined;
    process.kill(pid, 0); // the process lives on without the workbench

    second = await startServer(loadConfig(args));
    assert.ok(second.store.data.messages.some((m) => m.text === "重启前的消息"), "the message ledger is there after the restart");
    const after = second.nodes.get(root.id)!;
    assert.equal(after.status, "running", "held again, not shown as ended");
    assert.equal(after.lastRun!.pid, pid, "the same process");
    assert.equal(after.lastRun!.endedAt, undefined);
    await waitFor(() => (after.snapshot().includes("before-restart") ? true : undefined), "its screen comes back");
    assert.ok(after.snapshot().includes("early-01"), "and what had scrolled off before the restart can be scrolled back to");
    after.input("after-restart\r");
    await waitFor(() => (after.snapshot().includes("after-restart") ? true : undefined), "input reaches it after the restart");

    await after.stop("terminate");
    await waitFor(() => (after.status === "exited" ? true : undefined), "the session ends when ended");
    assert.throws(() => process.kill(pid, 0), "its process is gone");
  } finally {
    await first?.close();
    await second?.close();
    try {
      execFileSync("tmux", ["-S", join(dataDir, "tmux.sock"), "kill-server"], { stdio: "ignore" });
    } catch {
      /* no server left */
    }
  }
});

test("through tmux a session's 24-bit colours arrive as drawn, a copy it asks for comes through, and what scrolls off can be scrolled back to", async () => {
  // Claude Code draws with 24-bit colour; tmux rounds it to 256 colours unless told the outer
  // terminal has them.
  const colours = join(dir, "stand-in-colours.sh");
  // It prints once the workbench holds its terminal, as Claude Code's output arrives.
  writeFileSync(colours, "#!/bin/sh\nsleep 1\nfor i in $(seq -w 1 80); do echo line-$i; done\nprintf '\\033[38;2;10;200;30mRGB-TEXT\\033[0m\\n'\nsleep 0.5\nprintf '\\033]52;c;Y29waWVkIOS4reaWhw==\\007'\nexec cat\n");
  chmodSync(colours, 0o755);
  const dataDir = join(dir, "tmux-colour-data");
  const work = await startServer(loadConfig(["--port", String(srv.address.port + 17), "--data", dataDir, "--claude", colours, "--listen", "127.0.0.1", "--holder", "tmux"]));
  try {
    const projDir = mkdtempSync(join(tmpdir(), "banyan-colour-"));
    const now = new Date().toISOString();
    work.store.data.projects.push({ id: "p_colour", name: "colour", dir: projDir, createdAt: now });
    work.store.data.requirements.push({ id: "q_colour", projectId: "p_colour", title: "colour", brief: "", createdAt: now, leadId: "n_colour" });
    const node = { id: "n_colour", requirementId: "q_colour", name: "负责人", kind: "project" as const, entry: true, openerId: null, repoId: null, cwd: projDir, branch: null, baseCommit: null, brief: null, succeedsId: null, replacedBy: null, compacts: 0, createdAt: now };
    work.store.data.nodes.push(node);
    const holder = new (await import("../src/holders.js")).TmuxHolder(dataDir);
    const rt = new NodeRuntime(node, work.cfg, holder, work.store, { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TERM: "xterm-256color", COLORTERM: "truecolor" }, names: [] }, () => undefined);
    await rt.listen();
    const stream: string[] = [];
    rt.subscribe((m: any) => m.t === "out" && stream.push(m.d));
    try {
      await rt.start();
      await waitFor(() => (rt.snapshot().includes("RGB-TEXT") ? true : undefined), "the coloured text");
      // A program's request to copy ("copied 中文") reaches the stream the page gets, as it was.
      await waitFor(() => (stream.join("").includes("\x1b]52;c;Y29waWVkIOS4reaWhw==\x07") ? true : undefined), "the copy request to come through", 5000);
      assert.match(rt.snapshot(), /38;2;10;200;30/, "the colour as drawn, not rounded to 256 colours");
      // 80 lines do not fit the 32 rows: the first ones are in the scrollback, to scroll back to.
      assert.ok(rt.snapshot().includes("line-01"), "what scrolled off can be scrolled back to");
    } finally {
      if (rt.status === "running") await rt.stop("terminate").catch(() => undefined);
      await waitFor(() => (rt.status !== "running" ? true : undefined), "the stand-in to end");
      rt.close();
    }
  } finally {
    await work.close();
    try {
      execFileSync("tmux", ["-S", join(dataDir, "tmux.sock"), "kill-server"], { stdio: "ignore" });
    } catch {
      /* none left */
    }
  }
});

test("open_session is refused beyond the running sessions and the levels allowed, and goes on once they are raised", async () => {
  assert.throws(() => loadConfig(["--claude", echo, "--max-sessions", "0"]), /正整数/);
  const dataDir = join(dir, "limits-data");
  await setPassphrase(join(dataDir, "passphrase"), PASSPHRASE);
  const port = srv.address.port + 19;
  const o = `http://127.0.0.1:${port}`;
  const base = ["--port", String(port), "--data", dataDir, "--claude", echo, "--listen", "127.0.0.1", "--holder", "tmux"];
  let work: Running | undefined = await startServer(loadConfig([...base, "--max-sessions", "2", "--max-depth", "1"]));
  try {
    const t = (await (await fetch(`${o}/api/login`, { method: "POST", headers: { origin: o, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json()).session as string;
    const call = async (method: string, path: string, body?: unknown) =>
      (await fetch(`${o}${path}`, { method, headers: { origin: o, authorization: `Bearer ${t}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
    const project = (await call("POST", "/api/projects", { name: "上限" })).project;
    const { root } = await call("POST", "/api/requirements", { projectId: project.id, title: "上限" });
    await call("POST", `/api/nodes/${root.id}/start`, {});
    const lead = work.nodes.get(root.id)!;
    const a = await askAs(lead, "open-session", { title: "A", brief: "做 A" });
    assert.equal(a.ok, true, JSON.stringify(a));
    const deeper = await askAs(work.nodes.get(a.session.id)!, "open-session", { title: "B", brief: "做 B" });
    assert.equal(deeper.ok, false);
    assert.match(deeper.error, /层级最多 1 层.*--max-depth/);
    const more = await askAs(lead, "open-session", { title: "C", brief: "做 C" });
    assert.equal(more.ok, false);
    assert.match(more.error, /最多 2 个.*--max-sessions/);
    // Raised by the person: the same sessions (held by tmux) go on.
    await work.close();
    work = await startServer(loadConfig([...base, "--max-sessions", "4", "--max-depth", "2"]));
    const lead2 = work.nodes.get(root.id)!;
    assert.equal((await askAs(work.nodes.get(a.session.id)!, "open-session", { title: "B", brief: "做 B" })).ok, true);
    assert.equal((await askAs(lead2, "open-session", { title: "C", brief: "做 C" })).ok, true);
    for (const n of work.nodes.values()) if (n.status === "running") await n.stop("terminate");
  } finally {
    await work?.close();
  }
});

test("the person hands the lead over: a running idle lead is asked to, otherwise the person's own text starts the new lead", async () => {
  const { root } = await freshWorkflow("人接替");
  await root.start();
  let lead: NodeRuntime | undefined;
  let member: NodeRuntime | undefined;
  try {
    member = srv.nodes.get((await askAs(root, "open-session", { title: "成员", brief: "做事" })).session.id)!;
    assert.equal((await call("POST", `/api/nodes/${member.node.id}/handoff`, auth(), {})).status, 409, "only the lead is handed over");
    // Working: not asked now.
    await hook(root, "UserPromptSubmit", { prompt: "在忙" });
    assert.equal((await call("POST", `/api/nodes/${root.node.id}/handoff`, auth(), {})).status, 409);
    // Idle: asked, as if the person typed it.
    await hook(root, "Stop");
    const asked = await call("POST", `/api/nodes/${root.node.id}/handoff`, auth(), {});
    assert.deepEqual(asked.body, { asked: true });
    await waitFor(() => (root.snapshot().includes("handoff_session") ? true : undefined), "the request to reach the lead");
    assert.equal(root.node.replacedBy, null, "the lead hands over itself, by its tool");
    // The person's own text: the new lead starts with it at once.
    const done = await call("POST", `/api/nodes/${root.node.id}/handoff`, auth(), { summary: "人写的交接：目标、进展、下一步。" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    lead = srv.nodes.get(done.body.node.id)!;
    assert.equal(lead.node.entry, true);
    assert.equal(lead.node.brief, "人写的交接：目标、进展、下一步。");
    assert.equal(root.node.replacedBy, lead.node.id);
    await waitFor(() => (root.status === "exited" ? true : undefined), "the old lead to end");
    assert.equal((await call("POST", `/api/nodes/${root.node.id}/handoff`, auth(), {})).status, 409, "a replaced lead is not handed over again");
    assert.equal((await call("POST", `/api/nodes/${root.node.id}/resume`, auth(), {})).status, 409, "nor run again: it is kept to be read");
    assert.equal((await askAs(lead, "close-session", { session: member.sessionName })).ok, true, "the new lead manages the old lead's sessions");
  } finally {
    await stopAll(lead, member, root);
  }
});

test("archiving waits for running sessions to be ended; deleting takes the records and leaves directories and branches", async () => {
  const { repo, requirement, root } = await freshWorkflow("删除");
  await root.start();
  const made = srv.nodes.get((await askAs(root, "open-session", { title: "留下", repository: repo.name, brief: "做事" })).session.id)!;
  writeFileSync(join(made.node.cwd, "kept.txt"), "kept\n");
  commit(made.node.cwd, "kept");
  const { cwd, branch } = made.node;
  assert.equal((await call("POST", `/api/requirements/${requirement.id}/archive`, auth(), {})).status, 409, "not while sessions run");
  await stopAll(made, root);
  assert.equal((await call("POST", `/api/requirements/${requirement.id}/archive`, auth(), {})).status, 200);
  assert.ok(srv.store.data.nodes.some((n) => n.id === made.node.id), "archived: the sessions stay");
  await call("POST", `/api/requirements/${requirement.id}/unarchive`, auth(), {});
  assert.equal((await call("DELETE", `/api/requirements/${requirement.id}`, auth())).status, 200);
  assert.ok(!srv.store.data.nodes.some((n) => n.requirementId === requirement.id), "deleted: its sessions leave the workbench");
  assert.ok(!srv.store.data.messages.some((m) => m.requirementId === requirement.id));
  assert.ok(existsSync(join(cwd, "kept.txt")), "the worktree stays on disk");
  assert.equal(git(repo.location, "rev-parse", "--verify", `refs/heads/${branch}`).length, 40, "and its branch");
});

test("the tools server lists the new tools and speaks MCP", async () => {
  const { root } = await freshWorkflow("工具");
  await root.start();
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
    const rpc = (method: string, params?: object) =>
      Promise.race([
        new Promise<any>((resolve) => {
          const id = ++next;
          waiting.set(id, resolve);
          tools.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
        }),
        sleep(8000).then(() => {
          throw new Error(`tools server did not answer ${method}`);
        }),
      ]);
    await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "claude-code" } });
    const list = await rpc("tools/list");
    const names = list.result.tools.map((t: any) => t.name);
    for (const name of ["open_session", "sessions", "close_session", "resume_session", "repositories", "messages", "handoff_session"]) {
      assert.ok(names.includes(name), `tool ${name}`);
    }
    const sessions = await rpc("tools/call", { name: "sessions", arguments: {} });
    assert.equal(sessions.result.isError, false);
    const parsed = JSON.parse(sessions.result.content[0].text);
    assert.ok(parsed.sessions.some((s: any) => s.yourself && s.entry));
  } finally {
    tools.kill();
    await stopAll(root);
  }
});
