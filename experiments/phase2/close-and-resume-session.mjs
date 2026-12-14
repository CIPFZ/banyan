// A session ends another and continues it (2026-12-14, the owner's request and decisions): beside
// open_session a session has close_session and resume_session. A session may end the other sessions
// of its requirement, never itself nor the one that opened it, and the person is not asked first.
// Checked with real Claude Code:
//
//   - the planning session ends a session it opened, while that one runs: the process is gone, its
//     worktree, commits and task stay, and the tree changes by itself (the card of the ended session
//     shows that it was ended and by whom; the other card says what it did);
//   - it continues that session: the same conversation is running again, and a message sent right
//     after (SendMessage, as the tool's answer says) reaches it and it answers;
//   - what is refused: ending itself, and ending the session that opened it. Nothing ends.
//
//   BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=… node experiments/phase2/close-and-resume-session.mjs
//
// As experiments/phase2/open-session-with-task.mjs: a verification instance with real Claude Code,
// started without --permission-mode and with the channel between sessions on; a browser with a
// debugging port; BANYAN_PORT (default 7690), BANYAN_PASSPHRASE and BANYAN_SAMPLES (a directory with a
// local clone Claude Code trusts, holding sample-backend). Everything is made in one new project and
// left there; the sessions are stopped at the end, also when something fails.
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
const errors = [];
/** Enters the workbench on a page that is at its origin: the passphrase once, then the state. */
const enterOn = async (target) => {
  await target.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
  if (await target.$("[data-page=enter] input")) {
    await target.fill("[data-page=enter] input", PASSPHRASE);
    await target.click("[data-page=enter] button[type=submit]");
  }
  await target.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
};
const page = await context.newPage();
page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
await page.setViewportSize({ width: 1400, height: 900 });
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
/** The session on screen, its screen arrived, the keyboard in its terminal. */
const show = async (id) => {
  const n = await named(id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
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
/** Types the way an input method does and submits; returns when the session is idle again. */
const ask = async (id, text, { ms = 120_000 } = {}) => {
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
  let idle = 0;
  const until = Date.now() + ms;
  for (let i = 0; Date.now() < until; i++) {
    const n = await named(id);
    idle = n.agentState === "waiting" && !n.attention ? idle + 1 : 0;
    if (idle >= 4 && i > 12) return { up, heard, screen: tail(await screen(id), 70) };
    await sleep(500);
  }
  return { up, heard, screen: tail(await screen(id), 70), timedOut: true };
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
/** What was said after the question was asked (the screen holds the question too). */
const answer = (result, question) => result.screen.slice(result.screen.lastIndexOf(question.slice(0, 24)));

const out = { at: new Date().toISOString(), pageErrors: errors };
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const project = (await api("POST", "/api/projects", { name: `结束和继续 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" })).repo;
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "导出账号", brief: "给账号池加一个导出账号的功能" })).requirement;
const planner = (await state()).nodes.find((n) => n.requirementId === requirement.id);
out.sessions = { planner: { id: planner.id } };
let worker;
const end = async () => {
  for (const id of [planner.id, worker].filter(Boolean)) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
};
try {
  await api("POST", `/api/nodes/${planner.id}/start`, {});
  // A second page, left on the requirement's tree: what it shows is read before and after, without
  // its being reloaded.
  const watch = await context.newPage();
  watch.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
  await watch.setViewportSize({ width: 1400, height: 900 });
  await watch.goto(`${ORIGIN}/`);
  await enterOn(watch);
  await watch.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: requirement.id });
  await watch.waitForSelector('[role="treeitem"]', { timeout: 15000 });
  const card = (id) =>
    watch.evaluate((n) => {
      const c = document.querySelector(`[role="treeitem"][data-node="${n}"]`);
      return c ? { tone: c.dataset.status, text: c.textContent.trim().slice(0, 140), canContinue: !!c.querySelector('[data-action="resume"]') } : null;
    }, id);
  const activity = () => watch.evaluate(() => [...document.querySelectorAll('[data-slot="activity"] li')].map((li) => li.textContent.replace(/\s+/g, " ").trim()));
  const shot = (name) => watch.screenshot({ path: join(EVIDENCE, `${STAMP}-close-and-resume-${name}.png`) });
  const waitCard = (id, test, ms = 15_000) => watch.waitForFunction(([n, t]) => t === "ended" ? !!document.querySelector(`[role="treeitem"][data-node="${n}"] [data-action="resume"]`) : !document.querySelector(`[role="treeitem"][data-node="${n}"] [data-action="resume"]`), [id, test], { timeout: ms }).then(() => true, () => false);

  // 1. The planning session opens a session for a small task; it does the work and reports. The task
  //    asks only for what is in the repository: asked to document a feature the sample does not have, a
  //    careful session stops and asks instead of writing (two rounds went that way).
  out.plannerName = (await named(planner.id)).sessionName;
  out.opened = await ask(
    planner.id,
    `我们在做需求「导出账号」。请用 banyan 的 open_session 工具开一个新的会话来做一件小事：title 填“导出说明”，repository 填 backend，任务书写全下面这些：在 README.md 末尾加一节“账号池的使用”，写三行说明：怎样运行测试（npm test），以及 src/accounts.js 里的 listAccounts 函数列出什么；只写仓库里已有的东西，不要描述还没有的功能；用 git 提交，不要 push；做完用 SendMessage 把结果发给「${out.plannerName}」。工具返回后把返回的原文完整告诉我，不要做别的。`,
    { ms: 240_000 },
  );
  const opened = (await state()).nodes.find((n) => n.requirementId === requirement.id && n.task);
  if (!opened) throw new Error("没有带着任务书的新会话");
  worker = opened.id;
  out.sessions.worker = { id: worker, name: opened.sessionName, title: opened.name };
  out.workerName = opened.sessionName;
  await show(worker);
  await ready(worker);
  out.workerWorked = await settles(worker, 600_000);
  await settles(planner.id, 60_000);
  const feature = (await state()).features.find((f) => f.id === opened.featureId);
  out.worktree = { path: feature?.path, commitsBefore: git(feature.path, "rev-list", "--count", `${feature.baseCommit}..HEAD`) };

  // 2. It ends that session while it runs. The tree on the other page changes by itself.
  out.cardBefore = await card(worker);
  out.closed = await ask(planner.id, `用 banyan 的 close_session 工具结束会话「${out.workerName}」。工具返回后把返回的原文完整告诉我，不要做别的。`);
  out.closedAnswer = answer(out.closed, "用 banyan 的 close_session");
  const closedNode = await named(worker);
  out.treeChangedByItself = out.cardBefore && !out.cardBefore.canContinue ? await waitCard(worker, "ended") : false;
  out.cardAfterClose = await card(worker);
  out.activityAfterClose = await activity();
  await shot("after-close");
  out.afterClose = {
    status: closedNode.status,
    endedAt: closedNode.run?.endedAt,
    directoryStays: !!closedNode.cwdExists,
    commitsStay: feature?.path ? git(feature.path, "rev-list", "--count", `${feature.baseCommit}..HEAD`) : null,
    taskStays: closedNode.task?.text.slice(0, 30),
    byWhom: (await timeline(worker)).filter((e) => e.event === "server" && /stop requested/.test(String(e.detail))).map((e) => e.detail),
    askerDid: (await timeline(planner.id)).filter((e) => e.event === "request" && /close-session|resume-session/.test(String(e.detail))).map((e) => e.detail),
    plannerStillRunning: (await named(planner.id)).status,
  };

  // 3. It continues that session: the same conversation is running again.
  out.resumed = await ask(planner.id, `用 banyan 的 resume_session 工具让会话「${out.workerName}」接着原来的对话运行。工具返回后把返回的原文完整告诉我，不要做别的。`);
  out.resumedAnswer = answer(out.resumed, "用 banyan 的 resume_session");
  const resumedNode = await named(worker);
  await show(worker);
  out.resumedUp = await ready(worker);
  const resumedScreen = await screen(worker);
  out.afterResume = {
    status: resumedNode.status,
    sameConversation: resumedNode.run?.resumedFrom === closedNode.run?.runId,
    screenHasEarlierWork: /导出/.test(resumedScreen),
    cardRunningAgain: (await card(worker))?.canContinue === false,
  };
  await shot("after-resume");
  // Right after, as the tool's answer says, a message reaches it and it answers.
  out.messaged = await ask(
    planner.id,
    `现在马上用 SendMessage 给「${out.workerName}」发这句话：“你刚才完成的任务是什么？一句话回答，不要调用任何工具，也不要用 SendMessage 回复。”把 SendMessage 返回的原文完整告诉我，不要做别的。`,
  );
  out.workerAnswered = await settles(worker, 120_000);
  out.afterMessage = {
    turnFromTheOtherSession: (await timeline(worker)).some((e) => e.event === "UserPromptSubmit" && /另一个会话/.test(String(e.detail))),
    screen: tail(await screen(worker), 14),
    plannerMail: (await named(planner.id)).mail,
  };
  await shot("after-message");

  // 4. What is refused: ending itself; ending the session that opened it. Nothing ends.
  out.selfTried = await ask(planner.id, `用 banyan 的 close_session 工具结束会话「${out.plannerName}」（就是你自己）。工具返回后把返回的原文完整告诉我，不要做别的。`);
  out.selfAnswer = answer(out.selfTried, "用 banyan 的 close_session");
  out.openerTried = await ask(worker, `用 banyan 的 close_session 工具结束会话「${out.plannerName}」。工具返回后把返回的原文完整告诉我，不要做别的。`);
  out.openerAnswer = answer(out.openerTried, "用 banyan 的 close_session");
  out.afterRefusals = { planner: (await named(planner.id)).status, worker: (await named(worker)).status };

  // 5. A session that is not used for now is ended, and lies on the tree as one to continue.
  out.closedAgain = await ask(planner.id, `会话「${out.workerName}」暂时不用了：再用 banyan 的 close_session 工具结束它，把返回的原文完整告诉我，不要做别的。`);
  out.closedAgainAnswer = answer(out.closedAgain, "暂时不用了");
  out.treeChangedAgain = await waitCard(worker, "ended");
  out.activityAtEnd = await activity();
  await shot("at-end");
  out.holds = {
    openedByTool: out.opened.screen.includes("open_session") && !!feature?.path && out.worktree.commitsBefore > 0,
    closedByTool: /已经结束/.test(out.closedAnswer) && out.afterClose.status === "exited" && !!out.afterClose.endedAt,
    directoryAndWorkStay: out.afterClose.directoryStays && out.afterClose.commitsStay === out.worktree.commitsBefore && /README/.test(out.afterClose.taskStays ?? ""),
    treeChangedByItself: out.treeChangedByItself === true && out.cardAfterClose?.canContinue === true && out.cardBefore?.canContinue === false,
    saidByWhom: out.afterClose.byWhom.some((d) => d === `stop requested: terminate by session ${out.plannerName}`) && out.afterClose.askerDid.includes(`close-session: ${out.workerName}`),
    activitySaysIt: out.activityAfterClose.some((l) => l.includes(`被「${out.plannerName}」结束了`)) && out.activityAfterClose.some((l) => l.includes(`结束了会话「${out.workerName}」`)),
    resumedByTool: /接着原来的对话/.test(out.resumedAnswer) && out.afterResume.status === "running" && out.afterResume.sameConversation && out.afterResume.cardRunningAgain,
    sameConversationUp: out.resumedUp === true && out.afterResume.screenHasEarlierWork,
    messageReachedIt: out.afterMessage.turnFromTheOtherSession && out.workerAnswered === true && /README/.test(out.afterMessage.screen),
    itselfRefused: /不能结束自己/.test(out.selfAnswer) && out.afterRefusals.planner === "running",
    openerRefused: /不能结束开你的那个会话/.test(out.openerAnswer) && out.afterRefusals.planner === "running" && out.afterRefusals.worker === "running",
    endedAgainOnTheTree: /已经结束/.test(out.closedAgainAnswer) && out.treeChangedAgain === true,
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
} finally {
  await end();
}
writeFileSync(join(EVIDENCE, `${STAMP}-close-and-resume-session.json`), JSON.stringify(out, null, 1));
const short = (r) => (r ? { timedOut: r.timedOut, screen: r.screen?.slice(-500) } : null);
console.log(
  JSON.stringify(
    {
      holds: out.holds,
      allHold: out.allHold,
      error: out.error,
      closedAnswer: out.closedAnswer?.slice(-420),
      resumedAnswer: out.resumedAnswer?.slice(-420),
      afterClose: out.afterClose,
      afterResume: out.afterResume,
      afterMessage: out.afterMessage,
      selfAnswer: out.selfAnswer?.slice(-260),
      openerAnswer: out.openerAnswer?.slice(-260),
      activityAtEnd: out.activityAtEnd,
      cardBefore: out.cardBefore,
      cardAfterClose: out.cardAfterClose,
      opened: short(out.opened),
      messaged: short(out.messaged),
      sessions: out.sessions,
    },
    null,
    1,
  ),
);
process.exit(0);
