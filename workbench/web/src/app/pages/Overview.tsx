// A project without a requirement chosen: its requirements and its repositories, with room for
// the details that do not fit in the sidebar. The requirements that were put aside are listed
// apart, below the others, with the way back.
import { memo } from "react";
import { ArchiveRestore, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NodeInfo, Project, Repo, Requirement } from "@/lib/api";
import { navigate } from "@/state/route";
import { sameList, useSelected } from "@/state/store";
import { ItemCard, MoreButton, MoreOnRightClick, repoMenu, requirementMenu, restoreRequirement } from "@/app/lifecycle";
import type { DialogKind } from "@/app/Sidebar";
import type { View } from "@/app/useView";

function repoState(repo: Repo): string {
  if (repo.kind === "local") return "本地仓库";
  if (repo.cloneStatus === "ready") return "已克隆到 Banyan 的数据目录";
  if (repo.cloneStatus === "pending") return "正在克隆…";
  return repo.cloneStatus === "error" ? `克隆失败：${repo.cloneError ?? "未知原因"}` : "等待克隆";
}

/** How many feature sessions a requirement has, how many run and how many wait for the person. */
interface Counts {
  features: number;
  running: number;
  waiting: number;
}
interface OverviewData {
  requirements: Requirement[];
  /** Their counts, in the same order (then, apart, those of the requirements that were put aside). */
  counts: Counts[];
  archived: Requirement[];
  archivedCounts: Counts[];
  repos: Repo[];
}
const countsOf = (nodes: NodeInfo[], requirementId: string): Counts => {
  const own = nodes.filter((n) => n.requirementId === requirementId);
  return {
    features: own.length - (own.some((n) => n.kind === "project") ? 1 : 0),
    running: own.filter((n) => n.status === "running").length,
    waiting: own.filter((n) => n.attention).length,
  };
};

export function Overview({ view, onDialog }: { view: View; onDialog: (dialog: DialogKind) => void }) {
  const project = view.project;
  const projectId = project?.id ?? null;
  // The project's requirements, repositories and counts, the same as before while none of them changed.
  const data = useSelected(
    (state): OverviewData => {
      const own = (state?.requirements ?? []).filter((r) => r.projectId === projectId);
      const nodes = state?.nodes ?? [];
      // A requirement that was put aside is not among the project's work any more; it is listed below.
      const requirements = own.filter((r) => !r.archivedAt);
      const archived = own.filter((r) => !!r.archivedAt);
      return {
        requirements,
        counts: requirements.map((r) => countsOf(nodes, r.id)),
        archived,
        archivedCounts: archived.map((r) => countsOf(nodes, r.id)),
        repos: (state?.repos ?? []).filter((r) => r.projectId === projectId),
      };
    },
    [projectId],
    (a, b) =>
      sameList(a.requirements, b.requirements) &&
      sameList(a.archived, b.archived) &&
      sameList(a.repos, b.repos) &&
      JSON.stringify(a.counts) === JSON.stringify(b.counts) &&
      JSON.stringify(a.archivedCounts) === JSON.stringify(b.archivedCounts),
  );
  if (!project) return null;
  return <OverviewBody data={data} project={project} onDialog={onDialog} />;
}

// Drawn again only when something on the page changed, not for every change in the workbench.
const OverviewBody = memo(function OverviewBody({ data, project, onDialog }: { data: OverviewData; project: Project; onDialog: (dialog: DialogKind) => void }) {
  const { requirements, archived, repos } = data;
  /** "3 个功能会话 · 1 个运行中" */
  const lineOf = ({ features, running, waiting }: Counts) => (
    <span className="mt-0.5 block text-[12px] text-muted-foreground tabular-nums">
      {features} 个功能会话
      {running ? ` · ${running} 个运行中` : ""}
      {waiting ? <span className="font-medium text-attention"> · {waiting} 个待处理</span> : ""}
    </span>
  );
  // A requirement opens on its tree: where its sessions are and how they are doing are seen from
  // there, and a session is entered from there.
  const open = (requirementId: string) => navigate({ projectId: project.id, requirementId, nodeId: null });

  return (
    <div className="absolute inset-0 z-10 overflow-y-auto bg-background" data-page="overview">
      <div className="mx-auto flex w-full max-w-[760px] flex-col px-8 py-9">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl leading-7 font-semibold tracking-tight">{project.name}</h1>
            <p className="mt-1 text-[12px] text-muted-foreground">
              项目级 Claude Code 的工作目录：<span className="font-mono text-[11px]" data-slot="project-dir">{project.dir}</span>
            </p>
          </div>
          <Button variant="outline" size="sm" data-action="edit-project" onClick={() => onDialog({ kind: "edit-project", id: project.id })}>
            <Pencil />
            编辑项目
          </Button>
        </div>

        <div className="mt-7 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">需求</h2>
          <Button variant="outline" size="sm" data-action="new-requirement" onClick={() => onDialog("requirement")}>
            <Plus />
            新建需求
          </Button>
        </div>
        {requirements.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">
            {archived.length ? "需求都已归档。新建一项，或从下面的已归档里恢复一项。" : "还没有需求。新建一项，然后开项目级 Claude Code，或选一个仓库开 Claude Code。"}
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {requirements.map((r, i) => (
              <li key={r.id}>
                <ItemCard menu={requirementMenu(r, onDialog)} label={`需求“${r.title}”的更多操作`} data-req={r.id} data-action="open-requirement" onClick={() => open(r.id)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{r.title}</span>
                    {lineOf(data.counts[i]!)}
                  </span>
                </ItemCard>
              </li>
            ))}
          </ul>
        )}

        {archived.length ? (
          <section className="mt-7" aria-label="已归档的需求" data-slot="archived-requirements">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold">
              已归档
              <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{archived.length}</span>
            </h2>
            <ul className="mt-2 flex flex-col gap-2">
              {archived.map((r, i) => (
                <li key={r.id}>
                  <ItemCard
                    menu={requirementMenu(r, onDialog)}
                    label={`需求“${r.title}”的更多操作`}
                    data-req={r.id}
                    data-archived="true"
                    data-action="open-requirement"
                    onClick={() => open(r.id)}
                    trailing={
                      <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-foreground" data-action="restore-requirement" onClick={() => void restoreRequirement(r.id)}>
                        <ArchiveRestore />
                        恢复
                      </Button>
                    }
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{r.title}</span>
                      {lineOf(data.archivedCounts[i]!)}
                    </span>
                  </ItemCard>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="mt-7 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">项目仓库</h2>
          <Button variant="outline" size="sm" data-action="add-repo" onClick={() => onDialog({ kind: "repo", repo: null })}>
            <Plus />
            添加仓库
          </Button>
        </div>
        {repos.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">还没有仓库。可以登记本地路径或 Git 地址，并备注用途。</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {repos.map((repo) => (
              <MoreOnRightClick key={repo.id} items={repoMenu(repo, onDialog)}>
              <li className="pcard items-start!" data-slot="item" data-repo={repo.id}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[14px] font-medium">{repo.name}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{repo.kind === "local" ? "本地路径" : "Git 地址"}</span>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[12px] text-secondary-foreground" title={repo.location}>
                    {repo.location}
                  </p>
                  {repo.note ? <p className="mt-0.5 text-[12px] text-muted-foreground">{repo.note}</p> : null}
                  {repo.kind === "git" ? <p className={`mt-0.5 text-[12px] ${repo.cloneStatus === "error" ? "font-medium text-attention" : "text-muted-foreground"}`}>{repoState(repo)}</p> : null}
                </div>
                <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-foreground" data-action="edit-repo" onClick={() => onDialog({ kind: "repo", repo })}>
                  <Pencil />
                  编辑
                </Button>
                <MoreButton label={`仓库“${repo.name}”的更多操作`} items={repoMenu(repo, onDialog)} />
              </li>
              </MoreOnRightClick>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});
