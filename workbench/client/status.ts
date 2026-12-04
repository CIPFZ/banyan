// How a node's situation is described in the workbench.
import type { Attention, NodeInfo } from "./api.ts";

const ATTENTION_LABEL = { permission: "待授权", question: "待回答", elicitation: "待输入" } as const;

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

export function endText(n: NodeInfo): string {
  const r = n.run;
  if (!r) return "";
  const how = r.signal ? `信号 ${r.signal}` : r.exitCode === null ? "退出码未知" : `退出码 ${r.exitCode}`;
  const reason = END_REASON[r.endReason ?? ""];
  return [how, reason].filter(Boolean).join(" · ");
}

export interface Chip {
  label: string;
  cls: "warn" | "run" | "on" | "off";
}

export function chip(n: NodeInfo): Chip {
  if (n.attention) return { label: ATTENTION_LABEL[n.attention.kind], cls: "warn" };
  switch (n.status) {
    case "none":
      return { label: "未启动", cls: "off" };
    case "running":
      return n.agentState === "working" ? { label: "处理中", cls: "run" } : { label: "运行中", cls: "on" };
    case "unverified":
      return { label: "运行待核实", cls: "warn" };
    case "exited":
      return { label: "已退出", cls: "off" };
  }
}

export function describe(n: NodeInfo): string {
  const r = n.run;
  const sid = r ? r.sessionId.slice(0, 8) : "—";
  switch (n.status) {
    case "none":
      return "尚未启动";
    case "running":
      return (
        `运行中 · pid ${r?.pid} · ${n.agentState === "working" ? "正在处理" : n.agentState === "waiting" ? "已回复，等你继续" : "启动中"} · ` +
        `会话 ${sid}${r?.resumedFrom ? "（继续原会话）" : ""}`
      );
    case "unverified":
      return `运行待核实 · 记录的进程 ${r?.pid} 仍在，但它的终端不由此服务持有 · 会话 ${sid}`;
    case "exited":
      return `已退出 · ${endText(n)} · 会话 ${sid}${r?.prompts ? "（对话记录可用）" : "（没有提交过消息）"}`;
  }
}

/** Shown when a notice was cleared only because the screen fallback no longer saw the dialog. */
export function unconfirmedText(n: NodeInfo): string {
  return !n.attention && n.lastClear && !n.lastClear.confirmed ? "上一个提示已不在屏幕上（未收到 Claude Code 事件确认）" : "";
}

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

/** Shortens a path for narrow columns, keeping the tail that tells directories apart. */
export function shortPath(p: string, max = 46): string {
  if (p.length <= max) return p;
  return "…" + p.slice(-max + 1);
}
