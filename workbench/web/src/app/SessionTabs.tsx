// Tabs above the terminal, one per open session of the requirement, and what can be done to the
// one on screen. Switching is one click or one chord; closing a tab only stops showing a session.
import { useState } from "react";
import { Copy, EllipsisVertical, Flag, FolderX, Play, Power, RotateCcw, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusChip, StatusMark } from "@/components/StatusMark";
import { featureOf, nodeById, type NodeInfo, type State } from "@/lib/api";
import { statusOf } from "@/lib/status";
import { closeTab } from "@/state/tabs";
import { copyText, endSession, interruptSession, releaseSession, removeFeature, startSession } from "@/app/actions";
import { openSession } from "@/app/useView";
import { Confirm } from "@/app/dialogs";

type Confirming = "end" | "remove" | null;

export function SessionTabs({
  state,
  tabs,
  active,
  requirementId,
  onClosed,
}: {
  state: State | null;
  tabs: string[];
  /** The session on screen, which is always one of the tabs. */
  active: NodeInfo | null;
  requirementId: string;
  /** Called with the session to show after the active tab was closed (null for none). */
  onClosed: (next: string | null) => void;
}) {
  const [confirming, setConfirming] = useState<Confirming>(null);
  const status = active ? statusOf(active) : null;
  const feature = active ? featureOf(state, active) : null;
  const resumable = !!active?.run?.prompts;

  const close = (id: string) => {
    const next = closeTab(requirementId, id);
    if (id === active?.id) onClosed(next);
  };

  return (
    <div role="tablist" aria-label="打开的会话" className="flex h-10 shrink-0 items-stretch gap-1 border-b border-window-border bg-window pr-1.5 pl-1.5 select-none" data-slot="tabs">
      <div className="flex min-w-0 flex-1 items-stretch gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((id) => {
          const node = nodeById(state, id);
          if (!node) return null;
          return <Tab key={id} node={node} selected={node.id === active?.id} onClose={() => close(id)} />;
        })}
        {tabs.length === 0 ? (
          <span className="self-center px-2 text-[12px] text-muted-foreground">从左边选择一个会话，它会在这一排打开。</span>
        ) : null}
      </div>

      {/* The controls keep their place even when there is no session on screen or its controls are
          narrower: otherwise every switch would re-divide the strip and move all the tabs. */}
      <div className="flex min-w-[200px] shrink-0 items-center justify-end gap-1 py-1 pl-2" data-slot="active-controls">
        {active && status ? (
          <>
            <StatusChip tone={status.tone} label={status.label} title={status.detail} />
            {active.status === "none" || active.status === "exited" ? (
              <Button size="sm" data-action={resumable ? "resume" : "start"} disabled={!active.cwdExists} title={active.cwdExists ? undefined : "工作目录不存在"} onClick={() => startSession(active, resumable ? "resume" : "new")}>
                {resumable ? <RotateCcw /> : <Play />}
                {resumable ? "继续会话" : "启动"}
              </Button>
            ) : null}
            {active.status === "running" ? (
              <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground" data-action="interrupt" title="让 Claude Code 停下当前这一轮，回到输入" onClick={() => interruptSession(active)}>
                <Square />
                中断
              </Button>
            ) : null}
            {active.status === "unverified" ? (
              <Button size="sm" variant="outline" data-action="release" onClick={() => releaseSession(active)}>
                <Flag />
                标记为已结束
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="更多操作" title="更多操作" data-action="node-more" className="ml-0.5 text-muted-foreground">
                  <EllipsisVertical />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={4} className="w-60">
                <DropdownMenuItem onSelect={() => copyText(active.cwd, "目录")} data-action="copy-path">
                  <Copy />
                  复制工作目录
                </DropdownMenuItem>
                {feature?.branch ? (
                  <DropdownMenuItem onSelect={() => copyText(feature.branch, "分支名")} data-action="copy-branch">
                    <Copy />
                    复制分支名
                  </DropdownMenuItem>
                ) : null}
                {(active.status === "exited" && resumable) || active.status === "running" ? (
                  <DropdownMenuItem
                    onSelect={() => startSession(active, "new")}
                    data-action="new-session"
                    title={resumable ? "开始一段新的对话；原来的对话不再从页面继续" : undefined}
                  >
                    <Play />
                    另开新会话
                  </DropdownMenuItem>
                ) : null}
                {active.status === "running" ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setConfirming("end")} data-action="end-session">
                      <Power />
                      结束会话…
                    </DropdownMenuItem>
          </>
              ) : null}
              {feature && active.status !== "running" && active.status !== "unverified" ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirming("remove")} data-action="remove-feature">
                    <FolderX />
                    移除功能…
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          </>
        ) : null}
      </div>

      <Confirm
        open={confirming === "end"}
        onOpenChange={(open) => !open && setConfirming(null)}
        title="结束这个会话？"
        confirmLabel="结束会话"
        destructive
        onConfirm={() => {
          if (active) endSession(active);
          setConfirming(null);
        }}
      >
        Claude Code 的进程会被终止，正在进行的回复会中断。工作目录和未提交的改动都保留，之后可以继续原会话。
      </Confirm>
      <Confirm
        open={confirming === "remove"}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={`移除功能“${active?.name ?? ""}”？`}
        confirmLabel="移除功能"
        destructive
        onConfirm={() => {
          if (active && feature) removeFeature(active, feature.id);
          setConfirming(null);
        }}
      >
        这个会话和功能的记录会从 Banyan 里移除。worktree、分支和提交都保留在 {active?.cwd ?? ""}。
      </Confirm>
    </div>
  );
}

function Tab({ node, selected, onClose }: { node: NodeInfo; selected: boolean; onClose: () => void }) {
  const status = statusOf(node);
  return (
    <div
      role="tab"
      aria-selected={selected}
      aria-label={`${node.name}（${status.label}）`}
      tabIndex={selected ? 0 : -1}
      data-node={node.id}
      data-selected={selected}
      data-status={status.tone}
      title={`${node.name}\n${status.detail}`}
      className="tab group"
      onClick={() => openSession(node.id)}
      onAuxClick={(e) => {
        if (e.button === 1) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openSession(node.id);
        }
        if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <StatusMark tone={status.tone} />
      <span className="min-w-0 flex-1 truncate">{node.name}</span>
      <button
        type="button"
        aria-label={`关闭 ${node.name}`}
        title="关闭（会话继续运行）"
        data-action="close-tab"
        className="tab-close"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <X />
      </button>
    </div>
  );
}
