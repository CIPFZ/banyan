// The workbench's tools inside a session of Claude Code: an MCP server over its standard input and
// output, which the session loads with --mcp-config (the workbench writes the configuration). Each
// call is passed on to the workbench over the socket the session's hooks use, and the answer is
// what the tool returns. The server learns which session it serves from the environment Claude Code
// gives it, so one file serves every session; nothing of a credential is in it. The workbench
// checks that the call comes from the session's current run, and answers only for that session's
// own requirement.
//
// It speaks just what Claude Code asks of a tool server: the handshake, the list of tools, a call.
// No dependency is needed for that.
import { createConnection } from "node:net";
import { createInterface } from "node:readline";

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Whether the tool changes nothing (as far as Claude Code shows the person). */
  readOnly?: boolean;
}

const TOOLS: Tool[] = [
  {
    name: "open_session",
    description:
      "在同一个需求里开一个新的 Claude Code 会话，交给它一件事。可以指定项目里的一个仓库：新会话会用自己的 worktree 和分支；也可以不指定仓库，在项目目录里开。新会话以 brief 作为第一句话开始并立刻工作。brief 要写清目的、约束、已定和已否决的方案及理由、怎样算做完，以及出处（文件、提交或可追问的会话）。它默认向开启者汇报，做完后请让它用 SendMessage 把结果发给谁。",
    inputSchema: {
      type: "object",
      required: ["title", "brief"],
      properties: {
        title: { type: "string", description: "新会话的名称，一个短语，也会成为分支名的来源" },
        repository: { type: "string", description: "项目里登记的仓库名称（repositories 工具列得出）；不指定则不开 worktree" },
        brief: { type: "string", description: "任务说明全文，作为新会话的第一句话" },
        base: { type: "string", description: "可选：从哪个提交或分支切出。默认从开启者当前提交切出；开启者没有 worktree 时用仓库默认分支" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sessions",
    description: "同一需求里的会话：名字、标题、是否入口负责人、是否在运行、开启者、目录和是否被接替；带分支的会话还有成果 work：起始提交之后的提交数、最近一次提交（前 8 位和标题）、未提交的文件数。要和哪个会话说话（SendMessage 的 to 填它的名字），或者看自己开的会话怎样了，用它。等汇报时不要用它轮询：对方用 SendMessage 回你时，你会自动开始新的一轮。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    readOnly: true,
  },
  {
    name: "close_session",
    description:
      "结束同一需求里自己子孙中的一个会话：它的进程被结束，工作目录、未提交改动和对话记录都保留，之后可以用 resume_session 让它接着原来的对话运行。不能结束自己，也不能结束其他分支或上级的会话。结束前不问人。结果会列出仍在运行的子孙和未提交改动。",
    inputSchema: {
      type: "object",
      required: ["session"],
      properties: { session: { type: "string", description: "要结束的会话的名字（sessions 工具列得出，和 SendMessage 的 to 一样）" } },
      additionalProperties: false,
    },
  },
  {
    name: "resume_session",
    description:
      "让同一需求里自己子孙中一个已结束的会话接着原来的对话重新运行：它的上下文都还在。它启动后停在输入框，不会自己开始做事，要它做什么，接着用 SendMessage 把话发给它。",
    inputSchema: {
      type: "object",
      required: ["session"],
      properties: { session: { type: "string", description: "要继续的会话的名字（sessions 工具列得出）" } },
      additionalProperties: false,
    },
  },
  {
    name: "repositories",
    description: "项目里登记的仓库。开新会话时 repository 填其中的名称。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    readOnly: true,
  },
  {
    name: "messages",
    description: "查看这个会话发出、收到和待送达的消息（按需求保存的消息簿）。可按条数限制。等别人回复时不要用它轮询：对方用 SendMessage 回你时，你会自动开始新的一轮。",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "number", description: "最多返回多少条，默认 50" } },
      additionalProperties: false,
    },
    readOnly: true,
  },
  {
    name: "handoff_session",
    description:
      "只有入口负责人使用：当上下文太长或多次压缩后，用新会话接替自己。先总结当前工作，写成 summary：目标与当前要求、已定和已否决的方案、各子会话在做什么、未决问题、下一步、关键出处。Banyan 会用 summary 作为第一句话启动新会话，新会话接替入口负责人位置并继承你的子会话；旧会话随即结束，旧名字作为别名。",
    inputSchema: {
      type: "object",
      required: ["summary"],
      properties: { summary: { type: "string", description: "交接总结全文，自由文本" } },
      additionalProperties: false,
    },
  },
];

/** Asks the workbench for the session this server runs in; the answer is what it makes of the operation. */
function ask(op: string, args: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    const { BANYAN_NODE_ID: node, BANYAN_RUN_ID: run, BANYAN_HOOK_SOCK: socket } = process.env;
    if (!node || !run || !socket) return resolve({ ok: false, error: "这个进程不在 Banyan 开的会话里：环境里没有会话的身份" });
    const sock = createConnection(socket);
    let data = "";
    sock.setEncoding("utf8");
    const timer = setTimeout(() => {
      sock.destroy();
      resolve({ ok: false, error: "工作台没有在 60 秒内回答" });
    }, 60_000);
    sock.on("connect", () => sock.end(JSON.stringify({ node, run, op, args }) + "\n"));
    sock.on("data", (d: string) => (data += d));
    sock.on("end", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(data));
      } catch {
        resolve({ ok: false, error: `工作台的回答读不懂：${data.slice(0, 200)}` });
      }
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `连不上工作台：${e.message}` });
    });
  });
}

const out = (message: unknown) => process.stdout.write(JSON.stringify(message) + "\n");
const text = (value: unknown) => JSON.stringify(value, null, 1);

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let msg: { id?: number | string; method?: string; params?: Record<string, unknown> } | undefined;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (!msg || typeof msg.method !== "string") return;
  const reply = (result: unknown) => {
    if (msg?.id !== undefined) out({ jsonrpc: "2.0", id: msg.id, result });
  };
  switch (msg.method) {
    case "initialize":
      reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "banyan", version: "2" },
        instructions: "这是 Banyan 工作台。这里的服务器只管这个需求里的会话：看谁在、开会话、结束或继续自己的子孙会话、看消息、入口负责人接替自己。",
      });
      break;
    case "tools/list":
      reply({ tools: TOOLS.map(({ readOnly, ...tool }) => ({ ...tool, annotations: { readOnlyHint: !!readOnly } })) });
      break;
    case "tools/call": {
      const name = msg.params?.name;
      const op =
        ({
          open_session: "open-session",
          sessions: "sessions",
          repositories: "repositories",
          close_session: "close-session",
          resume_session: "resume-session",
          messages: "messages",
          handoff_session: "handoff-session",
        } as Record<string, string>)[String(name)] ?? null;
      if (!op) {
        reply({ content: [{ type: "text", text: `没有叫 ${String(name)} 的工具` }], isError: true });
        break;
      }
      ask(op, msg.params?.arguments ?? {}).then((answer) => {
        const record = (answer ?? {}) as Record<string, unknown>;
        reply({ content: [{ type: "text", text: text(answer) }], isError: record.ok !== true });
      });
      break;
    }
    case "ping":
      reply({});
      break;
    case "notifications/initialized":
    case "notifications/cancelled":
      break;
    default:
      if (msg.id !== undefined) out({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `not known here: ${msg.method}` } });
  }
});
lines.on("close", () => process.exit(0));
