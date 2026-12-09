// The forms of the workbench: new project, new requirement, new feature, add or edit a repository,
// and a confirmation before something is ended. Each is a sheet with a clear title, a line on what
// it is for, and one main action named after what it does. The forms and confirmations of the life
// cycle (renaming, putting aside, deleting) are in app/lifecycle.tsx, on the same Form.
import { useEffect, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Segmented } from "@/components/Segmented";
import { api, request, type Feature, type NodeInfo, type Project, type Repo, type Requirement, type State } from "@/lib/api";
import { retryClone, startSession } from "@/app/actions";
import { backFromDialog } from "@/app/focus";
import { navigate } from "@/state/route";
import { getWorkbench } from "@/state/store";

interface Open {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-[13px]">
        {label}
      </Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Submits once, keeps the form open with the reason when it fails. */
export function useSubmit(onSubmit: () => Promise<void>, after: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      after();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

/** Waits until the workbench's state has caught up with what was just done (50 ms steps). */
export async function waitFor(cond: (state: State) => boolean, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const state = getWorkbench().state;
    if (state && cond(state)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("工作台没有及时更新状态，请刷新页面后再看");
}

export function Form({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  form,
  children,
  extras,
}: Open & { title: string; description: string; submitLabel: string; form: ReturnType<typeof useSubmit>; children: ReactNode; extras?: ReactNode }) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!form.busy) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md" onCloseAutoFocus={backFromDialog}>
        <form onSubmit={form.submit} noValidate className="flex flex-col gap-4">
          <DialogHeader className="pr-6">
            <DialogTitle className="text-[15px]">{title}</DialogTitle>
            <DialogDescription className="text-[13px]">{description}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">{children}</div>
          {form.error ? (
            <p role="alert" className="rounded-md bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive">
              {form.error}
            </p>
          ) : null}
          <DialogFooter className="sm:justify-between">
            <div className="flex gap-2">{extras}</div>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="submit" disabled={form.busy}>
                {form.busy ? "正在处理…" : submitLabel}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewProjectDialog({ open, onOpenChange }: Open) {
  const [name, setName] = useState("");
  const [dir, setDir] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
      setDir("");
    }
  }, [open]);
  const form = useSubmit(
    async () => {
      const { project } = await api<{ project: Project }>("/api/projects", { name: name.trim(), dir: dir.trim() });
      await waitFor((s) => s.projects.some((p) => p.id === project.id));
      navigate({ projectId: project.id, requirementId: null, nodeId: null });
    },
    () => onOpenChange(false),
  );
  return (
    <Form open={open} onOpenChange={onOpenChange} title="新建项目" description="一个项目登记它的仓库，并在下面管理各项需求。" submitLabel="创建项目" form={form}>
      <Field label="名称" htmlFor="project-name">
        <Input id="project-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="例如：账号池" />
      </Field>
      <Field label="目录" htmlFor="project-dir" hint="可选。项目级 Claude Code 在这个目录里工作，可以写方案和笔记。留空时由 Banyan 安排。">
        <Input id="project-dir" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="/path/to/project" spellCheck={false} className="font-mono text-[13px]" />
      </Field>
    </Form>
  );
}

export function NewRequirementDialog({ projectId, open, onOpenChange }: Open & { projectId: string | null }) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  useEffect(() => {
    if (open) {
      setTitle("");
      setBrief("");
    }
  }, [open]);
  const form = useSubmit(
    async () => {
      if (!projectId) throw new Error("请先选择一个项目");
      const { requirement } = await api<{ requirement: Requirement }>("/api/requirements", { projectId, title: title.trim(), brief: brief.trim() });
      await waitFor((s) => s.requirements.some((r) => r.id === requirement.id));
      navigate({ projectId, requirementId: requirement.id, nodeId: null });
    },
    () => onOpenChange(false),
  );
  return (
    <Form open={open} onOpenChange={onOpenChange} title="新建需求" description="每个需求有自己的入口会话，用来讨论方案；实现工作放在各仓库的会话里。" submitLabel="创建需求" form={form}>
      <Field label="名称" htmlFor="requirement-title">
        <Input id="requirement-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} placeholder="例如：授权续期" />
      </Field>
      <Field label="说明" htmlFor="requirement-brief" hint="可选。背景、约束或目标，留给你自己和 Claude Code 看。">
        <Textarea id="requirement-brief" value={brief} onChange={(e) => setBrief(e.target.value)} rows={4} maxLength={4000} className="min-h-20 text-[13px]" />
      </Field>
    </Form>
  );
}

const READY: Record<Repo["cloneStatus"], string> = { none: "等待克隆", pending: "克隆中", ready: "已克隆", error: "克隆失败" };

export function NewFeatureDialog({ requirement, open, onOpenChange }: Open & { requirement: Requirement | null }) {
  const [repoId, setRepoId] = useState("");
  const [title, setTitle] = useState("");
  const [branch, setBranch] = useState("");
  useEffect(() => {
    if (open) {
      setRepoId("");
      setTitle("");
      setBranch("");
    }
  }, [open]);
  const state = getWorkbench().state;
  const repos = (state?.repos ?? []).filter((r) => r.projectId === requirement?.projectId);
  const usable = (r: Repo) => r.kind === "local" || r.cloneStatus === "ready";
  const form = useSubmit(
    async () => {
      if (!requirement) throw new Error("请先选择一个需求");
      if (requirement.archivedAt) throw new Error("这个需求已归档。恢复它之后再新建功能");
      if (!repoId) throw new Error("请选择一个仓库");
      const created = await api<{ feature: Feature; node: NodeInfo }>(`/api/requirements/${requirement.id}/features`, {
        repoId,
        title: title.trim(),
        branch: branch.trim(),
      });
      await waitFor((s) => s.nodes.some((n) => n.id === created.node.id));
      navigate({ projectId: requirement.projectId, requirementId: requirement.id, nodeId: created.node.id });
      startSession(created.node);
    },
    () => onOpenChange(false),
  );
  const noRepos = repos.length === 0;
  return (
    <Form
      open={open}
      onOpenChange={onOpenChange}
      title="新建功能"
      description="Banyan 为它在所选仓库里建立独立的分支和 worktree，然后在那个目录里打开 Claude Code。"
      submitLabel="创建并打开 Claude Code"
      form={form}
    >
      <Field label="仓库" hint="同一个仓库可以做多个功能，各自在自己的 worktree 里改动。">
        <Select value={repoId} onValueChange={setRepoId} disabled={noRepos}>
          <SelectTrigger className="w-full" data-action="feature-repo">
            <SelectValue placeholder={noRepos ? "项目里还没有仓库，请先添加" : "选择仓库"} />
          </SelectTrigger>
          <SelectContent>
            {repos.map((r) => (
              <SelectItem key={r.id} value={r.id} disabled={!usable(r)} data-repo={r.id}>
                {r.name}
                <span className="text-muted-foreground">
                  {r.kind === "local" ? "本地" : READY[r.cloneStatus]}
                  {!usable(r) ? "，暂不可用" : ""}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label="功能名称" htmlFor="feature-title">
        <Input id="feature-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} placeholder="例如：令牌续期" />
      </Field>
      <Field label="分支" htmlFor="feature-branch" hint="可选。留空时是 banyan/<功能名>-<编号>，从仓库当前的提交新建。">
        <Input id="feature-branch" value={branch} onChange={(e) => setBranch(e.target.value)} maxLength={200} spellCheck={false} className="font-mono text-[13px]" />
      </Field>
    </Form>
  );
}

export function RepoDialog({ projectId, repo, open, onOpenChange, onRemove }: Open & { projectId: string | null; repo: Repo | null; /** Asks before the repository is removed; the form closes. */ onRemove: (repoId: string) => void }) {
  const editing = !!repo;
  const [kind, setKind] = useState<"local" | "git">("local");
  const [location, setLocation] = useState("");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (open) {
      setKind(repo?.kind ?? "local");
      setLocation(repo?.location ?? "");
      setName(repo?.name ?? "");
      setNote(repo?.note ?? "");
    }
  }, [open, repo]);
  const form = useSubmit(
    async () => {
      if (editing) {
        await request("PATCH", `/api/repos/${repo!.id}`, { name: name.trim(), note: note.trim() });
        await waitFor((s) => s.repos.find((r) => r.id === repo!.id)?.name === name.trim());
        return;
      }
      if (!projectId) throw new Error("请先选择一个项目");
      const { repo: created } = await api<{ repo: Repo }>(`/api/projects/${projectId}/repos`, {
        kind,
        location: location.trim(),
        name: name.trim(),
        note: note.trim(),
      });
      await waitFor((s) => s.repos.some((r) => r.id === created.id));
    },
    () => onOpenChange(false),
  );
  return (
    <>
      <Form
        open={open}
        onOpenChange={onOpenChange}
        title={editing ? `仓库“${repo!.name}”` : "添加仓库"}
        description={editing ? "名称和用途备注随时可以改。地址在添加后不能修改。" : "同一个仓库只需要添加一次：填它的本地路径或 Git 地址都可以。"}
        submitLabel={editing ? "保存" : "添加"}
        form={form}
        extras={
          editing ? (
            <>
              {repo!.kind === "git" && repo!.cloneStatus === "error" ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    retryClone(repo!);
                    onOpenChange(false);
                  }}
                >
                  重试克隆
                </Button>
              ) : null}
              <Button type="button" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => onRemove(repo!.id)}>
                移除
              </Button>
            </>
          ) : null
        }
      >
        {!editing ? (
          <Field label="类型">
            <Segmented
              name="仓库类型"
              value={kind}
              onChange={setKind}
              options={[
                { value: "local", label: "本地路径" },
                { value: "git", label: "Git 地址" },
              ]}
            />
          </Field>
        ) : null}
        {editing ? (
          <Field
            label="地址"
            hint={
              repo!.kind === "git"
                ? repo!.cloneStatus === "error"
                  ? `克隆失败：${repo!.cloneError ?? "未知原因"}`
                  : "Banyan 把它克隆到了自己的数据目录。"
                : undefined
            }
          >
            <div className="flex items-center gap-2">
              <Input value={repo!.location} readOnly className="font-mono text-[12px]" />
            </div>
          </Field>
        ) : (
          <Field
            label={kind === "local" ? "路径" : "Git 地址"}
            htmlFor="repo-location"
            hint={kind === "local" ? "这台机器上已有的 Git 仓库。" : "Banyan 会把它克隆到自己的数据目录，克隆完成前不能在里面建功能。"}
          >
            <Input
              id="repo-location"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              required
              spellCheck={false}
              placeholder={kind === "local" ? "/path/to/repo" : "git@host:group/repo.git"}
              className="font-mono text-[13px]"
            />
          </Field>
        )}
        <Field label="名称" htmlFor="repo-name" hint={editing ? undefined : "可选。留空时用目录名。"}>
          <Input id="repo-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={editing ? "" : "例如：订单后端"} />
        </Field>
        <Field label="用途备注" htmlFor="repo-note" hint="可选。">
          <Textarea id="repo-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} className="min-h-16 text-[13px]" placeholder="这个仓库负责什么" />
        </Field>
      </Form>
    </>
  );
}

/** Asks before an action that cannot be taken back in the page. The confirmations of the life
 *  cycle (app/lifecycle.tsx) wait for the workbench before they close; this one does not. */
export function Confirm({
  open,
  onOpenChange,
  title,
  confirmLabel,
  onConfirm,
  destructive,
  children,
}: Open & { title: string; confirmLabel: string; onConfirm: () => void; destructive?: boolean; children: ReactNode }) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent onCloseAutoFocus={backFromDialog}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[13px]">{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? "destructive" : "default"} onClick={onConfirm} data-action="confirm">
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
