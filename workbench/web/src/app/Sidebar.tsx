// The sidebar: the projects, and under the chosen one its requirements and repositories. Two
// levels at most. It shows where things are and what is going on; nothing here needs reading
// in detail.
import { ChevronDown, ChevronRight, FolderGit2, GitBranch, LayoutGrid, Plus } from "lucide-react";
import { StatusMark } from "@/components/StatusMark";
import type { NodeInfo, Repo } from "@/lib/api";
import { statusOf, type Tone } from "@/lib/status";
import { navigate } from "@/state/route";
import { getTabs } from "@/state/tabs";
import { useStateValue } from "@/state/store";
import type { View } from "@/app/useView";

export type DialogKind = "project" | "requirement" | "feature" | { kind: "repo"; repo: Repo | null };

const CLONE_LABEL: Record<Repo["cloneStatus"], string> = { none: "", pending: "克隆中", ready: "", error: "克隆失败" };

/** The strongest signal among a requirement's sessions: blocked on the person, busy, then news. */
function signalOf(nodes: NodeInfo[]): { tone: Tone; waiting: number } {
  const tones = nodes.map((n) => statusOf(n).tone);
  const waiting = nodes.filter((n) => n.attention).length;
  if (tones.includes("attention")) return { tone: "attention", waiting };
  if (tones.includes("working")) return { tone: "working", waiting };
  if (tones.includes("unread")) return { tone: "unread", waiting };
  return { tone: "off", waiting };
}

function AddButton({ label, action, onClick }: { label: string; action: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-action={action}
      onClick={onClick}
      className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
    >
      <Plus className="size-3.5" />
    </button>
  );
}

function Label({ children, action, onAdd }: { children: string; action?: string; onAdd?: () => void }) {
  return (
    <div className="section-title flex items-center justify-between pr-0.5">
      <span>{children}</span>
      {onAdd ? <AddButton label={children} action={action ?? "add"} onClick={onAdd} /> : null}
    </div>
  );
}

export function Sidebar({ view, onDialog, width }: { view: View; onDialog: (d: DialogKind) => void; width: number }) {
  const state = useStateValue();
  const { project, requirement } = view;
  const projects = state?.projects ?? [];
  const requirements = (state?.requirements ?? []).filter((r) => r.projectId === project?.id);
  const repos = (state?.repos ?? []).filter((r) => r.projectId === project?.id);

  const openRequirement = (requirementId: string, projectId: string) => {
    const own = (state?.nodes ?? []).filter((n) => n.requirementId === requirementId);
    const entry = own.find((n) => n.kind === "project") ?? own[0];
    const lastOpen = getTabs(requirementId).map((id) => own.find((n) => n.id === id)).find(Boolean);
    navigate({ projectId, requirementId, nodeId: (lastOpen ?? entry)?.id ?? null });
  };

  return (
    <nav aria-label="项目" style={{ width }} className="flex shrink-0 flex-col gap-px overflow-y-auto bg-window p-2 select-none" data-slot="sidebar">
      <Label onAdd={() => onDialog("project")} action="new-project">项目</Label>
      {projects.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有项目</p> : null}
      {projects.map((p) => {
        const selected = p.id === project?.id;
        return (
          <div key={p.id} className="flex flex-col gap-px">
            <button
              type="button"
              className="row"
              data-selected={selected}
              data-project={p.id}
              data-action={selected ? "collapse-project" : "open-project"}
              aria-expanded={selected}
              title={p.name}
              onClick={() => navigate({ projectId: p.id, requirementId: null, nodeId: null })}
            >
              <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
              <span className={selected ? "min-w-0 flex-1 truncate font-semibold" : "min-w-0 flex-1 truncate"}>{p.name}</span>
              {selected ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : null}
            </button>
            {selected ? (
              <div className="ml-[13px] flex flex-col gap-px border-l border-window-border pl-1.5">
                <button
                  type="button"
                  className="row"
                  data-selected={!requirement}
                  data-action="open-overview"
                  onClick={() => navigate({ projectId: p.id, requirementId: null, nodeId: null })}
                >
                  <LayoutGrid className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">概览</span>
                </button>
                <Label action="new-requirement" onAdd={() => onDialog("requirement")}>需求</Label>
                {requirements.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有需求</p> : null}
                {requirements.map((r) => {
                  const signal = signalOf((state?.nodes ?? []).filter((n) => n.requirementId === r.id));
                  const active = r.id === requirement?.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      className="row"
                      data-selected={active}
                      data-req={r.id}
                      data-action="open-requirement"
                      title={r.title}
                      onClick={() => openRequirement(r.id, p.id)}
                    >
                      <StatusMark tone={signal.tone} />
                      <span className="min-w-0 flex-1 truncate">{r.title}</span>
                      {signal.waiting ? <span className="text-[11px] font-medium text-attention tabular-nums">{signal.waiting}</span> : null}
                      {active ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
                    </button>
                  );
                })}
                <Label action="add-repo" onAdd={() => onDialog({ kind: "repo", repo: null })}>项目仓库</Label>
                {repos.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有仓库</p> : null}
                {repos.map((repo) => (
                  <button
                    key={repo.id}
                    type="button"
                    className="row"
                    data-repo={repo.id}
                    data-action="edit-repo"
                    title={[repo.location, repo.note].filter(Boolean).join("\n")}
                    onClick={() => onDialog({ kind: "repo", repo })}
                  >
                    <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{repo.name}</span>
                    <span className={repo.cloneStatus === "error" ? "shrink-0 text-[11px] text-attention" : "shrink-0 text-[11px] text-muted-foreground"}>{CLONE_LABEL[repo.cloneStatus]}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}
