// "最近动态" of a requirement: what has happened in its sessions, put into words. The workbench
// keeps each session's events; this turns the ones that matter to a person into a line each, and
// leaves out the rest (a session starting, an authorization that was answered, bookkeeping).
import type { NodeInfo } from "./api";

export interface RequirementEvent {
  at: string;
  node: string;
  event: string;
  detail?: string;
  effect: "raise" | "clear" | "info" | "ignored";
}

export interface Activity {
  id: string;
  at: string;
  node: string;
  /** The session's name at the time of showing. */
  name: string;
  /** What happened, without the session's name: "{name} 已回复". */
  text: string;
  /** What makes it matter: the person is waited for, or not. */
  kind: "waiting" | "info";
  /** How many events of one kind in a row this line stands for. */
  count: number;
}

/** One line for an event, or null when the event is not news. `group` tells which lines in a row
 *  say the same thing (an authorization asked for command after command is still one piece of news). */
export function describe(e: RequirementEvent): { text: string; kind: Activity["kind"]; group: string } | null {
  const detail = e.detail ?? "";
  switch (e.event) {
    case "server": {
      const started = /^started run \w+ \((resume|new) session/.exec(detail);
      if (started) return started[1] === "resume" ? { text: "继续了原来的对话", kind: "info", group: "start" } : { text: "开始运行", kind: "info", group: "start" };
      const stop = /^stop requested: (\S+)(?: by session (.+))?$/.exec(detail);
      if (stop) {
        // Ended by another session through its tools: the person sees which one.
        if (stop[2]) return { text: `被「${stop[2]}」结束了`, kind: "info", group: "stop" };
        return { text: stop[1] === "esc" ? "被中断了这一轮" : "会话被结束", kind: "info", group: "stop" };
      }
      return null;
    }
    case "UserPromptSubmit":
      // A turn a message of another session started is not a prompt of the person's; the line after it says what came.
      // The brief the session began with is said to be that, not a prompt of the person's.
      if (detail === "任务说明") return { text: "按任务说明开始工作", kind: "info", group: "task" };
      return /另一个会话/.test(detail) ? null : { text: "收到你的消息", kind: "info", group: "prompt" };
    case "Stop":
      return { text: "已回复，等你继续", kind: "waiting", group: "reply" };
    case "PermissionRequest":
      return e.effect === "raise" ? { text: `等待授权：${detail}`, kind: "waiting", group: "permission" } : null;
    // A message to (→) or from (←) another Claude Code session, with the session's name and its text.
    case "message":
      return { text: detail, kind: "info", group: "message" };
    // What the session asked of the workbench: opening, ending and continuing a session are news, looking around is not.
    case "request": {
      if (detail === "open-session") return { text: "开了一个新会话，交给它一件事", kind: "info", group: "open" };
      if (detail === "handoff-asked") return { text: "被你请求交接给新会话", kind: "info", group: "handoff" };
      if (detail === "handoff-session") return { text: "交接给了新会话", kind: "info", group: "handoff" };
      const closed = /^close-session: (.+)$/.exec(detail);
      if (closed) return { text: `结束了会话「${closed[1]}」`, kind: "info", group: "close" };
      const resumed = /^resume-session: (.+)$/.exec(detail);
      if (resumed) return { text: `让会话「${resumed[1]}」接着原来的对话运行`, kind: "info", group: "resume" };
      return null;
    }
    // PreCompact: the session's context was compacted.
    case "PreCompact":
      return { text: `压缩了上下文（第 ${detail.match(/\d+/)?.[0] ?? "?"} 次）`, kind: "info", group: "compact" };
    case "PreToolUse":
      return detail.startsWith("AskUserQuestion") && e.effect === "raise" ? { text: "提出了一个问题", kind: "waiting", group: "question" } : null;
    case "Notification":
      return e.effect === "raise" ? { text: `等待你回应：${detail}`, kind: "waiting", group: "notification" } : null;
    default:
      return null;
  }
}

/** The requirement's events, oldest first, as lines. Events of one kind that follow each other in
 *  the same session make one line that says how many there were and shows the last. */
export function activityOf(events: RequirementEvent[], nodes: NodeInfo[]): Activity[] {
  const names = new Map(nodes.map((n) => [n.id, n.name]));
  type Line = Activity & { group: string };
  const out: Line[] = [];
  let previous: Line | null = null;
  for (const e of events) {
    if (e.effect === "ignored") continue;
    const line = describe(e);
    if (!line) continue;
    if (previous && previous.node === e.node && previous.group === line.group) {
      previous.count += 1;
      previous.at = e.at;
      previous.text = line.text;
      previous.kind = line.kind;
      continue;
    }
    const { group, ...rest } = line;
    previous = { id: `${e.at}|${e.node}|${out.length}`, at: e.at, node: e.node, name: names.get(e.node) ?? "", count: 1, group, ...rest };
    out.push(previous);
  }
  return out.map(({ group: _group, ...rest }) => rest);
}

/** A time as a person reads it in a list of today's events: 15:16, or 昨天 22:05. */
export function clockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date();
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, today)) return time;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  return sameDay(d, yesterday) ? `昨天 ${time}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`;
}
