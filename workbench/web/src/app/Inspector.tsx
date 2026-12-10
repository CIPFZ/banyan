// The inspector: about the session on screen and what can be done to it. It is the place for
// details that would crowd the list, and for the workbench's own record of what it saw.
import { memo, useEffect, useState, type ReactNode } from "react";
import { Copy, Play, RotateCcw, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/IconButton";
import { StatusChip } from "@/components/StatusMark";
import { api, type Feature, type NodeInfo, type Project, type Requirement, type Repo, type TaskInfo, type TimelineEntry } from "@/lib/api";
import { ago, describe, shortTime, statusOf, unconfirmedText } from "@/lib/status";
import { fetchTimeline, sameFields, sameList, useSelected } from "@/state/store";
import { copyText, endSession, interruptSession, releaseSession, startSession } from "@/app/actions";
import { Confirm } from "@/app/dialogs";
import type { View } from "@/app/useView";

function Fact({ label, value, copy }: { label: string; value: ReactNode; copy?: string }) {
  return (
    <>
      <dt className="fact-label pt-0.5">{label}</dt>
      <dd className="fact-value">
        <span className="min-w-0 flex-1 truncate font-normal text-foreground" title={typeof value === "string" ? value : undefined}>
          {value}
        </span>
        {copy ? (
          <Button variant="ghost" size="icon-xs" aria-label={`复制${label}`} title={`复制${label}`} className="-mr-1 text-muted-foreground" onClick={() => void copyText(copy, label)}>
            <Copy />
          </Button>
        ) : null}
      </dd>
    </>
  );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-border px-3 py-3 last:border-b-0">
      <h3 className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
        {title}
        {action}
      </h3>
      {children}
    </section>
  );
}

/** What is in the feature's worktree but not committed. */
function pendingText(w: { staged: number; unstaged: number; untracked: number } | null | undefined): string {
  if (!w) return "工作目录不存在";
  const pending = w.staged + w.unstaged + w.untracked;
  if (!pending) return "没有未提交的改动";
  const parts = [w.staged ? `${w.staged} 个已暂存` : "", w.unstaged ? `${w.unstaged} 个已修改` : "", w.untracked ? `${w.untracked} 个未跟踪` : ""].filter(Boolean);
  return `${pending} 个文件：${parts.join("，")}`;
}

/** One version of a session's task, as the page reads the older ones. */
type TaskVersion = Pick<TaskInfo, "text" | "at" | "by"> & { given: TaskInfo["given"] };

/** A session's task (任务书): what it was opened with. It can be read whole here, and a later
 *  version can be written here. Drawn again only when the task, the session or its author changed. */
const TaskSection = memo(function TaskSection({ nodeId, task, running, author }: { nodeId: string; task: TaskInfo; running: boolean; author: string | null }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState<TaskVersion[] | null>(null);
  const state =
    task.given === "start" ? "会话以它开始" : task.given === "prompt" ? "会话已拿到这一版" : running ? "这一版还没带给会话：下次有谁对它说话时带给它" : "这一版还没带给会话：再启动时带给它";
  return (
    <Section title="任务书" action={<span className="text-[11px] font-normal text-muted-foreground">{state}</span>}>
      <p className="text-[12px] leading-[18px] text-muted-foreground">
        第 {task.count} 版 · {task.by ? `由${author ? `「${author}」` : "另一个会话"}` : "由你"}在 {shortTime(task.at)} 写
      </p>
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea
            aria-label="任务书的新一版"
            className="max-h-64 min-h-24 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-[13px] leading-5 text-foreground"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          {error ? <p className="text-[12px] leading-[18px] text-attention">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              data-action="save-task"
              disabled={busy || !draft.trim()}
              onClick={() => {
                setBusy(true);
                setError(null);
                api<{ task: TaskInfo }>(`/api/nodes/${nodeId}/task`, { text: draft })
                  .then(() => setEditing(false))
                  .catch((e: Error) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              保存新一版
            </Button>
            <Button size="sm" variant="ghost" data-action="cancel-task" onClick={() => setEditing(false)}>
              取消
            </Button>
          </div>
          <p className="text-[12px] leading-[18px] text-muted-foreground">原来的版本仍可读。新一版在会话下次收到提示时带给它；没在运行的会话在再启动时得到。</p>
        </div>
      ) : (
        <>
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap text-[12px] leading-[18px] text-secondary-foreground select-text" data-slot="task-text">
            {task.text}
          </pre>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
            <button
              type="button"
              data-action="edit-task"
              className="text-primary underline-offset-2 hover:underline"
              onClick={() => {
                setDraft(task.text);
                setError(null);
                setEditing(true);
              }}
            >
              修改任务书…
            </button>
            {task.count > 1 ? (
              <button
                type="button"
                data-action="task-history"
                className="text-primary underline-offset-2 hover:underline"
                onClick={() => {
                  if (older) return setOlder(null);
                  api<{ versions: TaskVersion[] }>(`/api/nodes/${nodeId}/task`)
                    .then((r) => setOlder(r.versions.slice(0, -1).reverse()))
                    .catch((e: Error) => setError(e.message));
                }}
              >
                看以前的 {task.count - 1} 版
              </button>
            ) : null}
          </div>
          {error ? <p className="text-[12px] leading-[18px] text-attention">{error}</p> : null}
          {older ? (
            <ol className="flex flex-col gap-3 border-l border-border pl-3">
              {older.map((v, i) => (
                <li key={`${v.at}-${i}`} className="text-[12px] leading-[18px]">
                  <p className="text-muted-foreground">
                    第 {task.count - i - 1} 版 · {v.by ? "由另一个会话" : "由你"}在 {shortTime(v.at)} 写
                  </p>
                  <pre className="whitespace-pre-wrap text-secondary-foreground select-text">{v.text}</pre>
                </li>
              ))}
            </ol>
          ) : null}
        </>
      )}
    </Section>
  );
});

/** What the inspector says of a session besides itself: its feature, repository, requirement and project. */
interface NodeFacts {
  node: NodeInfo;
  feature: Feature | null;
  repo: Repo | null;
  requirement: Requirement | null;
  project: Project | null;
  /** The session that wrote the task, when one did: its title. */
  taskAuthor: string | null;
}

// Drawn again only when the session, or what it speaks of, changed.
const NodeSection = memo(function NodeSection({ node, feature, repo, requirement, project, taskAuthor, onClose }: NodeFacts & { onClose: () => void }) {
  const status = statusOf(node);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const resumable = !!node.run?.prompts;
  const running = node.status === "running";

  return (
    <>
      <div className="px-3 pt-3 pb-2">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-[15px] leading-5 font-semibold" title={node.name}>
            {node.name}
          </h2>
          <StatusChip tone={status.tone} label={status.label} />
          <IconButton label="收起" data-action="toggle-inspector" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <p className="mt-1.5 text-[12px] leading-[18px] text-secondary-foreground">
          {node.kind === "project" ? "项目级会话" : "仓库会话"}
          {repo ? ` · ${repo.name}` : ""}
          {feature ? ` · ${feature.branch}` : ""}
        </p>
      </div>

      <Section title="运行">
        <p className="text-[12px] leading-[18px] text-secondary-foreground">{describe(node)}</p>
        {unconfirmedText(node) ? <p className="text-[12px] leading-[18px] text-muted-foreground">{unconfirmedText(node)}</p> : null}
        {node.attention ? <p className="text-[12px] leading-[18px] font-medium text-attention">{status.detail}</p> : null}
        {node.lastStopAt ? <p className="text-[12px] text-muted-foreground">最近一次回复 {ago(node.lastStopAt)}</p> : null}
        {!node.cwdExists ? <p className="text-[12px] leading-[18px] font-medium text-attention">工作目录不存在：{node.cwd}</p> : null}
      </Section>

      <Section title="归属">
        <dl className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2 gap-y-1">
          {project ? <Fact label="项目" value={project.name} /> : null}
          <Fact label="需求" value={requirement?.title ?? "—"} />
          {feature ? <Fact label="分支" value={feature.branch} copy={feature.branch} /> : null}
          {feature ? <Fact label="提交" value={`${feature.worktree?.commit.slice(0, 8) ?? "—"}，比基线多 ${feature.worktree?.commits ?? 0} 个`} /> : null}
          {feature ? <Fact label="改动" value={pendingText(feature.worktree)} /> : null}
          <Fact label="目录" value={node.cwd} copy={node.cwdExists ? node.cwd : undefined} />
          {node.run ? <Fact label="会话" value={`${node.run.sessionId.slice(0, 8)}（共启动过 ${node.runCount} 次）`} /> : null}
          {node.run ? <Fact label="会话名" value={node.sessionName} copy={node.sessionName} /> : null}
        </dl>
      </Section>

      {node.task ? <TaskSection nodeId={node.id} task={node.task} running={running} author={taskAuthor} /> : null}

      <Section title="操作">
        <div className="flex flex-wrap gap-2">
          {node.status === "none" || node.status === "exited" ? (
            <Button size="sm" disabled={!node.cwdExists} data-action={resumable ? "resume" : "start"} onClick={() => startSession(node, resumable ? "resume" : "new")}>
              {resumable ? <RotateCcw /> : <Play />}
              {resumable ? "继续会话" : "启动 Claude Code"}
            </Button>
          ) : null}
          {running ? (
            <Button size="sm" variant="outline" data-action="interrupt" onClick={() => interruptSession(node)}>
              <Square />
              中断本轮
            </Button>
          ) : null}
          {node.status === "unverified" ? (
            <Button size="sm" variant="outline" data-action="release" onClick={() => releaseSession(node)}>
              标记为已结束
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
          {running || (node.status === "exited" && resumable) ? (
            <button type="button" data-action="new-session" className="text-primary underline-offset-2 hover:underline" onClick={() => startSession(node, "new")}>
              另开新会话
            </button>
          ) : null}
          {running ? (
            <button type="button" data-action="end-session" className="text-primary underline-offset-2 hover:underline" onClick={() => setConfirmingEnd(true)}>
              结束会话…
            </button>
          ) : null}
        </div>
      </Section>

      <Section title="事件记录" action={<span className="text-[11px] font-normal">Claude Code 的 hook 事件</span>}>
        <Events nodeId={node.id} />
      </Section>

      <Confirm
        open={confirmingEnd}
        onOpenChange={(open) => !open && setConfirmingEnd(false)}
        title="结束这个会话？"
        confirmLabel="结束会话"
        destructive
        onConfirm={() => {
          endSession(node);
          setConfirmingEnd(false);
        }}
      >
        Claude Code 的进程会被终止，正在进行的回复会中断。工作目录和未提交的改动都保留，之后可以继续原会话。
      </Confirm>
    </>
  );
});

function Events({ nodeId }: { nodeId: string }) {
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchTimeline(nodeId)
        .then((d) => {
          if (!alive) return;
          setEntries(d.timeline);
          setError(null);
        })
        .catch((e: Error) => {
          if (alive) setError(e.message);
        });
    void load();
    const timer = window.setInterval(load, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [nodeId]);

  if (error) return <p className="text-[12px] text-destructive">{error}</p>;
  if (!entries.length) return <p className="text-[12px] text-muted-foreground">还没有事件。</p>;
  return (
    <ol className="flex max-h-52 flex-col gap-px overflow-y-auto rounded-md bg-muted/60 p-1.5 font-mono text-[11px] leading-[17px]" aria-label="事件记录">
      {[...entries].slice(-120).reverse().map((e, i) => (
        <li key={`${e.at}-${i}`} className={e.matched ? undefined : "text-muted-foreground line-through"} data-effect={e.effect} title={e.detail}>
          <span className="text-muted-foreground">{shortTime(e.at)}</span> {e.event}
          {e.detail ? <span className="text-muted-foreground"> {e.detail.length > 70 ? `${e.detail.slice(0, 69)}…` : e.detail}</span> : null}
        </li>
      ))}
    </ol>
  );
}

// The requirement as a whole: drawn again only when it, its project or its sessions changed.
const RequirementSection = memo(function RequirementSection({ requirement, project, sessions }: { requirement: Requirement | null; project: Project | null; sessions: NodeInfo[] }) {
  return (
    <>
      <div className="px-3 pt-3 pb-2">
        <h2 className="text-[15px] leading-5 font-semibold">{requirement?.title}</h2>
        <p className="mt-1.5 text-[12px] text-secondary-foreground">{project?.name}</p>
      </div>
      {requirement?.brief ? (
        <Section title="说明">
          <p className="whitespace-pre-wrap text-[12px] leading-[18px] text-secondary-foreground">{requirement.brief}</p>
        </Section>
      ) : null}
      <Section title="会话">
        <ul className="flex flex-col gap-1">
          {sessions.map((n) => (
            <li key={n.id} className="flex items-center gap-2 text-[12px]">
              <StatusChip tone={statusOf(n).tone} label={statusOf(n).label} />
              <span className="min-w-0 flex-1 truncate">{n.name}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
});

export function Inspector({ view, width, onClose }: { view: View; width: number; onClose: () => void }) {
  const node = view.node;
  // Read again at every change of the state, and the same as before while nothing of it changed.
  const facts = useSelected(
    (state): NodeFacts => ({
      node: node!,
      feature: node?.featureId ? (state?.features.find((f) => f.id === node.featureId) ?? null) : null,
      repo: node?.repoId ? (state?.repos.find((r) => r.id === node.repoId) ?? null) : null,
      requirement: node ? (state?.requirements.find((r) => r.id === node.requirementId) ?? null) : null,
      project: null as Project | null,
      taskAuthor: node?.task?.by ? (state?.nodes.find((n) => n.id === node.task?.by)?.name ?? null) : null,
    }),
    [node],
    sameFields,
  );
  const project = useSelected((state) => (facts.requirement ? (state?.projects.find((p) => p.id === facts.requirement?.projectId) ?? null) : null), [facts.requirement]);
  const sessions = useSelected((state) => (node ? NOTHING : (state?.nodes ?? []).filter((n) => n.requirementId === view.requirement?.id)), [node, view.requirement?.id], sameList);
  return (
    <aside aria-label="检查器" style={{ width }} className="flex shrink-0 flex-col overflow-y-auto bg-background select-none" data-slot="inspector">
      {node ? <NodeSection {...facts} project={project} onClose={onClose} /> : <RequirementSection requirement={view.requirement} project={view.project} sessions={sessions} />}
    </aside>
  );
}
const NOTHING: never[] = [];
