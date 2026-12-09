// The sidebar: the projects, and under the chosen one its overview, its requirements, its
// repositories and the requirements that were put aside. Two levels at most. It shows where
// things are and what is going on; nothing here needs reading in detail.
//
// Each row opens what it names. A click on the row of another project opens that project; a
// click on the row of the project the person is in folds what is under it, and a further click
// shows it again (state/sidebar.ts). The screen does not change when it is folded.
// At the end of a row sits a "more" button, there for the pointer and the keyboard and shown
// while the row is pointed at, with what can be done to the project, the requirement or the
// repository; right-clicking the row opens the same menu (app/lifecycle.tsx).
import { memo, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Archive, ChevronDown, ChevronRight, FolderGit2, GitBranch, LayoutGrid, Plus } from "lucide-react";
import { cn } from "cn";
import { StatusMark } from "@/components/StatusMark";
import type { NodeInfo, Project, Repo, Requirement } from "@/lib/api";
import { statusOf, type Tone } from "@/lib/status";
import { navigate } from "@/state/route";
import { setFoldedProject, useFoldedProject } from "@/state/sidebar";
import { sameList, useSelected } from "@/state/store";
import { MoreButton, MoreOnRightClick, projectMenu, repoMenu, requirementMenu, type MenuItem } from "@/app/lifecycle";
import type { View } from "@/app/useView";

/** What the page asks: a new project, requirement, feature or repository, or one of the dialogs
 *  of the life cycle about the thing with that id (app/lifecycle.tsx). */
export type DialogKind =
  | "project"
  | "requirement"
  | "feature"
  | { kind: "repo"; repo: Repo | null }
  | { kind: "edit-project" | "delete-project" | "edit-requirement" | "archive-requirement" | "delete-requirement" | "rename-feature" | "delete-feature" | "delete-repo"; id: string };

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

/** A row: a button that opens what it names, and, when there is something to do to it, at its end
 *  the menu of that. A row without a menu only opens. */
function Row({ selected, menu, more, children, ...button }: { selected?: boolean; menu?: MenuItem[]; more: string; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const row = (
    <div className="row" data-slot="item" data-selected={selected}>
      <button type="button" {...button} className="row-main">
        {children}
      </button>
      {menu ? <MoreButton label={more} items={menu} /> : null}
    </div>
  );
  return menu ? <MoreOnRightClick items={menu}>{row}</MoreOnRightClick> : row;
}

interface SidebarData {
  projects: Project[];
  /** Of the project the person is in: its requirements, and for each of them (in the same order) the strongest signal of its sessions. */
  own: Requirement[];
  repos: Repo[];
  signals: { tone: Tone; waiting: number }[];
}
const NONE: never[] = [];

export function Sidebar({ view, onDialog, width }: { view: View; onDialog: (d: DialogKind) => void; width: number }) {
  const projectId = view.project?.id ?? null;
  const folded = useFoldedProject();
  // Only what the sidebar shows, and the same values as before while nothing of them changed: its
  // rows are not drawn again for a change somewhere else in the workbench.
  const data = useSelected(
    (state) => {
      const own = (state?.requirements ?? []).filter((r) => r.projectId === projectId);
      const nodes = state?.nodes ?? [];
      return {
        projects: state?.projects ?? NONE,
        own,
        repos: (state?.repos ?? []).filter((r) => r.projectId === projectId),
        signals: own.map((r) => signalOf(nodes.filter((n) => n.requirementId === r.id))),
      };
    },
    [projectId],
    (a, b) =>
      sameList(a.projects, b.projects) &&
      sameList(a.own, b.own) &&
      sameList(a.repos, b.repos) &&
      (a.signals === b.signals || (a.signals.length === b.signals.length && a.signals.every((x, i) => x.tone === b.signals[i]!.tone && x.waiting === b.signals[i]!.waiting))),
  );
  return <SidebarBody data={data} projectId={projectId} activeRequirement={view.requirement?.id ?? null} folded={folded} onDialog={onDialog} width={width} />;
}

const SidebarBody = memo(function SidebarBody({
  data,
  projectId,
  activeRequirement,
  folded,
  onDialog,
  width,
}: {
  data: SidebarData;
  projectId: string | null;
  activeRequirement: string | null;
  folded: string | null;
  onDialog: (d: DialogKind) => void;
  width: number;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const { projects, own, repos, signals } = data;
  // A requirement that was put aside leaves the list; it is kept under "已归档" further down.
  const requirements = own.filter((r) => !r.archivedAt);
  const archived = own.filter((r) => !!r.archivedAt);

  const requirementRow = (r: Requirement) => {
    const signal = signals[own.indexOf(r)]!;
    const active = r.id === activeRequirement;
    // A requirement opens on its tree: where its sessions are and how they are doing are seen from
    // there, and a session is entered from there.
    return (
      <Row
        key={r.id}
        selected={active}
        menu={requirementMenu(r, onDialog)}
        more={`需求“${r.title}”的更多操作`}
        data-req={r.id}
        data-action="open-requirement"
        title={r.title}
        onClick={() => navigate({ projectId, requirementId: r.id, nodeId: null })}
      >
        <StatusMark tone={signal.tone} />
        <span className="min-w-0 flex-1 truncate">{r.title}</span>
        {signal.waiting ? <span className="text-[11px] font-medium text-attention tabular-nums">{signal.waiting}</span> : null}
        {active ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      </Row>
    );
  };

  return (
    <nav aria-label="项目" style={{ width }} className="flex shrink-0 flex-col gap-px overflow-y-auto bg-window p-2 select-none" data-slot="sidebar">
      <Label onAdd={() => onDialog("project")} action="new-project">项目</Label>
      {projects.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有项目</p> : null}
      {projects.map((p) => {
        const selected = p.id === projectId;
        // What is under a project shows while it is the one the person is in and they have not folded
        // it by clicking its row again.
        const open = selected && folded !== p.id;
        return (
          <div key={p.id} className="flex flex-col gap-px">
            <Row
              selected={selected}
              menu={projectMenu(p, onDialog)}
              more={`项目“${p.name}”的更多操作`}
              data-project={p.id}
              data-action={open ? "collapse-project" : "expand-project"}
              aria-expanded={open}
              title={p.name}
              onClick={() => {
                // The project the person is in is folded and shown again by its row; nothing else
                // changes. Any other project is opened by the click.
                if (selected) setFoldedProject(open ? p.id : null);
                else navigate({ projectId: p.id, requirementId: null, nodeId: null });
              }}
            >
              <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
              <span className={selected ? "min-w-0 flex-1 truncate font-semibold" : "min-w-0 flex-1 truncate"}>{p.name}</span>
              {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
            </Row>
            {open ? (
              <div className="ml-[13px] flex flex-col gap-px border-l border-window-border pl-1.5">
                <Row
                  selected={!activeRequirement}
                  more="概览"
                  data-action="open-overview"
                  onClick={() => navigate({ projectId: p.id, requirementId: null, nodeId: null })}
                >
                  <LayoutGrid className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">概览</span>
                </Row>
                <Label action="new-requirement" onAdd={() => onDialog("requirement")}>需求</Label>
                {requirements.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有需求</p> : null}
                {requirements.map(requirementRow)}
                <Label action="add-repo" onAdd={() => onDialog({ kind: "repo", repo: null })}>项目仓库</Label>
                {repos.length === 0 ? <p className="px-2 py-1 text-[12px] text-muted-foreground">还没有仓库</p> : null}
                {repos.map((repo) => (
                  <Row
                    key={repo.id}
                    menu={repoMenu(repo, onDialog)}
                    more={`仓库“${repo.name}”的更多操作`}
                    data-repo={repo.id}
                    data-action="edit-repo"
                    title={[repo.location, repo.note].filter(Boolean).join("\n")}
                    onClick={() => onDialog({ kind: "repo", repo })}
                  >
                    <GitBranch className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{repo.name}</span>
                    <span className={repo.cloneStatus === "error" ? "shrink-0 text-[11px] text-attention" : "shrink-0 text-[11px] text-muted-foreground"}>{CLONE_LABEL[repo.cloneStatus]}</span>
                  </Row>
                ))}
                {/* Requirements that were put aside, closed until asked for: out of the way, not gone. */}
                {archived.length ? (
                  <>
                    <button type="button" className="row" data-slot="item" data-action="toggle-archive" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
                      <span className="row-main">
                        <Archive className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">已归档</span>
                        <span className="text-[11px] text-muted-foreground tabular-nums" data-slot="archived-count">{archived.length}</span>
                      </span>
                      <ChevronRight className={cn("ml-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", showArchived && "rotate-90")} />
                    </button>
                    {showArchived ? <div className="flex flex-col gap-px" data-slot="archived">{archived.map(requirementRow)}</div> : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
});
