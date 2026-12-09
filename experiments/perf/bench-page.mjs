// What the page costs, measured in a headless browser on a workbench whose sessions are stand-ins.
//
//   node experiments/perf/bench-page.mjs            (see the environment variables below)
//
// It enters the page once and then, in turn:
//   typing     one echoing session on screen: the time from a key press to its character on screen
//   burst      a session that prints 20 000 lines at once: the time until the last is on screen,
//              and how busy the page stood meanwhile
//   and for 10, 30 and 100 sessions (each looked at once, as a person would who passes them):
//     idle       sessions that run but draw nothing: 20 changes of the workbench's state a second
//                for 5 s, and how long the page stood still
//     busy       sessions redrawing their screens 10 times a second: typing again, and the page's
//                own work over 12 s (then those sessions are ended, so the next count starts clean)
// and writes what it saw to evidence/<date>-page-<label>.json.
//
//   BANYAN_CDP         the browser's debugging address        default http://127.0.0.1:9222
//   BANYAN_PORT        the workbench's port                   default 7693
//   BANYAN_DATA        the workbench's data directory         default /root/.banyan-perf
//   BANYAN_PASSPHRASE  its entry passphrase                   default perf-only
//   BANYAN_LABEL       a name for the build being measured    default before
//   BANYAN_COUNTS      the counts of sessions                 default 10,30,100
//   BANYAN_KEYS        keys typed in each typing measurement  default 40
//   BANYAN_RENDERER    dom, to have the page draw into the document (the build decides otherwise)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const LABEL = process.env.BANYAN_LABEL ?? "before";
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const COUNTS = (process.env.BANYAN_COUNTS ?? "10,30,100").split(",").map(Number);
const KEYS = Number(process.env.BANYAN_KEYS ?? 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);
const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(1) : v]));

mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0] ?? (await browser.newContext());
let page = context.pages().find((p) => p.url().startsWith(ORIGIN));
if (!page) page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const cdp = await context.newCDPSession(page);

// ---------- getting in, and the workbench's API as the page may call it ----------
await page.goto("about:blank");
await page.goto(`${ORIGIN}/`);
// Another check of this kit may have asked the browser's storage for the library's own drawing; the
// page is measured as it comes.
await page.evaluate(() => localStorage.removeItem("banyan.terminal.renderer"));
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
await sleep(500);
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );

/** A project with n requirements, none started: each requirement's entry session is a node. */
async function sessions(name, n) {
  const project = (await api("POST", "/api/projects", { name: `${name} ${new Date().toTimeString().slice(0, 8)}` })).project;
  const made = [];
  for (let i = 0; i < n; i++) {
    const madeRequirement = await api("POST", "/api/requirements", { projectId: project.id, title: `${name}-${i + 1}`, brief: "" });
    made.push({ project: project.id, requirement: madeRequirement.requirement.id, node: madeRequirement.root.id });
  }
  // The page learns of them with its next state; going to one before that, the page finds nothing there and turns back.
  await page.waitForFunction((ids) => {
    const s = window.__banyan.state();
    return ids.every((id) => s.nodes.some((n) => n.id === id));
  }, made.map((m) => m.node));
  return made;
}
/** Starts the session with a stand-in of the given kind (see stand-ins/stand-in.mjs). */
async function start(s, options) {
  mkdirSync(join(DATA, "node-options"), { recursive: true });
  writeFileSync(join(DATA, "node-options", `${s.node}.json`), JSON.stringify(options));
  await api("POST", `/api/nodes/${s.node}/start`, {});
}
async function stop(s) {
  await api("POST", `/api/nodes/${s.node}/stop`, { method: "terminate" });
}

// ---------- what the page does: long pauses, frames, a key's way to the screen ----------
async function watch(turnOn) {
  await page.evaluate((on) => {
    const P = (window.__perf ??= { longTasks: [], frames: [], on: false, last: 0 });
    P.on = on;
    P.last = 0;
    if (!P.observer) {
      // Pauses longer than 50 ms, as the browser reports them (a moment after they ended).
      P.observer = new PerformanceObserver((list) => {
        if (P.on) for (const e of list.getEntries()) P.longTasks.push(Math.round(e.duration));
      });
      P.observer.observe({ entryTypes: ["longtask"] });
      // The time between frames: a frame that comes late is the page standing still.
      const frame = (t) => {
        if (P.on) {
          if (P.last) P.frames.push(Math.round(t - P.last));
          P.last = t;
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
  }, turnOn);
}
const collect = () =>
  page.evaluate(() => {
    const P = window.__perf;
    const tasks = P.longTasks.splice(0);
    const frames = P.frames.splice(0);
    // With how the terminal was drawn at the end of the time measured: the page changes it by itself when a screen does not arrive.
    return { longTasks: tasks.length, longestPause: Math.max(0, ...tasks), pausedMs: tasks.reduce((a, b) => a + b, 0), frames: frames.length, framesOver50: frames.filter((f) => f > 50).length, worstFrame: Math.max(0, ...frames), renderer: window.__banyan.renderer?.() ?? null };
  });

async function metrics() {
  const { metrics: m } = await cdp.send("Performance.getMetrics");
  const v = (n) => m.find((x) => x.name === n)?.value ?? 0;
  return { script: v("ScriptDuration"), layout: v("LayoutDuration"), style: v("RecalcStyleDuration"), task: v("TaskDuration"), heapMB: v("JSHeapUsedSize") / 1048576, nodes: v("Nodes") };
}
/** The page's own work between two readings, per second of the time between them. */
const diff = (a, b, seconds) => ({ scriptMsPerSecond: Math.round(((b.script - a.script) / seconds) * 1000), layoutMsPerSecond: Math.round(((b.layout - a.layout) / seconds) * 1000), styleMsPerSecond: Math.round(((b.style - a.style) / seconds) * 1000), busyMsPerSecond: Math.round(((b.task - a.task) / seconds) * 1000), heapMB: Math.round(b.heapMB), domNodes: Math.round(b.nodes) });

/** The session on screen, its screen arrived; with the keyboard when asked for. */
async function show(s, { keyboard = true } = {}) {
  await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), s);
  await page.waitForFunction((id) => window.__banyan.active() === id, s.node, { timeout: 15000, polling: 50 });
  if (keyboard) {
    // Until the session's screen has arrived the pane is out of sight (visibility: hidden), and what
    // is out of sight cannot take the keyboard.
    await page.waitForSelector(".term-pane.active.ready", { timeout: 15000 });
    await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
  }
}

/** Types one key at a time into the session on screen; for each, the time until its character is on screen. */
async function typing(s, keys = KEYS) {
  const out = [];
  for (let i = 0; i < keys; i++) {
    const letter = "abcdefghijklmnopqrstuvwxyz"[i % 26];
    await page.evaluate(
      ([id, k]) => {
        const count = () => window.__banyan.text(id).split(k).length - 1;
        const one = (window.__one = { t0: 0, done: null, count: count() });
        document.addEventListener(
          "keydown",
          (e) => {
            if (e.key === k && !one.t0) one.t0 = performance.now();
          },
          { capture: true, once: true },
        );
        const tick = () => {
          if (!one.t0) return requestAnimationFrame(tick);
          if (count() > one.count) return void (one.done = performance.now() - one.t0);
          if (performance.now() - one.t0 < 5000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      },
      [s.node, letter],
    );
    await sleep(20);
    await page.keyboard.press(letter);
    await page.waitForFunction(() => window.__one?.done !== null && window.__one?.done !== undefined, null, { timeout: 6000, polling: 50 });
    out.push(await page.evaluate(() => window.__one.done));
    await sleep(80);
  }
  return out;
}
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s.at(-1).toFixed(1) };
};

/** A measurement on: what the page did while it lasted. */
async function measured(run) {
  await watch(true);
  const m0 = await metrics();
  const t0 = Date.now();
  const value = await run();
  const seconds = (Date.now() - t0) / 1000;
  const m1 = await metrics();
  await sleep(250);
  return [value, { ...(await collect()), page: diff(m0, m1, seconds) }];
}

await cdp.send("Performance.enable");
const result = { label: LABEL, at: new Date().toISOString() };
// What the page says of itself during the run (a screen that did not arrive and the terminal made anew), with when.
page.on("console", (m) => {
  if (/Banyan|WebGL/i.test(m.text())) (result.notes ??= []).push(`${new Date().toTimeString().slice(0, 8)} ${m.text().slice(0, 160)}`);
});
result.build = await page.evaluate(() => ({ renderer: window.__banyan.renderer?.() ?? "dom", dpr: devicePixelRatio, userAgent: navigator.userAgent.replace(/.*\(X11; Linux x86_64\) AppleWebKit\/[0-9.]+ \(KHTML, like Gecko\) /, "") }));

// ---------- 1. typing in one session ----------
{
  log("typing: one echoing session on screen");
  const [echo] = await sessions("typing", 1);
  await start(echo, { mode: "echo" });
  await show(echo);
  await sleep(600);
  const [typed, pageWork] = await measured(() => typing(echo));
  result.typing = { ...stats(typed), ...round(pageWork) };
  log("typing", JSON.stringify(result.typing));
}

// ---------- 2. a burst of 20 000 lines ----------
{
  log("burst: 20 000 lines at once");
  const [burst] = await sessions("burst", 1);
  await show(burst);
  await sleep(400);
  await watch(true);
  const m0 = await metrics();
  const t0 = Date.now();
  await start(burst, { mode: "burst", count: 20000 });
  await page.waitForFunction((id) => /\[stand-in\] done 20000 lines/.test(window.__banyan.text(id)), burst.node, { timeout: 120000, polling: 50 });
  const ms = Date.now() - t0;
  const m1 = await metrics();
  await sleep(250);
  result.burst = { ms, ...(await collect()), page: diff(m0, m1, ms / 1000) };
  await watch(false);
  log("burst", JSON.stringify(result.burst));
}

// ---------- 3. sessions, idle and busy ----------
result.sessions = [];
for (const n of COUNTS) {
  // Idle sessions: they run and draw nothing. Each is looked at once, as a person passing by would.
  const idle = await sessions(`idle${n}`, n);
  for (const s of idle) {
    await start(s, { mode: "echo" });
    await show(s, { keyboard: false });
  }
  const total = (await api("GET", "/api/state")).nodes.length;
  const [echo] = await sessions(`typing${n}`, 1);
  await start(echo, { mode: "echo" });
  await show(echo);
  await sleep(500);
  log(`idle: ${idle.length} more sessions (${total} in the workbench), 20 changes of state a second`);
  const [, pushes] = await measured(async () => {
    for (let i = 0; i < 100; i++) {
      await api("POST", `/api/nodes/${idle[i % idle.length].node}/seen`, {});
      await sleep(50);
    }
    await sleep(300);
  });
  const row = { sessions: total, idle: round(pushes) };
  log(`  idle ${total}`, JSON.stringify(row.idle));

  // Busy sessions: each redraws its screen 10 times a second, each looked at once.
  log(`busy: ${n} sessions redrawing 10 times a second`);
  const busy = await sessions(`busy${n}`, n);
  for (const s of busy) {
    await start(s, { mode: "stream", rate: 10, lines: 12 });
    await show(s, { keyboard: false });
  }
  await show(echo);
  await sleep(1200);
  const [typed, busyWork] = await measured(async () => {
    const t = await typing(echo);
    await sleep(Math.max(0, 12000 - KEYS * 110));
    return t;
  });
  row.busy = { drawing: busy.length, typing: stats(typed), ...round(busyWork) };
  log(`  busy ${n}`, JSON.stringify(row.busy));
  for (const s of busy) await stop(s);
  await sleep(800);
  result.sessions.push(row);
}

writeFileSync(`${EVIDENCE}${new Date().toISOString().slice(0, 10)}-page-${LABEL}.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);
