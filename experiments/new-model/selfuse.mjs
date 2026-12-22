// Self-use: one real Banyan change done through the new workbench with real Claude Code. The person
// says one thing to the lead; from then on the script only watches. It never answers for a session:
// a permission prompt or a stall is recorded as a place where a person would have had to step in.
//
//   BANYAN_CDP=http://127.0.0.1:9230 BANYAN_PASSPHRASE=… BANYAN_PORT=7696 \
//     BANYAN_CANDIDATE=~/banyan-selfuse/banyan node experiments/new-model/selfuse.mjs
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7696";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const CANDIDATE = process.env.BANYAN_CANDIDATE ?? `${process.env.HOME}/banyan-selfuse/banyan`;
const LIMIT_MS = Number(process.env.BANYAN_LIMIT_MS ?? 45 * 60_000);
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
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const enterOn = async (target) => {
  await target.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
  if (await target.$("[data-page=enter] input")) {
    await target.fill("[data-page=enter] input", PASSPHRASE);
    await target.click("[data-page=enter] button[type=submit]");
  }
  await target.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
};
await page.goto(`${ORIGIN}/`);
await enterOn(page);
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
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
const ready = async (id) => {
  for (let i = 0; i < 80; i++) {
    if (/manual mode on|bypass permissions on|accept edits on/.test(await screen(id))) return true;
    await sleep(500);
  }
  return false;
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
/** What the person types into a session, as an input method does. */
const say = async (id, text) => {
  await show(id);
  await ready(id);
  await listening(id);
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i += 4) {
    const part = text.slice(0, Math.min(text.length, i + 3));
    await cdp.send("Input.imeSetComposition", { text: part, selectionStart: part.length, selectionEnd: part.length });
    await sleep(10);
  }
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(300);
  await page.keyboard.press("Enter");
};

const out = { at: new Date().toISOString(), candidate: CANDIDATE, candidateHead: git(CANDIDATE, "rev-parse", "--short", "HEAD"), interventions: [] };
const project = (await api("POST", "/api/projects", { name: `自用 ${new Date().toTimeString().slice(0, 8)}`, dir: CANDIDATE })).project;
await sleep(500);
const repo = (await state()).repos.find((r) => r.projectId === project.id);
// Another task, and a setup command for the repository, can be given in a JSON file:
// { "title": …, "brief": …, "ask": [lines], "setup": "…" }.
const TASK = process.env.BANYAN_TASK_FILE ? JSON.parse(readFileSync(process.env.BANYAN_TASK_FILE, "utf8")) : null;
if (TASK?.setup && repo) await api("PATCH", `/api/repos/${repo.id}`, { name: repo.name, note: repo.note, setup: TASK.setup });
out.setup = TASK?.setup ?? null;
out.repo = repo ? { name: repo.name, location: repo.location } : null;
const requirement = (await api("POST", "/api/requirements", {
  projectId: project.id,
  title: TASK?.title ?? "清理旧兼容字段",
  brief: TASK?.brief ?? "新模型重构后，workbench 的服务端状态和页面类型里还留着旧模型的兼容字段，要删干净。",
})).requirement;
const lead = (await state()).nodes.find((n) => n.requirementId === requirement.id && n.entry);
out.lead = { id: lead.id, name: lead.sessionName };

// The one thing the person says.
const ASK = TASK ? TASK.ask.join("\n") : [
  "需求：Banyan 换成新模型（需求是群、会话、消息簿、接替）之后，workbench 里还留着旧模型的兼容字段，请把它们删干净。",
  "已知的有：服务端推给页面的状态里的 features: []；会话 toJSON 里的 parentId、featureId、task；store.ts 里 Node 的 featureId、parentId、task 可选字段；页面 web/src/lib/api.ts 里的 Feature、TaskInfo、WorktreeInfo 类型、State.features、NodeInfo 的 featureId/parentId/task、featureOf 函数，以及用到它们的地方。可能还有别的，自己查。",
  "要求：行为不变；workbench 里 npm run typecheck 和 npm test 都要通过；用 git 提交，不要 push。",
  "你是这个需求的负责人：不要自己改代码。用 banyan 的 open_session 开一个成员会话在 banyan 仓库里做（任务说明写清楚，包括做完用 SendMessage 向你汇报提交号和测试结果）。收到汇报后，你自己在它的目录里看一下提交的改动和测试结果，再告诉我结论。",
].join("\n");
const started = Date.now();
try {
  await api("POST", `/api/nodes/${lead.id}/start`, {});
  await say(lead.id, ASK);
  out.askedAt = new Date().toISOString();

  // From here on, only watching.
  const seenAttention = new Set();
  let reportAt = null;
  let leadIdleSince = null;
  for (;;) {
    if (Date.now() - started > LIMIT_MS) {
      out.timedOut = true;
      out.interventions.push({ at: new Date().toISOString(), what: `没有在 ${Math.round(LIMIT_MS / 60000)} 分钟内收尾，需要人去看` });
      break;
    }
    const s = await state();
    const mine = s.nodes.filter((n) => n.requirementId === requirement.id);
    for (const n of mine) {
      if (n.attention && !seenAttention.has(`${n.id}|${n.attention.since}`)) {
        seenAttention.add(`${n.id}|${n.attention.since}`);
        out.interventions.push({ at: new Date().toISOString(), session: n.sessionName, what: `${n.attention.kind}: ${n.attention.summary}` });
      }
    }
    const leadNow = mine.find((n) => n.entry && !n.replacedBy) ?? mine.find((n) => n.id === lead.id);
    const report = s.messages.find((m) => m.requirementId === requirement.id && m.to === leadNow?.id && m.from && m.from !== leadNow?.id);
    if (report && !reportAt) reportAt = Date.now();
    // Done: the lead got the member's report and has been idle for a while since.
    const idle = leadNow?.status === "running" && leadNow.agentState === "waiting" && !leadNow.attention;
    leadIdleSince = idle ? (leadIdleSince ?? Date.now()) : null;
    if (reportAt && leadIdleSince && Date.now() - leadIdleSince > 20_000 && leadIdleSince > reportAt) break;
    // Nothing runs any more and no report came: stalled.
    if (!mine.some((n) => n.status === "running" && n.agentState === "working") && !reportAt && mine.length > 1 && mine.every((n) => n.agentState !== "working") && Date.now() - started > 15 * 60_000) {
      out.stalled = true;
      out.interventions.push({ at: new Date().toISOString(), what: "所有会话都停下了，负责人没有收到汇报" });
      break;
    }
    await sleep(3000);
  }
  out.minutes = Math.round((Date.now() - started) / 6000) / 10;

  const s = await state();
  const mine = s.nodes.filter((n) => n.requirementId === requirement.id);
  out.sessions = [];
  for (const n of mine) {
    const entry = {
      name: n.sessionName,
      entry: n.entry,
      opener: n.openerId ? mine.find((x) => x.id === n.openerId)?.sessionName ?? n.openerId : null,
      status: n.status,
      prompts: n.run?.prompts ?? 0,
      compacts: n.compacts,
      branch: n.branch,
      brief: n.brief,
    };
    if (n.branch && n.baseCommit) {
      entry.commits = git(n.cwd, "log", "--oneline", `${n.baseCommit}..HEAD`);
      entry.diffstat = git(n.cwd, "diff", "--stat", `${n.baseCommit}..HEAD`);
      entry.uncommitted = git(n.cwd, "status", "--porcelain");
    }
    entry.requests = (await timeline(n.id)).filter((e) => e.event === "request" || e.event === "message").map((e) => `${e.event}: ${e.detail}`);
    await show(n.id).catch(() => undefined);
    entry.screen = tail(await screen(n.id).catch(() => ""), 60);
    // Its own dependencies, or another checkout's borrowed through a link.
    if (n.branch) entry.nodeModules = git(n.cwd, "rev-parse", "--show-toplevel").startsWith("ERR") ? null : (() => { try { return lstatSync(join(n.cwd, "workbench", "node_modules")).isSymbolicLink() ? "symlink" : "own"; } catch { return "none"; } })();
    entry.setup = n.setup ? { status: n.setup.status, exitCode: n.setup.exitCode } : null;
    // How often it looked at messages or sessions: polling shows as many of these.
    entry.looks = entry.requests.filter((r) => /^request: (messages|sessions)$/.test(r)).length;
    out.sessions.push(entry);
  }
  out.messages = s.messages.filter((m) => m.requirementId === requirement.id).map((m) => ({ from: m.fromName, to: m.toName, status: m.status, text: m.text.slice(0, 600) }));
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  for (const n of (await state()).nodes.filter((n) => n.requirementId === requirement.id)) {
    if (n.status === "running") await api("POST", `/api/nodes/${n.id}/stop`, { method: "terminate" }).catch(() => undefined);
  }
}
writeFileSync(join(EVIDENCE, `${STAMP}-selfuse.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, sessions: out.sessions?.map(({ screen, ...rest }) => rest) }, null, 1));
process.exit(0);
