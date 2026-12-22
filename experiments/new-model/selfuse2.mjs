// Second self-use: one real Banyan change, with what the first one left out put into the same
// requirement — default permission mode, a session opened by a session opened by the lead, a handoff
// of the lead, and a restart of the workbench in the middle. The script acts for the person only at
// these points, and counts each:
//   - the one requirement said to the lead;
//   - every permission prompt or question in any session (approved as a person would: "don't ask
//     again" when offered, else yes);
//   - asking the lead to hand over, once the member session exists;
//   - restarting the workbench once the reviewer session exists, then continuing the lead and telling
//     it the workbench restarted.
// Everything else is only watched.
//
//   BANYAN_CDP=… BANYAN_PASSPHRASE=… BANYAN_PORT=7698 BANYAN_DATA=~/.banyan-selfuse2 \
//     BANYAN_CANDIDATE=~/banyan-selfuse2/banyan node experiments/new-model/selfuse2.mjs
import { mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7698";
const DATA = process.env.BANYAN_DATA ?? `${process.env.HOME}/.banyan-selfuse2`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const CANDIDATE = process.env.BANYAN_CANDIDATE ?? `${process.env.HOME}/banyan-selfuse2/banyan`;
const LIMIT_MS = Number(process.env.BANYAN_LIMIT_MS ?? 70 * 60_000);
const SERVER = new URL("../../workbench/dist/src/server.js", import.meta.url).pathname;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (t, n) => t.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");
const git = (cwd, ...args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  } catch (e) {
    return `ERR ${String(e.message).slice(0, 200)}`;
  }
};
mkdirSync(EVIDENCE, { recursive: true });

const startServer = () => {
  const log = openSync(join(DATA, "server.out"), "a");
  const child = spawn(process.execPath, [SERVER, "--port", PORT, "--data", DATA, "--listen", "127.0.0.1", "--permission-mode", "default"], { detached: true, stdio: ["ignore", log, log] });
  child.unref();
};
const serverUp = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${ORIGIN}/`)).ok) return true;
    } catch {
      /* not yet */
    }
    await sleep(500);
  }
  return false;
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

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const enterOn = async () => {
  await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 30000 });
  if (await page.$("[data-page=enter] input")) {
    await page.fill("[data-page=enter] input", PASSPHRASE);
    await page.click("[data-page=enter] button[type=submit]");
  }
  await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 30000 });
};
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id) ?? null;
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const timeline = async (id) => (await api("GET", `/api/nodes/${id}/timeline`)).timeline ?? [];
const show = async (id) => {
  const n = await named(id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.waitForFunction((nodeId) => window.__banyan?.state?.()?.nodes?.some((x) => x.id === nodeId), id, { timeout: 15000 });
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};

const out = { at: new Date().toISOString(), candidateHead: git(CANDIDATE, "rev-parse", "--short", "HEAD"), interventions: [] };
const person = (what, session) => out.interventions.push({ at: new Date().toISOString(), minute: Math.round((Date.now() - started) / 6000) / 10, ...(session ? { session } : {}), what });

// The workbench answers the folder trust prompt itself; the person only waits for Claude Code to be up.
const ready = async (id) => {
  for (let i = 0; i < 120; i++) {
    if ((await named(id))?.status !== "running") throw new Error(`会话 ${(await named(id))?.sessionName} 没有在运行`);
    if (/manual mode on|bypass permissions on|accept edits on/.test(await screen(id))) return true;
    await sleep(500);
  }
  throw new Error("Claude Code 没有在 60 秒内起来");
};
const listening = async (id) => {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.type("x");
    await sleep(300);
    const lines = (await screen(id)).split("\n").filter(Boolean);
    const box = (lines.findLast((l) => /^\s*❯/.test(l)) ?? "").replace(/^\s*❯\s*/, "").trim();
    if (/x/.test(box)) {
      for (let k = 0; k < box.length; k++) await page.keyboard.press("Backspace");
      await sleep(400);
      return true;
    }
  }
  return false;
};
const say = async (id, text) => {
  await show(id);
  await ready(id);
  await listening(id);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(300);
  await page.keyboard.press("Enter");
};
const idle = async (id, forMs = 6000, limitMs = 10 * 60_000) => {
  const until = Date.now() + limitMs;
  let since = null;
  while (Date.now() < until) {
    const n = await named(id);
    if (n?.attention) await approve(n);
    const quiet = n?.status === "running" && n.agentState === "waiting" && !n.attention;
    since = quiet ? (since ?? Date.now()) : null;
    if (since && Date.now() - since > forMs) return true;
    await sleep(1000);
  }
  return false;
};

/** A person answers a prompt in a session: "don't ask again" when it is offered, else the first choice. */
const answered = new Set();
const approve = async (n) => {
  const key = `${n.id}|${n.attention.since}`;
  if (answered.has(key)) return;
  answered.add(key);
  const back = page.url();
  await show(n.id);
  const t = await screen(n.id);
  const always = /don't ask again/i.test(t);
  person(`${n.attention.kind === "permission" ? "批准" : "回答"}：${n.attention.summary}${always ? "（选了不再询问）" : ""}`, n.sessionName);
  if (always) {
    await page.keyboard.press("ArrowDown");
    await sleep(200);
  }
  await page.keyboard.press("Enter");
  await sleep(1500);
  if (page.url() !== back) await page.goto(back).catch(() => undefined);
};

const ASK = [
  "需求：workbench 页面的检查器里，“成果”一节列未提交的文件时，现在显示的是 git status --porcelain 的原始状态码（例如 `?? dirty.txt`、` M src/a.ts`）。改成人看得懂的中文状态：新文件、已修改、已删除、已重命名，暂存过的注明“已暂存”；文件路径照常显示。",
  "代码在 workbench/web/src/app/Inspector.tsx（“成果”那一节）和 workbench/web/src/lib/api.ts 的 SessionWork。服务端 workbench/src/git.ts 的 sessionWork 给的是 porcelain 原样的行，可以留着不动，在页面上转换。",
  "要求：行为只改这一处显示；workbench 里 npm run typecheck 和 npm test 都要通过；用 git 提交，不要 push。",
  "分工：你是负责人，不要自己改代码。用 banyan 的 open_session 开一个成员会话在 banyan 仓库里做；任务说明里要求它：提交之后，自己再用 open_session 开一个只读的审查会话（base 填它的提交，审查会话只看提交和差异、不改文件、不跑测试），把审查意见用 SendMessage 发回给成员；成员处理完审查意见后，用 SendMessage 向你汇报提交号和测试结果。收到汇报后你自己核对，再告诉我结论。",
].join("\n");

let started = Date.now();
await page.goto(`${ORIGIN}/`);
await enterOn();
const project = (await api("POST", "/api/projects", { name: `自用二 ${new Date().toTimeString().slice(0, 8)}`, dir: CANDIDATE })).project;
await sleep(500);
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "成果里的未提交文件写中文状态", brief: "检查器成果一节的未提交文件，从 porcelain 状态码改成中文状态" })).requirement;
const firstLead = (await state()).nodes.find((n) => n.requirementId === requirement.id && n.entry);
out.firstLead = firstLead.sessionName;
const mine = async () => (await state()).nodes.filter((n) => n.requirementId === requirement.id);
const leadNow = async () => (await mine()).find((n) => n.entry && !n.replacedBy);

let handedOff = false;
let restarted = false;
try {
  started = Date.now();
  await api("POST", `/api/nodes/${firstLead.id}/start`, {});
  person("对负责人说出需求", firstLead.sessionName);
  await say(firstLead.id, ASK);

  for (;;) {
    if (Date.now() - started > LIMIT_MS) {
      out.timedOut = true;
      person(`没有在 ${Math.round(LIMIT_MS / 60000)} 分钟内收尾，需要人去看`);
      break;
    }
    const nodes = await mine();
    for (const n of nodes) if (n.attention) await approve(n);
    // Nothing runs any more: stop and say so, rather than wait for the limit.
    if (!nodes.some((n) => n.status === "running")) {
      out.stalled = true;
      person("所有会话都停了，需要人去看");
      break;
    }
    const lead = nodes.find((n) => n.entry && !n.replacedBy);
    const others = nodes.filter((n) => !n.entry && !n.replacedBy && n.id !== firstLead.id);
    const member = others.find((n) => n.openerId === firstLead.id || n.openerId === lead?.id);
    const reviewer = member && others.find((n) => n.openerId === member.id);

    // Once the member exists and the lead is quiet: the person asks the lead to hand over.
    if (!handedOff && member && lead && lead.id === firstLead.id && (await idle(lead.id, 5000, 60_000))) {
      person("请负责人交接（handoff_session）", lead.sessionName);
      await say(lead.id, "你的上下文我想换一个新会话接着用：请先总结当前工作，再用 banyan 的 handoff_session 交接。交接后不用再做别的。");
      handedOff = true;
      out.handoffAskedAt = new Date().toISOString();
      continue;
    }
    // Once the reviewer exists (and the handoff happened): the workbench is restarted.
    if (!restarted && handedOff && reviewer) {
      await sleep(20_000); // let the reviewer get going
      out.beforeRestart = (await mine()).map((n) => ({ name: n.sessionName, status: n.status, state: n.agentState, prompts: n.run?.prompts ?? 0 }));
      out.pendingBeforeRestart = (await state()).messages.filter((m) => m.requirementId === requirement.id && m.status === "pending").length;
      person("重启工作台（所有会话随之结束）");
      await stopServer();
      startServer();
      if (!(await serverUp())) throw new Error("工作台没有重新起来");
      await page.goto(`${ORIGIN}/`);
      await enterOn();
      out.afterRestart = (await mine()).map((n) => ({ name: n.sessionName, status: n.status }));
      out.afterRestartAt = new Date().toISOString();
      const l = await leadNow();
      person("在新负责人的卡片上点“继续会话”", l.sessionName);
      await api("POST", `/api/nodes/${l.id}/resume`, {});
      person("告诉新负责人工作台重启过", l.sessionName);
      await say(l.id, "工作台刚重启过，所有会话都停了。请用 sessions 和 messages 看看现在的情况，把需要的会话继续起来，接着把这个需求做完。");
      restarted = true;
      continue;
    }
    // Done: after the restart, the lead got a report from the member and has been quiet since.
    if (restarted && lead) {
      const report = (await state()).messages.filter((m) => m.requirementId === requirement.id && m.to === lead.id && m.from && others.some((o) => o.id === m.from)).at(-1);
      if (report && Date.parse(report.at) > Date.parse(out.afterRestartAt) && (await idle(lead.id, 20_000, 60_000))) break;
    }
    await sleep(3000);
  }
  out.minutes = Math.round((Date.now() - started) / 6000) / 10;

  const s = await state();
  const nodes = s.nodes.filter((n) => n.requirementId === requirement.id);
  out.sessions = [];
  for (const n of nodes) {
    const entry = {
      name: n.sessionName,
      title: n.name,
      entry: n.entry,
      replacedBy: n.replacedBy ? nodes.find((x) => x.id === n.replacedBy)?.sessionName : null,
      opener: n.openerId ? nodes.find((x) => x.id === n.openerId)?.sessionName ?? n.openerId : null,
      status: n.status,
      runs: n.runCount,
      prompts: n.run?.prompts ?? 0,
      branch: n.branch,
      base: n.baseCommit?.slice(0, 8) ?? null,
      work: n.work ? { ahead: n.work.ahead, commits: n.work.commits.map((c) => `${c.hash.slice(0, 8)} ${c.subject}`), uncommitted: n.work.uncommitted } : null,
      brief: n.brief,
    };
    entry.requests = (await timeline(n.id)).filter((e) => e.event === "request" || e.event === "message" || (e.event === "server" && /started run|stop requested|trust/.test(String(e.detail)))).map((e) => `${e.at.slice(11, 19)} ${e.event}: ${e.detail}`);
    if (n.status === "running") {
      await show(n.id).catch(() => undefined);
      entry.screen = tail(await screen(n.id).catch(() => ""), 50);
    }
    out.sessions.push(entry);
  }
  out.messages = s.messages.filter((m) => m.requirementId === requirement.id).map((m) => ({ at: m.at.slice(11, 19), from: m.fromName, to: m.toName, status: m.status, delivered: m.deliveredAt?.slice(11, 19) ?? null, text: m.text.slice(0, 400) }));
} catch (e) {
  out.error = String(e?.stack ?? e).slice(0, 800);
} finally {
  for (const n of await mine().catch(() => [])) if (n.status === "running") await api("POST", `/api/nodes/${n.id}/stop`, { method: "terminate" }).catch(() => undefined);
}
writeFileSync(join(EVIDENCE, `${STAMP}-selfuse2.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, sessions: out.sessions?.map(({ screen, brief, ...rest }) => rest) }, null, 1));
process.exit(0);
