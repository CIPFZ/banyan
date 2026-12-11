#!/usr/bin/env node
// Stands in for Claude Code where only the stream matters (the measurements in this folder). What
// it does is read from a file named after the node it is started for, so that one workbench can
// hold sessions of different kinds:
//
//   <dir>/node-options/<node id>.json   { "mode": "echo" | "stream" | "burst" | "replay", ... }
//
// Started as `--claude node --claude-args "<this file> --dir <data directory>"`. The workbench's
// own arguments (--settings, --permission-mode) are ignored. Without a file the session echoes.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dir = arg("--dir");
const nodeId = process.env.BANYAN_NODE_ID ?? "";
let options = { mode: "echo" };
try {
  const file = dir && nodeId ? join(dir, "node-options", `${nodeId}.json`) : null;
  if (file && existsSync(file)) options = JSON.parse(readFileSync(file, "utf8"));
} catch {
  /* the defaults */
}

process.stdin.setRawMode?.(true);
process.stdin.setEncoding("utf8");
process.stdin.resume();
process.stdin.on("data", () => undefined);
process.stdout.on("error", () => process.exit(0));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const c = (...parts) => parts.join("");

/** A line as Claude Code's screens have them: colours, box characters and Chinese. */
const LINE = (i, width) => c("\x1b[38;5;247m", String(i).padStart(4, " "), " │ \x1b[0m", "\x1b[38;5;180m", "update".padEnd(10, " "), "\x1b[0m", "\x1b[1m", "src/accounts".padEnd(24, " "), "\x1b[0m", " 令牌续期的处理：", "\x1b[32m通过\x1b[0m ", "✓".repeat(1 + (i % 8)), " ──╮ │ ╰", "x".repeat(Math.max(0, width - 70)), "\x1b[0m");

if (options.mode === "echo") {
  process.stdout.write(`[stand-in] echo ${nodeId}\r\n`);
  // With `osc52`, every key is followed by the sequence Claude Code uses to put its own mouse
  // selection on the clipboard: the page should honour it each time.
  const copy = (what) => `\x1b]52;c;${Buffer.from(`copied:${what}`).toString("base64")}\x07`;
  // With `hex`, what was received is written as hexadecimal: what the terminal made of a key.
  process.stdin.on("data", (d) => process.stdout.write(options.osc52 ? d + copy(d) : options.hex ? `${Buffer.from(d).toString("hex")} ` : d));
  // With `osc52EveryMs`, the same sequence comes by itself every so often, when nobody has touched
  // the page: what a program does that copies on its own.
  if (options.osc52EveryMs) setInterval(() => process.stdout.write(copy("no gesture") + "\r\n"), options.osc52EveryMs);
} else if (options.mode === "modes") {
  // Sets every state a program can leave in a terminal: mouse tracking, focus reports, bracketed
  // paste, margins, a graphics character set, origin mode, application cursor keys, insert mode,
  // no wrapping, a hidden cursor, reverse video, the other screen, the kitty keyboard protocol,
  // cleared tab stops, a saved cursor and a colour. Keeps stdin open, so the run goes on.
  process.stdout.write("\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1005h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?2026h\x1b[5;20r\x1b(0\x1b)0\x1b[?6h\x1b[?1h\x1b=\x1b[4h\x1b[?7l\x1b[?25l\x1b[?5h\x1b[?1049h\x1b[>5u\x1b[g\x1b7\x1b[38;5;196m\x1b[?2026h\x1b[H");
  process.stdout.write("[stand-in] modes set\r\n");
  process.stdin.on("data", () => undefined);
} else if (options.mode === "burst") {
  // Prints many lines at once, then stays: what a tool's long output is like.
  const count = options.count ?? 20000;
  const width = options.width ?? 118;
  process.stdout.write(`[stand-in] burst ${count} lines\r\n`);
  const t0 = performance.now();
  let block = "";
  for (let i = 1; i <= count; i++) {
    block += LINE(i, width) + "\r\n";
    if (block.length > 60000) {
      process.stdout.write(block);
      block = "";
    }
  }
  process.stdout.write(block);
  await new Promise((r) => process.stdout.write("", r));
  process.stdout.write(`[stand-in] done ${count} lines in ${Math.round(performance.now() - t0)} ms\r\n`);
} else if (options.mode === "stream") {
  // Redraws a block of the screen `rate` times a second and adds lines at the bottom: what a
  // session looks like while it works. Keeps stdin open, so the run goes on.
  const rate = options.rate ?? 10;
  const lines = options.lines ?? 12;
  const width = options.width ?? 118;
  const scroll = options.scroll ?? 2;
  const filler = options.filler ?? 0;
  process.stdout.write("\x1b[?25l\x1b[H\x1b[2J");
  process.stdout.write(c("\x1b[1m\x1b[38;5;208m✻\x1b[0m \x1b[1mWorking…\x1b[0m  (", "stand-in stream", " · \x1b[2mesc to interrupt\x1b[0m)\r\n"));
  for (let i = 0; i < 30; i++) process.stdout.write(LINE(i, width) + "\r\n");
  let tick = 0;
  let appended = 0;
  const period = 1000 / rate;
  let next = performance.now() + period;
  for (;;) {
    await sleep(Math.max(0, next - performance.now()));
    next += period;
    tick++;
    let out = `\x1b[${lines + 1};1H`;
    for (let i = 0; i < lines; i++) out += `\x1b[2K${LINE(tick * lines + i, width)}\r\n`;
    out += `\x1b[1;1H\x1b[2K\x1b[1m\x1b[38;5;208m✻\x1b[0m \x1b[1mWorking…\x1b[0m  (${Math.floor(tick / rate)}s · \x1b[2mesc to interrupt\x1b[0m · step ${tick})\x1b[K`;
    if (filler) out += "\x1b[0m".repeat(filler / 4); // plain bytes, to make a redraw heavier
    if (scroll && tick % Math.round(rate / scroll) === 0) {
      out += `\x1b[${lines + 32};1H\r\n${LINE(appended++, width)}\r\n`;
    }
    process.stdout.write(out);
  }
} else if (options.mode === "replay") {
  // A recorded real stream (workbench started with --tap), at its own timing.
  const text = readFileSync(options.file, "utf8");
  const speed = options.speed ?? 1;
  const records = text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.out !== undefined);
  const base = records[0]?.t ?? 0;
  const t0 = performance.now();
  for (const r of records) {
    const wait = (r.t - base) / speed - (performance.now() - t0);
    if (wait > 0) await sleep(wait);
    process.stdout.write(r.out);
  }
  process.stdout.write(`\r\n[stand-in] replayed ${records.length} chunks\r\n`);
} else {
  process.stdout.write(`[stand-in] unknown mode ${options.mode}\r\n`);
}
