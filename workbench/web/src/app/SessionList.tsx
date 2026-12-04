// The sessions of the requirement, as an outline: the entry session on top, the repository
// sessions under it. One row per session, a couple of lines, so that many fit and the eye can
// run down them. Details wait in the inspector.
import { ChevronRight, Play, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusChip, StatusMark, StatusLabel } from "@/components/StatusMark";
import { featureOf, repoOf, type NodeInfo, type State } from "@/lib/api";
import { statusOf, worktreeSummary } from "@/lib/status";
import { useStateValue } from "@/state/store";
import { startSession } from "@/app/actions";
import { openSession, type View } from "@/app/useView";

/** The line under a session's name: which repository, and whether its worktree has work in it.
 *  The branch is detail: it waits in the tooltip and in the inspector. */
function secondLine(state: State | null, node: NodeInfo): string {
  if (node.kind === "project") return "讨论需求与方案";
  const feature = featureOf(state, node);
  const repo = repoOf(state, node.repoId);
  const w = feature?.worktree;
  if (!w) return repo?.name ?? "仓库";
  const pending = w.staged + w.unstaged + w.untracked;
  const standing = pending ? `未提交 ${pending}` : w.commits ? `已提交 ${w.commits}` : "尚无改动";
  return `${repo?.name ?? "仓库"} · ${standing}`;
}

function tooltipOf(state: State | null, node: NodeInfo): string {
  const feature = featureOf(state, node);
  return [node.name, feature ? `分支 ${feature.branch}` : "", feature ? worktreeSummary(feature.worktree) : ""].filter(Boolean).join("\n");
}

function SessionRow({ state, node, level, selected }: { state: State | null; node: NodeInfo; level: number; selected: boolean }) {
  const status = statusOf(node);
  const resumable = !!node.run?.prompts;
  const canStart = node.status === "none" || node.status === "exited";
  const startLabel = resumable ? "继续会话" : "启动 Claude Code";
  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-selected={selected}
      data-node={node.id}
      data-selected={selected}
      data-status={status.tone}
      tabIndex={0}
      title={tooltipOf(state, node)}
      className="srow group"
      onClick={() => openSession(node.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openSession(node.id);
        }
      }}
    >
      <StatusMark tone={status.tone} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-[18px] font-medium">{node.name}</span>
        <span className="block truncate text-[11px] leading-[16px] text-muted-foreground">
          {secondLine(state, node)}
        </span>
      </span>
      <span className={status.tone === "attention" ? "group-hover:hidden" : "shrink-0 group-hover:hidden"}>
        {status.tone === "attention" ? <StatusChip tone="attention" label={status.label} /> : <StatusLabel tone={status.tone} label={status.label} />}
      </span>
      {canStart ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="size-6 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100"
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
      ) : (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
      )}
    </div>
  );
}

export function SessionList({ view, width, onNewFeature }: { view: View; width: number; onNewFeature: () => void }) {
  const state = useStateValue();
  const { requirement, entry, node } = view;
  const own = (state?.nodes ?? []).filter((n) => n.requirementId === requirement?.id);
  const children = own.filter((n) => n.kind === "repo");
  const busy = own.filter((n) => n.status === "running").length;
  const waiting = own.filter((n) => n.attention).length;

  return (
    <aside aria-label="会话" style={{ width }} className="flex shrink-0 flex-col bg-background select-none" data-slot="sessions">
      <div className="px-3 pt-3 pb-1.5">
        <h1 className="truncate text-[15px] leading-5 font-semibold" title={requirement?.title}>
          {requirement?.title}
        </h1>
        <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
          {own.length} 个会话
          {busy ? ` · ${busy} 个运行中` : ""}
          {waiting ? <span className="font-medium text-attention"> · {waiting} 个待处理</span> : ""}
        </p>
      </div>
      <div role="tree" aria-label={`${requirement?.title ?? ""} 的会话`} className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-2">
        {entry ? <SessionRow state={state} node={entry} level={1} selected={entry.id === node?.id} /> : null}
        {children.length ? (
          <div role="group" className="relative ml-[13px] border-l border-border pl-1.5">
            {children.map((child) => (
              <SessionRow key={child.id} state={state} node={child} level={2} selected={child.id === node?.id} />
            ))}
          </div>
        ) : null}
        {!entry ? <p className="px-2 py-2 text-[12px] text-muted-foreground">这个需求下还没有会话。</p> : null}
      </div>
      <div className="p-2">
        <Button variant="outline" className="w-full justify-start text-[13px] font-normal" data-action="new-feature" onClick={onNewFeature} disabled={!requirement}>
          <Plus className="text-muted-foreground" />
          新建功能
        </Button>
      </div>
    </aside>
  );
}
