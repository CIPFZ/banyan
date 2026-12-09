// What a recorded stream is like (a tap file from record.mjs): how often Claude Code draws, how
// much it draws for one key and for an answer, how much of it is escape sequences, and what the
// workbench's way of sending it (JSON) does to its size.
//
//   node experiments/perf/analyze.mjs <tap file> [<tap file> ...]
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (!files.length) {
  console.log("usage: node experiments/perf/analyze.mjs <tap file>...");
  process.exit(1);
}
const q = (s, p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0);
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, p50: q(s, 0.5), p95: q(s, 0.95), max: s.at(-1) ?? 0, mean: s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : 0 };
};
const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(2) : v]));

for (const file of files) {
  const records = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const outs = records.filter((r) => r.out !== undefined);
  const ins = records.filter((r) => r.in !== undefined && r.in.length === 1 && r.in >= " " && r.in !== "\x7f" && r.in !== "\r");
  const bytes = outs.reduce((a, r) => a + r.out.length, 0);
  const jsonBytes = outs.reduce((a, r) => a + JSON.stringify({ t: "out", d: r.out }).length, 0);
  const esc = outs.reduce((a, r) => a + (r.out.match(/\x1b/g) ?? []).length, 0);
  // What one key costs: from a key to the first thing Claude Code draws after it, and how much it draws then.
  const afterKey = [];
  for (const i of ins) {
    const next = outs.find((o) => o.t >= i.t);
    if (!next) continue;
    let drawn = 0;
    for (const o of outs) if (o.t >= i.t && o.t < next.t + 60) drawn += o.out.length;
    afterKey.push({ wait: next.t - i.t, drawn });
  }
  // Bursts: the most drawn within any 100 ms, and the longest run of time in which something was drawn every 50 ms or less.
  let burst = 0;
  for (let i = 0, j = 0; i < outs.length; i++) {
    while (outs[j].t < outs[i].t - 100) j++;
    let sum = 0;
    for (let k = j; k <= i; k++) sum += outs[k].out.length;
    burst = Math.max(burst, sum);
  }
  const span = (outs.at(-1)?.t ?? 0) - (outs[0]?.t ?? 0);
  console.log(
    JSON.stringify(
      {
        file: file.split("/").at(-1),
        seconds: +(span / 1000).toFixed(1),
        chunks: outs.length,
        kB: +(bytes / 1024).toFixed(1),
        kBPerSecond: +(bytes / 1024 / (span / 1000)).toFixed(1),
        chunksPerSecond: +(outs.length / (span / 1000)).toFixed(1),
        chunkChars: round(stats(outs.map((o) => o.out.length))),
        escapeSequencesPerKb: +(esc / bytes * 1024).toFixed(1),
        jsonInflation: +(jsonBytes / bytes).toFixed(2),
        mostDrawnIn100ms: burst,
        keys: ins.length,
        keyToFirstDraw: round(stats(afterKey.map((k) => k.wait))),
        drawnInThe60msAfterAKey: round(stats(afterKey.map((k) => k.drawn))),
      },
      null,
      1,
    ),
  );
}
