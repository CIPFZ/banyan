// The requirement's group view: the lead pinned at the top, the running members below, and the
// ended/replaced sessions folded underneath. A card opens that session's terminal. To the right,
// what has lately happened in the requirement.
import { memo, useEffect, useState } from "react";
import { Archive, ArchiveRestore, ArrowRightLeft, CodeXml, EllipsisVertical, MessagesSquare, Play, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusChip } from "@/components/StatusMark";
import type { LedgerMessage, NodeInfo, Requirement } from "@/lib/api";
import { activityOf, clockOf, type RequirementEvent } from "@/lib/activity";
import { ago, shortEndText, statusOf } from "@/lib/status";
import { fetchRequirementTimeline, useSelected } from "@/state/store";
import { startSession } from "@/app/actions";
import { backToTerminal } from "@/app/focus";
import { MenuItems, requirementMenu, restoreRequirement } from "@/app/lifecycle";
import type { DialogKind } from "@/app/Sidebar";
import { openSession, type View } from "@/app/useView";

interface GroupData {
  nodes: NodeInfo[];
  messages: LedgerMessage[];
}
const sameList = <T,>(a: T[], b: T[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

function pendingFor(messages: LedgerMessage[], id: string): number {
  return messages.filter((m) => m.to === id && m.status === "pending").length;
}

function detailOf(node: NodeInfo, messages: LedgerMessage[]): string {
  if (node.attention) return node.attention.summary;
  if (node.setup?.status === "running") return `正在执行准备命令：${node.setup.command}`;
  const pending = pendingFor(messages, node.id);
  const bits: string[] = [];
  if (node.replacedBy) bits.push("已由新会话接替");
  if (node.succeedsId) bits.push("接替了旧会话");
  switch (node.status) {
    case "none":
      bits.push("还没有启动");
      break;
    case "exited":
      bits.push(shortEndText(node.run));
      break;
    case "unverified":
      bits.push("记录的进程仍在，终端不由此服务持有");
      break;
    case "running":
      if (node.agentState === "working") bits.push("正在处理");
      else if (node.agentState === "waiting") bits.push(node.lastStopAt ? `空闲 · 上次回复 ${ago(node.lastStopAt)}` : "空闲");
      else bits.push("Claude Code 还没有报告状态");
      break;
  }
  if (node.setup?.status === "failed") bits.push("准备命令失败");
  if (node.compacts) bits.push(`已压缩 ${node.compacts} 次`);
  if (pending) bits.push(`${pending} 条待送达消息`);
  return bits.join(" · ");
}

const SessionCard = memo(function SessionCard({
  node,
  messages,
  lead = false,
  opener,
  onHandoff,
}: {
  node: NodeInfo;
  messages: LedgerMessage[];
  lead?: boolean;
  /** The title of the session that opened this one. */
  opener?: string;
  /** Opens the handover of the lead (on the lead's card only). */
  onHandoff?: () => void;
}) {
  const status = statusOf(node);
  const resumable = !!node.run?.prompts;
  // A lead that was handed over is kept to be read, not run again.
  const canStart = (node.status === "none" || node.status === "exited") && !node.replacedBy;
  const startLabel = resumable ? "继续会话" : "启动 Claude Code";
  const Icon = node.entry ? MessagesSquare : CodeXml;
  return (
    <div
      role="button"
      tabIndex={0}
      data-node={node.id}
      data-status={status.tone}
      className="tcard group relative flex min-h-[104px] w-full flex-col rounded-lg border border-window-border bg-card px-3 py-2.5 text-left hover:border-foreground/25"
      onClick={() => openSession(node.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openSession(node.id);
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-semibold">{node.name}</span>
        {lead ? <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] text-muted-foreground">入口负责人</span> : null}
        {onHandoff ? (
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            aria-label="换新会话接替"
            title="换新会话接替：负责人上下文太长时，用一份交接总结开一个新会话接替它"
            data-action="handoff"
            onClick={(e) => {
              e.stopPropagation();
              onHandoff();
            }}
          >
            <ArrowRightLeft />
          </Button>
        ) : null}
      </div>
      <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground" title={node.sessionName}>
        {node.sessionName}
      </div>
      <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[11.5px] leading-[18px] text-muted-foreground">
        {opener ? <span className="truncate">由「{opener}」开启</span> : null}
        {node.branch ? <span className="truncate" title={node.branch}>分支 {node.branch}</span> : null}
        {node.run?.prompts ? <span>对话 {node.run.prompts} 轮</span> : null}
      </div>
      {/* What the session has made: commits on its branch and what is not committed yet. */}
      {node.work ? (
        <div className="mt-0.5 text-[11.5px] leading-[18px] text-muted-foreground" data-slot="card-work" title={node.work.commits[0] ? `最近的提交：${node.work.commits[0].subject}` : undefined}>
          {node.work.ahead ? <span className="text-foreground">已提交 {node.work.ahead}</span> : "还没有提交"}
          {node.work.uncommitted.length ? <span className="text-attention"> · 未提交 {node.work.uncommitted.length}</span> : null}
        </div>
      ) : null}
      <div className="mt-auto flex items-center gap-2 pt-2">
        <StatusChip tone={status.tone} label={status.label} title={status.detail} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] leading-4 text-muted-foreground" title={detailOf(node, messages)}>
          {detailOf(node, messages)}
        </span>
        {canStart ? (
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-6 rounded-md bg-card text-muted-foreground hover:text-foreground"
            aria-label={startLabel}
            title={startLabel}
            data-action={resumable ? "resume" : "start"}
            onClick={(e) => {
              e.stopPropagation();
              startSession(node, resumable ? "resume" : "new");
            }}
          >
            {resumable ? <RotateCcw /> : <Play />}
          </Button>
        ) : null}
      </div>
    </div>
  );
});

function useActivity(requirementId: string | null | undefined): RequirementEvent[] {
  const [events, setEvents] = useState<RequirementEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!requirementId) return undefined;
    let live = true;
    const load = () =>
      fetchRequirementTimeline(requirementId)
        .then((r) => {
          if (!live) return;
          const text = JSON.stringify(r.timeline);
          setEvents((before) => (JSON.stringify(before) === text ? before : r.timeline));
        })
        .catch(() => undefined);
    void load();
    const timer = window.setInterval(load, 4000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [requirementId]);
  return events;
}

export function RequirementTree({ view, onNewSession, onDialog }: { view: View; onNewSession: () => void; onDialog: (d: DialogKind) => void }) {
  const requirementId = view.requirement?.id ?? null;
  const data = useSelected(
    (state) => {
      const nodes = (state?.nodes ?? []).filter((n) => n.requirementId === requirementId);
      const ids = new Set(nodes.map((n) => n.id));
      return {
        nodes,
        messages: (state?.messages ?? []).filter((m) => ids.has(m.to ?? "") || ids.has(m.from ?? "")),
      };
    },
    [requirementId],
    (a, b) => sameList(a.nodes, b.nodes) && sameList(a.messages, b.messages),
  );
  const activity = useActivity(requirementId);
  return <GroupBody data={data} requirement={view.requirement} activity={activity} onNewSession={onNewSession} onDialog={onDialog} />;
}

const GroupBody = memo(function GroupBody({
  data,
  requirement,
  activity,
  onNewSession,
  onDialog,
}: {
  data: GroupData;
  requirement: Requirement | null;
  activity: RequirementEvent[];
  onNewSession: () => void;
  onDialog: (d: DialogKind) => void;
}) {
  const { nodes, messages } = data;
  const lead = nodes.find((n) => n.entry) ?? null;
  const others = nodes.filter((n) => !n.entry);
  const active = others.filter((n) => !n.replacedBy && n.status !== "exited");
  const folded = [...others.filter((n) => n.replacedBy || n.status === "exited"), ...nodes.filter((n) => n.entry && n.replacedBy)];
  const busy = nodes.filter((n) => n.status === "running").length;
  const waiting = nodes.filter((n) => n.attention).length;
  const putAside = !!requirement?.archivedAt;
  const menu = (requirement ? requirementMenu(requirement, onDialog) : []).filter((item) => item.action !== "restore-requirement");
  const lines = activityOf(activity, nodes);
  const openerOf = (n: NodeInfo) => (n.openerId ? nodes.find((x) => x.id === n.openerId)?.name : undefined);
  const recentMessages = [...messages].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12);

  return (
    <div className="absolute inset-0 flex min-w-0 flex-col bg-background" data-slot="group-view">
      <header className="flex shrink-0 items-start gap-4 px-6 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="min-w-0 truncate text-[17px] leading-6 font-semibold" title={requirement?.title}>
              {requirement?.title}
            </h1>
            {putAside ? (
              <span className="archived-chip" data-slot="archived-mark" title="这个需求已归档：它不在需求列表里，会话和记录都保留">
                <Archive />
                已归档
              </span>
            ) : null}
          </div>
          {requirement?.brief ? (
            <p className="mt-0.5 truncate text-[12px] text-secondary-foreground" title={requirement.brief} data-slot="brief">
              {requirement.brief}
            </p>
          ) : null}
          <p className="mt-0.5 text-[12px] text-muted-foreground tabular-nums">
            {nodes.length} 个会话
            {busy ? ` · ${busy} 个运行中` : ""}
            {waiting ? <span className="font-medium text-attention"> · {waiting} 个等你回应</span> : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {putAside ? (
            <Button variant="outline" data-action="restore-requirement" className="mt-0.5" title="回到需求列表；会话和记录不变" onClick={() => void restoreRequirement(requirement!.id)}>
              <ArchiveRestore />
              恢复到需求列表
            </Button>
          ) : (
            <Button data-action="new-session" className="mt-0.5" onClick={onNewSession} disabled={!requirement}>
              <Plus />
              新建会话
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="需求的更多操作" title="需求的更多操作" data-action="requirement-more" className="mt-0.5 text-muted-foreground">
                <EllipsisVertical />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4} className="w-48" onCloseAutoFocus={backToTerminal}>
              <MenuItems items={menu} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-4 px-6 pb-4">
        <section className="min-w-0 flex-1 overflow-y-auto" aria-label="需求成员">
          {lead ? (
            <div className="mb-3">
              <SessionCard node={lead} messages={messages} lead onHandoff={putAside ? undefined : () => onDialog({ kind: "handoff", id: lead.id })} />
            </div>
          ) : null}
          {active.length ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3" data-slot="members">
              {active.map((n) => (
                <SessionCard key={n.id} node={n} messages={messages} opener={openerOf(n)} />
              ))}
            </div>
          ) : (
            <p className="text-[12px] text-muted-foreground">还没有成员会话。在负责人会话里让它开会话，或者点“新建会话”。</p>
          )}
          {folded.length ? (
            <details className="mt-4" data-slot="folded">
              <summary className="cursor-pointer text-[12px] text-muted-foreground select-none">已退出 / 已接替（{folded.length}）</summary>
              <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3 opacity-80">
                {folded.map((n) => (
                  <SessionCard key={n.id} node={n} messages={messages} opener={openerOf(n)} />
                ))}
              </div>
            </details>
          ) : null}
        </section>
        <aside className="hidden w-72 shrink-0 flex-col gap-3 overflow-y-auto border-l border-window-border pl-4 xl:flex" aria-label="最近动态">
          <h2 className="text-[12px] font-semibold text-muted-foreground">最近动态</h2>
          {lines.length ? (
            <ul className="flex flex-col gap-1.5 text-[12px]" data-slot="activity">
              {lines
                .slice(-30)
                .reverse()
                .map((l) => (
                  <li key={l.id} className="leading-4">
                    <span className="text-muted-foreground">{clockOf(l.at)} </span>
                    <span className="text-foreground">{l.name}</span>
                    <span className="text-muted-foreground"> {l.text}</span>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="text-[12px] text-muted-foreground">还没有动态。</p>
          )}
          {recentMessages.length ? (
            <>
              <h2 className="mt-2 text-[12px] font-semibold text-muted-foreground">消息</h2>
              <ul className="flex flex-col gap-1.5 text-[12px]" data-slot="messages">
                {recentMessages.map((m) => (
                  <li key={m.id} className="leading-4">
                    <span className="text-foreground">{m.fromName}</span>
                    <span className="text-muted-foreground"> → </span>
                    <span className="text-foreground">{m.toName}</span>
                    {m.status === "pending" ? <span className="text-attention">（待送达）</span> : null}
                    <div className="truncate text-muted-foreground" title={m.text}>{m.text}</div>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </aside>
      </div>
    </div>
  );
});
