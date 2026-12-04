// A project without a requirement chosen: its requirements and its repositories, with room for
// the details that do not fit in the sidebar.
import { ChevronRight, Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Repo } from "@/lib/api";
import { navigate } from "@/state/route";
import { useStateValue } from "@/state/store";
import type { DialogKind } from "@/app/Sidebar";
import type { View } from "@/app/useView";

function repoState(repo: Repo): string {
  if (repo.kind === "local") return "本地仓库";
  if (repo.cloneStatus === "ready") return "已克隆到 Banyan 的数据目录";
  if (repo.cloneStatus === "pending") return "正在克隆…";
  return repo.cloneStatus === "error" ? `克隆失败：${repo.cloneError ?? "未知原因"}` : "等待克隆";
}

export function Overview({ view, onDialog }: { view: View; onDialog: (dialog: DialogKind) => void }) {
  const state = useStateValue();
  const { project } = view;
  const requirements = (state?.requirements ?? []).filter((r) => r.projectId === project?.id);
  const repos = (state?.repos ?? []).filter((r) => r.projectId === project?.id);
  if (!project) return null;

  return (
    <div className="absolute inset-0 z-10 overflow-y-auto bg-background" data-page="overview">
      <div className="mx-auto flex w-full max-w-[760px] flex-col px-8 py-9">
        <h1 className="text-xl leading-7 font-semibold tracking-tight">{project.name}</h1>
        <p className="mt-1 text-[12px] text-muted-foreground">
          项目级 Claude Code 的工作目录：<span className="font-mono text-[11px]">{project.dir}</span>
        </p>

        <div className="mt-7 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">需求</h2>
          <Button variant="outline" size="sm" data-action="new-requirement" onClick={() => onDialog("requirement")}>
            <Plus />
            新建需求
          </Button>
        </div>
        {requirements.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">还没有需求。新建一项，然后开项目级 Claude Code，或选一个仓库开 Claude Code。</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {requirements.map((r) => {
              const nodes = (state?.nodes ?? []).filter((n) => n.requirementId === r.id);
              const features = nodes.length - (nodes.some((n) => n.kind === "project") ? 1 : 0);
              const running = nodes.filter((n) => n.status === "running").length;
              const waiting = nodes.filter((n) => n.attention).length;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    data-req={r.id}
                    data-action="open-requirement"
                    onClick={() => {
                      const last = nodes.find((n) => n.kind === "project") ?? nodes[0];
                      navigate({ projectId: project.id, requirementId: r.id, nodeId: last?.id ?? null });
                    }}
                    className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{r.title}</span>
                      <span className="mt-0.5 block text-[12px] text-muted-foreground tabular-nums">
                        {features} 个功能会话
                        {running ? ` · ${running} 个运行中` : ""}
                        {waiting ? <span className="font-medium text-attention"> · {waiting} 个待处理</span> : ""}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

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
              <li key={repo.id} className="flex items-start gap-3 rounded-lg border border-border bg-card px-4 py-3" data-repo={repo.id}>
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
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
