// No project chosen: the projects, or for a first visit the three steps that lead to a session.
import { ChevronRight, FolderGit2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { navigate } from "@/state/route";
import { useStateValue } from "@/state/store";

const STEPS = [
  ["新建项目", "给它起个名字。项目级 Claude Code 会有一个工作目录。"],
  ["添加仓库", "填这台机器上的路径，或一个 Git 地址。同一个仓库只需要添加一次。"],
  ["新建需求，开一个会话", "项目级 Claude Code 讨论方案；选一个仓库，新建功能，就在独立的 worktree 里打开 Claude Code。"],
] as const;

export function Home({ onNewProject }: { onNewProject: () => void }) {
  const state = useStateValue();
  const projects = state?.projects ?? [];
  return (
    <div className="absolute inset-0 z-10 overflow-y-auto bg-background" data-page="home">
      <div className="mx-auto flex w-full max-w-[660px] flex-col px-8 py-9">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl leading-7 font-semibold tracking-tight">项目</h1>
            <p className="mt-0.5 text-[13px] text-muted-foreground">每个项目登记它的仓库；每项需求有自己的会话。</p>
          </div>
          <Button data-action="new-project" onClick={onNewProject}>
            <Plus />
            新建项目
          </Button>
        </div>

        {projects.length === 0 ? (
          <ol className="mt-8 flex flex-col gap-5">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="flex gap-4">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-[13px] font-semibold text-primary-foreground tabular-nums">{i + 1}</span>
                <div className="pt-0.5">
                  <h2 className="text-[14px] font-medium">{title}</h2>
                  <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{text}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <ul className="mt-5 flex flex-col gap-2">
            {projects.map((p) => {
              const requirements = (state?.requirements ?? []).filter((r) => r.projectId === p.id).length;
              const repos = (state?.repos ?? []).filter((r) => r.projectId === p.id).length;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    data-project={p.id}
                    data-action="open-project"
                    onClick={() => navigate({ projectId: p.id, requirementId: null, nodeId: null })}
                    className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <FolderGit2 className="size-5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{p.name}</span>
                      <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                        <span className="tabular-nums">
                          {requirements} 个需求 · {repos} 个仓库
                        </span>
                        <span className="mx-1.5">·</span>
                        <span className="font-mono text-[11px]">{p.dir}</span>
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
