// Browser driver for the Banyan phase-1 acceptance run. It connects to an already running Chromium
// (remote debugging) so that the page, its terminals and typed drafts persist between steps.
// The selectors are those of the React page (workbench/DESIGN.md lists the data-* markers).
//
//   BANYAN_PASSPHRASE=<entry passphrase> [BANYAN_PORT=7690] \
//     node experiments/phase1/drive.mjs <step> [args...]
//
// Steps only observe and send real input, the way a person would use the page. They never inject
// terminal output or fake a reply. Import `connect`, `observe` and the `steps` when writing a
// scenario that should run without a person between the steps.
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7690";
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** The entry passphrase of the verification instance, from BANYAN_PASSPHRASE in the environment. */
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = (ms) => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

/** Console output and failed requests of the page, for troubleshooting; printed by the `console` step. */
export const consoleLog = [];

export async function connect() {
  const browser = await chromium.connectOverCDP(CDP);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const origin = ORIGIN;
  let page = context.pages().find((p) => p.url().startsWith(origin));
  if (!page) {
    page = await context.newPage();
    await page.setViewportSize({ width: 1500, height: 940 });
  }
  if (!page.listenerCount?.("__banyanLogged")) {
    page.on("console", (m) => consoleLog.push(`${m.type()}: ${m.text()}`));
    page.on("pageerror", (e) => consoleLog.push(`pageerror: ${e.message}`));
    page.on("requestfailed", (r) => consoleLog.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ""}`));
  }
  return { browser, context, page, origin };
}

/** What the page currently shows about the workbench; read through the page's own read-only hook. */
export async function observe(page) {
  return page.evaluate(() => {
    const b = window.__banyan;
    const s = b?.state?.();
    const text = (sel) => document.querySelector(sel)?.textContent?.replace(/\s+/g, " ").trim() ?? "";
    return {
      url: location.hash,
      connected: b?.connected?.() ? "● 本地连接正常" : "○ 与服务断开",
      loggedOut: b?.loggedOut?.() ?? null,
      // What the bell lists, and the banner if the connection is down.
      notices: (b?.waiting?.() ?? []).map((w) => ({ node: w.node.id, text: w.text, kind: w.kind })),
      banner: text("[role=status].border-\\[\\#ffd6a1\\]"),
      head: text("[data-slot=active-controls]"),
      page: text("[data-page=no-screen] h2"),
      // The status word on each card of the tree (the tree is on screen only when no session is).
      chips: Object.fromEntries([...document.querySelectorAll("[role=treeitem]")].map((e) => [e.dataset.node, (e.querySelector(".status-chip, .status-label")?.textContent ?? "").trim()])),
      // What the main area shows: the tree of the requirement, or a session's terminal.
      view: document.querySelector('[data-slot="tree-view"]') ? "tree" : document.querySelector('[data-slot="node-header"]') ? "session" : "pages",
      panels: { sidebar: !!document.querySelector("[data-slot=sidebar]"), inspector: !!document.querySelector("[data-slot=inspector]") },
      active: b?.active?.() ?? null,
      focused: b?.focusedNode?.() ?? null,
      nodes: (s?.nodes ?? []).map((n) => ({
        id: n.id,
        req: n.requirementId,
        kind: n.kind,
        name: n.name,
        cwd: n.cwd,
        featureId: n.featureId,
        status: n.status,
        agent: n.agentState,
        attention: n.attention ? `${n.attention.kind}:${n.attention.summary}` : null,
        unseen: n.unseen,
        pid: n.run?.pid ?? null,
        prompts: n.run?.prompts ?? 0,
        runId: n.run?.runId ?? null,
        resumedFrom: n.run?.resumedFrom ?? null,
        runCount: n.runCount,
        exit: n.run?.endedAt ? { exitCode: n.run.exitCode, signal: n.run.signal, endReason: n.run.endReason } : null,
        lastClear: n.lastClear,
      })),
      projects: (s?.projects ?? []).map((p) => `${p.id} ${p.name}`),
      repos: (s?.repos ?? []).map((r) => `${r.id} ${r.name} ${r.kind}:${r.cloneStatus} ${r.location}`),
      requirements: (s?.requirements ?? []).map((r) => `${r.id} [${r.projectId}] ${r.title}${r.archivedAt ? " (已归档)" : ""}`),
      features: (s?.features ?? []).map((f) => `${f.id} [${r(f.requirementId)}|${f.repoId}] ${f.title} ${f.branch} ${f.path}`),
    };
    function r(id) {
      return (s?.requirements ?? []).find((x) => x.id === id)?.projectId ?? id;
    }
  });
}

export const steps = {
  /** Opens the verification instance and enters it with its passphrase, as a person would. */
  async login({ page, origin }) {
    if (!PASSPHRASE) throw new Error("BANYAN_PASSPHRASE is not set: the entry passphrase of the verification instance");
    await page.goto("about:blank"); // a hash-only change would not reload the app
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 15000 });
    // A page that still holds a session enters by itself; sessions outlive a restart.
    if (await page.$("[data-page=enter] input")) {
      await page.fill("[data-page=enter] input", PASSPHRASE);
      await page.click("[data-page=enter] button[type=submit]");
    }
    await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 15000 });
    // The page remembers panels between visits; a run starts from the default layout. The key is
    // removed as the new document opens, because a page stores its layout once more on its way out.
    await page.evaluate(() => sessionStorage.setItem("banyan.driver.freshLayout", "1"));
    await page.addInitScript(() => {
      if (sessionStorage.getItem("banyan.driver.freshLayout") !== "1") return;
      sessionStorage.removeItem("banyan.driver.freshLayout");
      localStorage.removeItem("banyan.layout.v1");
      localStorage.removeItem("banyan.tree.zoom");
    });
    await page.reload();
    await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 15000 });
    await sleep(800);
    return observe(page);
  },
  /** Opens the bell's list of what waits, reads it, closes it. Focus does not move. */
  async attention({ page }) {
    const before = await page.evaluate(() => ({ focused: window.__banyan.focusedNode(), active: window.__banyan.active() }));
    await page.click("[data-action=attention]");
    await page.waitForSelector("[data-slot=attention-list]", { timeout: 5000 });
    await sleep(300);
    const items = await page.evaluate(() => [...document.querySelectorAll("[data-slot=attention-list] [data-action=goto]")].map((e) => ({ node: e.dataset.node, text: e.textContent.replace(/\s+/g, " ").trim() })));
    const heading = await page.evaluate(() => document.querySelector("[data-slot=attention-list]")?.textContent.replace(/\s+/g, " ").trim().slice(0, 12) ?? "");
    await page.keyboard.press("Escape");
    await sleep(400);
    const after = await page.evaluate(() => ({ focused: window.__banyan.focusedNode(), active: window.__banyan.active() }));
    return { heading, items, focusStayedOn: before.focused === after.focused ? after.focused : `${before.focused} → ${after.focused}`, activeUnchanged: before.active === after.active };
  },
  async goto({ page }, hash) {
    await page.goto(`${origin}/${hash}`);
    await sleep(1200);
    return observe(page);
  },
  async reload({ page }) {
    await page.reload();
    await sleep(2000);
    return observe(page);
  },
  async state({ page }) {
    return observe(page);
  },
  /** Recent browser console output and errors of the page. */
  async console() {
    const out = consoleLog.splice(0);
    return out.length ? out.join("\n") : "(no console output since last check)";
  },
  async shot({ page }, file) {
    await page.screenshot({ path: file });
    return `saved ${file}`;
  },
  async click({ page }, selector) {
    await page.click(selector, { timeout: 5000 });
    await sleep(400);
    return observe(page);
  },
  async fill({ page }, selector, value) {
    await page.fill(selector, value);
    return "filled";
  },
  async select({ page }, selector, value) {
    await page.selectOption(selector, value);
    await sleep(300);
    return observe(page);
  },
  /** Chooses an option of a <select> by its visible text. */
  async choose({ page }, selector, label) {
    await page.selectOption(selector, { label });
    await sleep(200);
    return `chose ${label}`;
  },
  async submit({ page }) {
    await page.click("[role=dialog] button[type=submit]");
    await sleep(600);
    return { error: await page.evaluate(() => document.querySelector("[role=dialog] [role=alert]")?.textContent ?? ""), view: await observe(page) };
  },
  /** Puts keyboard focus into the visible node's terminal without clicking into Claude Code's screen. */
  async focus({ page }) {
    await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
    return observe(page).then((o) => `focused node ${o.focused}`);
  },
  async type({ page }, text) {
    await page.keyboard.type(text, { delay: 25 });
    return "typed";
  },
  async key({ page }, ...keys) {
    for (const k of keys) {
      await page.keyboard.press(k);
      await sleep(150);
    }
    return `pressed ${keys.join(" ")}`;
  },
  async ime({ context, page }, text) {
    // Simulates an IME: composition updates, then commit. Real IMEs differ; see the W-02 report.
    const cdp = await context.newCDPSession(page);
    for (let i = 1; i <= text.length; i++) {
      await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
      await sleep(50);
    }
    await cdp.send("Input.insertText", { text });
    await cdp.detach();
    return "composed";
  },
  async paste({ page }, text) {
    await page.evaluate((t) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", t);
      document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, text);
    return "pasted";
  },
  /** Last lines of a node's terminal. */
  async text({ page }, id, n = "30") {
    const t = await page.evaluate((node) => window.__banyan.text(node), id);
    return t.split("\n").filter((l) => l.trim()).slice(-Number(n)).join("\n");
  },
  /** Whole visible screen of a node (its last rows x rows lines). */
  async screen({ page }, id) {
    const t = await page.evaluate((node) => {
      const b = window.__banyan;
      const size = b.size(node);
      const lines = b.text(node).split("\n");
      return { rows: size.rows, lines: lines.slice(-size.rows) };
    }, id);
    return t.lines.join("\n");
  },
  /** Waits until a node's terminal contains text matching a regular expression. */
  async wait({ page }, id, pattern, timeout = "60000") {
    const re = new RegExp(pattern);
    const end = Date.now() + Number(timeout);
    for (;;) {
      const t = await page.evaluate((node) => window.__banyan.text(node), id);
      if (re.test(t)) return `matched /${pattern}/`;
      if (Date.now() > end) throw new Error(`timed out waiting for /${pattern}/ in ${id}`);
      await sleep(500);
    }
  },
  /** Waits until the node's Claude Code has finished its turn (or the run ended). */
  async idle({ page }, id, timeout = "300000") {
    const end = Date.now() + Number(timeout);
    let last = "";
    for (;;) {
      const n = await page.evaluate((node) => window.__banyan.state?.()?.nodes?.find((x) => x.id === node) ?? null, id);
      const now = n ? (n.status === "running" ? `${n.status}/${n.agentState}` : n.status) : "unknown";
      if (now !== last) console.error(`  [idle ${id}] ${now} at ${clock(Date.now() % 3600000)}`);
      last = now;
      if (n && (n.status === "exited" || (n.status === "running" && n.agentState === "waiting"))) return now;
      if (Date.now() > end) throw new Error(`timed out waiting for ${id} to become idle (${now})`);
      await sleep(700);
    }
  },
  async api({ page }, path, body) {
    return page.evaluate(
      async ([p, b]) => {
        const r = await fetch(p, {
          method: b ? "POST" : "GET",
          headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" },
          body: b || undefined,
        });
        return { status: r.status, body: await r.json() };
      },
      [path, body],
    );
  },
  async eval({ page }, js) {
    return page.evaluate(js);
  },
};

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const [step, ...args] = process.argv.slice(2);
  const started = Date.now();
  const { browser, context, page, origin } = await connect();
  try {
    if (!steps[step]) throw new Error(`unknown step ${step}; known: ${Object.keys(steps).join(", ")}`);
    const out = await steps[step]({ browser, context, page, origin }, ...args);
    console.log(typeof out === "string" ? out : JSON.stringify(out, null, 1));
  } catch (e) {
    console.error(`step ${step} failed after ${((Date.now() - started) / 1000).toFixed(1)}s: ${e.message}`);
    process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0); // disconnect without closing the shared browser
}
