// The requirement's tree: the entry session on top, the repository sessions under it. Each session
// is a card joined to its parent by a line, with its name, what it works on and how it is doing. The
// tree is the map of a requirement, who takes part in it and how they hang together; choosing a card
// shows that session in the middle. Details wait in the inspector.
import { ChevronRight, CodeXml, MessagesSquare, Play, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusChip, StatusMark, StatusLabel } from "@/components/StatusMark";
import { featureOf, repoOf, type NodeInfo, type State } from "@/lib/api";
import { statusOf, worktreeSummary } from "@/lib/status";
import { useStateValue } from "@/state/store";
import { startSession } from "@/app/actions";
import { openSession, type View } from "@/app/useView";

/** The line under a session's name: what it works on, and whether its worktree has work in it.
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

/** A session in the tree. `children` says whether sessions hang under this one. */
function TreeCard({ state, node, level, selected, children }: { state: State | null; node: NodeInfo; level: number; selected: boolean; children: number }) {
  const status = statusOf(node);
  const resumable = !!node.run?.prompts;
  const canStart = node.status === "none" || node.status === "exited";
  const startLabel = resumable ? "继续会话" : "启动 Claude Code";
  const Icon = node.kind === "project" ? MessagesSquare : CodeXml;
  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-selected={selected}
      aria-expanded={children ? true : undefined}
      data-node={node.id}
      data-selected={selected}
      data-status={status.tone}
      tabIndex={0}
      title={tooltipOf(state, node)}
      className="tnode group"
      onClick={() => openSession(node.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openSession(node.id);
        }
      }}
    >
      <StatusMark tone={status.tone} />
      <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-[18px] font-medium">{node.name}</span>
        <span className="block truncate text-[11px] leading-[16px] text-muted-foreground">{secondLine(state, node)}</span>
      </span>
      {/* The status gives way to the session's one action while the card is pointed at. The two
          share the place, so the name keeps its room. */}
      <span className="relative flex h-6 min-w-12 shrink-0 items-center justify-end">
        <span className="group-hover:hidden">{status.tone === "attention" ? <StatusChip tone="attention" label={status.label} /> : <StatusLabel tone={status.tone} label={status.label} />}</span>
        {canStart ? (
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute top-0 right-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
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
          <ChevronRight className="absolute top-0 right-0 size-3.5 text-muted-foreground opacity-0 group-hover:opacity-100" />
        )}
      </span>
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
    <aside aria-label="需求的协作树" style={{ width }} className="flex shrink-0 flex-col bg-background select-none" data-slot="sessions">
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
      <div role="tree" aria-label={`${requirement?.title ?? ""} 的协作树`} data-slot="tree" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {entry ? <TreeCard state={state} node={entry} level={1} selected={entry.id === node?.id} children={children.length} /> : null}
        {children.length ? (
          <div role="group" className="tree-children">
            {children.map((child) => (
              <div key={child.id} role="none" className="tree-child">
                <TreeCard state={state} node={child} level={2} selected={child.id === node?.id} children={0} />
              </div>
            ))}
          </div>
        ) : null}
        {!entry ? <p className="px-1 py-2 text-[12px] text-muted-foreground">这个需求下还没有会话。</p> : null}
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
