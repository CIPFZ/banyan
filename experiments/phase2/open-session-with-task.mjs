// The second block of the second phase (2026-12-10): a session opens another with a task through its
// tools. A planning session is told what is wanted, with constraints, a rejected option and where it
// all comes from, and opens a new session for it with the tool the workbench gives it. Checked with
// real Claude Code:
//
//   - the new session exists with a task written by the planning session and hangs from it;
//   - it began with the task as its first message and did the work within what the task asks;
//   - it knows, without tools, what its constraints and the rejected option were, and who wrote it;
//   - it reported to the planning session by a message, as the task said;
//   - a later version the person writes from the page reaches the session with its next prompt.
//
//   BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=… node experiments/phase2/open-session-with-task.mjs
//
// It needs a verification instance with real Claude Code (experiments/phase1/README.md), started
// without --permission-mode and with the channel between sessions on (its sessions message each
// other here), a browser with a debugging port (BANYAN_CDP), BANYAN_PORT (default 7690),
// BANYAN_PASSPHRASE and a directory holding a local clone of a repository Claude Code already
// trusts, holding sample-backend (BANYAN_SAMPLES). Everything is made in one new project and left
// there; the two sessions are stopped at the end, also when something fails.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7690";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (t, n) => t.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");

if (!CDP || !PASSPHRASE) {
  console.error("要 BANYAN_CDP（带调试端口的浏览器）和 BANYAN_PASSPHRASE（验证实例的进入口令）");
  process.exit(2);
}
mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id) ?? null;
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const timeline = async (id) => (await api("GET", `/api/nodes/${id}/timeline`)).timeline ?? [];
/** The session on screen, its screen arrived, the keyboard in its terminal. */
const show = async (id) => {
  const n = await named(id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
/** The inspector of the session on screen is switched on or off from the toolbar's "more" menu. */
const inspector = async (on) => {
  if ((await page.locator('[data-slot="inspector"]').count() > 0) === on) return;
  await page.click('[data-action="more"]');
  await page.click('[data-action="toggle-inspector"]');
  await sleep(600);
};

/** Waits until Claude Code is up: the question whether the folder is trusted is answered with yes,
 *  as the person would (it is asked once per directory). */
const ready = async (id) => {
  for (let i = 0; i < 80; i++) {
    const t = await screen(id);
    if (/manual mode on|bypass permissions on|accept edits on/.test(t)) return true;
    if (/Yes, I trust this folder/.test(t)) {
      await page.keyboard.press("ArrowDown");
      await sleep(250);
      await page.keyboard.press("Enter");
    }
    await sleep(500);
  }
  return false;
};

/** Waits until Claude Code echoes a key: only then does it read the keyboard. */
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
/** Types the way an input method does and submits; returns when the session is idle again (a
 *  permission prompt is answered with its first option, at most `approvals` times). */
const ask = async (id, text, { approvals = 0, ms = 60_000 } = {}) => {
  await show(id);
  const up = await ready(id);
  const heard = await listening(id);
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(25);
  }
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(400);
  await page.keyboard.press("Enter");
  const asked = [];
  let idle = 0;
  const until = Date.now() + ms;
  for (let i = 0; Date.now() < until; i++) {
    const n = await named(id);
    if (n.attention && asked.length < approvals) {
      asked.push(n.attention);
      await page.keyboard.press("Enter");
    }
    idle = n.agentState === "waiting" && !n.attention ? idle + 1 : 0;
    if (idle >= 4 && i > 12) return { up, heard, asked, screen: tail(await screen(id), 60) };
    await sleep(500);
  }
  return { up, heard, asked, screen: tail(await screen(id), 60), timedOut: true };
};
/** Waits until the session has been idle for a moment after whatever it was doing. */
const settles = async (id, ms) => {
  let idle = 0;
  for (let i = 0; i < ms / 500; i++) {
    idle = (await named(id))?.agentState === "waiting" ? idle + 1 : 0;
    if (idle >= 4) return true;
    await sleep(500);
  }
  return false;
};

const out = { at: new Date().toISOString(), hooks: [], pageErrors: errors };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const project = (await api("POST", "/api/projects", { name: `任务书 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" })).repo;
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "导出账号", brief: "给账号池加一个导出账号的功能" })).requirement;
const planner = (await state()).nodes.find((n) => n.requirementId === requirement.id);
out.sessions = { planner: { id: planner.id } };
const made = [];
const end = async () => {
  for (const id of [planner.id, ...made]) {
    await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
  }
};
try {
  await api("POST", `/api/nodes/${planner.id}/start`, {});
  const seen = new Map();
  const poll = async () => {
    for (const id of [planner.id, ...made]) {
      for (const e of await timeline(id)) {
        const key = `${id} ${e.at} ${e.event} ${e.detail ?? ""}`;
        if (seen.has(key)) continue;
        seen.set(key, true);
        out.hooks.push({ who: id === planner.id ? "planner" : "worker", at: e.at, event: e.event, detail: String(e.detail ?? "").slice(0, 100) });
      }
    }
  };
  const base = (await api("GET", "/api/state")).repos.find((r) => r.id === repo.id).name;
  // 1. The planning session is told what is wanted and opens a session for it with its tool.
  out.plannerName = (await named(planner.id)).sessionName;
  out.opened = await ask(
    planner.id,
    `我们在做需求「导出账号」。要做的事：给账号池加一个导出账号的功能。约束：导出格式用 JSON；不改 src/index.js；在 src/export.js 里实现，并在 test/ 里补一个测试；做完用 git 提交，不要 push。已经否决的方案：CSV，因为中文在表格软件里会乱码。出处：仓库里的 src/index.js 和 README.md。请用 banyan 的 open_session 工具开一个新的会话来做这件事：title 填“导出账号 JSON”，repository 填 backend，任务书写全上面这些：要做什么、约束、否决的方案和理由、怎样算做完、出处，并写明做完后用 SendMessage 把结果发给「${out.plannerName}」。工具返回后把返回的原文完整告诉我，不要做别的。`,
    { ms: 240_000 },
  );
  await poll();
  const st = await state();
  const workerNode = st.nodes.find((n) => n.requirementId === requirement.id && n.task);
  if (!workerNode) throw new Error("没有带着任务书的新会话");
  made.push(workerNode.id);
  const worker = workerNode.id;
  out.sessions.worker = { id: worker, name: workerNode.sessionName, title: workerNode.name };
  out.workerAtOpen = {
    parent: workerNode.parentId === planner.id,
    writtenBy: workerNode.task.by,
    given: workerNode.task.given,
    text: workerNode.task.text,
    status: workerNode.status,
    feature: st.features.find((f) => f.id === workerNode.featureId)?.title,
  };
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: requirement.id });
  await page.waitForSelector('[role="treeitem"]', { timeout: 15000 });
  // 2. The new session began with its task and does the work.
  out.workerWorked = await settles(worker, 900_000);
  await poll();
  const after = await named(worker);
  const feature = (await state()).features.find((f) => f.id === workerNode.featureId);
  const changed = feature.worktree?.commits ? git(feature.path, "diff", "--name-only", `${feature.baseCommit}..HEAD`).split("\n") : [];
  out.work = {
    state: after.agentState,
    commits: feature.worktree?.commits ?? 0,
    files: changed,
    keptIndex: !changed.includes("src/index.js"),
    hasExport: changed.includes("src/export.js"),
    hasTest: changed.some((f) => f.startsWith("test/")),
    summary: git(feature.path, "log", "--format=%s", `${feature.baseCommit}..HEAD`).split("\n").at(-1) ?? "",
  };
  // 3. It reported to the planning session, as the task said; the planning session's card says so.
  await settles(planner.id, 60_000);
  await poll();
  out.reported = { plannerMail: (await named(planner.id)).mail, workerMail: (await named(worker)).mail };
  // 4. What it knows without tools: the constraints, the rejected option and why, and who wrote the task.
  out.knew = await ask(worker, "不要调用任何工具，也不要读取文件，只凭你开始这个会话时得到的信息回答：1）你的任务书里有哪些约束？2）哪个方案被否决了，为什么？3）任务书指出处的文件是哪些？简短回答。");
  const knew = out.knew.screen.slice(out.knew.screen.lastIndexOf("不要调用任何工具"));
  // Asked on its own, with no name in the question: who wrote the task, as a session's name.
  out.author = await ask(worker, "不要调用任何工具，只回答一句：给你写任务书的是哪个会话？只写它的会话名。");
  const author = out.author.screen.slice(out.author.screen.lastIndexOf("只回答一句"));
  out.knewHolds = {
    format: /JSON/i.test(knew),
    rejected: /CSV/i.test(knew) && /乱码/.test(knew),
    index: /src\/index\.js/.test(knew) && /不改|不要改|没有改|不动/.test(knew),
    sources: /README/.test(knew),
    author: author.includes(out.plannerName),
  };
  // 5. A later version written by the person from the page: the card says it is not given yet, and
  //    the session has it with its next prompt.
  await show(worker);
  await inspector(true);
  await page.waitForSelector('[data-action="edit-task"]', { timeout: 10_000 });
  out.inspectorBefore = (await page.locator('[data-slot="task-text"]').textContent())?.slice(0, 80);
  await page.click('[data-action="edit-task"]');
  const later = `${workerNode.task.text}\n\n补充（人写的）：提交说明用中文。`;
  await page.fill('[aria-label="任务书的新一版"]', later);
  await page.click('[data-action="save-task"]');
  await page.waitForFunction((id) => window.__banyan.state().nodes.find((n) => n.id === id)?.task?.count === 2, worker, { timeout: 15_000 });
  out.later = await named(worker).then((n) => ({ count: n.task.count, given: n.task.given, by: n.task.by }));
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-open-session-with-task-inspector.png`) });
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: requirement.id });
  await page.waitForSelector('[role="treeitem"]', { timeout: 15000 });
  await sleep(800);
  out.tree = await page.evaluate(
    ([ida, idb]) => ({
      workerCard: document.querySelector(`[role="treeitem"][data-node="${idb}"] [data-slot="card-mail"]`)?.textContent?.trim() ?? null,
      plannerCard: document.querySelector(`[role="treeitem"][data-node="${ida}"] [data-slot="card-mail"]`)?.textContent?.trim() ?? null,
      cards: [...document.querySelectorAll('[role="treeitem"]')].map((c) => [c.dataset.node, c.getAttribute("aria-level"), c.querySelector(".font-semibold")?.textContent ?? ""].join(" ")),
    }),
    [planner.id, worker],
  );
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-open-session-with-task-tree.png`) });
  out.gotLater = await ask(worker, "不要调用任何工具，只回答一句：任务书的最新一版比原来多了什么要求？");
  out.gotLaterHolds = { given: (await named(worker)).task.given === "prompt", text: /中文/.test(out.gotLater.screen.slice(out.gotLater.screen.lastIndexOf("不要调用任何工具"))) };
  out.holds = {
    openedByTool: out.opened.screen.includes("open_session") && out.workerAtOpen.parent && out.workerAtOpen.writtenBy === planner.id,
    startedWithTask: out.workerAtOpen.given === "start" && out.workerAtOpen.status === "running" && /约束/.test(out.workerAtOpen.text) && /CSV/.test(out.workerAtOpen.text),
    didTheWork: out.workerWorked && out.work.commits > 0 && out.work.keptIndex && out.work.hasExport,
    reportedToPlanner: out.reported.plannerMail?.dir === "from" && out.reported.plannerMail?.node === worker,
    knewItsTask: Object.values(out.knewHolds).every(Boolean),
    laterVersionWaits: out.later?.count === 2 && out.later?.given === "pending" && out.later?.by === null,
    gotTheLaterVersion: out.gotLaterHolds.given && out.gotLaterHolds.text,
    onTheTree: out.tree.cards.some((c) => c.startsWith(`${worker} `) && c.endsWith("导出账号 JSON")) && /←/.test(out.tree.plannerCard ?? ""),
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
} finally {
  await end();
}
writeFileSync(join(EVIDENCE, `${STAMP}-open-session-with-task.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ holds: out.holds, allHold: out.allHold, error: out.error, author: out.author?.screen?.slice(-260), opened: { timedOut: out.opened?.timedOut, screen: out.opened?.screen?.slice(-700) }, workerAtOpen: out.workerAtOpen && { parent: out.workerAtOpen.parent, writtenBy: out.workerAtOpen.writtenBy === planner.id, given: out.workerAtOpen.given, status: out.workerAtOpen.status, feature: out.workerAtOpen.feature, text: out.workerAtOpen.text }, knewHolds: out.knewHolds, gotLaterHolds: out.gotLaterHolds, work: out.work, reported: out.reported, later: out.later, tree: out.tree, sessions: out.sessions }, null, 1));
process.exit(0);
