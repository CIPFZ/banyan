// Phase-1 acceptance run with real Claude Code, driven through the page in a headless browser.
//
//   node experiments/phase1/acceptance.mjs [--only=a,b,c] [--skip=h]
//
// It expects the workbench to run on BANYAN_PORT (default 7690) with data directory BANYAN_DATA
// (default ~/.banyan-verify), started with `--permission-mode default` so that real authorization
// prompts appear, and with `--peer-messages off` so that its sessions stay off the channel through
// which Claude Code sessions of this user message each other (it restarts the instance in step l
// with the same). Every step sends real input to the page and records what the page, the workbench
// state and git report. Replies come only from real Claude Code sessions.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, consoleLog, observe, steps } from "./drive.mjs";
import * as ui from "./page.mjs";

const DATA = process.env.BANYAN_DATA ?? `${process.env.HOME}/.banyan-verify`;
const PORT = Number(process.env.BANYAN_PORT ?? 7690);
const WORKBENCH = new URL("../../workbench/", import.meta.url).pathname;
/** The two sample repositories (make-samples.sh); BANYAN_SAMPLES points to another copy of them. */
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples`;
const BANYAN_REPO = "/data/workspace/banyan";
/** A clone of the real repository at the commit that holds the workbench under test (make-candidate.sh). */
const CANDIDATE = process.env.BANYAN_CANDIDATE ?? `${process.env.HOME}/.banyan-verify-samples/banyan-candidate`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATE = new Date().toISOString().slice(0, 10);
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const only = (process.argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "").split(",").filter(Boolean);
/** Name of the record file: `<date>-p1-<record>.json`; a supplementary run uses its own name. */
const RECORD = process.env.BANYAN_RECORD ?? "run";
/** Screenshots of a run are named after its record, except the first run's, which keep the plain names. */
const PREFIX = RECORD === "run" ? "" : `${RECORD}-`;
/** Steps that only run when asked for by name: they work on an existing run's state, or need the
 *  uncommitted code to be in the repository's history (n). */
const EXTRA = ["n", "r", "y", "p", "v", "w"];
const ORDER = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "z", "s", "o", "ma", "mb", "mc", "md", "me"];
const skip = (process.argv.find((a) => a.startsWith("--skip="))?.slice(8) ?? "").split(",").filter(Boolean);

import { join } from "node:path";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => new Date().toTimeString().slice(0, 8);
const log = (...a) => console.log(`[${clock()}]`, ...a);
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { encoding: "utf8", cwd }).trim();
const git = (cwd, ...args) => sh("git", ["-c", "safe.directory=*", "-C", cwd, ...args]);
/** `git status --porcelain` lines keep their leading code column. */
const gitStatus = (cwd) => execFileSync("git", ["-c", "safe.directory=*", "-C", cwd, "status", "--porcelain"], { encoding: "utf8" }).replace(/\n$/, "");
const tails = (text, n) =>
  text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-n)
    .join("\n");
/** The last part of the screen, where the latest reply is. (Claude Code's footer also contains "●",
 *  so "everything after the last bullet" is not a reply.) */
const replyBlock = (text) => tails(text, 40);
/** The last lines of the last reply, for the record. */
const lastReply = (text) => tails(replyBlock(text), 6);

mkdirSync(EVIDENCE, { recursive: true });
const RECORD_FILE = `${EVIDENCE}/${DATE}-p1-${RECORD}.json`;
/** With BANYAN_APPEND=1 the steps go into the existing record of that name. */
const APPEND = process.env.BANYAN_APPEND === "1" && existsSync(RECORD_FILE);
const record = {
  date: DATE,
  environment: {
    node: process.version,
    tclaude: sh("tclaude", ["--version"]).split("\n")[0],
    git: sh("git", ["--version"]),
    holder: "direct",
    permissionMode: "default",
    dataDir: DATA,
    note: "受控验证：sample-backend、sample-frontend 是明确标注的示例仓库；自用一步使用真实仓库的候选克隆。所有回复来自真实的 Claude Code 会话，输入由无头浏览器经页面发送。",
  },
  steps: [],
};
/** A run that joins an existing record keeps its steps and its console entries. */
const earlier = APPEND ? JSON.parse(readFileSync(RECORD_FILE, "utf8")) : null;
if (earlier) {
  record.steps = earlier.steps;
  record.browserConsoleErrors = earlier.browserConsoleErrors ?? [];
}

let page;
let ctx;

async function state() {
  return observe(page);
}
async function nodeState(id) {
  return (await state()).nodes.find((n) => n.id === id) ?? null;
}
async function screen(id) {
  return steps.screen({ page }, id);
}
async function waitText(id, pattern, timeout) {
  return steps.wait({ page }, id, pattern, String(timeout));
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
async function save(name, id) {
  await page.screenshot({ path: `${EVIDENCE}/${DATE}-p1-${PREFIX}${name}.png` });
  if (id) writeFileSync(`${EVIDENCE}/${DATE}-p1-${PREFIX}${name}.txt`, `节点 ${id} 的屏幕（最后 60 行非空内容）\n\n${tails(await screen(id), 60)}\n`);
}
/** Features as the page state lists them: "id [project|repo] title branch path". */
async function featureByTitle(title) {
  const f = (await state()).features.find((x) => x.split(" ")[2] === title);
  assert(f, `状态里没有功能 ${title}`);
  const [id, owners, , branch, path] = f.split(" ");
  const [project, repo] = owners.slice(1, -1).split("|");
  return { id, project, repo, title, branch, path };
}
async function nodeOf(title) {
  const f = await featureByTitle(title);
  return (await state()).nodes.find((n) => n.featureId === f.id);
}

async function run(code, title, fn) {
  if (only.length && !only.includes(code)) return null;
  if (skip.includes(code)) {
    log(`－ ${code} ${title}（已跳过）`);
    return null;
  }
  const started = Date.now();
  log(`▶ ${code} ${title}`);
  if (APPEND) record.steps = record.steps.filter((x) => x.code !== code);
  try {
    const result = (await fn()) ?? {};
    record.steps.push({ code, title, ok: true, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), ...result });
    log(`✔ ${code} ${title}（${Math.round((Date.now() - started) / 1000)}s）`);
    return result;
  } catch (e) {
    record.steps.push({ code, title, ok: false, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), error: e.message });
    log(`✖ ${code} ${title}: ${e.message}`);
    await page.screenshot({ path: `${EVIDENCE}/${DATE}-p1-${PREFIX}failed-${code}.png` }).catch(() => undefined);
    return null;
  } finally {
    writeFileSync(`${EVIDENCE}/${DATE}-p1-${RECORD}.json`, JSON.stringify(record, null, 1));
  }
}

// ---------- page actions, the same ones a person has ----------

async function submitDialog() {
  await page.click("[role=dialog] button[type=submit]");
  await page.waitForFunction(() => !document.querySelector("[role=dialog] form") || document.querySelector("[role=dialog] [role=alert]")?.textContent, null, { timeout: 60_000 });
  const error = await page.evaluate(() => document.querySelector("[role=dialog] [role=alert]")?.textContent ?? "");
  assert(!error, `对话框报错：${error}`);
  await sleep(400);
}

async function createProject(name) {
  await ui.ensurePanel(page, "toggle-sidebar", true);
  await page.click('[data-slot="sidebar"] [data-action="new-project"]');
  await page.fill("#project-name", name);
  await submitDialog();
  const project = (await state()).projects.find((p) => p.endsWith(` ${name}`));
  assert(project, `项目 ${name} 没有出现在状态里`);
  return project.split(" ")[0];
}

async function addRepo(kind, location, name, note) {
  await ui.ensurePanel(page, "toggle-sidebar", true);
  await page.click('[data-slot="sidebar"] [data-action="add-repo"]');
  if (kind === "git") await page.click('[role="radio"]:has-text("Git 地址")');
  await page.fill("#repo-location", location);
  await page.fill("#repo-name", name);
  await page.fill("#repo-note", note);
  await submitDialog();
  const repo = (await state()).repos.find((r) => r.split(" ")[1] === name);
  assert(repo, `仓库 ${name} 没有出现在状态里`);
  return repo.split(" ")[0];
}

async function createRequirement(title, brief) {
  await ui.ensurePanel(page, "toggle-sidebar", true);
  await page.click('[data-slot="sidebar"] [data-action="new-requirement"]');
  await page.fill("#requirement-title", title);
  await page.fill("#requirement-brief", brief);
  await submitDialog();
  const req = (await state()).requirements.find((r) => r.endsWith(` ${title}`));
  assert(req, `需求 ${title} 没有出现在状态里`);
  return req.split(" ")[0];
}

/** Creates a feature (repoName picks the repository); the workbench then starts Claude Code in its worktree. */
/** Creates a feature from the tree, which is where the button is; the page then enters the new session. */
async function newFeature(repoName, title) {
  await ui.backToTree(page);
  await page.click('[data-action="new-feature"]');
  await page.click("[role=dialog] [data-slot=select-trigger]");
  await page.locator("[role=option][data-repo]", { hasText: repoName }).first().click();
  await page.fill("#feature-title", title);
  await submitDialog();
  await page.waitForFunction(
    () => {
      const b = window.__banyan;
      return b.state().nodes.find((x) => x.id === b.active())?.status === "running";
    },
    null,
    { timeout: 30_000 },
  );
  // The node that was just opened: a retry may have left another node with the same title.
  const s = await state();
  return s.nodes.find((x) => x.id === s.active) ?? nodeOf(title);
}

/** Shows the requirement's tree, from wherever the page is: pick its project, then the requirement. */
async function showRequirement(requirementId) {
  const s = await state();
  const req = s.requirements.find((r) => r.split(" ")[0] === requirementId);
  assert(req, `状态里没有需求 ${requirementId}`);
  const project = req.match(/\[([a-z0-9_]+)\]/)[1];
  await ui.showRequirement(page, requirementId);
  await page.waitForFunction(() => document.querySelectorAll("[role=treeitem]").length > 0, null, { timeout: 15_000 });
  await sleep(300);
}
async function requirementOf(node) {
  return (await state()).requirements.find((r) => r.split(" ")[0] === node.req)?.split(" ")[0] ?? null;
}

async function select(id) {
  await ui.selectSession(page, id);
  await sleep(350);
  assert((await state()).active === id, `当前节点不是 ${id}`);
  await steps.focus({ page });
}

async function startNode(id) {
  await select(id);
  await ui.primary(page, "start");
  await page.waitForFunction((node) => window.__banyan.state().nodes.find((x) => x.id === node)?.status === "running", id, { timeout: 30_000 });
}

async function resumeNode(id) {
  await select(id);
  if ((await nodeState(id)).status === "running") return;
  await ui.primary(page, "resume");
  await page.waitForFunction((node) => window.__banyan.state().nodes.find((x) => x.id === node)?.status === "running", id, { timeout: 30_000 });
}

/** Claude Code asks once per directory whether the person trusts it; answer in the node's own terminal. */
async function acceptTrust(id) {
  // Claude Code records trust per repository root, so later worktrees of the same repository are not asked.
  if (/manual mode on|bypass permissions on|accept edits on/.test(await screen(id))) return false;
  try {
    await waitText(id, "Yes, I trust this folder", 40_000);
  } catch {
    return false;
  }
  await select(id);
  await page.keyboard.press("ArrowDown");
  await sleep(250);
  await page.keyboard.press("Enter");
  return true;
}

/** Claude Code's input box is up. The hint in its footer depends on the repository and the permission mode. */
async function waitReady(id) {
  await waitText(id, "manual mode on|bypass permissions on|accept edits on", 180_000);
}

/** Waits until the node's Claude Code has taken the input just submitted and started working. */
async function taken(id) {
  await page.waitForFunction(
    (node) => {
      const n = window.__banyan.state().nodes.find((x) => x.id === node);
      return n?.status === "exited" || n?.agentState === "working" || !!n?.attention;
    },
    id,
    { timeout: 60_000 },
  );
}
/** What is in Claude Code's input box: the last line of its screen that starts with its prompt sign. */
async function inputBox(id) {
  const lines = (await screen(id)).split("\n").filter(Boolean);
  const last = lines.findLast((l) => /^\s*❯/.test(l)) ?? "";
  return last.replace(/^\s*❯\s*/, "").trim();
}

/** Waits until Claude Code echoes a key, which it does only once it reads the keyboard. A session
 *  continued after a restart of the workbench shows its last screen before its program is up, and
 *  what is typed until then is held by the terminal and read at once, as if pasted: on 2026-12-09
 *  the question of step l went into the input box followed by a line break instead of being
 *  submitted (five attempts to do the same steps on their own all submitted). One key is typed and
 *  taken back; a draft already in the box says the program has taken keys since it was shown. */
async function listening(id) {
  if (await inputBox(id)) return;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.type("x");
    for (let j = 0; j < 10; j++) {
      await sleep(200);
      const box = await inputBox(id);
      if (!/x/.test(box)) continue;
      for (let k = 0; k < box.length; k++) await page.keyboard.press("Backspace");
      for (let n = 0; n < 20 && (await inputBox(id)); n++) await sleep(150);
      return;
    }
  }
  throw new Error(`会话 ${id} 的 Claude Code 两分钟内没有读键盘`);
}

/** Types into the node's terminal the way an input method does, and optionally submits it. */
async function ask(id, text, { submit = true } = {}) {
  await select(id);
  await listening(id);
  await steps.ime(ctx, text);
  if (!submit) return;
  await page.keyboard.press("Enter");
  await taken(id);
}

/**
 * Waits for the node's Claude Code to finish its turn. With `approve`, a real authorization prompt
 * is answered in the node's terminal (as the person would); without it, the wait ends at the first
 * prompt so that the caller can look at the notice first.
 */
async function settle(id, { approve = true, remember = true, timeout = 600_000 } = {}) {
  const end = Date.now() + timeout;
  const prompts = [];
  for (;;) {
    const n = await nodeState(id);
    assert(n, `节点 ${id} 不存在`);
    if (n.status === "exited") return { state: "exited", prompts };
    if (n.status === "running" && n.agent === "waiting" && !n.attention) return { state: "waiting", prompts };
    if (n.status === "running" && n.attention) {
      if (!approve) return { state: "attention", attention: n.attention, prompts };
      prompts.push({ at: clock(), attention: n.attention });
      await select(id);
      const text = await screen(id);
      // "2. Yes, and don't ask again …" / "2. Yes, allow all edits during this session" keeps the
      // number of prompts down; a question gets its first option.
      if (remember && String(n.attention).startsWith("permission") && /don't ask again|allow all edits during this session/.test(text)) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
    }
    assert(Date.now() < end, `节点 ${id} 一直没有空闲（${n.status}/${n.agent}${n.attention ? `，待处理：${n.attention}` : ""}）`);
    await sleep(800);
  }
}

// ---------- the workbench process, for the restart step ----------

function serverPid() {
  try {
    return Number(readFileSync(`${DATA}/server.pid`, "utf8").split(" ")[0]);
  } catch {
    return null;
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function stopServer() {
  const pid = serverPid();
  // A hard kill, as when the machine or the process dies without warning.
  process.kill(pid, "SIGKILL");
  for (let i = 0; i < 60 && alive(pid); i++) await sleep(500);
  assert(!alive(pid), `服务进程 ${pid} 没有在 30 秒内退出`);
}
async function startServer() {
  const out = openSync(`${DATA}/server.log`, "a");
  // The verification instance stays on this machine's loopback address; the owner's instance listens more widely.
  const child = spawn("node", ["dist/src/server.js", "--port", String(PORT), "--data", DATA, "--permission-mode", "default", "--peer-messages", "off", "--listen", "127.0.0.1"], {
    cwd: WORKBENCH,
    detached: true,
    stdio: ["ignore", out, out],
    env: {
      HOME: process.env.HOME,
      USER: process.env.USER,
      LOGNAME: process.env.LOGNAME,
      SHELL: "/bin/bash",
      PATH: "/root/.nvm/versions/node/v22.23.3/bin:/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin",
      TZ: "Asia/Shanghai",
      LANG: "C.UTF-8",
    },
  });
  child.unref();
  closeSync(out);
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(ORIGIN, { headers: { origin: ORIGIN } });
      if (res.status === 200) return;
    } catch {
      /* not listening yet */
    }
    await sleep(500);
  }
  throw new Error("工作台没有在 30 秒内启动");
}

// ---------- steps ----------

const prompts = {
  backendTask:
    "在这个 worktree 里实现“授权续期”的后端部分：1）在 src/accounts.js 新增 renewToken(name)，为指定账号签发新令牌并把 expiresAt 往后延 DEFAULT_TTL_SECONDS，返回更新后的账号；账号不存在时抛出错误。2）把常量 DEFAULT_TTL_SECONDS 从 3600 改为 1800。3）在 test/ 里为 renewToken 补充测试。运行 npm test，全部通过后用 git 提交（中文提交说明）。不要 push。完成后用一句话说明结果。",
  projectTask:
    "账号池项目有 backend（Node，src/accounts.js 维护账号与令牌过期时间）和 frontend（Node，src/format.js 显示到期时间）两个仓库。需求“授权续期”：账号令牌到期后由后端续期，前端显示新的到期时间。本方案的代号是“榕树-17”，请记住。请给出简短的实现方案（3 到 5 条）：两个仓库各改什么、接口约定是什么。回复控制在 200 字内，不要读取或修改任何文件。",
  frontendTask: "请阅读 src/format.js 和 test/format.test.js，说明前端现在怎样显示令牌到期时间，并为“授权续期”提出需要做的改动（100 字以内）。暂时不要修改任何文件。",
  exportTask:
    "在这个 worktree 里实现“账号导出”：1）在 src/accounts.js 新增 exportAccounts()，把账号列表转成 CSV 字符串（首行是表头），并在 test/ 里补充测试。2）把常量 DEFAULT_TTL_SECONDS 从 3600 改为 7200。3）运行 npm test。重要：不要提交，所有改动保留为未提交状态。完成后用一句话说明。",
  // The self-use task is small, has one right shape of result (one file, one commit) and makes the
  // session build and test the workbench it is working in. The dependencies are those of the
  // checkout that runs this scenario; the worktree has none of its own, and git ignores them.
  // The self-use task is small, has one right shape of result (one file, one commit) and makes the
  // session build and test the workbench it is working in. It asks for cases the table does not have
  // yet, so it stays a task after an earlier result was brought into the repository. The dependencies
  // are those of the checkout that runs this scenario; the worktree has none of its own.
  banyanTask:
    "这是 Banyan 仓库的一个 worktree，当前目录是仓库根。任务：给 workbench/test/git.test.ts 里 repoKey 的 keys 表补充用例" +
    "（repoKey 是 workbench/src/git.ts 里的纯函数：一个仓库地址的各种写法对应同一个键）。先读这张表里已有的输入，然后新增至少 8 个表里还没有的地址写法，" +
    "例如带端口的 https 地址、路径里有百分号编码的地址、结尾带 .git/ 的 scp 写法、主机名大小写不同的地址；每一行的期望值直接按 repoKey 的实现推出来，" +
    "不需要运行代码做实验，也不需要查 Git 怎么处理地址。步骤：先执行 " +
    `\`ln -sfn ${WORKBENCH}node_modules workbench/node_modules\`` +
    " 和 " +
    `\`ln -sfn ${WORKBENCH}web/node_modules workbench/web/node_modules\`` +
    "（依赖已安装在运行验收的检出里，这两个 node_modules 都已被 git 忽略），再在 workbench 目录运行 " +
    "`npm run typecheck` 和 `npm test`。全部通过后只提交 workbench/test/git.test.ts，用中文写提交说明，不要 push，不要修改其他文件，不要改 src。" +
    "觉得实现本身可疑的地方，在回复里提一句即可。完成后用一句话说明新增了哪几类用例。",
};

const ttlIn = (path, revision) => {
  const text = revision ? git(path, "show", `${revision}:src/accounts.js`) : readFileSync(`${path}/src/accounts.js`, "utf8");
  return text.match(/DEFAULT_TTL_SECONDS = (\d+)/)?.[1] ?? null;
};
const hasIn = (path, name) => readFileSync(`${path}/src/accounts.js`, "utf8").includes(name);

/** A session that was already running before the self-use step, to show it was not disturbed. */
let older = null;

const flows = {
  // The flow a person uses first: project, repository, requirement, a repository session.
  async a() {
    await ui.connected(page, 20_000);
    await save("01-home");
    const project = await createProject("账号池（受控验证）");
    const repo = await addRepo("local", `${SAMPLES}/sample-backend`, "backend", "账号池后端服务：令牌签发与续期");
    const requirement = await createRequirement("授权续期", "账号令牌到期后由后端续期，前端显示新的到期时间。先在项目 CC 讨论方案，再由 backend、frontend 分别实现。");
    const s = await state();
    const entry = s.nodes.find((n) => n.req === requirement && n.kind === "project");
    const node = await newFeature("backend", "token-renewal");
    const trusted = await acceptTrust(node.id);
    await waitReady(node.id);
    const cwdLine = (await screen(node.id)).split("\n").find((l) => /\.banyan-verify[-a-z0-9]*\/worktrees/.test(l))?.trim() ?? "";
    // Claude Code shows the home directory as "~".
    assert(cwdLine.replace("~", process.env.HOME).includes(node.cwd), `Claude Code 没有在功能的 worktree 里启动：屏幕显示 ${cwdLine}，节点目录 ${node.cwd}`);
    await save("02-feature-started", node.id);
    return {
      project,
      repo,
      requirement,
      entryNode: { id: entry.id, status: entry.status, cwd: entry.cwd },
      feature: await featureByTitle("token-renewal"),
      node: { id: node.id, pid: node.pid, status: node.status },
      trustPromptAnsweredInTerminal: trusted,
      claudeCodeWorkingDirectory: cwdLine,
    };
  },

  async b() {
    const node = await nodeOf("token-renewal");
    const t0 = Date.now();
    await ask(node.id, prompts.backendTask);
    const done = await settle(node.id);
    const text = await screen(node.id);
    await save("03-feature-committed", node.id);
    const { path, branch } = await featureByTitle("token-renewal");
    const commits = git(path, "log", "--format=%h %s", "main..HEAD").split("\n");
    const original = `${SAMPLES}/sample-backend`;
    assert(done.state === "waiting", `后端会话没有正常结束：${done.state}`);
    assert(commits.length >= 1, "功能分支上没有新的提交");
    assert(git(path, "status", "--porcelain") === "", "提交后功能目录还有未提交改动");
    assert(git(original, "status", "--porcelain") === "" && git(original, "rev-parse", "--abbrev-ref", "HEAD") === "main", "原始检出被改动");
    return {
      turnSeconds: Math.round((Date.now() - t0) / 1000),
      state: done.state,
      authorizationPrompts: done.prompts,
      branch,
      commits,
      worktreeStatus: "(clean)",
      originalCheckout: { branch: "main", status: "(clean)" },
      reply: lastReply(text),
    };
  },

  async c() {
    const node = await nodeOf("token-renewal");
    const before = await nodeState(node.id);
    await page.reload();
    await ui.connected(page, 20_000);
    await sleep(1500);
    const after = await nodeState(node.id);
    const s = await state();
    const text = await screen(node.id);
    await save("04-after-refresh", node.id);
    assert(s.active === node.id, `刷新后不在原来的节点：${s.active}`);
    assert(after.runId === before.runId && after.pid === before.pid, "刷新后进程变了");
    assert(after.runCount === before.runCount, "刷新启动了新的运行");
    assert(/renewToken|续期/.test(text), "刷新后没有回到原来的对话");
    const head = await ui.headText(page);
    return { url: s.url, sameProcess: after.pid, runCount: after.runCount, status: after.status, cwd: after.cwd, head, screenReplayed: true };
  },

  async d() {
    await addRepo("local", `${SAMPLES}/sample-frontend`, "frontend", "账号池管理页面");
    const node = await newFeature("frontend", "expiry-display");
    await acceptTrust(node.id);
    await waitReady(node.id);
    const t0 = Date.now();
    await ask(node.id, prompts.frontendTask);
    await settle(node.id);
    const text = await screen(node.id);
    await save("05-frontend-session", node.id);
    assert(/到期|formatExpiry/.test(text), "前端会话没有回答");
    return { turnSeconds: Math.round((Date.now() - t0) / 1000), feature: await featureByTitle("expiry-display"), reply: lastReply(text) };
  },

  async e() {
    const s = await state();
    const requirement = s.requirements.find((r) => r.endsWith(" 授权续期"));
    const root = s.nodes.find((n) => n.req === requirement.split(" ")[0] && n.kind === "project");
    await startNode(root.id);
    const trusted = await acceptTrust(root.id);
    await waitReady(root.id);
    const t0 = Date.now();
    await ask(root.id, prompts.projectTask);
    // The person moves to another node while the project CC thinks; its finished reply is reported.
    await select((await nodeOf("token-renewal")).id);
    const done = await settle(root.id);
    const noticed = await state();
    const replyNotice = noticed.notices.find((n) => n.node === root.id);
    await save("06a-reply-notice", (await nodeOf("token-renewal")).id);
    const bell = await steps.attention({ page });
    assert(replyNotice && /已回复，等你继续/.test(replyNotice.text), `另一个节点回复后待处理列表里没有它：${JSON.stringify(noticed.notices)}`);
    assert(bell.items.some((i) => i.node === root.id && /已回复/.test(i.text)), `铃铛的列表里没有这条回复：${JSON.stringify(bell.items)}`);
    assert(bell.focusStayedOn === (await nodeOf("token-renewal")).id, "读待处理列表时焦点离开了正在看的会话");
    await ui.gotoWaiting(page, root.id);
    await sleep(800);
    const opened = await state();
    assert(opened.active === root.id && !opened.notices.some((n) => n.node === root.id), "打开已回复的节点后提示没有解除");
    const text = await screen(root.id);
    await save("06-project-discussion", root.id);
    assert(text.includes("榕树-17"), "项目 CC 的回复里没有方案代号");
    assert(done.prompts.length === 0, "只讨论方案时项目 CC 请求了工具授权");
    return {
      nodeId: root.id,
      cwd: root.cwd,
      trustPromptAnsweredInTerminal: trusted,
      turnSeconds: Math.round((Date.now() - t0) / 1000),
      replyNotice: replyNotice.text,
      reply: lastReply(text),
    };
  },

  async f() {
    const s0 = await state();
    const sample = s0.requirements.find((r) => r.endsWith(" 授权续期")).split(" ")[0];
    const root = s0.nodes.find((n) => n.kind === "project" && n.req === sample);
    const backend = await nodeOf("token-renewal");
    const frontend = await nodeOf("expiry-display");
    // Unsubmitted input in two nodes, a look at a third, then back again.
    const draftRoot = "我们的方案代号是什么？只用一句话回答，不要读取文件。";
    const draftBackend = "不运行任何命令，只凭这段对话说明：你刚才提交了什么？一句话。";
    await ask(root.id, draftRoot, { submit: false });
    await ask(backend.id, draftBackend, { submit: false });
    await select(frontend.id);
    const screenFrontend = await screen(frontend.id);
    await select(backend.id);
    const backBackend = await screen(backend.id);
    await select(root.id);
    const backRoot = await screen(root.id);
    assert(!screenFrontend.includes("方案代号") && !screenFrontend.includes("只凭这段对话"), "别的节点的草稿出现在前端会话里");
    assert(backBackend.includes("只凭这段对话"), "切回后端会话后草稿丢失");
    assert(backRoot.includes("方案代号"), "切回项目 CC 后草稿丢失");
    // Hiding the sidebar gives the terminal the window's width; nothing changes for the session.
    const pidBefore = (await nodeState(root.id)).pid;
    const widthWithSidebar = await page.evaluate(() => document.querySelector("[data-slot=terminals]").getBoundingClientRect().width);
    await page.click('[data-action="toggle-sidebar"]');
    await sleep(600);
    const hidden = await state();
    const termWidth = await page.evaluate(() => document.querySelector("[data-slot=terminals]").getBoundingClientRect().width);
    await page.click('[data-action="toggle-sidebar"]');
    await sleep(800);
    const restored = await state();
    assert(hidden.panels.sidebar === false, `收起边栏后边栏还在：${JSON.stringify(hidden.panels)}`);
    assert(termWidth > widthWithSidebar + 180, `收起边栏后终端没有变宽：${termWidth}px，原来 ${widthWithSidebar}px`);
    assert(restored.panels.sidebar, `显示边栏后边栏没有回来：${JSON.stringify(restored.panels)}`);
    assert((await nodeState(root.id)).pid === pidBefore, "收起、显示边栏改变了进程");
    assert((await screen(root.id)).includes("方案代号"), "收起、显示边栏后草稿丢失");
    await save("07-drafts-kept", root.id);
    // Submitting the kept input continues each discussion.
    await page.keyboard.press("Enter");
    await taken(root.id);
    await settle(root.id);
    const replyRoot = await screen(root.id);
    await save("08-project-continues", root.id);
    await select(backend.id);
    await page.keyboard.press("Enter");
    await taken(backend.id);
    await settle(backend.id);
    const replyBackend = await screen(backend.id);
    assert(replyBlock(replyRoot).includes("榕树-17"), "项目 CC 切回后没有接上原讨论");
    assert(/[0-9a-f]{7}/.test(replyBlock(replyBackend)), "后端会话切回后没有说出提交号");
    return {
      drafts: { projectCc: draftRoot.slice(0, 12), backend: draftBackend.slice(0, 8), frontendShowedNeither: true },
      sidebarHidden: { termWidthWithSidebar: widthWithSidebar, termWidth, sameProcess: pidBefore, restored: true },
      projectReply: lastReply(replyRoot),
      backendReply: lastReply(replyBackend),
    };
  },

  async g() {
    const root = (await state()).nodes.find((n) => n.kind === "project" && n.pid);
    const frontend = await nodeOf("expiry-display");
    // A real authorization prompt in another node while this page is typing here.
    await ask(frontend.id, "请运行 npm test 并告诉我测试结果。");
    const pending = await settle(frontend.id, { approve: false, timeout: 240_000 });
    const noticedAt = Date.now();
    const draft = "这是留在项目 CC 里的一段未提交草稿";
    await ask(root.id, draft, { submit: false });
    await sleep(2500);
    const s = await state();
    const notice = s.notices.find((n) => n.node === frontend.id);
    await save("09-authorization-notice", root.id);
    // The tree while another session is blocked: that is where the person would see it.
    await ui.treeShot(page, `${EVIDENCE}/${DATE}-p1-${PREFIX}09a-tree-authorization.png`);
    const bell = await steps.attention({ page });
    assert(pending.state === "attention" && pending.attention.startsWith("permission"), `前端会话没有出现工具授权提示：${JSON.stringify(pending)}`);
    assert(s.active === root.id && s.focused === root.id, "提示出现时焦点离开了正在输入的节点");
    assert((await screen(root.id)).includes(draft), "提示出现后草稿丢失");
    assert(notice && /等待工具授权/.test(notice.text), "待处理列表里没有工具授权提示");
    assert(bell.items.some((i) => i.node === frontend.id && /等待工具授权/.test(i.text)) && bell.focusStayedOn === root.id, `铃铛的列表里没有这条授权提示，或读它时焦点移动了：${JSON.stringify(bell)}`);
    await ui.gotoWaiting(page, frontend.id);
    await sleep(800);
    const s2 = await state();
    const dialog = await screen(frontend.id);
    await save("10-authorization-target", frontend.id);
    assert(s2.active === frontend.id && s2.focused === frontend.id, "“前往”没有切换到等待授权的节点");
    assert(/Do you want|proceed|permit/.test(dialog), "切过去后没有看到授权对话框");
    // Answered with a plain yes. "Yes, and don't ask again" would cover the next npm test as well,
    // and step i needs a request of its own to withdraw (on 2026-12-07 it covered it).
    await settle(frontend.id, { remember: false });
    const after = await state();
    assert(!after.notices.some((n) => n.node === frontend.id), "回应后提示没有解除");
    const node = after.nodes.find((n) => n.id === frontend.id);
    assert(node.lastClear?.confirmed === true, "提示不是由 Claude Code 的事件确认解除的");
    return {
      notice: notice.text,
      stayedOn: { node: root.id, draftKept: true },
      pendingUntilAnsweredMs: Date.now() - noticedAt,
      dialog: tails(dialog, 12),
      clearedBy: node.lastClear.by,
      clearedConfirmedByEvent: true,
    };
  },

  async h() {
    const frontend = await nodeOf("expiry-display");
    await ask(frontend.id, "请用 AskUserQuestion 向我提一个问题：到期时间用“分钟”还是“小时”显示？给出两个选项。在我回答之前不要做别的。");
    const pending = await settle(frontend.id, { approve: false, timeout: 240_000 });
    assert(pending.state === "attention", `前端会话没有出现提问：${JSON.stringify(pending)}`);
    await page.waitForFunction((id) => window.__banyan.state().nodes.find((n) => n.id === id)?.attention?.kind === "question", frontend.id, { timeout: 60_000 });
    const root = (await state()).nodes.find((n) => n.kind === "project" && n.name === "项目 CC");
    const draft = "项目 CC 的第二条草稿";
    await ask(root.id, draft, { submit: false });
    await sleep(800);
    const s = await state();
    const notice = s.notices.find((n) => n.node === frontend.id);
    await save("11-question-notice", root.id);
    const bell = await steps.attention({ page });
    assert(notice && /等待澄清回答/.test(notice.text), "待处理列表里没有澄清提问的提示");
    assert(bell.items.some((i) => i.node === frontend.id && /待回答/.test(i.text)) && bell.focusStayedOn === root.id, `铃铛的列表里没有这条提问，或读它时焦点移动了：${JSON.stringify(bell)}`);
    assert(s.focused === root.id && (await screen(root.id)).includes(draft), "提问出现时项目 CC 的焦点或草稿丢失");
    await ui.gotoWaiting(page, frontend.id);
    await sleep(600);
    const dialog = await screen(frontend.id);
    await save("12-question-target", frontend.id);
    await page.keyboard.press("ArrowDown");
    await sleep(200);
    await page.keyboard.press("Enter");
    await settle(frontend.id);
    const after = await state();
    assert(!after.notices.some((n) => n.node === frontend.id), "回答后提示没有解除");
    return { notice: notice.text, stayedOn: root.id, draftKept: true, dialog: tails(dialog, 12), clearedAfterAnswer: true };
  },

  async i() {
    const frontend = await nodeOf("expiry-display");
    const root = (await state()).nodes.find((n) => n.kind === "project" && n.name === "项目 CC");
    await ask(frontend.id, "请运行 npm test。");
    const pending = await settle(frontend.id, { approve: false, timeout: 240_000 });
    assert(pending.state === "attention" && pending.attention.startsWith("permission"), "没有出现可撤回的工具授权请求");
    await select(root.id);
    const draft = "撤回测试期间的草稿";
    await steps.ime(ctx, draft);
    await sleep(500);
    // The same request the node's own “中断本轮（Esc）” button sends.
    const res = await steps.api({ page }, `/api/nodes/${frontend.id}/stop`, JSON.stringify({ method: "esc" }));
    assert(res.status === 200, `撤回请求失败：${JSON.stringify(res)}`);
    await page.waitForFunction((id) => !window.__banyan.state().nodes.find((n) => n.id === id)?.attention, frontend.id, { timeout: 40_000 });
    const node = await nodeState(frontend.id);
    const s = await state();
    assert(s.focused === root.id && (await screen(root.id)).includes(draft), "撤回时项目 CC 的焦点或草稿丢失");
    // The dialog is looked at in that session's own screen. The page keeps one terminal since
    // 2026-12-09, so a session that is not on screen has no live screen: it is shown to be read,
    // and the person's place (the project CC with its draft) is come back to.
    await ui.selectSession(page, frontend.id);
    const text = await screen(frontend.id);
    await save("13-request-withdrawn", frontend.id);
    await ui.selectSession(page, root.id);
    assert((await screen(root.id)).includes(draft), "看完那个会话之后，项目 CC 的草稿丢失");
    assert(!/Do you want|proceed\?/i.test(text), "撤回后授权对话框仍在");
    assert(node.agent !== "working", "撤回后节点仍被显示为处理中");
    return {
      noticeCleared: true,
      clearConfirmedByClaudeCodeEvent: node.lastClear?.confirmed === true,
      agentStateAfterwards: node.agent,
      lastClear: node.lastClear?.by ?? null,
      focusStayedOn: root.id,
      draftKept: true,
      screenAfter: tails(text, 8),
    };
  },

  async j() {
    // A second feature in the same repository; both leave uncommitted work, on the same line.
    const node = await newFeature("backend", "account-export");
    await acceptTrust(node.id);
    await waitReady(node.id);
    await ask(node.id, prompts.exportTask);
    const exportRun = await settle(node.id);
    const renewal = await nodeOf("token-renewal");
    await ask(renewal.id, "在 README.md 末尾追加一行“令牌续期说明”，不要做别的事。重要：不要提交，保留为未提交改动。完成后用一句话说明。");
    const renewalRun = await settle(renewal.id);
    await sleep(3000);
    const a = await featureByTitle("token-renewal");
    const g = await featureByTitle("account-export");
    const statusA = gitStatus(a.path);
    const statusG = gitStatus(g.path);
    const ttl = { renewalCommitted: ttlIn(a.path, "HEAD"), renewalWorking: ttlIn(a.path), exportCommitted: ttlIn(g.path, "HEAD"), exportWorking: ttlIn(g.path) };
    const code = { renewalHasRenewToken: hasIn(a.path, "renewToken"), renewalHasExport: hasIn(a.path, "exportAccounts"), exportHasRenewToken: hasIn(g.path, "renewToken"), exportHasExport: hasIn(g.path, "exportAccounts") };
    const cards = await ui.listRows(page);
    await ui.treeShot(page, `${EVIDENCE}/${DATE}-p1-${PREFIX}14a-tree-two-worktrees.png`);
    const exportNode = await nodeOf("account-export");
    await select(exportNode.id);
    await save("14-two-worktrees", exportNode.id);
    assert(a.branch !== g.branch && a.path !== g.path, "两个功能没有各自独立的分支和目录");
    assert(/^ M README\.md$/m.test(statusA) && !/accounts|test\//.test(statusA), `续期功能的未提交改动里混入了别的功能：${statusA}`);
    assert(/src\/accounts\.js/.test(statusG) && /test\//.test(statusG) && !/README/.test(statusG), `导出功能的未提交改动里混入了别的功能：${statusG}`);
    assert(code.renewalHasRenewToken && !code.renewalHasExport && code.exportHasExport && !code.exportHasRenewToken, `两个功能的代码混在了一起：${JSON.stringify(code)}`);
    assert(ttl.renewalWorking === "1800" && ttl.exportWorking === "7200", `同一行的值没有各自独立：${JSON.stringify(ttl)}`);
    return {
      renewal: { ...a, status: statusA, authorizationPrompts: renewalRun.prompts },
      export: { ...g, status: statusG, authorizationPrompts: exportRun.prompts },
      sameLine: ttl,
      contents: code,
      cards,
    };
  },

  async k() {
    // End a session, then continue its conversation in the same directory.
    const renewal = await nodeOf("token-renewal");
    await select(renewal.id);
    await ui.menuAction(page, "end-session", true);
    await page.waitForFunction((id) => window.__banyan.state().nodes.find((n) => n.id === id)?.status === "exited", renewal.id, { timeout: 30_000 });
    const ended = await nodeState(renewal.id);
    const headEnded = await ui.headText(page);
    const { path } = await featureByTitle("token-renewal");
    await save("15-session-ended", renewal.id);
    assert(ended.exit && ended.pid === renewal.pid, "结束会话没有记录这次运行的结束");
    assert(/README/.test(git(path, "status", "--porcelain")), "结束会话后未提交改动丢失");
    await resumeNode(renewal.id);
    await waitReady(renewal.id);
    const resumed = await nodeState(renewal.id);
    await ask(renewal.id, "不要运行任何命令，也不要读取文件。只凭这段对话告诉我：你在这个会话里提交过什么？一句话。");
    await settle(renewal.id);
    const text = await screen(renewal.id);
    await save("16-session-resumed", renewal.id);
    assert(/renewToken|续期/.test(replyBlock(text)), "继续原会话后没有接上原来的对话");
    assert(/README/.test(git(path, "status", "--porcelain")), "继续会话后未提交改动丢失");
    return {
      ended: { status: ended.status, ...ended.exit, head: headEnded },
      resumed: { resumedFrom: resumed.resumedFrom, sameConversation: resumed.resumedFrom === ended.runId },
      worktreeStatus: git(path, "status", "--porcelain"),
      reply: lastReply(text),
    };
  },

  async l() {
    // The workbench service restarts: sessions end with it; records and worktrees do not.
    await stopServer();
    await startServer();
    await ui.disconnected(page);
    await save("17a-while-the-server-is-down");
    // Nothing is typed: the session the page holds outlives the restart, so it reconnects by itself.
    await ui.connected(page, 60_000);
    await sleep(1500);
    const reenteredWithoutPassphrase = (await state()).active !== null;
    const s = await state();
    assert(s.nodes.every((n) => ["exited", "none"].includes(n.status)), `重启后有会话被显示为运行中：${s.nodes.map((n) => `${n.name}:${n.status}`).join(", ")}`);
    const exited = s.nodes.filter((n) => n.exit);
    assert(exited.length >= 4, `重启后应能看到多条已结束的运行，实际 ${exited.length} 条`);
    assert(exited.every((n) => n.exit.endReason === "previous-server" && n.exit.exitCode === null), "服务被强行终止后，运行被记成了别的结束方式或有了臆测的退出码");
    const root = s.nodes.find((n) => n.kind === "project");
    await select(root.id);
    const head = await ui.headText(page);
    const note = await screen(root.id);
    const a = await featureByTitle("token-renewal");
    const g = await featureByTitle("account-export");
    assert(/README/.test(git(a.path, "status", "--porcelain")) && /src\/accounts\.js/.test(git(g.path, "status", "--porcelain")), "重启后有未提交改动丢失");
    await save("17-after-restart", root.id);
    await ui.treeShot(page, `${EVIDENCE}/${DATE}-p1-${PREFIX}17b-tree-after-restart.png`);
    // Continue the export feature: its uncommitted work is still there, and only there.
    const exportNode = s.nodes.find((n) => n.name === "account-export");
    await select(exportNode.id);
    const paneBefore = await screen(exportNode.id);
    await resumeNode(exportNode.id);
    await waitReady(exportNode.id);
    await ask(exportNode.id, "请运行 git status --short 和 git log --oneline -1，原样告诉我输出。不要修改或提交任何文件。");
    await settle(exportNode.id);
    const text = await screen(exportNode.id);
    await save("18-export-continues", exportNode.id);
    assert(/src\/accounts\.js/.test(replyBlock(text)), "导出功能继续后没有看到自己的未提交改动");
    assert(!/README/.test(replyBlock(text)), "导出功能看到了别的功能的改动");
    return {
      url: s.url,
      reenteredWithoutPassphrase,
      nodesAfterRestart: s.nodes.map((n) => ({ name: n.name, status: n.status, ...n.exit })),
      headOfFirstNode: head,
      paneWhenReopened: tails(paneBefore, 2),
      exportReply: lastReply(text),
    };
  },

  async m() {
    // Trial integration: the conflict on the shared line is visible; both features' commits stay readable.
    const a = await featureByTitle("token-renewal");
    const g = await featureByTitle("account-export");
    const author = ["-c", "user.name=Banyan Verification", "-c", "user.email=banyan-verify@localhost"];
    for (const [path, message] of [
      [a.path, "docs: 补充令牌续期说明"],
      [g.path, "feat: 账号导出 exportAccounts，默认有效期改为 120 分钟"],
    ]) {
      git(path, ...author, "add", "-A");
      git(path, ...author, "commit", "-q", "-m", message);
    }
    const repo = `${SAMPLES}/sample-backend`;
    const trial = `${DATA}/trial-merge`;
    rmSync(trial, { recursive: true, force: true });
    git(repo, "worktree", "add", "-q", "--detach", trial, a.branch);
    let conflict = false;
    let report = "";
    try {
      git(trial, ...author, "merge", g.branch);
    } catch (e) {
      conflict = true;
      report = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
    const conflicted = git(trial, "status", "--porcelain").split("\n");
    const lines = readFileSync(`${trial}/src/accounts.js`, "utf8").split("\n");
    const start = lines.findIndex((l) => l.startsWith("<<<<<<<"));
    const window = lines.slice(Math.max(0, start - 1), start + 6).join("\n");
    try {
      git(trial, "merge", "--abort");
    } catch {
      /* nothing to abort */
    }
    git(repo, "worktree", "remove", "--force", trial);
    const commits = {
      renewal: git(repo, "log", "--format=%h %s", a.branch, "^main").split("\n"),
      export: git(repo, "log", "--format=%h %s", g.branch, "^main").split("\n"),
    };
    assert(conflict, "试整合时同一行的冲突没有出现");
    assert(conflicted.some((l) => l.includes("src/accounts.js")), "冲突文件没有出现在状态里");
    assert(window.includes("1800") && window.includes("7200"), `冲突标记里没有两边的值：${window}`);
    return { branches: [a.branch, g.branch], mergeReportedConflict: true, report: tails(report, 5), conflictedFiles: conflicted, conflictMarkers: window, commitsPerFeature: commits, trialWorktreeRemoved: true };
  },

  async z() {
    // The evidence of the controlled run is saved before the first real self-use below (AT-36).
    const file = `${EVIDENCE}/${DATE}-p1-${RECORD}.json`;
    return { file, stepsSoFar: record.steps.length };
  },

  // AT-36: a real change to Banyan itself, in a worktree of the real repository, on a workbench
  // that is not restarted while the session works.
  async n() {
    const headBefore = git(BANYAN_REPO, "rev-parse", "HEAD");
    const statusBefore = git(BANYAN_REPO, "status", "--porcelain");
    await createProject("Banyan 自用（受控验证）");
    const local = await addRepo("local", BANYAN_REPO, "banyan-local", "Banyan 产品仓库的本地检出");
    // The same repository by its GitHub address is refused in this project (one repository, once).
    await createRequirement("工作台单元测试补充", "为 workbench 的 git 辅助函数补充单元测试。");
    const node = await newFeature("banyan-local", "git-helpers-tests");
    await acceptTrust(node.id);
    await waitReady(node.id);
    const workbenchPidBefore = serverPid();
    const exportNode = (await state()).nodes.find((n) => n.name === "account-export");
    older = { id: exportNode.id, pid: exportNode.pid };
    await ask(node.id, prompts.banyanTask);
    const done = await settle(node.id);
    const text = await screen(node.id);
    await save("20-banyan-self-use", node.id);
    const feature = await featureByTitle("git-helpers-tests");
    const files = git(feature.path, "show", "--stat", "--format=", "HEAD").split("\n").filter((l) => l.includes("|")).map((l) => l.trim().split("|")[0].trim());
    const headAfter = git(BANYAN_REPO, "rev-parse", "HEAD");
    const commit = git(feature.path, "log", "--format=%h %s", "-1");
    assert(commit !== git(BANYAN_REPO, "log", "--format=%h %s", "-1"), "自用功能的分支上没有新提交");
    assert(files.length === 1 && files[0] === "workbench/test/git.test.ts", `提交改动了约定之外的文件：${files.join(", ")}`);
    assert(headBefore === headAfter, "主检出的 HEAD 被改动");
    assert(serverPid() === workbenchPidBefore, "自用期间工作台重启过");
    return {
      repos: { local },
      branch: feature.branch,
      path: feature.path,
      commit,
      files,
      worktreeStatus: git(feature.path, "status", "--porcelain") || "(clean)",
      mainCheckout: { headUnchanged: true, statusBefore, statusAfter: git(BANYAN_REPO, "status", "--porcelain") },
      workbenchNotRestarted: true,
      workbenchPid: workbenchPidBefore,
      olderSessionRunningThroughout: older,
      authorizationPrompts: done.prompts,
      reply: lastReply(text),
    };
  },

  // AT-36 on the candidate: the clone is at the commit that holds the workbench under test, so a
  // worktree of it contains that code. The workbench is not restarted while the session works.
  async s() {
    const candidateHead = git(CANDIDATE, "log", "--format=%h %s", "-1");
    // The clone is at the commit that holds the page under test.
    assert(git(CANDIDATE, "ls-tree", "--name-only", "HEAD", "workbench/web") === "workbench/web", `候选克隆的 HEAD 里没有页面 workbench/web：${candidateHead}`);
    const mainHeadBefore = git(BANYAN_REPO, "rev-parse", "HEAD");
    const mainStatusBefore = gitStatus(BANYAN_REPO);
    const s0 = await state();
    let selfUse = s0.projects.find((p) => p.endsWith(" Banyan 自用（受控验证）"))?.split(" ")[0];
    if (!selfUse) selfUse = await createProject("Banyan 自用（受控验证）");
    else {
      await ui.showProject(page, selfUse);
    }
    // A retry finds what the earlier attempt registered; nothing is registered twice.
    // Only the clone is registered: it is a clone of the main checkout, and a project takes a
    // repository once, whichever form it comes in (the owner's rule), so registering the checkout
    // next to it would have the clone refused as the same repository.
    const known = s0.repos.find((r) => r.endsWith(` ${CANDIDATE}`));
    if (!known) await addRepo("local", CANDIDATE, "banyan-candidate", "候选代码的克隆：工作台的当前提交");
    let requirement = s0.requirements.find((r) => r.endsWith(" 候选代码的单元测试补充"))?.split(" ")[0];
    if (!requirement) requirement = await createRequirement("候选代码的单元测试补充", "在候选提交的 worktree 里为 workbench 的 git 辅助函数补充测试，运行类型检查和测试后提交。");
    else await showRequirement(requirement);
    let node = (await state()).nodes.find((n) => n.name === "git-helpers-tests");
    if (!node) node = await newFeature("banyan-candidate", "git-helpers-tests");
    if (node.status === "none") await startNode(node.id);
    if (node.status === "exited") await resumeNode(node.id);
    await acceptTrust(node.id);
    await waitReady(node.id);
    // An older session is running before the self-use starts, to show it is not disturbed.
    const exporter = await nodeOf("account-export");
    await showRequirement(exporter.req);
    if (exporter.status === "none") await startNode(exporter.id);
    if (exporter.status === "exited") await resumeNode(exporter.id);
    // Look at it first, as a person would: a session that is not on screen keeps the screen it
    // had when it was last shown, which may be too old to tell whether Claude Code is up.
    await select(exporter.id);
    await waitReady(exporter.id);
    const running = await nodeState(exporter.id);
    assert(running.status === "running", "自用之前就在运行的会话此时不在运行");
    await showRequirement(requirement);
    const workbenchPidBefore = serverPid();
    older = { id: exporter.id, pid: running.pid };
    await ask(node.id, prompts.banyanTask);
    const done = await settle(node.id, { timeout: 900_000 });
    const text = await screen(node.id);
    await save("21-candidate-self-use", node.id);
    const feature = await featureByTitle("git-helpers-tests");
    const files = git(feature.path, "show", "--stat", "--format=", "HEAD").split("\n").filter((l) => l.includes("|")).map((l) => l.trim().split("|")[0].trim());
    const commit = git(feature.path, "log", "--format=%h %s", "-1");
    // `git log` prints nothing when there is no commit: an empty output is no commit, not one.
    const since = git(feature.path, "log", "--format=%h %s", `${candidateHead.split(" ")[0]}..HEAD`);
    const candidates = since ? since.split("\n") : [];
    assert(candidates.length === 1, `功能分支上应当恰好一个提交，实际 ${candidates.length} 个：${candidates.join(" / ")}`);
    assert(files.length === 1 && files[0] === "workbench/test/git.test.ts", `提交改动了约定之外的文件：${files.join(", ")}`);
    assert(git(BANYAN_REPO, "rev-parse", "HEAD") === mainHeadBefore && gitStatus(BANYAN_REPO) === mainStatusBefore, "主检出被改动");
    assert(serverPid() === workbenchPidBefore, "自用期间工作台重启过");
    return {
      clone: CANDIDATE,
      candidateCommit: candidateHead,
      branch: feature.branch,
      commit,
      files,
      worktreeStatus: gitStatus(feature.path) || "(clean)",
      workbenchNotRestarted: true,
      workbenchPid: workbenchPidBefore,
      olderSessionRunningThroughout: older,
      authorizationPrompts: done.prompts,
      reply: lastReply(text),
    };
  },

  async o() {
    // The workbench that carried the self-use was not restarted. The session that was already
    // running before it is the same process and still converses.
    if (!older) {
      // A later batch reads what the self-use step recorded.
      const earlier = JSON.parse(readFileSync(`${EVIDENCE}/${DATE}-p1-supplement.json`, "utf8"));
      older = earlier.steps.find((x) => x.code === "s")?.olderSessionRunningThroughout ?? null;
    }
    assert(older, "没有记录自用之前就在运行的会话");
    const before = await nodeState(older.id);
    await showRequirement(before.req);
    assert(before.pid === older.pid && before.status === "running", "自用之前就在运行的会话在自用期间被打断或重启");
    await ask(older.id, "不要运行任何命令，也不要读取文件。只凭这段对话回答：你在这个 worktree 里实现了什么？一句话。");
    await settle(older.id);
    const text = await screen(older.id);
    await save("22-older-session-after-self-use", older.id);
    assert(replyBlock(text).includes("exportAccounts") || /导出/.test(replyBlock(text)), "自用之前就在运行的会话没有接上原讨论");
    // Reopening the sample requirement finds its earlier discussion again.
    const current = await state();
    const requirement = current.requirements.find((r) => r.endsWith(" 授权续期"));
    const root = current.nodes.find((n) => n.req === requirement.split(" ")[0] && n.kind === "project");
    await resumeNode(root.id);
    await waitReady(root.id);
    await ask(root.id, "不要读取文件。只凭这段对话回答：我们的方案代号是什么？一句话。");
    await settle(root.id);
    const reopened = await screen(root.id);
    await save("23-sample-reopened", root.id);
    assert(replyBlock(reopened).includes("榕树-17"), "重新打开样例需求后没有找回原来的讨论");
    return {
      olderSession: { id: older.id, sameProcess: before.pid, reply: lastReply(text) },
      reopenedSample: { node: root.id, reply: lastReply(reopened) },
      workbenchPidAfter: serverPid(),
      sameWorkbenchProcessAsBeforeSelfUse: (record.steps.find((x) => x.code === "s") ?? record.steps.find((x) => x.code === "n"))?.workbenchPid === serverPid(),
    };
  },
};

Object.assign(flows, {
  // AT-19: a multi-line paste arrives in the input box as a draft, not as a submitted prompt.
  async p() {
    const s = await state();
    const requirement = s.requirements.find((r) => r.endsWith(" 授权续期"));
    const root = s.nodes.find((n) => n.req === requirement.split(" ")[0] && n.kind === "project");
    await showRequirement(root.req);
    if (root.status === "exited") await resumeNode(root.id);
    if (root.status === "none") await startNode(root.id);
    // A session that is not on screen keeps a screen from before this page was loaded: show it
    // first, as a person would, before reading whether Claude Code is up.
    await select(root.id);
    await waitReady(root.id);
    const before = await nodeState(root.id);
    await select(root.id);
    const pasted = "第一行：核对多行粘贴。\n第二行：请不要读取文件，只回复“收到”两个字。";
    await steps.paste({ page }, pasted);
    await sleep(1000);
    const draft = await screen(root.id);
    const promptsAfterPaste = (await nodeState(root.id)).prompts;
    await save("24-multiline-paste", root.id);
    await page.keyboard.press("Enter");
    await taken(root.id);
    await settle(root.id);
    const reply = await screen(root.id);
    await save("25-after-paste-submitted", root.id);
    assert(draft.includes("第一行：核对多行粘贴") && draft.includes("第二行"), "多行粘贴没有完整进入输入框");
    assert(promptsAfterPaste === before.prompts, "多行粘贴被直接提交了");
    assert(/收到/.test(replyBlock(reply)), "提交粘贴的内容后没有收到回复");
    return { pastedLines: pasted.split("\n"), inInputBoxBeforeSubmit: true, promptsBefore: before.prompts, promptsAfterPaste: promptsAfterPaste, reply: lastReply(reply) };
  },

  // The first self-use attempt was cut from main, which does not contain the uncommitted workbench.
  // Its node is taken out of the workbench with the page's own action; the worktree and branch stay.
  async r() {
    const s = await state();
    const selfUse = s.projects.find((p) => p.endsWith(" Banyan 自用（受控验证）")).split(" ")[0];
    await ui.showProject(page, selfUse);
    const node = s.nodes.find((n) => n.name === "git-helpers-tests" && n.status !== "none");
    assert(node && node.status === "exited", "第一次自用尝试的节点不在预期状态");
    const { path, branch } = await featureByTitle("git-helpers-tests");
    // Removing the feature is done from its card in the tree (since 2026-12-09; before, from the session's own menu).
    await showRequirement(node.req);
    await ui.openTreeMenu(page, "card", node.id);
    await ui.choose(page, "remove-feature");
    await ui.confirmAsk(page);
    await page.waitForFunction((id) => !window.__banyan.state().features.some((f) => f.id === id), node.featureId, { timeout: 15_000 });
    const after = await state();
    assert(!after.nodes.some((n) => n.id === node.id), "移除后节点仍在");
    assert(await ui.treeShown(page), "移除功能后页面没有回到协作树");
    const toast = await ui.toastText(page);
    assert(/worktree、分支和提交保留/.test(toast), `页面没有说明 worktree 被保留：${toast}`);
    assert(existsSync(join(path, ".git")), "移除功能删掉了 worktree");
    return { removedNode: node.id, branch, worktreeKept: path, toast, nowActive: after.active, nodesLeft: after.nodes.length };
  },

  // The terminal layer lost three escape sequences when the page moved to React (found on
  // 2026-12-07). Two of them are seen by a person, so they are checked on a real session: Shift+Enter
  // is a newline in Claude Code's input, and the note that says a run has ended starts a line of its
  // own. Works on the state a run leaves behind; it ends the session it uses.
  async v() {
    const node = await nodeOf("token-renewal");
    await showRequirement(node.req);
    if (node.status === "running") {
      await select(node.id);
    } else {
      await select(node.id);
      // A session whose last run got no prompt has no conversation to continue: it is started anew.
      if (await page.$('[data-slot="active-controls"] [data-action="resume"], [data-page="no-screen"] [data-action="resume"]')) await resumeNode(node.id);
      else await startNode(node.id);
    }
    await acceptTrust(node.id);
    await waitReady(node.id);
    const before = await nodeState(node.id);
    await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
    await page.keyboard.type("第一行：按 Shift+Enter 之前");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("第二行：按 Shift+Enter 之后");
    await sleep(1500);
    const draft = (await screen(node.id)).split("\n");
    const promptsAfterTyping = (await nodeState(node.id)).prompts;
    await save("24-shift-enter", node.id);
    await ui.menuAction(page, "end-session", true);
    await page.waitForFunction((id) => window.__banyan.state().nodes.find((x) => x.id === id)?.status === "exited", node.id, { timeout: 20_000 });
    await sleep(1200);
    const ended = (await screen(node.id)).split("\n");
    await save("25-session-ended-note", node.id);
    const typed = draft.filter((l) => l.includes("第一行") || l.includes("第二行"));
    assert(typed.length === 2, `Shift+Enter 前后的两段文字应当各占一行：${JSON.stringify(typed)}`);
    assert(!draft.join("\n").includes("\\x1b"), "Shift+Enter 把转义序列的字面字符输进了会话");
    assert(promptsAfterTyping === before.prompts, "Shift+Enter 把输入提交了");
    assert(ended.some((l) => l.trimStart().startsWith("[Banyan] 本次运行已结束")), `会话结束的提示没有独占一行：${JSON.stringify(ended.slice(-2))}`);
    return {
      node: node.id,
      typed,
      promptsBefore: before.prompts,
      promptsAfterTyping,
      lastLines: ended.filter((l) => l.trim()).slice(-2),
      exit: (await nodeState(node.id)).exit,
    };
  },

  // Works on the state an earlier run left behind, so the two features need not be created again.
  async y() {
    const a = await featureByTitle("token-renewal");
    const g = await featureByTitle("account-export");
    const renewal = await nodeOf("token-renewal");
    const exporter = await nodeOf("account-export");
    await showRequirement(renewal.req);
    for (const n of [renewal, exporter]) {
      if (n.status !== "running") {
        await resumeNode(n.id);
        await waitReady(n.id);
      }
    }
    await ask(exporter.id, "做两处修改，都不要提交：1）把 src/accounts.js 里的常量 DEFAULT_TTL_SECONDS 从 7200 改为 9000；2）在 README.md 末尾追加一行“导出说明”。完成后用一句话说明。");
    const exportRun = await settle(exporter.id);
    await ask(renewal.id, "做两处修改，都不要提交：1）把 src/accounts.js 里的常量 DEFAULT_TTL_SECONDS 从 1800 改为 600；2）新建 notes.md，内容只有一行“续期备注”。完成后用一句话说明。");
    const renewalRun = await settle(renewal.id);
    await sleep(3000);
    const statusA = gitStatus(a.path);
    const statusG = gitStatus(g.path);
    const readme = (path) => readFileSync(`${path}/README.md`, "utf8");
    const observed = {
      renewal: { branch: a.branch, status: statusA, ttl: ttlIn(a.path), hasNotes: existsSync(`${a.path}/notes.md`), readmeMentionsExport: readme(a.path).includes("导出说明"), hasExportFunction: hasIn(a.path, "exportAccounts") },
      export: { branch: g.branch, status: statusG, ttl: ttlIn(g.path), hasNotes: existsSync(`${g.path}/notes.md`), readmeMentionsExport: readme(g.path).includes("导出说明"), hasRenewFunction: hasIn(g.path, "renewToken") },
    };
    const cards = await ui.listRows(page);
    await select(exporter.id);
    const headExport = await ui.headText(page);
    await save("19-uncommitted-isolation-export", exporter.id);
    await select(renewal.id);
    const headRenewal = await ui.headText(page);
    await save("20-uncommitted-isolation-renewal", renewal.id);
    assert(/M src\/accounts\.js/.test(statusA) && /\?\? notes\.md/.test(statusA) && !/README/.test(statusA), `续期功能的未提交改动里混入了别的功能：${statusA}`);
    assert(/M src\/accounts\.js/.test(statusG) && /M README\.md/.test(statusG) && !/notes\.md/.test(statusG), `导出功能的未提交改动里混入了别的功能：${statusG}`);
    assert(observed.renewal.ttl === "600" && observed.export.ttl === "9000", `同一行的值没有各自独立：续期 ${observed.renewal.ttl}，导出 ${observed.export.ttl}`);
    assert(observed.renewal.hasNotes && !observed.export.hasNotes, "续期功能新建的文件出现在导出功能里，或反过来丢失");
    assert(observed.export.readmeMentionsExport && !observed.renewal.readmeMentionsExport, "导出功能的 README 改动出现在续期功能里，或反过来丢失");
    return { observed, sameLine: { renewal: observed.renewal.ttl, export: observed.export.ttl }, cards, headRenewal, headExport, authorizationPrompts: { renewal: renewalRun.prompts, export: exportRun.prompts }, leftUncommitted: true };
  },
});

// ---------- the life cycle of what the person created (2026-12-09) ----------
// Everything here happens in a project of its own, through the page's own menus. The sessions are
// real: when something goes while a session in it runs, the confirmation names it, and the
// workbench ends it first.

/** The project of these steps and what they made in it. */
const life = { project: null, dir: null, requirement: null };
const SIDEBAR = '[data-slot="sidebar"]';
/** What a menu offers, as "edit-project,delete-project". */
const offers = (items) => items.map((i) => i.action).join(",");
const fieldOf = (list, id, field) => page.evaluate(([l, i, f]) => window.__banyan.state()[l].find((x) => x.id === i)?.[f] ?? null, [list, id, field]);
/** How many records still name the project: projects, requirements, repositories. */
const leftOfProject = (project) =>
  page.evaluate((p) => {
    const s = window.__banyan.state();
    return { projects: s.projects.filter((x) => x.id === p).length, requirements: s.requirements.filter((x) => x.projectId === p).length, repos: s.repos.filter((x) => x.projectId === p).length };
  }, project);
/** The session's process is gone: waited for, then reported. */
async function ended(pid) {
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(250);
  return !alive(pid);
}
/** Whether the page kept asking for the terminals of sessions that left the workbench: without
 *  the page dropping them, it would try again a moment after each one went. */
async function askedAgainFor(nodeIds, logFrom) {
  await sleep(5500);
  const log = readFileSync(`${DATA}/server.log`).subarray(logFrom).toString("utf8");
  const tried = nodeIds.filter((nodeId) => new RegExp(`reject WS /ws/term/${nodeId} `).test(log));
  const panesLeft = await page.evaluate((ids) => ids.reduce((n, id) => n + document.querySelectorAll(`.term-pane[data-node="${id}"]`).length, 0), nodeIds);
  return { tried, panesLeft };
}
/** The newest toast that has a button saying this. */
const toastButton = (label) => page.locator("[data-sonner-toast]", { has: page.locator("button", { hasText: label }) }).first().locator("button", { hasText: label });

Object.assign(flows, {
  // ma: a project is renamed and given another directory of the person's own, from its row's menu.
  async ma() {
    // A directory of the person's own (outside the workbench's data directory).
    await ui.dismissDialogs(page);
    const dir = join(SAMPLES, "persons-project-dir");
    mkdirSync(dir, { recursive: true });
    const id = await createProject("生命周期（受控验证）");
    // Point at the project's row and its menu is at the end; right-clicking opens the same menu.
    const menu = await ui.openRowMenu(page, "data-project", id);
    assert(offers(menu) === "edit-project,delete-project", `项目这一行的菜单不对：${JSON.stringify(menu)}`);
    await ui.closeMenu(page);
    const byRightClick = await ui.openRowMenu(page, "data-project", id, { rightClick: true });
    assert(offers(byRightClick) === "edit-project,delete-project", `右键打开的不是同一个菜单：${JSON.stringify(byRightClick)}`);
    await save("30-lifecycle-project-row");
    await ui.choose(page, "edit-project");
    await page.waitForSelector("[role=dialog]", { timeout: 5000 });
    // (The switcher keeps a title for assistive technology in the page at all times: the form's is the one inside its dialog.)
    const form = { title: await ui.shownText(page, "[role=dialog] [data-slot=dialog-title]"), name: await page.inputValue("#project-name"), directory: await page.inputValue("#project-dir") };
    assert(form.title === "编辑项目" && form.name === "生命周期（受控验证）", `编辑项目的表单没有带着原来的内容：${JSON.stringify(form)}`);
    await page.fill("#project-name", "生命周期管理（受控验证）");
    await page.fill("#project-dir", dir);
    await save("31-lifecycle-project-edit");
    await submitDialog();
    const name = await fieldOf("projects", id, "name");
    const where = await fieldOf("projects", id, "dir");
    assert(name === "生命周期管理（受控验证）" && where === dir, `项目没有改名或改目录：${name}，${where}`);
    // The page follows: the toolbar and the sidebar say the new name, the project's page the new directory.
    await sleep(400);
    const crumb = await ui.shownText(page, '[data-slot="toolbar"] nav');
    const shown = await ui.shownText(page, '[data-page="overview"] [data-slot="project-dir"]');
    const row = await ui.shownText(page, `${SIDEBAR} [data-project="${id}"]`);
    assert(crumb.includes("生命周期管理（受控验证）") && row.includes("生命周期管理"), `工具栏或边栏没有显示新的项目名：${crumb} / ${row}`);
    assert(shown === dir, `项目页没有显示新的目录：${shown}`);
    await save("32-lifecycle-project-renamed");
    life.project = id;
    life.dir = dir;
    return { project: id, menu: offers(menu), byRightClick: offers(byRightClick), form, name, dir: where, crumb, row, shownDirectory: shown };
  },

  // mb: a requirement is edited; put aside at once and taken back from the toast; put aside again,
  // opened from the sidebar's archive and taken back from its tree.
  async mb() {
    await ui.dismissDialogs(page);
    const project = life.project;
    assert(project, "ma 步没有留下项目");
    await ui.ensurePanel(page, "toggle-sidebar", true);
    const id = await createRequirement("登录流程梳理", "梳理登录的每一步：输入、校验、跳转。");
    const menu = await ui.openRowMenu(page, "data-req", id);
    assert(offers(menu) === "edit-requirement,archive-requirement,delete-requirement", `需求这一行的菜单不对：${JSON.stringify(menu)}`);
    await ui.choose(page, "edit-requirement");
    await page.waitForSelector("[role=dialog]", { timeout: 5000 });
    assert((await page.inputValue("#requirement-title")) === "登录流程梳理", "编辑需求的表单没有带着原来的名称");
    await page.fill("#requirement-title", "登录流程梳理（已修订）");
    await page.fill("#requirement-brief", "改过的说明：还要核对记住登录的那一步。");
    await save("33-lifecycle-requirement-edit");
    await submitDialog();
    const s = await state();
    assert(s.requirements.includes(`${id} [${project}] 登录流程梳理（已修订）`), `需求没有改名：${JSON.stringify(s.requirements)}`);
    const brief = await fieldOf("requirements", id, "brief");
    const titleShown = await ui.shownText(page, '[data-slot="tree-view"] h1');
    const briefShown = await ui.shownText(page, '[data-slot="tree-view"] [data-slot="brief"]');
    const row = await ui.shownText(page, `${SIDEBAR} [data-req="${id}"]`);
    assert(brief === "改过的说明：还要核对记住登录的那一步。" && titleShown === "登录流程梳理（已修订）" && briefShown === brief, `编辑后页面没有跟着改：${JSON.stringify({ brief, titleShown, briefShown })}`);
    assert(row.includes("已修订"), `边栏没有显示新的名称：${row}`);
    await save("34-lifecycle-requirement-edited");

    // Put aside from the tree's own menu: nothing runs in it, so it happens at once.
    const treeMenu = await ui.openTreeMenu(page, "header");
    assert(offers(treeMenu) === "edit-requirement,archive-requirement,delete-requirement", `树的标题旁的菜单不对：${JSON.stringify(treeMenu)}`);
    await ui.choose(page, "archive-requirement");
    await sleep(800);
    assert(!(await page.$("[role=alertdialog]")), "没有会话在运行，归档却弹出了确认");
    const after = await state();
    assert(/ \(已归档\)$/.test(after.requirements.find((r) => r.startsWith(`${id} `)) ?? ""), `状态里没有标出已归档：${JSON.stringify(after.requirements)}`);
    assert(after.view === "pages" && after.url === `#/p/${project}`, `归档后页面没有回到项目页：${after.view} ${after.url}`);
    assert((await page.$$(`${SIDEBAR} [data-action="open-requirement"][data-req="${id}"]`)).length === 0, "归档后需求还在边栏的列表里");
    const count = await ui.shownText(page, `${SIDEBAR} [data-slot="archived-count"]`);
    const toast = await ui.toastText(page);
    assert(count === "1" && /已归档“登录流程梳理（已修订）”/.test(toast) && /恢复/.test(toast), `边栏底部或提示不对：${count} / ${toast}`);
    await save("35-lifecycle-requirement-archived");
    // The toast takes it back.
    await toastButton("恢复").click();
    await page.waitForFunction((q) => !window.__banyan.state().requirements.find((r) => r.id === q)?.archivedAt, id, { timeout: 10_000 });
    await sleep(500);
    const restoredToast = await ui.toastText(page);
    assert(/已恢复“登录流程梳理（已修订）”/.test(restoredToast), `从提示恢复后没有说明：${restoredToast}`);
    assert((await page.$$(`${SIDEBAR} [data-action="open-requirement"][data-req="${id}"]`)).length === 1 && (await page.$$(`${SIDEBAR} [data-slot="archived"]`)).length === 0, "恢复后需求没有回到边栏的列表，或边栏还有已归档的分组");

    // Put aside again, from its row: the group at the bottom of the sidebar keeps it, and its tree says that it is put aside.
    await ui.openRowMenu(page, "data-req", id);
    await ui.choose(page, "archive-requirement");
    await sleep(800);
    await page.click(`${SIDEBAR} [data-action="toggle-archive"]`);
    await sleep(500);
    const keptRow = `${SIDEBAR} [data-slot="archived"] [data-action="open-requirement"][data-req="${id}"]`;
    assert((await page.$$(keptRow)).length === 1, "展开“已归档”后没有这个需求");
    await page.hover(keptRow);
    await sleep(300);
    await save("36-lifecycle-sidebar-archive");
    const archivedMenu = await ui.openRowMenu(page, "data-req", id);
    assert(offers(archivedMenu) === "edit-requirement,restore-requirement,delete-requirement", `已归档需求的菜单不对：${JSON.stringify(archivedMenu)}`);
    await ui.closeMenu(page);
    await page.click(keptRow);
    await page.waitForSelector('[data-slot="tree-view"]', { timeout: 15_000 });
    await sleep(700);
    const mark = await ui.shownText(page, '[data-slot="archived-mark"]');
    assert(mark === "已归档", `已归档需求的树上没有标出来：${mark}`);
    assert(!(await page.$('[data-slot="tree-view"] [data-action="new-feature"]')), "已归档的需求里还能新建功能");
    await save("37-lifecycle-archived-tree");
    await page.click('[data-slot="tree-view"] [data-action="restore-requirement"]');
    await page.waitForFunction((q) => !window.__banyan.state().requirements.find((r) => r.id === q)?.archivedAt, id, { timeout: 10_000 });
    await sleep(600);
    assert(!(await page.$('[data-slot="archived-mark"]')) && !!(await page.$('[data-slot="tree-view"] [data-action="new-feature"]')), "恢复后树上还标着已归档，或还不能新建功能");
    assert((await page.$$(`${SIDEBAR} [data-action="open-requirement"][data-req="${id}"]`)).length === 1, "恢复后需求没有回到边栏的列表");
    await save("38-lifecycle-requirement-restored");
    life.requirement = id;
    return { requirement: id, menu: offers(menu), treeMenu: offers(treeMenu), archivedMenu: offers(archivedMenu), brief, titleShown, briefShown, putAsideAtOnce: true, pageAfterwards: after.url, toast, restoredToast, restoredFromToast: true, mark, titleAfterRestoring: await ui.shownText(page, '[data-slot="tree-view"] h1') };
  },

  // mc: a feature is renamed and removed from its card; after a menu or a dialog of the sidebar,
  // the keyboard is back in the session on screen.
  async mc() {
    await ui.dismissDialogs(page);
    const { project, requirement } = life;
    assert(project && requirement, "ma、mb 两步没有留下项目和需求");
    await ui.ensurePanel(page, "toggle-sidebar", true);
    await addRepo("local", `${SAMPLES}/sample-backend`, "backend", "账号池后端服务");
    await ui.showRequirement(page, requirement);
    const node = await newFeature("backend", "lifecycle-rename");
    await acceptTrust(node.id);
    await waitReady(node.id);
    // In the session, with the sidebar open: look at a menu of the sidebar, close it, and the keyboard is back in the session.
    await ui.openRowMenu(page, "data-req", requirement);
    await ui.closeMenu(page);
    let s = await state();
    assert(s.active === node.id && s.focused === node.id, `看完边栏的菜单后键盘没有回到会话：active ${s.active}，focused ${s.focused}`);
    // The same with a dialog opened from that menu.
    await ui.openRowMenu(page, "data-req", requirement);
    await ui.choose(page, "edit-requirement");
    await page.waitForSelector("[role=dialog]", { timeout: 5000 });
    await page.click("[role=dialog] button:has-text('取消')");
    await sleep(600);
    s = await state();
    assert(s.focused === node.id, `关掉对话框后键盘没有回到会话：focused ${s.focused}`);
    await steps.ime(ctx, "只回复两个字：收到");
    await page.keyboard.press("Enter");
    await taken(node.id);
    await settle(node.id);
    const reply = await screen(node.id);
    assert(/收到/.test(replyBlock(reply)), "关掉菜单和对话框后，输入没有进入会话");
    await save("39-lifecycle-keyboard-back", node.id);

    // The card's menu: the feature is renamed with its session; its branch keeps its name.
    await ui.backToTree(page);
    const before = await featureByTitle("lifecycle-rename");
    const cardMenu = await ui.openTreeMenu(page, "card", node.id);
    assert(offers(cardMenu) === "rename-feature,remove-feature", `卡片的菜单不对：${JSON.stringify(cardMenu)}`);
    await save("40-lifecycle-card-menu");
    await ui.choose(page, "rename-feature");
    await page.waitForSelector("[role=dialog]", { timeout: 5000 });
    assert((await page.inputValue("#feature-title")) === "lifecycle-rename", "改名的表单没有带着原来的名称");
    await page.fill("#feature-title", "lifecycle-renamed");
    await submitDialog();
    const renamed = await featureByTitle("lifecycle-renamed");
    s = await state();
    const nodeName = s.nodes.find((n) => n.id === node.id)?.name;
    assert(renamed.branch === before.branch && nodeName === "lifecycle-renamed", `改名后会话没有跟着改，或分支变了：${nodeName}，${renamed.branch}，原来 ${before.branch}`);
    assert((await ui.listRows(page)).some((r) => r.startsWith("lifecycle-renamed")), "卡片上没有显示新的名称");
    await save("41-lifecycle-feature-renamed");

    // Removed while its session runs: the confirmation says so and ends the session first.
    const pid = (await nodeState(node.id)).pid;
    const logFrom = statSync(`${DATA}/server.log`).size;
    await ui.openTreeMenu(page, "card", node.id);
    await ui.choose(page, "remove-feature");
    await page.waitForSelector("[role=alertdialog]", { timeout: 5000 });
    await sleep(300);
    const ask = await ui.askText(page);
    assert(ask.kind === "delete-feature" && /“lifecycle-renamed”还在运行/.test(ask.text) && ask.confirm === "结束会话并移除", `移除运行中的功能时的确认不对：${JSON.stringify(ask)}`);
    await save("42-lifecycle-remove-running");
    await ui.confirmAsk(page);
    await page.waitForFunction((f) => !window.__banyan.state().features.some((x) => x.id === f), before.id, { timeout: 20_000 });
    await sleep(1200);
    s = await state();
    const toast = await ui.toastText(page);
    assert(!s.nodes.some((n) => n.id === node.id), "移除后节点仍在");
    assert(await ended(pid), "移除功能后，它的会话进程还在");
    assert(await ui.treeShown(page), "移除功能后页面没有回到协作树");
    assert(existsSync(join(before.path, ".git")) && git(`${SAMPLES}/sample-backend`, "rev-parse", "--verify", `refs/heads/${before.branch}`) === git(before.path, "rev-parse", before.branch), "移除功能删掉了 worktree 或分支");
    assert(/worktree、分支和提交保留在/.test(toast), `页面没有说明 worktree 被保留：${toast}`);
    await save("43-lifecycle-feature-removed");
    const after = await askedAgainFor([node.id], logFrom);
    assert(after.tried.length === 0 && after.panesLeft === 0, `页面还在要已移除会话的终端：${JSON.stringify(after)}`);
    return { node: node.id, cardMenu: offers(cardMenu), keyboardBackAfter: { menu: true, dialog: true, typedReached: true }, renamed: { from: "lifecycle-rename", to: "lifecycle-renamed", branch: before.branch, sameBranch: true }, ask, processEnded: true, worktreeKept: before.path, branch: before.branch, toast, ...after };
  },

  // md: put aside while a session runs (named, and ended first), take back, then delete the
  // requirement: its worktree and branch stay where they are.
  async md() {
    const { project, requirement } = life;
    await ui.dismissDialogs(page);
    assert(project && requirement, "前面的步骤没有留下项目和需求");
    await ui.ensurePanel(page, "toggle-sidebar", true);
    await ui.showRequirement(page, requirement);
    const node = await newFeature("backend", "lifecycle-archive");
    await acceptTrust(node.id);
    await waitReady(node.id);
    const feature = await featureByTitle("lifecycle-archive");
    let s = await state();
    const gone = s.nodes.filter((n) => n.req === requirement).map((n) => n.id);
    const entry = s.nodes.find((n) => n.req === requirement && n.kind === "project");
    const pid = node.pid;
    // The sidebar's menu while the session runs: the confirmation names the session.
    await ui.openRowMenu(page, "data-req", requirement);
    await ui.choose(page, "archive-requirement");
    await page.waitForSelector("[role=alertdialog]", { timeout: 5000 });
    await sleep(300);
    const ask = await ui.askText(page);
    assert(ask.kind === "archive-requirement" && /“lifecycle-archive”还在运行/.test(ask.text) && ask.confirm === "结束会话并归档", `归档运行中的需求时的确认不对：${JSON.stringify(ask)}`);
    await save("44-lifecycle-archive-running");
    await ui.confirmAsk(page);
    await page.waitForFunction((q) => !!window.__banyan.state().requirements.find((r) => r.id === q)?.archivedAt, requirement, { timeout: 20_000 });
    await sleep(800);
    s = await state();
    const endedNode = s.nodes.find((n) => n.id === node.id);
    assert(endedNode && endedNode.status === "exited" && endedNode.exit?.endReason === "observed", `归档后需求的会话没有被结束：${JSON.stringify(endedNode)}`);
    assert(await ended(pid), "归档后，需求的会话进程还在");
    assert(existsSync(join(feature.path, ".git")), "归档删掉了功能的 worktree");
    assert(s.view === "pages" && s.url === `#/p/${project}`, `归档后页面没有回到项目页：${s.view} ${s.url}`);
    assert(s.nodes.some((n) => n.id === entry?.id), "归档后需求的入口会话不见了");
    await save("45-lifecycle-requirement-archived-running");

    // Taken back from the toast, then deleted: the confirmation lists what stays on disk.
    await toastButton("恢复").click();
    await page.waitForFunction((q) => !window.__banyan.state().requirements.find((r) => r.id === q)?.archivedAt, requirement, { timeout: 10_000 });
    const logFrom = statSync(`${DATA}/server.log`).size;
    await ui.openRowMenu(page, "data-req", requirement);
    await ui.choose(page, "delete-requirement");
    await page.waitForSelector("[role=alertdialog]", { timeout: 5000 });
    await sleep(300);
    const del = await ui.askText(page);
    assert(del.kind === "delete-requirement" && del.confirm === "删除需求" && /一起移除的：1 个功能、2 个会话/.test(del.text) && del.kept.length === 1 && del.kept[0].includes(feature.branch), `删除需求前的确认不对：${JSON.stringify(del)}`);
    await save("46-lifecycle-delete-requirement");
    await ui.confirmAsk(page);
    await page.waitForFunction((q) => !window.__banyan.state().requirements.some((r) => r.id === q), requirement, { timeout: 20_000 });
    await sleep(1500);
    s = await state();
    const toast = await ui.toastText(page);
    assert(s.requirements.every((r) => !r.includes(`[${project}]`)) && !s.features.some((f) => f.includes(`[${requirement}|`)) && !s.nodes.some((n) => n.req === requirement), `删除需求后还有它的记录：${JSON.stringify(s.requirements)}`);
    assert(existsSync(join(feature.path, ".git")) && git(`${SAMPLES}/sample-backend`, "rev-parse", "--verify", `refs/heads/${feature.branch}`) === git(feature.path, "rev-parse", feature.branch), "删除需求删掉了 worktree 或分支");
    assert(s.view === "pages" && s.url === `#/p/${project}`, `删除需求后页面不对：${s.view} ${s.url}`);
    assert(/留在原处/.test(toast), `页面没有说明 worktree 留在原处：${toast}`);
    await save("47-lifecycle-requirement-deleted");
    const after = await askedAgainFor(gone, logFrom);
    assert(after.tried.length === 0 && after.panesLeft === 0, `页面还在要已删除会话的终端：${JSON.stringify(after)}`);
    life.requirement = null;
    return { ask, sessionEnded: { status: endedNode.status, endReason: endedNode.exit.endReason, processGone: true, entryKept: entry?.id ?? null }, delete: del, worktreeKept: feature.path, branch: feature.branch, toast, ...after };
  },

  // me: a repository that a feature still uses is not removed; a project with a session running in
  // it is deleted: the directory of the person's own and every worktree stay, and the page is back
  // at the list of projects.
  async me() {
    const { project, dir } = life;
    await ui.dismissDialogs(page);
    assert(project && dir, "前面的步骤没有留下项目");
    await ui.ensurePanel(page, "toggle-sidebar", true);
    const requirement = await createRequirement("收尾", "把剩下的事收完。");
    const node = await newFeature("backend", "lifecycle-project");
    await acceptTrust(node.id);
    await waitReady(node.id);
    const feature = await featureByTitle("lifecycle-project");
    let s = await state();
    const gone = s.nodes.filter((n) => n.req === requirement).map((n) => n.id);
    // The repository of this project: another project may have one of the same name (the first steps registered "backend" too).
    const repo = await page.evaluate((p) => window.__banyan.state().repos.find((r) => r.projectId === p && r.name === "backend")?.id ?? null, project);
    assert(repo, `这个项目里没有 backend 仓库：${JSON.stringify(s.repos)}`);
    // A repository that a feature still uses is not removed: the confirmation says which feature, and cannot be answered.
    const repoMenu = await ui.openRowMenu(page, "data-repo", repo);
    assert(offers(repoMenu) === "edit-repo,delete-repo", `仓库这一行的菜单不对：${JSON.stringify(repoMenu)}`);
    await ui.choose(page, "delete-repo");
    await page.waitForSelector("[role=alertdialog]", { timeout: 5000 });
    await sleep(300);
    const refused = await ui.askText(page);
    assert(refused.disabled === true && /还有 1 个功能在用它：“lifecycle-project”/.test(refused.text), `在用的仓库的确认不对：${JSON.stringify(refused)}`);
    await save("48-lifecycle-remove-repo-in-use");
    await ui.cancelAsk(page);
    assert((await state()).repos.some((r) => r.startsWith(`${repo} `)), "取消后仓库不见了");

    // The project, while a session runs in it.
    const pid = node.pid;
    const logFrom = statSync(`${DATA}/server.log`).size;
    await ui.openRowMenu(page, "data-project", project);
    await ui.choose(page, "delete-project");
    await page.waitForSelector("[role=alertdialog]", { timeout: 5000 });
    await sleep(300);
    const ask = await ui.askText(page);
    assert(ask.kind === "delete-project" && ask.confirm === "结束会话并删除" && /一起移除的：1 个需求、1 个功能、2 个会话、1 个仓库的登记/.test(ask.text) && ask.kept.length === 1 && /项目目录和本地仓库不动/.test(ask.text), `删除项目前的确认不对：${JSON.stringify(ask)}`);
    await save("49-lifecycle-delete-project-running");
    await ui.confirmAsk(page);
    await page.waitForFunction((p) => !window.__banyan.state().projects.some((x) => x.id === p), project, { timeout: 20_000 });
    await sleep(1500);
    s = await state();
    const toast = await ui.toastText(page);
    const left = await leftOfProject(project);
    assert(left.projects === 0 && left.requirements === 0 && left.repos === 0, `删除项目后还有它的记录：${JSON.stringify(left)}`);
    assert(!s.features.some((f) => f.startsWith(`${feature.id} `)) && !s.nodes.some((n) => gone.includes(n.id)), "删除项目后还有它的功能或会话");
    assert(await ended(pid), "删除项目后，它的会话进程还在");
    assert(!!(await page.$('[data-page="home"]')) && s.url === "#/", `删除项目后页面没有回到项目列表：${s.view} ${s.url}`);
    assert(existsSync(dir) && existsSync(join(feature.path, ".git")) && git(`${SAMPLES}/sample-backend`, "rev-parse", "--verify", `refs/heads/${feature.branch}`) === git(feature.path, "rev-parse", feature.branch), "删除项目动了项目目录、worktree 或分支");
    await save("50-lifecycle-project-deleted");
    const after = await askedAgainFor(gone, logFrom);
    assert(after.tried.length === 0 && after.panesLeft === 0, `页面还在要已删除会话的终端：${JSON.stringify(after)}`);
    life.project = null;
    return { repoMenu: offers(repoMenu), refused, ask, processEnded: true, projectDirectoryKept: dir, worktreeKept: feature.path, branch: feature.branch, pageAfterwards: { view: s.view, url: s.url }, toast, ...after, projectsLeft: s.projects };
  },

  // w: the row of the project the person is in. A click on it folds what is under it, and a further
  // click shows it again; the screen does not change either time. Another project is opened, and
  // shown open, by a click on its row (the owner asked for it on 2026-12-09). Only by name; no
  // session is needed.
  async w() {
    await ui.dismissDialogs(page);
    await ui.ensurePanel(page, "toggle-sidebar", true);
    const s = await state();
    const first = s.projects[0]?.split(" ")[0];
    const second = s.projects[1]?.split(" ")[0];
    assert(first && second, "要有两个项目才能试");
    // Requirements as the page state lists them: "<id> [<project>] <title>[ (已归档)]".
    const requirement = s.requirements.find((r) => r.includes(`[${first}]`) && !r.endsWith(" (已归档)"))?.split(" ")[0];
    assert(requirement, "第一个项目里没有需求");
    const row = (id) => `${SIDEBAR} [data-project="${id}"]`;
    /** How many rows are shown under a project in the sidebar. */
    const under = (id) =>
      page.evaluate((p) => {
        const button = document.querySelector(`[data-slot="sidebar"] [data-project="${p}"]`);
        return button ? button.parentElement.parentElement.querySelectorAll(".row").length - 1 : -1;
      }, id);
    /** What the sidebar says about a project's row, and what is on screen. */
    const look = async (id) => ({
      expanded: await page.getAttribute(row(id), "aria-expanded"),
      action: await page.getAttribute(row(id), "data-action"),
      under: await under(id),
      view: (await state()).view,
      url: (await state()).url,
      active: (await state()).active,
    });
    // On the tree of a requirement of the first project, with its rows shown under it.
    await ui.showRequirement(page, requirement);
    const onTree = await look(first);
    assert(onTree.expanded === "true" && onTree.under >= 2 && onTree.url.endsWith(`/r/${requirement}`), `项目没有展开着：${JSON.stringify(onTree)}`);
    // A click on the row of the project one is in folds what is under it; the tree stays on screen.
    await page.click(row(first));
    await sleep(500);
    const folded = await look(first);
    assert(folded.expanded === "false" && folded.action === "expand-project" && folded.under === 0, `点所选的项目没有收起：${JSON.stringify(folded)}`);
    assert(folded.url === onTree.url && folded.view === "tree", `收起项目时屏幕变了：${JSON.stringify(folded)}`);
    await save("51-folded-project");
    // A further click shows it again; the screen has not changed either time.
    await page.click(row(first));
    await sleep(500);
    const shown = await look(first);
    assert(shown.expanded === "true" && shown.under === onTree.under && shown.url === onTree.url, `再点一次没有展开：${JSON.stringify(shown)}`);
    // Folded, then found the driver's way: a requirement under a folded project is reached by showing the project first.
    await page.click(row(first));
    await sleep(400);
    await ui.showRequirement(page, requirement);
    const reached = await look(first);
    assert(reached.expanded === "true" && reached.url === onTree.url, `从收起的项目找不到需求：${JSON.stringify(reached)}`);
    // The same with a session on screen.
    const entry = (await state()).nodes.find((n) => n.req === requirement && n.kind === "project");
    await ui.selectSession(page, entry.id);
    await sleep(500);
    await page.click(row(first));
    await sleep(500);
    const inSession = await look(first);
    assert(inSession.expanded === "false" && inSession.view === "session" && inSession.active === entry.id, `在会话里收起项目时屏幕变了：${JSON.stringify(inSession)}`);
    await save("52-folded-in-session");
    await page.click(row(first));
    await sleep(400);
    // Another project: a click on its row opens it and shows what is under it; the one before is closed by that.
    await page.click(row(second));
    await sleep(700);
    const other = await look(second);
    const closed = await look(first);
    assert(other.expanded === "true" && other.under >= 1 && other.url === `#/p/${second}` && closed.expanded === "false" && closed.under === 0, `点另一个项目没有打开并展开它：${JSON.stringify({ other, closed })}`);
    await page.click(row(first));
    await sleep(700);
    const back = await look(first);
    assert(back.expanded === "true" && back.under === onTree.under && back.url === `#/p/${first}`, `回到第一个项目时没有展开：${JSON.stringify(back)}`);
    return { first, second, onTree, folded, shown, reached, inSession, other, back };
  },
});


// ---------- main ----------

const titles = {
  a: "创建项目、导入仓库、创建需求、选仓库开 Claude Code",
  b: "让 Claude Code 修改代码、运行测试并提交",
  c: "刷新页面，回到同一会话和工作目录",
  d: "第二个仓库的前端会话",
  e: "项目 CC 讨论需求",
  f: "切换节点保留输入，切回后继续原讨论；收起边栏",
  g: "另一节点出现工具授权：提示可达，当前输入保留",
  h: "另一节点提出澄清问题",
  i: "从工作台请求撤回",
  j: "同一仓库的第二个功能：两个 worktree 的未提交改动互不混入",
  k: "结束会话后继续原会话",
  l: "工作台重启后显示实际状态，未提交改动仍在",
  m: "试整合：同一行的冲突可见，两份提交均可读",
  z: "保存受控验证的证据",
  n: "AT-36：在真实仓库的功能 worktree 里修改、构建并测试 Banyan 自身",
  o: "AT-36：承载工作台未重启，原终端仍能交流",
  y: "补充核对（在已有状态上）：同一仓库两个功能的未提交改动互不混入",
  r: "补充：移除第一次自用尝试留下的功能节点（移除功能保留 worktree 和分支）",
  s: "AT-36（改在候选代码的克隆上）：在真实仓库的功能 worktree 里修改、构建并测试候选代码",
  p: "补充：多行粘贴进入输入框而不被提交（AT-19）",
  v: "补充：Shift+Enter 在输入框里换行；会话结束的提示独占一行（终端层的回归检查）",
  ma: "管理：项目改名、改目录（边栏一行的菜单；右键是同一个菜单）",
  mb: "管理：需求编辑、归档、恢复（归档的需求收进边栏的“已归档”）",
  mc: "管理：功能从卡片改名、移除，会话在运行时先结束；边栏的菜单和对话框关掉后键盘回到会话",
  md: "管理：会话运行时归档需求；恢复后删除需求，worktree 和分支留在原处",
  me: "管理：在用的仓库不能移除；删除会话在运行的项目，目录保留，页面回到项目列表",
  w: "补充：点所选的项目收起它的内容，再点展开，屏幕不变；点另一个项目则打开并展开",
};

{
  const { context, page: p } = await connect();
  page = p;
  ctx = { context, page };
  log(`工作台 ${ORIGIN}，数据目录 ${DATA}，证据目录 ${EVIDENCE}`);
  // Every run starts from a page that has just been opened and entered, at the size the evidence's
  // screenshots have: what an earlier, failed run left open there (a dialog with its error, a
  // changed layout) no longer blocks the clicks.
  await page.setViewportSize({ width: 1400, height: 900 });
  await steps.login({ page, origin: ORIGIN });
  // Without --only every step runs in the order of the scenario; with it, in the order asked for.
  const order = only.length ? only : ORDER;
  for (const code of order) await run(code, titles[code], flows[code]);
  const errors = consoleLog.filter((l) => /pageerror|^error:|requestfailed/.test(l));
  record.browserConsoleErrors = [...(record.browserConsoleErrors ?? []), ...errors];
  writeFileSync(`${EVIDENCE}/${DATE}-p1-${RECORD}.json`, JSON.stringify(record, null, 1));
  const ok = record.steps.filter((s) => s.ok).length;
  log(`完成：${ok} 步通过，${record.steps.length - ok} 步失败。记录：${EVIDENCE}/${DATE}-p1-${RECORD}.json`);
  if (errors.length) log(`浏览器控制台错误：\n${errors.join("\n")}`);
  process.exit(0);
}
