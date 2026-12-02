// W-02 follow-up: can the Claude Agent SDK drive a Banyan node? Real Claude Code, no simulated replies.
// Usage: node probe.mjs <workdir>   (env: CLAUDE_BIN = Claude Code executable, model env from the shell)
// Prints only events, tool names, decisions and short assistant text. No credential values.
import { query } from "@anthropic-ai/claude-agent-sdk";

const cwd = process.argv[2];
const exe = process.env.CLAUDE_BIN;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

// A streaming-input queue: the host can push user messages at any time.
function inbox() {
  const queue = [];
  let wake = null;
  return {
    push(text) {
      queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (queue.length) yield queue.shift();
        await new Promise((r) => (wake = r));
        wake = null;
      }
    },
  };
}

async function run(label, opts, steps) {
  log(`=== ${label}`);
  const box = inbox();
  const decisions = [];
  const q = query({
    prompt: box,
    options: {
      cwd,
      pathToClaudeCodeExecutable: exe,
      permissionMode: "default",
      settingSources: ["user"], // the node-private CLAUDE_CONFIG_DIR/settings.json carries the model gateway env
      ...opts,
      canUseTool: async (tool, input, { signal }) => {
        const d = steps.decide(tool, input);
        log(`canUseTool ${tool} ${tool === "Bash" ? JSON.stringify(input.command) : ""} -> ${d.behavior}${d.delayMs ? ` after ${d.delayMs}ms` : ""}`);
        decisions.push({ tool, behavior: d.behavior });
        if (d.delayMs) await new Promise((r) => setTimeout(r, d.delayMs));
        if (signal.aborted) log("  (signal aborted before decision returned)");
        return d.result(input);
      },
    },
  });
  let sessionId = null;
  let turns = 0;
  box.push(steps.first);
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") {
      sessionId = m.session_id;
      log(`init session=${m.session_id.slice(0, 8)} model=${m.model} permissionMode=${m.permissionMode} tools=${m.tools.length}`);
    } else if (m.type === "assistant") {
      for (const b of m.message.content) {
        if (b.type === "text" && b.text.trim()) log(`assistant: ${b.text.trim().replace(/\s+/g, " ").slice(0, 160)}`);
        if (b.type === "tool_use") log(`tool_use ${b.name}`);
      }
    } else if (m.type === "result") {
      turns++;
      log(`result subtype=${m.subtype} is_error=${m.is_error} turns=${m.num_turns}`);
      const next = steps.after?.(turns, q, box);
      if (next === "end") break;
    }
    if (steps.onMessage) await steps.onMessage(m, q, box);
  }
  return { sessionId, decisions };
}

const allow = (i) => ({ behavior: "allow", updatedInput: i });
const results = {};

// 1. Permission: allow one Bash, deny another; check the files.
results.permission = await run("permission allow + deny", {}, {
  first: "Use the Bash tool to run exactly `touch sdk-allowed.txt`, then (separately) exactly `touch sdk-denied.txt`. Report the outcome of each in one line.",
  decide: (tool, input) =>
    tool === "Bash" && String(input.command).includes("denied")
      ? { behavior: "deny", result: () => ({ behavior: "deny", message: "The person declined this command in the Banyan workbench." }) }
      : { behavior: "allow", result: allow },
  after: () => "end",
});

// 2. AskUserQuestion: answer with a label; decision arrives 20 s later (pending callback).
results.question = await run("AskUserQuestion with a 20 s pending answer", {}, {
  first: "Before anything else, use AskUserQuestion to ask me whether the new file should be alpha.txt or beta.txt. Then create the chosen file with Bash `touch`.",
  decide: (tool, input) =>
    tool === "AskUserQuestion"
      ? {
          behavior: "allow",
          delayMs: 20000,
          result: (i) => ({ behavior: "allow", updatedInput: { questions: i.questions, answers: { [i.questions[0].question]: i.questions[0].options.find((o) => /beta/.test(o.label))?.label ?? i.questions[0].options[1].label } } }),
        }
      : { behavior: "allow", result: allow },
  after: () => "end",
});

// 3. Interrupt mid-turn, then send a follow-up in the same session.
let interrupted = false;
results.interrupt = await run("interrupt then follow-up", {}, {
  first: "Use Bash to run exactly `sleep 60 && touch slept.txt`.",
  decide: () => ({ behavior: "allow", result: allow }),
  onMessage: async (m, q) => {
    if (!interrupted && m.type === "assistant" && m.message.content.some((b) => b.type === "tool_use")) {
      interrupted = true;
      await new Promise((r) => setTimeout(r, 3000));
      log("host: q.interrupt()");
      await q.interrupt();
    }
  },
  after: (turns, q, box) => {
    if (turns === 1) {
      box.push("Reply with just the word READY.");
      return "continue";
    }
    return "end";
  },
});

// 4. Resume the first session by id in a new query.
results.resume = await run("resume session 1", { resume: results.permission.sessionId }, {
  first: "Which two files did I ask you to touch earlier in this conversation, and which one was declined? One line.",
  decide: () => ({ behavior: "allow", result: allow }),
  after: () => "end",
});

log("summary", JSON.stringify({
  sessions: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.sessionId?.slice(0, 8)])),
  decisions: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.decisions])),
}));
process.exit(0);
