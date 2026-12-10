// The requirement's tree: the main view of a requirement, as in the concept drawing. One card per
// session, with how the session is doing and what it waits for; a session's children in a row under
// it; lines from a session to the sessions under it. It is the map of a requirement, where the
// person sees who takes part, who hangs under whom and who is blocked, and from where they enter a
// session's Claude Code. To the right, what has lately happened in the requirement.
//
// What can be done to the requirement and to its features is reached here too: the requirement's
// menu is at the right of its title, and a feature's at the corner of its card (app/lifecycle.tsx).
//
// It is drawn as a diagram, with every card at a place computed for it (state/treeLayout.ts), so
// that later phases add to it rather than replace it: deeper sessions go one level down, and what
// is shared or delivered between sessions will be lines between cards.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, CodeXml, EllipsisVertical, Maximize2, MessagesSquare, Minus, Play, Plus, RotateCcw } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/IconButton";
import { Segmented } from "@/components/Segmented";
import { StatusChip } from "@/components/StatusMark";
import { featureOf, repoOf, type Feature, type Mail, type NodeInfo, type Requirement, type Repo, type State } from "@/lib/api";
import { activityOf, clockOf, type RequirementEvent } from "@/lib/activity";
import { ago, shortEndText, statusOf, worktreeSummary } from "@/lib/status";
import { fetchRequirementTimeline, sameList, useSelected } from "@/state/store";
import { CARD, edgePath, layoutTree, wrappedPaths, type Placed } from "@/state/treeLayout";
import { startSession } from "@/app/actions";
import { backToTerminal } from "@/app/focus";
import { MenuItems, MoreButton, MoreOnRightClick, featureMenu, requirementMenu, restoreRequirement } from "@/app/lifecycle";
import type { DialogKind } from "@/app/Sidebar";
import { openSession, type View } from "@/app/useView";

/** The steps of zoom a person can choose between; 1 is the page's own size. */
const ZOOMS = [0.6, 0.7, 0.8, 0.9, 1, 1.15, 1.3];
const ZOOM_KEY = "banyan.tree.zoom";
/** How often the latest events of the requirement are read. */
const ACTIVITY_EVERY_MS = 4000;

/** The line under a session's name: what it works on, whether its worktree has work in it, and how
 *  much has been said. The branch is detail: it waits in the tooltip and in the inspector. */
function secondLine(state: State | null, node: NodeInfo): string {
  const feature = featureOf(state, node);
  const parts: string[] = [];
  if (node.kind === "project") parts.push("讨论需求与方案");
  else {
    const repo = repoOf(state, node.repoId);
    const w = feature?.worktree;
    parts.push(repo?.name ?? "仓库");
    if (w) {
      const pending = w.staged + w.unstaged + w.untracked;
      parts.push(pending ? `未提交 ${pending}` : w.commits ? `已提交 ${w.commits}` : "尚无改动");
    }
  }
  if (node.run?.prompts) parts.push(`对话 ${node.run.prompts} 轮`);
  return parts.join(" · ");
}

/** What is worth knowing about how a session is doing, in one line: what it waits for, when it
 *  last replied, how it ended. */
function detailOf(state: State | null, node: NodeInfo): string {
  if (node.attention) return node.attention.summary;
  // A later version of the task that the session has not been given yet.
  if (node.task?.given === "pending" && node.status === "running") return "任务书改了，下次说话时带给会话";
  if (node.task?.given === "pending" && node.status === "exited") return "任务书改了，再启动时带给它";
  switch (node.status) {
    case "none":
      return "还没有启动";
    case "exited":
      return shortEndText(node.run);
    case "unverified":
      return "记录的进程仍在，终端不由此服务持有";
    case "running":
      if (node.agentState === "working") return "正在处理";
      if (node.agentState === "waiting") {
        // It sent a message to another session and nothing came back since.
        const awaited = node.waitingFor ? state?.nodes.find((n) => n.id === node.waitingFor) : undefined;
        if (awaited) return `向「${awaited.name}」发了消息，还没有回音`;
        return node.unseen ? `回复过了 · ${ago(node.lastStopAt)}` : node.lastStopAt ? `空闲 · 上次回复 ${ago(node.lastStopAt)}` : "空闲";
      }
      return "Claude Code 还没有报告状态";
  }
}

/** How the other session of a message is named on a card: its title when it is of the workbench, else the name or address as it was written. */
function peerTitle(state: State | null, mail: Mail): string {
  return (mail.node ? state?.nodes.find((n) => n.id === mail.node)?.name : undefined) ?? mail.peer;
}

/** Who wrote a session's task, for the tree: the session that did, or the person. */
function taskFrom(state: State | null, node: NodeInfo): string {
  if (!node.task?.by) return "你写的";
  return `由${(state?.nodes.find((n) => n.id === node.task?.by)?.name ?? "另一个会话")}写`;
}

function tooltipOf(state: State | null, node: NodeInfo): string {
  const feature = featureOf(state, node);
  return [node.name, feature ? `分支 ${feature.branch}` : "", feature ? worktreeSummary(feature.worktree) : "", node.run ? `会话名 ${node.sessionName}` : "", node.mail ? `${node.mail.dir === "to" ? "发给" : "来自"} ${node.mail.peer}：${node.mail.text}` : "", node.task ? `任务书（${taskFrom(state, node)}）：${node.task.text.slice(0, 160)}` : ""].filter(Boolean).join("\n");
}

// Drawn again only when its session, its feature or its place changed, not for every other card's.
const TreeCard = memo(function TreeCard({ state, placed, onDialog }: { state: State | null; placed: Placed; onDialog: (d: DialogKind) => void }) {
  const node = placed.node;
  const status = statusOf(node);
  const feature = featureOf(state, node);
  const resumable = !!node.run?.prompts;
  const canStart = node.status === "none" || node.status === "exited";
  const startLabel = resumable ? "继续会话" : "启动 Claude Code";
  const Icon = node.kind === "project" ? MessagesSquare : CodeXml;
  // Only a feature has a life cycle of its own here: rename it, remove it. The entry session is the
  // requirement's; what can be done to the requirement is at the right of the tree's title.
  const menu = feature ? featureMenu(feature, onDialog) : null;
  const card = (
    <div
      role="treeitem"
      aria-level={placed.depth + 1}
      aria-expanded={placed.rows.length ? true : undefined}
      data-node={node.id}
      data-status={status.tone}
      tabIndex={0}
      title={tooltipOf(state, node)}
      className="tcard group"
      style={{ left: placed.x, top: placed.y, width: CARD.width, height: CARD.height }}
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
      </div>
      <div className="truncate text-[11.5px] leading-[18px] text-muted-foreground">{secondLine(state, node)}</div>
      {/* The latest message to (→) or from (←) another Claude Code session; Claude Code carries such
          messages itself, and the workbench sees them in the sessions' hooks. */}
      {node.mail ? (
        <div className={`truncate text-[11.5px] leading-[18px] ${node.mail.dir === "from" ? "text-foreground" : "text-muted-foreground"}`} data-slot="card-mail" data-dir={node.mail.dir} data-peer={node.mail.node ?? ""} title={`${node.mail.dir === "to" ? "发给" : "来自"} ${node.mail.peer}：${node.mail.text}`}>
          <span aria-hidden="true">{node.mail.dir === "to" ? "→" : "←"}</span> {peerTitle(state, node.mail)}：{node.mail.text}
        </div>
      ) : null}
      <div className="mt-auto flex items-center gap-2">
        <StatusChip tone={status.tone} label={status.label} title={status.detail} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] leading-4 text-muted-foreground">{detailOf(state, node)}</span>
      </div>
      {/* What can be done from the card appears over its top-right corner while the card is pointed
          at (index.css), so that the lines of the card keep the whole width. */}
      {canStart || menu ? (
        <div className="tcard-actions flex">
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
          {menu ? <MoreButton label={`功能“${node.name}”的更多操作`} items={menu} action="card-more" className="bg-card" /> : null}
        </div>
      ) : null}
    </div>
  );
  // Right-clicking a feature's card opens the same menu as its corner.
  return menu ? <MoreOnRightClick items={menu}>{card}</MoreOnRightClick> : card;
});

/** The latest events of the requirement, read now and then while its column is on screen. Kept as
 *  they were when a reading found the same, so that the tree is not drawn again for a poll that
 *  changed nothing. */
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
    const timer = window.setInterval(load, ACTIVITY_EVERY_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [requirementId]);
  return events;
}

function readZoom(): number {
  try {
    const saved = Number(localStorage.getItem(ZOOM_KEY));
    return ZOOMS.includes(saved) ? saved : 1;
  } catch {
    return 1;
  }
}

/** What the tree shows of the workbench's state: the requirement's sessions, and the features and repositories its cards speak of. */
interface TreeData {
  nodes: NodeInfo[];
  features: Feature[];
  repos: Repo[];
}
const NOTHING: never[] = [];

export function RequirementTree({ view, onNewFeature, onDialog }: { view: View; onNewFeature: () => void; onDialog: (d: DialogKind) => void }) {
  const requirementId = view.requirement?.id ?? null;
  // Only the requirement's own things, and the same values as before while none of them changed.
  const data = useSelected(
    (state) => {
      const nodes = (state?.nodes ?? []).filter((n) => n.requirementId === requirementId);
      return {
        nodes,
        features: (state?.features ?? []).filter((f) => nodes.some((n) => n.featureId === f.id)),
        repos: (state?.repos ?? []).filter((r) => nodes.some((n) => n.repoId === r.id)),
      };
    },
    [requirementId],
    (a, b) => sameList(a.nodes, b.nodes) && sameList(a.features, b.features) && sameList(a.repos, b.repos),
  );
  return <TreeBody data={data} requirement={view.requirement} onNewFeature={onNewFeature} onDialog={onDialog} />;
}

const TreeBody = memo(function TreeBody({ data, requirement, onNewFeature, onDialog }: { data: TreeData; requirement: Requirement | null; onNewFeature: () => void; onDialog: (d: DialogKind) => void }) {
  const own = data.nodes;
  const busy = own.filter((n) => n.status === "running").length;
  const waiting = own.filter((n) => n.attention).length;
  // A requirement that was put aside can be looked at and its sessions continued, but it is not
  // worked in: it is taken back first.
  const putAside = !!requirement?.archivedAt;
  // What can be done to the requirement itself; taking it back has its own button beside the menu.
  const menu = (requirement ? requirementMenu(requirement, onDialog) : []).filter((item) => item.action !== "restore-requirement");
  // The cards look features and repositories up as they would in the whole state.
  const state = useMemo<TreeData & { t: "state"; projects: never[]; requirements: never[] }>(() => ({ t: "state", projects: NOTHING, repos: data.repos, requirements: NOTHING, features: data.features, nodes: data.nodes }), [data]);

  // The canvas is as wide as the view; the tree is laid out to fit it at the chosen zoom.
  const canvas = useRef<HTMLDivElement>(null);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [zoom, setZoom] = useState(readZoom);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setCanvasWidth(Math.max(CARD.width, el.clientWidth - 48));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(() => layoutTree(own, canvasWidth / zoom), [own, canvasWidth, zoom]);
  // The lines of the tree: one from a session to each child in its first row, and for a session
  // whose children take more than one row, the lines that reach the further rows.
  const lines = useMemo(() => {
    const byId = new Map(layout.cards.map((c) => [c.node.id, c]));
    const tree: string[] = [];
    const wrapped: string[] = [];
    for (const p of layout.cards) {
      const parent = p.parentId ? byId.get(p.parentId) : undefined;
      if (parent && parent.rows[0]?.includes(p.node.id)) tree.push(edgePath(parent, p));
      wrapped.push(...wrappedPaths(p, layout.cards));
    }
    return { tree, wrapped };
  }, [layout]);
  const zoomBy = (next: number) => {
    const value = ZOOMS.reduce((nearest, z) => (Math.abs(z - next) < Math.abs(nearest - next) ? z : nearest), ZOOMS[0]!);
    setZoom(value);
    try {
      localStorage.setItem(ZOOM_KEY, String(value));
    } catch {
      /* kept for this visit */
    }
  };

  return (
    // The tree takes the whole height of the main area whatever the activity column holds: it was
    // as tall as that column, so a requirement with nothing in it had its cards cut off.
    <div className="absolute inset-0 flex min-w-0 flex-col bg-background" data-slot="tree-view">
      <header className="flex shrink-0 items-start gap-4 px-6 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="min-w-0 truncate text-[17px] leading-6 font-semibold" title={requirement?.title}>
              {requirement?.title}
            </h1>
            {putAside ? (
              <span className="archived-chip" data-slot="archived-mark" title="这个需求已归档：它不在需求列表里，树和记录都保留">
                <Archive />
                已归档
              </span>
            ) : null}
          </div>
          {/* What the requirement is about, as the person wrote it. The whole of it is in the tooltip
              and in 编辑需求; a line of it here tells requirements apart. */}
          {requirement?.brief ? (
            <p className="mt-0.5 truncate text-[12px] text-secondary-foreground" title={requirement.brief} data-slot="brief">
              {requirement.brief}
            </p>
          ) : null}
          <p className="mt-0.5 text-[12px] text-muted-foreground tabular-nums">
            {own.length} 个会话
            {busy ? ` · ${busy} 个运行中` : ""}
            {waiting ? <span className="font-medium text-attention"> · {waiting} 个等你回应</span> : ""}
          </p>
          <div className="mt-3">
            {/* Shared content and deliveries belong to the second phase; their places are kept. */}
            <Segmented
              name="协作树的视图"
              value="tree"
              onChange={() => undefined}
              options={[
                { value: "tree", label: "会话树" },
                { value: "shared", label: "共享内容", disabled: true, title: "第二阶段：会话之间共享的约束和结论" },
                { value: "delivered", label: "交付记录", disabled: true, title: "第二阶段：子会话交给父会话的成果" },
              ]}
            />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {putAside ? (
            <Button variant="outline" data-action="restore-requirement" className="mt-0.5" title="回到需求列表；树和记录不变" onClick={() => void restoreRequirement(requirement!.id)}>
              <ArchiveRestore />
              恢复到需求列表
            </Button>
          ) : (
            <Button data-action="new-feature" className="mt-0.5" onClick={onNewFeature} disabled={!requirement}>
              <Plus />
              新建功能
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="更多" data-action="tree-more" className="mt-1.5">
                <EllipsisVertical />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" sideOffset={4} className="w-48" onCloseAutoFocus={backToTerminal} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              <MenuItems items={menu} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 border-t border-border">
        <div className="relative min-w-0 flex-1">
          <div ref={canvas} role="tree" aria-label={`${requirement?.title ?? ""} 的协作树`} data-slot="tree" className="absolute inset-0 overflow-auto px-6 py-5">
            {layout.cards.length ? (
              <div className="relative" style={{ width: Math.max(layout.width * zoom, canvasWidth), height: layout.height * zoom }}>
                <div className="tree-world" data-slot="tree-world" style={{ left: `calc(50% - ${(layout.width * zoom) / 2}px)`, width: layout.width, height: layout.height, transform: `scale(${zoom})` }}>
                  <svg className="tree-edges" width={layout.width} height={layout.height} aria-hidden="true">
                    {[...lines.wrapped, ...lines.tree].map((d, i) => (
                      <path key={i} d={d} />
                    ))}
                  </svg>
                  {layout.cards.map((p) => (
                    <TreeCard key={p.node.id} state={state} placed={p} onDialog={onDialog} />
                  ))}
                </div>
              </div>
            ) : (
              <p className="py-2 text-center text-[12px] text-muted-foreground">这个需求下还没有会话。</p>
            )}
          </div>
          {/* As in the concept drawing: the zoom of the tree, at the lower left of its canvas. */}
          <div className="absolute bottom-3 left-6 flex items-center gap-0.5 rounded-md border border-border bg-background/90 p-0.5" data-slot="tree-zoom" aria-label="缩放">
            <Button variant="ghost" size="icon-xs" aria-label="缩小" title="缩小" disabled={zoom <= ZOOMS[0]!} onClick={() => zoomBy(zoom - 0.1)}>
              <Minus />
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label="放大" title="放大" disabled={zoom >= ZOOMS.at(-1)!} onClick={() => zoomBy(zoom + 0.1)}>
              <Plus />
            </Button>
            <Button variant="ghost" size="icon-xs" aria-label="恢复原大" title="恢复原大" disabled={zoom === 1} onClick={() => zoomBy(1)}>
              <Maximize2 />
            </Button>
          </div>
        </div>

        {/* Apart from the tree: it reads the requirement's events now and then, and is drawn by itself when they changed. */}
        <ActivityColumn requirementId={requirement?.id ?? null} nodes={own} />
      </div>
    </div>
  );
});

const ActivityColumn = memo(function ActivityColumn({ requirementId, nodes }: { requirementId: string | null; nodes: NodeInfo[] }) {
  const events = useActivity(requirementId);
  const activity = useMemo(() => activityOf(events, nodes).slice(-40).reverse(), [events, nodes]);
  return (
    <aside className="flex w-[300px] shrink-0 flex-col border-l border-border" aria-label="最近动态" data-slot="activity">
      <h2 className="px-4 pt-3.5 pb-1.5 text-[11px] font-medium text-muted-foreground">最近动态</h2>
      {activity.length ? (
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {activity.map((a) => (
            <li key={a.id} className="flex items-baseline gap-2 rounded-md px-2 py-[3px] text-[12px] leading-[18px]" data-kind={a.kind}>
              <span className="w-10 shrink-0 text-[11px] text-muted-foreground tabular-nums">{clockOf(a.at)}</span>
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium">{a.name}</span> <span className={a.kind === "waiting" ? "text-attention" : "text-muted-foreground"}>{a.text}</span>
              </span>
              {a.count > 1 ? <span className="shrink-0 text-[11px] text-muted-foreground">共 {a.count} 次</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 pb-3 text-[12px] text-muted-foreground">还没有动态。</p>
      )}
    </aside>
  );
});
