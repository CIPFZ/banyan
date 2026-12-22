// Real Claude Code, workbench started with --holder tmux: the workbench is restarted while a member
// session is in the middle of a turn. Checked: both sessions are the same processes afterwards and
// shown as running; the member finishes its turn without anyone stepping in; its report reaches the
// lead and is in the message ledger; the lead answers a prompt after the restart.
// No browser: input goes over the terminal socket, as the page sends it.
//
//   BANYAN_PASSPHRASE=… BANYAN_PORT=7701 BANYAN_DATA=~/.banyan-tmux-verify \
//     BANYAN_SAMPLES=~/.banyan-verify-samples-new node experiments/new-model/probe-tmux-restart.mjs
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import WebSocket from "../../workbench/node_modules/ws/index.js";

const PORT = process.env.BANYAN_PORT ?? "7701";
const DATA = process.env.BANYAN_DATA ?? `${process.env.HOME}/.banyan-tmux-verify`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples-new`;
const O = `http://127.0.0.1:${PORT}`;
const SERVER = new URL("../../workbench/dist/src/server.js", import.meta.url).pathname;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(EVIDENCE, { recursive: true });

const startServer = () => {
  const log = openSync(join(DATA, "server.out"), "a");
  spawn(process.execPath, [SERVER, "--port", PORT, "--data", DATA, "--listen", "127.0.0.1", "--holder", "tmux"], { detached: true, stdio: ["ignore", log, log] }).unref();
};
const up = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${O}/`)).ok) return;
    } catch {
      /* not yet */
    }
    await sleep(500);
  }
  throw new Error("the workbench did not come up");
};
const stopServer = async () => {
  const pid = Number(readFileSync(join(DATA, "server.pid"), "utf8").split(" ")[0]);
  process.kill(pid, "SIGTERM");
  for (let i = 0; i < 60; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await sleep(500);
  }
};
let token = "";
const login = async () => (token = (await (await fetch(`${O}/api/login`, { method: "POST", headers: { origin: O, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json()).session);
const api = async (method, path, body) => (await fetch(`${O}${path}`, { method, headers: { origin: O, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id);
const waitFor = async (fn, what, ms = 240_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
};
/** What the page does when a person types and presses Enter. */
const say = (id, text) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/term/${id}`, ["banyan.v1", `banyan.auth.${token}`], { headers: { origin: O } });
    ws.on("message", (m) => {
      if (JSON.parse(String(m)).t !== "snapshot") return;
      ws.send(JSON.stringify({ t: "in", d: `\x1b[200~${text}\x1b[201~` }));
      setTimeout(() => {
        ws.send(JSON.stringify({ t: "in", d: "\r" }));
        setTimeout(() => (ws.close(), resolve()), 300);
      }, 300);
    });
    ws.on("error", reject);
  });
const idle = (id, ms) => waitFor(async () => {
  const n = await named(id);
  return n?.status === "running" && n.agentState === "waiting" ? n : undefined;
}, `${id} to be idle`, ms);

const out = { at: new Date().toISOString() };
mkdirSync(DATA, { recursive: true });
startServer();
await up();
await login();
let ids = [];
try {
  const project = (await api("POST", "/api/projects", { name: `tmux 重启 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
  await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
  const { requirement, root } = await api("POST", "/api/requirements", { projectId: project.id, title: "挺过重启", brief: "tmux 持有终端时重启工作台" });
  ids.push(root.id);
  await api("POST", `/api/nodes/${root.id}/start`, {});
  await idle(root.id, 60_000);
  const leadName = (await named(root.id)).sessionName;
  await say(
    root.id,
    `请用 banyan 的 open_session 开一个新会话：title 填“慢任务”，repository 填 backend，brief 写：“先用 Bash 执行 sleep 45，然后新建文件 slow.txt 写入 done，用 git 提交（提交信息：slow done），最后用 SendMessage 给「${leadName}」发：慢任务完成。不要做别的。”工具返回后不要做别的，等它的消息。`,
  );
  const member = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.id !== root.id), "the member session");
  ids.push(member.id);
  // Restart while the member is in the middle of its turn.
  await waitFor(async () => ((await named(member.id))?.agentState === "working" ? true : undefined), "the member to be working");
  await sleep(8000);
  const before = await state();
  out.beforeRestart = before.nodes.filter((n) => ids.includes(n.id)).map((n) => ({ name: n.sessionName, pid: n.run?.pid, status: n.status, state: n.agentState }));
  const restartedAt = Date.now();
  await stopServer();
  startServer();
  await up();
  await login();
  out.downSeconds = Math.round((Date.now() - restartedAt) / 100) / 10;
  const after = await state();
  out.afterRestart = after.nodes.filter((n) => ids.includes(n.id)).map((n) => ({ name: n.sessionName, pid: n.run?.pid, status: n.status, state: n.agentState }));

  // The member finishes on its own; its report reaches the lead and the ledger.
  const report = await waitFor(async () => (await state()).messages.find((m) => m.requirementId === requirement.id && m.from === member.id && /慢任务完成/.test(m.text)), "the member's report", 300_000);
  out.report = { from: report.fromName, to: report.toName, status: report.status, at: report.at };
  const worktree = await waitFor(async () => {
    const w = (await named(member.id)).work;
    return w?.ahead ? w : undefined;
  }, "the member's commit to be read", 60_000).catch(() => null);
  out.memberWork = worktree ? { ahead: worktree.ahead, commits: worktree.commits.map((c) => c.subject) } : null;
  await idle(root.id, 120_000);
  const leadTimeline = (await api("GET", `/api/nodes/${root.id}/timeline`)).timeline;
  out.leadHeardIt = leadTimeline.some((e) => e.event === "UserPromptSubmit" && /另一个会话/.test(String(e.detail)));
  // A prompt after the restart: the lead's hooks reach the new workbench.
  const prompts = (await named(root.id)).run.prompts;
  await say(root.id, "只回复：还在");
  await waitFor(async () => ((await named(root.id)).run.prompts > prompts ? true : undefined), "the lead's next prompt to be seen", 60_000);
  await idle(root.id, 60_000);
  out.holds = {
    samePids: out.beforeRestart.every((b) => out.afterRestart.find((a) => a.name === b.name)?.pid === b.pid),
    runningAfterRestart: out.afterRestart.every((a) => a.status === "running"),
    memberFinishedAlone: out.memberWork?.commits.includes("slow done") === true,
    reportInLedger: out.report.status === "delivered" && Date.parse(out.report.at) > restartedAt,
    leadHeardIt: out.leadHeardIt,
    hooksAfterRestart: true,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.stack ?? e).slice(0, 600);
} finally {
  for (const id of ids) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
  await sleep(2000);
  await stopServer().catch(() => undefined);
}
writeFileSync(join(EVIDENCE, `${STAMP}-probe-tmux-restart.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);
