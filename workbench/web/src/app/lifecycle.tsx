// The life cycle of what the person created, on the page: renaming a project, a requirement or a
// feature; putting a requirement aside and taking it back; deleting a feature, a repository, a
// requirement or a project; and the "more" menus of the sidebar's rows, of the tree's cards and of
// the project's pages, where these are reached.
//
// Two rules run through all of it. Nothing leaves while a session in it runs without the person
// saying so: the confirmation names the sessions that run and ends them first. And taking
// something out of the workbench removes records, never directories: before confirming, the
// person sees where the worktrees, branches and commits stay.
import { Fragment, useEffect, useState, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { Archive, ArchiveRestore, ChevronRight, Copy, EllipsisVertical, FolderMinus, FolderX, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";
import { api, request, type Feature, type NodeInfo, type Project, type Requirement, type Repo, type State } from "@/lib/api";
import { backFromDialog, backToTerminal, rememberOpener } from "@/app/focus";
import { copyText } from "@/app/actions";
import { Field, Form, useSubmit, waitFor } from "@/app/dialogs";
import type { DialogKind } from "@/app/Sidebar";
import { getRoute, navigate } from "@/state/route";
import { getWorkbench, useStateValue } from "@/state/store";

interface Open {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}
type OpenDialog = (dialog: DialogKind) => void;

export interface MenuItem {
  label: string;
  /** The page's marker, for an automated browser driver. */
  action: string;
  icon?: ReactNode;
  /** Grouped at the end and drawn in the colour of what cannot be taken back. */
  destructive?: boolean;
  disabled?: boolean;
  title?: string;
  onSelect: () => void;
}

// ---- the menus ----

export const projectMenu = (project: Project, open: OpenDialog): MenuItem[] => [
  { label: "编辑项目…", action: "edit-project", icon: <Pencil />, onSelect: () => open({ kind: "edit-project", id: project.id }) },
  { label: "删除项目…", action: "delete-project", icon: <Trash2 />, destructive: true, onSelect: () => open({ kind: "delete-project", id: project.id }) },
];

/** A requirement that is put aside can be edited, taken back and deleted; one in the list can also be put aside. */
export const requirementMenu = (requirement: Requirement, open: OpenDialog): MenuItem[] => [
  { label: "编辑需求…", action: "edit-requirement", icon: <Pencil />, onSelect: () => open({ kind: "edit-requirement", id: requirement.id }) },
  requirement.archivedAt
    ? { label: "恢复到需求列表", action: "restore-requirement", icon: <ArchiveRestore />, onSelect: () => void restoreRequirement(requirement.id) }
    : { label: "归档", action: "archive-requirement", icon: <Archive />, onSelect: () => archiveRequirement(requirement, open) },
  { label: "删除需求…", action: "delete-requirement", icon: <Trash2 />, destructive: true, onSelect: () => open({ kind: "delete-requirement", id: requirement.id }) },
];

export const repoMenu = (repo: Repo, open: OpenDialog): MenuItem[] => [
  { label: "编辑仓库…", action: "edit-repo", icon: <Pencil />, onSelect: () => open({ kind: "repo", repo }) },
  { label: "移除仓库…", action: "delete-repo", icon: <FolderMinus />, destructive: true, onSelect: () => open({ kind: "delete-repo", id: repo.id }) },
];

/** What can be done to a feature, reached from its card in the tree. The branch keeps its name when the feature is renamed. */
export const featureMenu = (feature: Feature, open: OpenDialog): MenuItem[] => [
  { label: "改名…", action: "rename-feature", icon: <Pencil />, onSelect: () => open({ kind: "rename-feature", id: feature.id }) },
  { label: "移除功能…", action: "remove-feature", icon: <FolderX />, destructive: true, onSelect: () => open({ kind: "delete-feature", id: feature.id }) },
];

/** What a menu was opened from: the button of a "more" menu, or the row or card that was right-clicked. */
function openerOf(event: Event, inContextMenu: boolean): HTMLElement | null {
  // Of a row or a card that was right-clicked, the part that takes the keyboard: its button, or the card itself.
  if (inContextMenu) {
    const thing = document.querySelector<HTMLElement>('[data-slot="context-menu-trigger"][data-state="open"]');
    return (thing && (thing.querySelector<HTMLElement>(".row-main, .pcard-main") ?? thing)) || null;
  }
  const content = event.target instanceof Element ? event.target.closest('[role="menu"]') : null;
  return (content && document.querySelector<HTMLElement>(`[aria-controls="${content.id}"]`)) || null;
}

/** The items of a menu: the ones that cannot be taken back come last, behind a line. */
export function MenuItems({ items, inContextMenu = false }: { items: MenuItem[]; inContextMenu?: boolean }) {
  let atTheEnd = false;
  return (
    <>
      {items.map((item, i) => {
        const line = !!item.destructive && !atTheEnd && i > 0;
        atTheEnd ||= !!item.destructive;
        // When an item opens a dialog, what the menu was opened from gets the keyboard back when
        // that dialog closes (app/focus.ts); an item that opens none leaves nothing to go back to.
        const props = {
          variant: item.destructive ? ("destructive" as const) : ("default" as const),
          "data-action": item.action,
          disabled: item.disabled,
          title: item.title,
          onSelect: (event: Event) => {
            rememberOpener(openerOf(event, inContextMenu));
            item.onSelect();
            requestAnimationFrame(() => {
              if (!document.querySelector("[role=dialog], [role=alertdialog]")) rememberOpener(null);
            });
          },
        };
        return (
          <Fragment key={item.action}>
            {line ? inContextMenu ? <ContextMenuSeparator /> : <DropdownMenuSeparator /> : null}
            {inContextMenu ? (
              <ContextMenuItem {...props}>
                {item.icon}
                {item.label}
              </ContextMenuItem>
            ) : (
              <DropdownMenuItem {...props}>
                {item.icon}
                {item.label}
              </DropdownMenuItem>
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** The "more" button at the end of a row or in the corner of a card. In a row it shows while the row is pointed at (index.css). */
export function MoreButton({ label, items, action = "row-more", className }: { label: string; items: MenuItem[]; action?: string; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          data-action={action}
          className={cn("more-button", className)}
          // What is chosen here is done to the thing the row or card names, not to the row or card.
          onClick={(e) => e.stopPropagation()}
          // Enter on this button opens the menu; the card around it must not take it as "open the session".
          onKeyDown={(e) => e.stopPropagation()}
        >
          <EllipsisVertical />
        </button>
      </DropdownMenuTrigger>
      {/* The menu is drawn elsewhere, but in React it is inside whatever holds the button, and a
          card opens its session on a click and on Enter: a click or a key of the menu stops here. */}
      <DropdownMenuContent align="end" sideOffset={4} className="w-48" onCloseAutoFocus={backToTerminal} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <MenuItems items={items} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The same menu when the row or card is right-clicked. */
export function MoreOnRightClick({ items, children }: { items: MenuItem[]; children: ReactElement }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48" onCloseAutoFocus={backToTerminal}>
        <MenuItems items={items} inContextMenu />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A card of the project's pages (the overview, the list of projects): it opens what it names, and carries the menu of what can be done to it. */
export function ItemCard({ menu, label, trailing, children, ...button }: { menu: MenuItem[]; label: string; /** Instead of the arrow at the end: what the card offers besides opening. */ trailing?: ReactNode; children: ReactNode } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className">) {
  return (
    <MoreOnRightClick items={menu}>
      <div className="pcard" data-slot="item">
        <button type="button" {...button} className="pcard-main">
          {children}
        </button>
        <MoreButton label={label} items={menu} />
        {trailing ?? <ChevronRight className="ml-0.5 size-4 shrink-0 text-muted-foreground" />}
      </div>
    </MoreOnRightClick>
  );
}

// ---- what still runs, and ending it ----

const isRunning = (n: NodeInfo) => n.status === "running" || n.status === "unverified";

/** The sessions of these requirements that still run, as the workbench reports them now. */
export function runningIn(state: State | null, requirementIds: (string | null | undefined)[]): NodeInfo[] {
  if (!state) return [];
  const own = new Set(requirementIds.filter((id): id is string => !!id));
  return state.nodes.filter((n) => own.has(n.requirementId) && isRunning(n));
}

/** Ends these sessions, as "结束会话" does, and waits until the workbench reports them ended. One
 *  that this workbench does not hold is marked ended instead; no signal is sent to it. */
async function endSessions(nodes: NodeInfo[]): Promise<void> {
  // What ended or left meanwhile, while the dialog was open, is left alone.
  const still = new Set((getWorkbench().state?.nodes ?? []).filter(isRunning).map((n) => n.id));
  for (const n of nodes) {
    if (!still.has(n.id)) continue;
    if (n.status === "unverified") await api(`/api/nodes/${n.id}/release`, {});
    else await api(`/api/nodes/${n.id}/stop`, { method: "terminate" });
  }
  const ids = new Set(nodes.map((n) => n.id));
  try {
    await waitFor((s) => s.nodes.every((n) => !ids.has(n.id) || !isRunning(n)), 300);
  } catch {
    // Nothing was taken out yet: that comes after. Say what to do, since starting the page again would not help.
    const names = (getWorkbench().state?.nodes ?? []).filter((n) => ids.has(n.id) && isRunning(n)).map((n) => `“${n.name}”`).join("、");
    throw new Error(`${names || "有会话"}收到结束的请求后 15 秒内没有结束，所以什么都没有移除。可以稍后再试，或先在那个会话里点“结束会话”。`);
  }
}

// ---- putting a requirement aside, and taking it back ----

const titleOf = (requirementId: string) => getWorkbench().state?.requirements.find((r) => r.id === requirementId)?.title ?? "";

async function putAside(requirementId: string): Promise<void> {
  await api(`/api/requirements/${requirementId}/archive`, {});
  await waitFor((s) => !!s.requirements.find((r) => r.id === requirementId)?.archivedAt);
}

function putAsideDone(requirementId: string): void {
  const route = getRoute();
  const projectId = getWorkbench().state?.requirements.find((r) => r.id === requirementId)?.projectId ?? route.projectId;
  // A requirement that was put aside leaves the screen: the project's page follows. Its tree and
  // records stay in the workbench, and it can be opened again from the archive.
  if (route.requirementId === requirementId) navigate({ projectId, requirementId: null, nodeId: null });
  toast(`已归档“${titleOf(requirementId)}”`, { action: { label: "恢复", onClick: () => void restoreRequirement(requirementId) }, duration: 10_000 });
}

/** From a menu: at once when nothing runs in the requirement. Otherwise the person confirms first,
 *  and the sessions in it are ended before it is put aside. */
export function archiveRequirement(requirement: Requirement, open: OpenDialog): void {
  if (runningIn(getWorkbench().state, [requirement.id]).length) return open({ kind: "archive-requirement", id: requirement.id });
  void putAside(requirement.id)
    .then(() => putAsideDone(requirement.id))
    .catch((e: Error) => toast.error("没能归档", { description: e.message }));
}

export async function restoreRequirement(requirementId: string): Promise<void> {
  try {
    await api(`/api/requirements/${requirementId}/unarchive`, {});
    await waitFor((s) => !s.requirements.find((r) => r.id === requirementId)?.archivedAt);
    toast(`已恢复“${titleOf(requirementId)}”`);
  } catch (e) {
    toast.error("没能恢复需求", { description: (e as Error).message });
  }
}

// ---- the dialogs ----

/** Asks before something is taken out of the workbench, or put aside while a session in it runs.
 *  It says what leaves, what stays and what still runs. When it fails it stays, with the reason. */
function Ask({
  open,
  onOpenChange,
  kind,
  title,
  confirmLabel,
  disabled,
  summary,
  details,
  onConfirm,
}: Open & { kind: string; title: string; confirmLabel: string; disabled?: boolean; summary: ReactNode; details?: ReactNode; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setBusy(false);
      setError(null);
    }
  }, [open]);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      {/* As wide as a form, so that a list of worktrees fits a line each. */}
      <AlertDialogContent data-kind={kind} className="sm:max-w-md!" onCloseAutoFocus={backFromDialog}>
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="text-[15px]">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] leading-5">{summary}</AlertDialogDescription>
        </AlertDialogHeader>
        {/* A grid column is as wide as its widest unbreakable content unless the item may shrink:
            the list truncates instead of pushing the buttons out of the dialog. */}
        {details ? <div className="min-w-0 text-[13px] leading-5 text-muted-foreground">{details}</div> : null}
        {error ? (
          <p role="alert" className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          {/* The dialog closes when the workbench has done it, not when the button is clicked. */}
          <AlertDialogAction
            variant="destructive"
            data-action="confirm"
            disabled={busy || disabled}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {busy ? "正在处理…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The sessions that still run, named: the person sees what confirming ends. */
function Running({ nodes }: { nodes: NodeInfo[] }) {
  if (!nodes.length) return null;
  const names = nodes.map((n) => `“${n.name}”`);
  const listed = names.length > 3 ? `${names.slice(0, 3).join("、")}等 ${names.length} 个会话` : names.join("、");
  return (
    <p className="mt-2 font-medium text-attention" data-slot="running">
      {nodes.length === 1 ? `${listed}还在运行` : `还在运行：${listed}`}。确认后会先结束{nodes.length === 1 ? "它" : "它们"}
      {nodes.some((n) => n.status === "unverified") ? "；运行待核实的会话只标记为已结束，不发信号" : ""}。
    </p>
  );
}

/** The worktrees that stay on disk, and where, so that the work can be found again. */
function Kept({ features }: { features: Feature[] }) {
  if (!features.length) return null;
  return (
    <div className="mt-2" data-slot="kept">
      <p>worktree、分支和提交都留在原处：</p>
      <ul className="mt-1 max-h-36 overflow-y-auto rounded-md bg-muted/60 p-1" data-slot="kept-list">
        {features.map((f) => {
          const pending = (f.worktree?.staged ?? 0) + (f.worktree?.unstaged ?? 0) + (f.worktree?.untracked ?? 0);
          return (
            <li key={f.id} className="flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[12px]" data-feature={f.id}>
              <span className="min-w-0 flex-1 truncate">
                <span className="font-medium text-popover-foreground">{f.title}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {f.branch}
                  {!f.worktree ? " · 目录不存在" : pending ? ` · 未提交 ${pending} 个文件` : " · 没有未提交的改动"}
                </span>
              </span>
              <Button variant="ghost" size="icon-xs" aria-label={`复制“${f.title}”的目录`} title={f.path} disabled={!f.worktree} className="-mr-1 text-muted-foreground hover:text-foreground" onClick={() => void copyText(f.path, "目录")}>
                <Copy />
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** "2 个需求、3 个功能", leaving out what there is none of. */
const counts = (parts: [number, string][]) =>
  parts
    .filter(([n]) => n)
    .map(([n, what]) => `${n} 个${what}`)
    .join("、");

// ---- the forms: a new name, another place ----

/** The project's name, and the directory that sessions created from now on work in. */
export function EditProjectDialog({ projectId, open, onOpenChange }: Open & { projectId: string | null }) {
  const project = useStateValue()?.projects.find((p) => p.id === projectId) ?? null;
  const [name, setName] = useState("");
  const [dir, setDir] = useState("");
  useEffect(() => {
    if (open && project) {
      setName(project.name);
      setDir(project.dir);
    }
  }, [open, project?.id]);
  const form = useSubmit(
    async () => {
      if (!project) throw new Error("这个项目已经不在了");
      const { project: saved } = await request<{ project: Project }>("PATCH", `/api/projects/${project.id}`, { name: name.trim(), dir: dir.trim() || project.dir });
      await waitFor((s) => {
        const p = s.projects.find((x) => x.id === project.id);
        return p?.name === saved.name && p.dir === saved.dir;
      });
    },
    () => onOpenChange(false),
  );
  return (
    <Form open={open && !!project} onOpenChange={onOpenChange} title="编辑项目" description="名称随时可以改。" submitLabel="保存" form={form}>
      <Field label="名称" htmlFor="project-name">
        <Input id="project-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
      </Field>
      <Field label="目录" htmlFor="project-dir" hint="项目级 Claude Code 的工作目录。改了只影响之后新建的会话，已有的会话留在原来的目录。">
        <Input id="project-dir" value={dir} onChange={(e) => setDir(e.target.value)} spellCheck={false} className="font-mono text-[13px]" />
      </Field>
    </Form>
  );
}

/** The requirement's title and description. */
export function EditRequirementDialog({ requirementId, open, onOpenChange }: Open & { requirementId: string | null }) {
  const requirement = useStateValue()?.requirements.find((r) => r.id === requirementId) ?? null;
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  useEffect(() => {
    if (open && requirement) {
      setTitle(requirement.title);
      setBrief(requirement.brief);
    }
  }, [open, requirement?.id]);
  const form = useSubmit(
    async () => {
      if (!requirement) throw new Error("这个需求已经不在了");
      const { requirement: saved } = await request<{ requirement: Requirement }>("PATCH", `/api/requirements/${requirement.id}`, { title: title.trim(), brief: brief.trim() });
      await waitFor((s) => s.requirements.find((r) => r.id === requirement.id)?.title === saved.title && s.requirements.find((r) => r.id === requirement.id)?.brief === saved.brief);
    },
    () => onOpenChange(false),
  );
  return (
    <Form open={open && !!requirement} onOpenChange={onOpenChange} title="编辑需求" description="名称和说明随时可以改。" submitLabel="保存" form={form}>
      <Field label="名称" htmlFor="requirement-title">
        <Input id="requirement-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
      </Field>
      <Field label="说明" htmlFor="requirement-brief" hint="背景、约束或目标，留给你自己和 Claude Code 看。">
        <Textarea id="requirement-brief" value={brief} onChange={(e) => setBrief(e.target.value)} rows={4} maxLength={4000} className="min-h-20 text-[13px]" />
      </Field>
    </Form>
  );
}

/** The feature's new name; its session takes it, its branch keeps the one it was given. */
export function RenameFeatureDialog({ featureId, open, onOpenChange }: Open & { featureId: string | null }) {
  const feature = useStateValue()?.features.find((f) => f.id === featureId) ?? null;
  const [title, setTitle] = useState("");
  useEffect(() => {
    if (open && feature) setTitle(feature.title);
  }, [open, feature?.id]);
  const form = useSubmit(
    async () => {
      if (!feature) throw new Error("这个功能已经不在了");
      const { feature: saved } = await request<{ feature: Feature }>("PATCH", `/api/features/${feature.id}`, { title: title.trim() });
      await waitFor((s) => s.features.find((f) => f.id === feature.id)?.title === saved.title);
    },
    () => onOpenChange(false),
  );
  return (
    <Form open={open && !!feature} onOpenChange={onOpenChange} title="功能改名" description={feature ? `会话跟着改名；分支 ${feature.branch} 不变。` : ""} submitLabel="保存" form={form}>
      <Field label="功能名称" htmlFor="feature-title">
        <Input id="feature-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
      </Field>
    </Form>
  );
}

// ---- the confirmations ----

/** Only reached while a session in the requirement runs: without one, it is put aside at once. */
function ArchiveRequirementDialog({ requirementId, open, onOpenChange }: Open & { requirementId: string | null }) {
  const state = useStateValue();
  const requirement = state?.requirements.find((r) => r.id === requirementId) ?? null;
  const running = runningIn(state, [requirementId]);
  return (
    <Ask
      open={open && !!requirement}
      onOpenChange={onOpenChange}
      kind="archive-requirement"
      title={`归档需求“${requirement?.title ?? ""}”？`}
      confirmLabel="结束会话并归档"
      summary="它会从需求列表收进“已归档”。树、记录和 worktree 都保留，可以打开查看、继续会话，也可以恢复。"
      details={<Running nodes={running} />}
      onConfirm={async () => {
        await endSessions(running);
        await putAside(requirement!.id);
        onOpenChange(false);
        putAsideDone(requirement!.id);
      }}
    />
  );
}

function DeleteFeatureDialog({ featureId, open, onOpenChange }: Open & { featureId: string | null }) {
  const state = useStateValue();
  const feature = (state?.features ?? []).find((f) => f.id === featureId) ?? null;
  const node = (state?.nodes ?? []).find((n) => n.featureId === featureId) ?? null;
  const running = node && isRunning(node) ? [node] : [];
  return (
    <Ask
      open={open && !!feature}
      onOpenChange={onOpenChange}
      kind="delete-feature"
      title={`移除功能“${feature?.title ?? ""}”？`}
      confirmLabel={running.length ? "结束会话并移除" : "移除功能"}
      summary="这个功能和它的会话会从 Banyan 移除，无法撤销。worktree 之后可以用 git worktree remove 清理。"
      details={
        <>
          <Running nodes={running} />
          <Kept features={feature ? [feature] : []} />
        </>
      }
      onConfirm={async () => {
        await endSessions(running);
        await request("DELETE", `/api/features/${featureId}`);
        await waitFor((s) => !s.features.some((f) => f.id === featureId));
        onOpenChange(false);
        toast(`已移除“${feature?.title ?? ""}”`, { description: `worktree、分支和提交保留在 ${feature?.path ?? ""}`, duration: 8000 });
      }}
    />
  );
}

/** A repository leaves the project's list. Nothing on disk goes with it, except Banyan's own copy
 *  of a repository that was registered by its Git address. */
export function DeleteRepoDialog({ repoId, open, onOpenChange }: Open & { repoId: string | null }) {
  const state = useStateValue();
  const repo = (state?.repos ?? []).find((r) => r.id === repoId) ?? null;
  const inUse = (state?.features ?? []).filter((f) => f.repoId === repoId);
  return (
    <Ask
      open={open && !!repo}
      onOpenChange={onOpenChange}
      kind="delete-repo"
      title={`移除仓库“${repo?.name ?? ""}”？`}
      confirmLabel="移除仓库"
      disabled={inUse.length > 0}
      summary={repo?.kind === "git" ? "仓库的登记会从项目里移除，Banyan 为它克隆的副本一并删除。原来的仓库不受影响。" : "仓库的登记会从项目里移除，本地仓库本身不受影响。"}
      details={inUse.length ? <p className="font-medium text-attention">还有 {inUse.length} 个功能在用它：{inUse.map((f) => `“${f.title}”`).join("、")}。先移除这些功能，才能移除仓库。</p> : null}
      onConfirm={async () => {
        await request("DELETE", `/api/repos/${repoId}`);
        await waitFor((s) => !s.repos.some((r) => r.id === repoId));
        onOpenChange(false);
        toast(`已移除仓库“${repo?.name ?? ""}”`);
      }}
    />
  );
}

function DeleteRequirementDialog({ requirementId, open, onOpenChange }: Open & { requirementId: string | null }) {
  const state = useStateValue();
  const requirement = state?.requirements.find((r) => r.id === requirementId) ?? null;
  const features = (state?.features ?? []).filter((f) => f.requirementId === requirementId);
  const nodes = (state?.nodes ?? []).filter((n) => n.requirementId === requirementId);
  const running = runningIn(state, [requirementId]);
  const together = counts([
    [features.length, "功能"],
    [nodes.length, "会话"],
  ]);
  return (
    <Ask
      open={open && !!requirement}
      onOpenChange={onOpenChange}
      kind="delete-requirement"
      title={`删除需求“${requirement?.title ?? ""}”？`}
      confirmLabel={running.length ? "结束会话并删除" : "删除需求"}
      summary={<>需求会从 Banyan 移除，无法撤销。{together ? `一起移除的：${together}。` : ""}</>}
      details={
        <>
          <Running nodes={running} />
          <Kept features={features} />
        </>
      }
      onConfirm={async () => {
        await endSessions(running);
        await request("DELETE", `/api/requirements/${requirementId}`);
        await waitFor((s) => !s.requirements.some((r) => r.id === requirementId));
        onOpenChange(false);
        toast(`已删除需求“${requirement?.title ?? ""}”`, { description: features.length ? `${features.length} 个功能的 worktree、分支和提交留在原处` : undefined, duration: 8000 });
      }}
    />
  );
}

function DeleteProjectDialog({ projectId, open, onOpenChange }: Open & { projectId: string | null }) {
  const state = useStateValue();
  const project = state?.projects.find((p) => p.id === projectId) ?? null;
  const own = (state?.requirements ?? []).filter((r) => r.projectId === projectId);
  const features = (state?.features ?? []).filter((f) => own.some((r) => r.id === f.requirementId));
  const nodes = (state?.nodes ?? []).filter((n) => own.some((r) => r.id === n.requirementId));
  const repos = (state?.repos ?? []).filter((r) => r.projectId === projectId);
  const running = runningIn(state, own.map((r) => r.id));
  const clones = repos.filter((r) => r.kind === "git").length;
  const together = counts([
    [own.length, "需求"],
    [features.length, "功能"],
    [nodes.length, "会话"],
    [repos.length, "仓库的登记"],
  ]);
  return (
    <Ask
      open={open && !!project}
      onOpenChange={onOpenChange}
      kind="delete-project"
      title={`删除项目“${project?.name ?? ""}”？`}
      confirmLabel={running.length ? "结束会话并删除" : "删除项目"}
      summary={<>项目会从 Banyan 移除，无法撤销。{together ? `一起移除的：${together}。` : ""}</>}
      details={
        <>
          <Running nodes={running} />
          <Kept features={features} />
          <p className="mt-2">
            项目目录和本地仓库不动。{clones ? `${clones} 个按 Git 地址克隆的仓库副本会一并删除。` : ""}
          </p>
        </>
      }
      onConfirm={async () => {
        await endSessions(running);
        await request("DELETE", `/api/projects/${projectId}`);
        await waitFor((s) => !s.projects.some((p) => p.id === projectId));
        onOpenChange(false);
        toast(`已删除项目“${project?.name ?? ""}”`, { description: "磁盘上的项目目录、worktree、分支和提交都保留", duration: 8000 });
      }}
    />
  );
}

/** The dialogs of the life cycle; the one asked for is the one that is open. */
export function LifecycleDialogs({ dialog, onClose }: { dialog: DialogKind | null; onClose: () => void }) {
  const state = useStateValue();
  // The dialogs that are about one thing name it by its id.
  const asked = dialog && typeof dialog === "object" && dialog.kind !== "repo" ? dialog : null;
  const kind = asked?.kind ?? null;
  const id = asked?.id ?? null;
  const is = (...kinds: NonNullable<typeof asked>["kind"][]) => kinds.includes(kind as NonNullable<typeof asked>["kind"]);

  // A dialog whose thing left the workbench meanwhile (it was deleted from another page, or by
  // this very dialog) closes by itself.
  useEffect(() => {
    if (!state || !asked) return;
    const there =
      is("edit-project", "delete-project")
        ? state.projects.some((p) => p.id === id)
        : is("delete-repo")
          ? state.repos.some((r) => r.id === id)
          : is("rename-feature", "delete-feature")
            ? state.features.some((f) => f.id === id)
            : state.requirements.some((r) => r.id === id);
    if (!there) onClose();
  }, [state, asked, kind, id, onClose]);

  const change = (open: boolean) => !open && onClose();
  return (
    <>
      <EditProjectDialog projectId={kind === "edit-project" ? id : null} open={is("edit-project")} onOpenChange={change} />
      <EditRequirementDialog requirementId={kind === "edit-requirement" ? id : null} open={is("edit-requirement")} onOpenChange={change} />
      <RenameFeatureDialog featureId={kind === "rename-feature" ? id : null} open={is("rename-feature")} onOpenChange={change} />
      <ArchiveRequirementDialog requirementId={kind === "archive-requirement" ? id : null} open={is("archive-requirement")} onOpenChange={change} />
      <DeleteFeatureDialog featureId={kind === "delete-feature" ? id : null} open={is("delete-feature")} onOpenChange={change} />
      <DeleteRepoDialog repoId={kind === "delete-repo" ? id : null} open={is("delete-repo")} onOpenChange={change} />
      <DeleteRequirementDialog requirementId={kind === "delete-requirement" ? id : null} open={is("delete-requirement")} onOpenChange={change} />
      <DeleteProjectDialog projectId={kind === "delete-project" ? id : null} open={is("delete-project")} onOpenChange={change} />
    </>
  );
}
