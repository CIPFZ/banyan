// W-02 browser driver. Connects to an already running Chromium (remote debugging) so that page
// state persists between steps. Usage: node scripts/w02-step.mjs <step> [args...]
// Steps print observations only; they never inject terminal output or fake Agent replies.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const CDP = process.env.W02_CDP ?? "http://127.0.0.1:9222";
const RUNTIME = process.env.W02_RUNTIME;
const [step, ...args] = process.argv.slice(2);

const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = context.pages()[0] ?? (await context.newPage());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function state() {
  return page.evaluate(() => {
    const b = window.__banyan;
    return {
      active: b?.active() ?? null,
      focusedNode: b?.focusedNode() ?? null,
      notices: [...document.querySelectorAll("#attention .item")].map((e) => e.textContent),
      statuses: [...document.querySelectorAll(".pane .status")].map((e) => e.textContent),
      collapsed: document.getElementById("terminals")?.classList.contains("collapsed") ?? null,
    };
  });
}

function tail(text, n) {
  return text.split("\n").filter((l) => l.trim()).slice(-n).join("\n");
}

switch (step) {
  case "login": {
    const url = readFileSync(`${RUNTIME}/login-url`, "utf8").trim();
    await page.goto("about:blank"); // a hash-only change would not reload the app
    await page.goto(url);
    await sleep(1500);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  }
  case "goto":
    await page.goto(args[0]);
    await sleep(1500);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "reload":
    await page.reload();
    await sleep(2000);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "state":
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "shot":
    await page.screenshot({ path: args[0] });
    console.log(`saved ${args[0]}`);
    break;
  case "text": {
    const t = await page.evaluate((id) => window.__banyan.text(id), args[0]);
    console.log(tail(t, Number(args[1] ?? 25)));
    break;
  }
  case "select":
    await page.click(`nav .node[data-node="${args[0]}"]`);
    await sleep(500);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "button":
    await page.click(`.pane[data-node="${args[0]}"] .bar button:text-is("${args[1]}")`);
    await sleep(Number(args[2] ?? 1000));
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "goto-notice":
    await page.click(`#attention .item[data-node="${args[0]}"] button[data-action="goto"]`);
    await sleep(500);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "collapse":
    await page.click("#toggle-collapse");
    await sleep(500);
    console.log(JSON.stringify(await state(), null, 1));
    break;
  case "type":
    // Plain key events into whatever has focus (the active xterm's textarea).
    await page.keyboard.type(args[0], { delay: 30 });
    break;
  case "ime": {
    // Simulates an IME: composition updates, then commit. Real IMEs differ; see the W-02 report.
    const cdp = await context.newCDPSession(page);
    const text = args[0];
    for (let i = 1; i <= text.length; i++) {
      await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
      await sleep(60);
    }
    await cdp.send("Input.insertText", { text });
    break;
  }
  case "key":
    for (const k of args) {
      await page.keyboard.press(k);
      await sleep(150);
    }
    break;
  case "paste": {
    // Fires a real browser paste event on the focused element with the given text.
    await page.evaluate((text) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, args[0]);
    break;
  }
  case "viewport": {
    // Emulation is tied to this CDP session, so measure before disconnecting.
    // args: width height nodeId nodePid
    const { execFileSync } = await import("node:child_process");
    const ptySize = (pid) =>
      execFileSync("python3", ["-I", "-c",
        "import fcntl,termios,struct,sys;fd=open(f'/proc/{sys.argv[1]}/fd/0','rb');print(struct.unpack('HHHH',fcntl.ioctl(fd,termios.TIOCGWINSZ,b'\\0'*8))[:2])", String(pid)]).toString().trim();
    console.log(`before: xterm ${JSON.stringify(await page.evaluate((id) => window.__banyan.size(id), args[2]))} pty(rows,cols) ${ptySize(args[3])}`);
    await page.setViewportSize({ width: Number(args[0]), height: Number(args[1]) });
    await sleep(1500);
    console.log(`after:  xterm ${JSON.stringify(await page.evaluate((id) => window.__banyan.size(id), args[2]))} pty(rows,cols) ${ptySize(args[3])}`);
    break;
  }
  case "timeline": {
    const data = await page.evaluate(async (id) => {
      const r = await fetch(`/api/nodes/${id}/timeline`, { headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}` } });
      return r.json();
    }, args[0]);
    for (const e of data.timeline.slice(-Number(args[1] ?? 40))) {
      console.log(`${e.at.slice(11, 23)} ${e.effect.padEnd(7)} ${e.matched ? " " : "!"} ${e.event} ${e.detail ?? ""}`);
    }
    break;
  }
  case "api": {
    // Same authenticated request the page's own buttons make.
    const out = await page.evaluate(async ([path, body]) => {
      const r = await fetch(path, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" },
        body: body || undefined,
      });
      return { status: r.status, body: await r.json() };
    }, [args[0], args[1]]);
    console.log(JSON.stringify(out));
    break;
  }
  case "copy": {
    // Drag-select a visible string in a node's terminal, press Ctrl+Shift+C, read the clipboard.
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
    const box = await page.evaluate(([id, needle]) => {
      const pane = document.querySelector(`.pane[data-node="${id}"]`);
      const screen = pane.querySelector(".xterm-screen").getBoundingClientRect();
      const rows = pane.querySelectorAll(".xterm-rows > div");
      const text = window.__banyan.text(id).split("\n");
      const viewportTop = text.length - rows.length;
      for (let r = 0; r < rows.length; r++) {
        const line = text[viewportTop + r] ?? "";
        const col = line.indexOf(needle);
        if (col >= 0) {
          return { r, col, line, screen: { x: screen.x, y: screen.y, w: screen.width, h: screen.height }, rowCount: rows.length };
        }
      }
      return null;
    }, [args[0], args[1]]);
    if (!box) { console.log("needle not visible"); break; }
    const cols = await page.evaluate((id) => window.__banyan.size(id).cols, args[0]);
    const cw = box.screen.w / cols, ch = box.screen.h / box.rowCount;
    // CJK characters occupy two cells; compute the cell offset of the needle.
    const cells = (s) => [...s].reduce((n, c) => n + (/[\u1100-\uffff]/.test(c) ? 2 : 1), 0);
    const start = cells(box.line.slice(0, box.col)), width = cells(args[1]);
    const y = box.screen.y + (box.r + 0.5) * ch;
    await page.mouse.move(box.screen.x + (start + 0.2) * cw, y);
    const shift = process.env.W02_SHIFT_DRAG === "1";
    if (shift) await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(box.screen.x + (start + width - 0.2) * cw, y, { steps: 8 });
    await page.mouse.up();
    if (shift) await page.keyboard.up("Shift");
    console.log(JSON.stringify({ xtermSelection: await page.evaluate((id) => window.__banyan.selection(id), args[0]) }));
    await page.keyboard.press("Control+Shift+C");
    await sleep(300);
    console.log(JSON.stringify({ clipboard: await page.evaluate(() => navigator.clipboard.readText()) }));
    break;
  }
  case "wheel": {
    // Mouse wheel over the active terminal; reports xterm's viewport position before and after.
    const pos = () => page.evaluate((id) => window.__banyan.viewport(id), args[0]);
    const rect = await page.evaluate((id) => {
      const r = document.querySelector(`.pane[data-node="${id}"] .xterm-screen`).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, args[0]);
    console.log(`before ${JSON.stringify(await pos())}`);
    await page.mouse.move(rect.x, rect.y);
    if (process.env.W02_SHIFT_DRAG === "1") await page.keyboard.down("Shift");
    for (let i = 0; i < 5; i++) {
      await page.mouse.wheel(0, Number(args[1] ?? -300));
      await sleep(150);
    }
    if (process.env.W02_SHIFT_DRAG === "1") await page.keyboard.up("Shift");
    await sleep(500);
    console.log(`after  ${JSON.stringify(await pos())}`);
    break;
  }
  case "onboard": {
    // Answers Claude Code's first-run screens in the node's own terminal, as the operator would.
    const id = args[0];
    const read = () => page.evaluate((n) => window.__banyan.text(n), id);
    await page.click(`nav .node[data-node="${id}"]`);
    const deadline = Date.now() + 90_000;
    const done = new Set();
    while (Date.now() < deadline) {
      await sleep(1500);
      const t = await read();
      const tail = t.split("\n").slice(-40).join("\n");
      if (/for shortcuts|manual mode on/.test(tail) && !/trust this folder|Press Enter to continue|Choose the text style/.test(tail)) {
        console.log(`onboard ${id}: ready (${[...done].join(", ") || "no screens"})`);
        break;
      }
      if (/Choose the text style/.test(tail) && !done.has("theme")) { await page.keyboard.press("Enter"); done.add("theme"); continue; }
      if (/Press Enter to continue/.test(tail) && !done.has("security")) { await page.keyboard.press("Enter"); done.add("security"); continue; }
      if (/Yes, I trust this folder/.test(tail) && !done.has("trust")) { await page.keyboard.press("ArrowDown"); await sleep(200); await page.keyboard.press("Enter"); done.add("trust"); continue; }
      if (/Detected a custom API key/.test(tail)) { console.log("onboard: API key prompt shown; not answered automatically"); break; }
    }
    break;
  }
  case "cmd": {
    // The explicit Banyan command bar of a node pane (handled by the workbench, not by Claude Code).
    const input = `.pane[data-node="${args[0]}"] .banyan-command input`;
    await page.fill(input, args[1]);
    await page.press(input, "Enter");
    await sleep(800);
    console.log(await page.textContent(`.pane[data-node="${args[0]}"] .banyan-command span`));
    break;
  }
  case "requests": {
    const data = await page.evaluate(async () => {
      const r = await fetch("/api/requests", { headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}` } });
      return r.json();
    });
    for (const r of data.requests) console.log(`${r.id} ${r.status} ${r.source}->${r.parent} @${r.version.commit.slice(0, 8)} by ${r.createdBy.kind}:${r.createdBy.node} decision=${r.decision?.channel ?? "-"} delivery=${r.deliveryId ?? "-"}`);
    for (const d of data.deliveries) console.log(`${d.id} ${d.source}->${d.parent} @${d.version.commit.slice(0, 8)} request=${d.request} via ${d.decision.channel}`);
    if (!data.requests.length && !data.deliveries.length) console.log("(none)");
    break;
  }
  case "eval":
    console.log(JSON.stringify(await page.evaluate(args[0]), null, 1));
    break;
  default:
    console.error(`unknown step ${step}`);
    process.exitCode = 2;
}
process.exit(process.exitCode ?? 0); // disconnect without closing the shared browser
