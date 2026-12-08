// The requirement's tree, as in the concept drawing: one card per session, a session's children in
// a row under it, lines from a session to the sessions under it. It is the map of a requirement: who
// takes part, who hangs under whom, how each one is doing. Choosing a card shows that session in the
// middle. Under the tree, what has happened in the requirement lately.
//
// It is drawn as a diagram, with every card at a place computed for it (state/treeLayout.ts), so
// that later phases add to it rather than replace it: deeper sessions go one level down, and what
// is shared or delivered between sessions will be lines between cards.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CodeXml, Maximize2, MessagesSquare, Minus, Play, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/Segmented";
import { StatusChip } from "@/components/StatusMark";
import { featureOf, repoOf, type NodeInfo, type State } from "@/lib/api";
import { activityOf, clockOf, type RequirementEvent } from "@/lib/activity";
import { statusOf, worktreeSummary } from "@/lib/status";
import { fetchRequirementTimeline, useStateValue } from "@/state/store";
import { CARD, edgePath, layoutTree, wrappedPaths, type Placed } from "@/state/treeLayout";
import { startSession } from "@/app/actions";
import { openSession, type View } from "@/app/useView";

/** The steps of zoom a person can choose between; 1 is the panel's own size. */
const ZOOMS = [0.7, 0.8, 0.9, 1, 1.15, 1.3];
const ZOOM_KEY = "banyan.tree.zoom";
/** How often the latest events of the requirement are read. */
const ACTIVITY_EVERY_MS = 4000;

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

function TreeCard({ state, placed, selected }: { state: State | null; placed: Placed; selected: boolean }) {
  const node = placed.node;
  const status = statusOf(node);
  const resumable = !!node.run?.prompts;
  const canStart = node.status === "none" || node.status === "exited";
  const startLabel = resumable ? "继续会话" : "启动 Claude Code";
  const Icon = node.kind === "project" ? MessagesSquare : CodeXml;
  return (
    <div
      role="treeitem"
      aria-level={placed.depth + 1}
      aria-selected={selected}
      aria-expanded={placed.rows.length ? true : undefined}
      data-node={node.id}
      data-selected={selected}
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
      <div className="flex items-center gap-1.5">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] font-semibold">{node.name}</span>
        {/* The session's one action appears over the end of the name while the card is pointed at,
            so that the name keeps the whole width of the card. */}
        {canStart ? (
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute top-1 right-1 size-6 rounded-md bg-card text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground"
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
      <div className="truncate text-[11px] leading-4 text-muted-foreground">{secondLine(state, node)}</div>
      <div className="mt-1.5 flex justify-center">
        <StatusChip tone={status.tone} label={status.label} title={status.detail} />
      </div>
    </div>
  );
}

/** The latest events of the requirement, read now and then while the tree is on screen. */
function useActivity(requirementId: string | null | undefined): RequirementEvent[] {
  const [events, setEvents] = useState<RequirementEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!requirementId) return;
    let live = true;
    const load = () => fetchRequirementTimeline(requirementId).then((r) => live && setEvents(r.timeline)).catch(() => undefined);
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

export function RequirementTree({ view, width, onNewFeature }: { view: View; width: number; onNewFeature: () => void }) {
  const state = useStateValue();
  const { requirement, node } = view;
  const own = useMemo(() => (state?.nodes ?? []).filter((n) => n.requirementId === requirement?.id), [state, requirement?.id]);
  const children = own.filter((n) => n.kind === "repo").length;
  const busy = own.filter((n) => n.status === "running").length;
  const waiting = own.filter((n) => n.attention).length;
  const events = useActivity(requirement?.id);
  const activity = useMemo(() => activityOf(events, own).slice(-8).reverse(), [events, own]);

  // The canvas is as wide as the panel; the tree is laid out to fit it at the chosen zoom.
  const canvas = useRef<HTMLDivElement>(null);
  const [canvasWidth, setCanvasWidth] = useState(0);
  const [zoom, setZoom] = useState(readZoom);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setCanvasWidth(Math.max(CARD.width, el.clientWidth - 24));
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
    <aside aria-label="需求的协作树" style={{ width }} className="flex shrink-0 flex-col bg-background select-none" data-slot="sessions">
      <div className="px-3 pt-3 pb-2">
        <h1 className="truncate text-[15px] leading-5 font-semibold" title={requirement?.title}>
          {requirement?.title}
        </h1>
        <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
          {own.length} 个会话
          {children ? ` · ${children} 个仓库会话` : ""}
          {busy ? ` · ${busy} 个运行中` : ""}
          {waiting ? <span className="font-medium text-attention"> · {waiting} 个待处理</span> : ""}
        </p>
      </div>
      <div className="px-3 pb-2">
        {/* Shared content and deliveries belong to the second phase; their places are kept. */}
        <Segmented
          name="协作树的视图"
          value="tree"
          onChange={() => undefined}
          fill
          options={[
            { value: "tree", label: "会话树" },
            { value: "shared", label: "共享内容", disabled: true, title: "第二阶段：会话之间共享的约束和结论" },
            { value: "delivered", label: "交付记录", disabled: true, title: "第二阶段：子会话交给父会话的成果" },
          ]}
        />
      </div>

      <div className="relative min-h-[168px] flex-1">
        <div ref={canvas} role="tree" aria-label={`${requirement?.title ?? ""} 的协作树`} data-slot="tree" className="absolute inset-0 overflow-auto px-3 pb-3">
          {layout.cards.length ? (
            <div className="relative" style={{ width: Math.max(layout.width * zoom, canvasWidth), height: layout.height * zoom }}>
              <div
                className="tree-world"
                data-slot="tree-world"
                style={{ left: `calc(50% - ${(layout.width * zoom) / 2}px)`, width: layout.width, height: layout.height, transform: `scale(${zoom})` }}
              >
                <svg className="tree-edges" width={layout.width} height={layout.height} aria-hidden="true">
                  {[...lines.wrapped, ...lines.tree].map((d, i) => (
                    <path key={i} d={d} />
                  ))}
                </svg>
                {layout.cards.map((p) => (
                  <TreeCard key={p.node.id} state={state} placed={p} selected={p.node.id === node?.id} />
                ))}
              </div>
            </div>
          ) : (
            <p className="px-1 py-2 text-[12px] text-muted-foreground">这个需求下还没有会话。</p>
          )}
        </div>
        {/* As in the concept drawing: the zoom of the tree, at the lower left of its canvas. */}
        <div className="absolute bottom-2 left-3 flex items-center gap-0.5 rounded-md border border-border bg-background/90 p-0.5" data-slot="tree-zoom" aria-label="缩放">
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

      <section className="shrink-0 border-t border-border" aria-label="最近动态" data-slot="activity">
        <h2 className="px-3 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">最近动态</h2>
        {activity.length ? (
          <ul className="max-h-45 overflow-y-auto px-2 pb-2">
            {activity.map((a) => (
              <li key={a.id} className="flex items-baseline gap-2 rounded-md px-1.5 py-[3px] text-[12px] leading-[18px]" data-kind={a.kind}>
                <span className="w-10 shrink-0 text-[11px] text-muted-foreground tabular-nums">{clockOf(a.at)}</span>
                <span className="min-w-0 truncate">
                  <span className="font-medium">{a.name}</span> <span className="text-muted-foreground">{a.text}</span>
                  {a.count > 1 ? <span className="shrink-0 text-[11px] text-muted-foreground">共 {a.count} 次</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 pb-2 text-[12px] text-muted-foreground">还没有动态。</p>
        )}
      </section>

      <div className="p-2">
        <Button variant="outline" className="w-full justify-start text-[13px] font-normal" data-action="new-feature" onClick={onNewFeature} disabled={!requirement}>
          <Plus className="text-muted-foreground" />
          新建功能
        </Button>
      </div>
    </aside>
  );
}
