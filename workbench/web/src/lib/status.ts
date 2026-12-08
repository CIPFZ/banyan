// How a session's situation is put into words. A status has a tone, which decides the colour and
// the mark, and always a label as well: colour alone never carries the meaning.
import type { Attention, NodeInfo, RunInfo } from "./api";

/** working: busy; idle: waiting for input that has been seen; unread: replied, not yet looked at;
 *  attention: blocked on the person; off: not running. */
export type Tone = "working" | "idle" | "unread" | "attention" | "off";

export interface StatusView {
  label: string;
  tone: Tone;
  detail: string;
}

export function attentionLabel(kind: Attention["kind"]): string {
  return kind === "permission" ? "待授权" : kind === "question" ? "待回答" : "待输入";
}

export function attentionText(a: Attention): string {
  const kind = a.kind === "permission" ? "等待工具授权" : a.kind === "question" ? "等待澄清回答" : "等待输入";
  return `${kind}：${a.summary}`;
}

const END_REASON: Record<string, string> = {
  observed: "进程结束由工作台确认",
  "previous-server": "随上一次 Banyan 服务结束",
  released: "由人标记为已结束，进程未被终止",
  "tmux-gone": "Banyan 停机期间终端会话已结束",
};

export function endText(run: RunInfo | null): string {
  if (!run) return "";
  const how = run.signal ? `信号 ${run.signal}` : run.exitCode === null ? "退出码未知" : `退出码 ${run.exitCode}`;
  return [how, END_REASON[run.endReason ?? ""]].filter(Boolean).join(" · ");
}

/** How a run ended, short enough for the line under a card's status. */
export function shortEndText(run: RunInfo | null): string {
  if (!run) return "";
  if (run.exitCode !== null && run.exitCode !== undefined) return `退出码 ${run.exitCode}`;
  switch (run.endReason) {
    case "previous-server":
      return "随上一次 Banyan 服务结束";
    case "released":
      return "由人标记为已结束";
    case "tmux-gone":
      return "终端会话已结束";
    default:
      return run.signal ? `信号 ${run.signal}` : "退出码未知";
  }
}

export function statusOf(n: NodeInfo): StatusView {
  if (n.attention) return { label: attentionLabel(n.attention.kind), tone: "attention", detail: attentionText(n.attention) };
  switch (n.status) {
    case "none":
      return { label: "未启动", tone: "off", detail: "还没有在这个节点里启动过" };
    case "unverified":
      return { label: "待核实", tone: "attention", detail: "记录的进程仍在，但它的终端不由此服务持有" };
    case "exited":
      return { label: "已退出", tone: "off", detail: endText(n.run) };
    case "running":
      if (n.agentState === "working") return { label: "处理中", tone: "working", detail: "Claude Code 正在处理你的请求" };
      if (n.agentState === "waiting") {
        return n.unseen
          ? { label: "已回复", tone: "unread", detail: "已回复，等你继续" }
          : { label: "等你输入", tone: "idle", detail: "空闲，等你输入下一条" };
      }
      // Nothing has been reported for this run: it has just been started, or it was interrupted and
      // Claude Code sends no event for that. Only the process is known to run, so that is said.
      return { label: "运行中", tone: "idle", detail: "进程在运行；Claude Code 还没有报告它在处理还是在等你" };
  }
}

/** One line for the inspector: how the run is going, or how it ended. */
export function describe(n: NodeInfo): string {
  const r = n.run;
  const sid = r ? r.sessionId.slice(0, 8) : "—";
  switch (n.status) {
    case "none":
      return "尚未启动";
    case "unverified":
      return `运行待核实 · 记录的进程 ${r?.pid} 仍在，但它的终端不由此服务持有 · 会话 ${sid}`;
    case "running":
      return (
        `运行中 · pid ${r?.pid} · ${n.agentState === "working" ? "正在处理" : n.agentState === "waiting" ? "等你输入" : "状态未报告"} · ` +
        `会话 ${sid}${r?.resumedFrom ? "（继续原会话）" : ""}`
      );
    case "exited":
      return `已退出 · ${endText(r)} · 会话 ${sid}${r?.prompts ? "（对话记录可用）" : "（没有提交过消息）"}`;
  }
}

/** Shown when a notice went away only because the dialog was no longer on the screen. */
export function unconfirmedText(n: NodeInfo): string {
  return !n.attention && n.lastClear && !n.lastClear.confirmed ? "上一个提示已不在屏幕上（未收到 Claude Code 事件确认）" : "";
}

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** How long ago, in a few words. */
export function ago(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  if (ms < 60_000) return "刚刚";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

/** Keeps the beginning and the telling end of a path: `…/worktrees/p_x/f_y`. */
export function shortPath(p: string, max = 44): string {
  if (p.length <= max) return p;
  const head = Math.max(1, Math.floor((max - 1) * 0.35));
  return `${p.slice(0, head)}…${p.slice(-(max - 1 - head))}`;
}

/** Shortens the middle of a command so that both ends stay readable. */
export function shortText(t: string, max = 60): string {
  if (t.length <= max) return t;
  const head = Math.ceil((max - 1) / 2);
  return `${t.slice(0, head)}…${t.slice(-(max - 1 - head))}`;
}

export function worktreeSummary(w: { commits: number; staged: number; unstaged: number; untracked: number } | null | undefined): string {
  if (!w) return "工作目录不存在";
  const pending = w.staged + w.unstaged + w.untracked;
  const parts = [w.commits ? `已提交 ${w.commits}` : "无新提交", pending ? `未提交 ${pending}` : "无未提交改动"];
  return parts.join(" · ");
}
