// The bar above the terminal of the session on screen: the way back to the tree, which session it
// is and how it is doing, and what can be done to it. It replaces the tree while the person is in
// the session; leaving does not end the session.
import { useState } from "react";
import { ChevronLeft, Copy, EllipsisVertical, Flag, FolderX, Play, Power, RotateCcw, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { StatusChip } from "@/components/StatusMark";
import { featureOf, repoOf, type NodeInfo, type State } from "@/lib/api";
import { statusOf } from "@/lib/status";
import { copyText, endSession, interruptSession, releaseSession, removeFeature, startSession } from "@/app/actions";
import { backToTree } from "@/app/useView";
import { Confirm } from "@/app/dialogs";

type Confirming = "end" | "remove" | null;

export function NodeHeader({ state, node }: { state: State | null; node: NodeInfo }) {
  const [confirming, setConfirming] = useState<Confirming>(null);
  const status = statusOf(node);
  const feature = featureOf(state, node);
  const repo = repoOf(state, node.repoId);
  const resumable = !!node.run?.prompts;
  const where = node.kind === "project" ? "项目级会话" : [repo?.name, feature?.branch].filter(Boolean).join(" · ");

  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-window-border bg-window pl-1.5 pr-1.5 select-none" data-slot="node-header">
      <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground" data-action="back-to-tree" title="回到这个需求的协作树；会话继续运行" onClick={backToTree}>
        <ChevronLeft />
        回到树
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1">
        <StatusChip tone={status.tone} label={status.label} title={status.detail} />
        <span className="truncate text-[13px] font-semibold" title={node.name}>
          {node.name}
        </span>
        {where ? <span className="truncate text-[11px] text-muted-foreground">{where}</span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1" data-slot="active-controls">
        {node.status === "none" || node.status === "exited" ? (
          <Button size="sm" data-action={resumable ? "resume" : "start"} disabled={!node.cwdExists} title={node.cwdExists ? undefined : "工作目录不存在"} onClick={() => startSession(node, resumable ? "resume" : "new")}>
            {resumable ? <RotateCcw /> : <Play />}
            {resumable ? "继续会话" : "启动 Claude Code"}
          </Button>
        ) : null}
        {node.status === "running" ? (
          <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground" data-action="interrupt" title="让 Claude Code 停下当前这一轮，回到输入" onClick={() => interruptSession(node)}>
            <Square />
            中断
          </Button>
        ) : null}
        {node.status === "unverified" ? (
          <Button size="sm" variant="outline" data-action="release" onClick={() => releaseSession(node)}>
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
            <DropdownMenuItem onSelect={() => copyText(node.cwd, "目录")} data-action="copy-path">
              <Copy />
              复制工作目录
            </DropdownMenuItem>
            {feature?.branch ? (
              <DropdownMenuItem onSelect={() => copyText(feature.branch, "分支名")} data-action="copy-branch">
                <Copy />
                复制分支名
              </DropdownMenuItem>
            ) : null}
            {(node.status === "exited" && resumable) || node.status === "running" ? (
              <DropdownMenuItem onSelect={() => startSession(node, "new")} data-action="new-session" title={resumable ? "开始一段新的对话；原来的对话不再从页面继续" : undefined}>
                <Play />
                另开新会话
              </DropdownMenuItem>
            ) : null}
            {node.status === "running" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirming("end")} data-action="end-session">
                  <Power />
                  结束会话…
                </DropdownMenuItem>
              </>
            ) : null}
            {feature && node.status !== "running" && node.status !== "unverified" ? (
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
      </div>

      <Confirm
        open={confirming === "end"}
        onOpenChange={(open) => !open && setConfirming(null)}
        title="结束这个会话？"
        confirmLabel="结束会话"
        destructive
        onConfirm={() => {
          endSession(node);
          setConfirming(null);
        }}
      >
        Claude Code 的进程会被终止，正在进行的回复会中断。工作目录和未提交的改动都保留，之后可以继续原会话。
      </Confirm>
      <Confirm
        open={confirming === "remove"}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={`移除功能“${node.name}”？`}
        confirmLabel="移除功能"
        destructive
        onConfirm={() => {
          if (feature) removeFeature(node, feature.id);
          setConfirming(null);
        }}
      >
        这个会话和功能的记录会从 Banyan 里移除。worktree、分支和提交都保留在 {node.cwd}。
      </Confirm>
    </div>
  );
}
