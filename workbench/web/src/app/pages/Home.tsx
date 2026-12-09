// No project chosen: the projects, or for a first visit the three steps that lead to a session.
// Each project's card carries what can be done to the project (app/lifecycle.tsx).
import { memo } from "react";
import { FolderGit2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { navigate } from "@/state/route";
import { useSelected } from "@/state/store";
import type { Project } from "@/lib/api";
import { ItemCard, projectMenu } from "@/app/lifecycle";
import type { DialogKind } from "@/app/Sidebar";

const STEPS = [
  ["新建项目", "给它起个名字。项目级 Claude Code 会有一个工作目录。"],
  ["添加仓库", "填这台机器上的路径，或一个 Git 地址。同一个仓库只需要添加一次。"],
  ["新建需求，开一个会话", "项目级 Claude Code 讨论方案；选一个仓库，新建功能，就在独立的 worktree 里打开 Claude Code。"],
] as const;

/** A project on the page, with how much is in it. */
interface Row {
  project: Project;
  requirements: number;
  repos: number;
}

export function Home({ onNewProject, onDialog }: { onNewProject: () => void; onDialog: (dialog: DialogKind) => void }) {
  // The projects and their counts, the same as before while none of them changed.
  const rows = useSelected(
    (state) =>
      (state?.projects ?? []).map((project) => ({
        project,
        requirements: (state?.requirements ?? []).filter((r) => r.projectId === project.id && !r.archivedAt).length,
        repos: (state?.repos ?? []).filter((r) => r.projectId === project.id).length,
      })),
    [],
    (a, b) => a === b || (a.length === b.length && a.every((x, i) => x.project === b[i]!.project && x.requirements === b[i]!.requirements && x.repos === b[i]!.repos)),
  );
  return <HomeBody rows={rows} onNewProject={onNewProject} onDialog={onDialog} />;
}

const HomeBody = memo(function HomeBody({ rows: projects, onNewProject, onDialog }: { rows: Row[]; onNewProject: () => void; onDialog: (dialog: DialogKind) => void }) {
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
            {projects.map(({ project: p, requirements, repos }) => {
              return (
                <li key={p.id}>
                  <ItemCard
                    menu={projectMenu(p, onDialog)}
                    label={`项目“${p.name}”的更多操作`}
                    data-project={p.id}
                    data-action="open-project"
                    onClick={() => navigate({ projectId: p.id, requirementId: null, nodeId: null })}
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
                  </ItemCard>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
});
