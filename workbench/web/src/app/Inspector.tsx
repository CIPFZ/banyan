// The inspector: about the session on screen and what can be done to it. It is the place for
// details that would crowd the list, and for the workbench's own record of what it saw.
import { memo, useEffect, useState, type ReactNode } from "react";
import { Copy, Play, RotateCcw, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/IconButton";
import { StatusChip } from "@/components/StatusMark";
import { describeUncommittedAll } from "@/lib/uncommitted";
import { type NodeInfo, type Project, type Requirement, type Repo, type TimelineEntry } from "@/lib/api";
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

/** What the inspector says of a session besides itself: its repository, requirement and project. */
interface NodeFacts {
  node: NodeInfo;
  repo: Repo | null;
  requirement: Requirement | null;
  project: Project | null;
}

// Drawn again only when the session, or what it speaks of, changed.
const NodeSection = memo(function NodeSection({ node, repo, requirement, project, onClose }: NodeFacts & { onClose: () => void }) {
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
          {node.entry ? "入口负责人" : "成员会话"}
          {repo ? ` · ${repo.name}` : ""}
          {node.branch ? ` · ${node.branch}` : ""}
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
          {node.branch ? <Fact label="分支" value={node.branch} copy={node.branch} /> : null}
          {node.baseCommit ? <Fact label="起始提交" value={node.baseCommit.slice(0, 8)} /> : null}
          {node.setup ? (
            <Fact
              label="准备"
              value={`${node.setup.command}：${node.setup.status === "running" ? "正在执行" : node.setup.status === "ok" ? "成功" : `失败（${node.setup.reason ?? `退出码 ${node.setup.exitCode}`}）`}`}
              copy={node.setup.status === "failed" ? node.setup.log : undefined}
            />
          ) : null}
          <Fact label="目录" value={node.cwd} copy={node.cwdExists ? node.cwd : undefined} />
          {node.run ? <Fact label="会话" value={`${node.run.sessionId.slice(0, 8)}（共启动过 ${node.runCount} 次）`} /> : null}
          {node.run ? <Fact label="会话名" value={node.sessionName} copy={node.sessionName} /> : null}
        </dl>
      </Section>

      {node.brief ? (
        <Section title="任务说明">
          <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap text-[12px] leading-[18px] text-secondary-foreground select-text">{node.brief}</pre>
        </Section>
      ) : null}

      {node.work ? (
        <Section title="成果" action={<span className="text-[11px] font-normal text-muted-foreground">起始提交之后</span>}>
          {node.work.commits.length ? (
            <ul className="flex flex-col gap-1" data-slot="work-commits">
              {node.work.commits.map((c) => (
                <li key={c.hash} className="flex items-center gap-2 text-[12px] leading-[18px]">
                  <span className="shrink-0 font-mono text-muted-foreground">{c.hash.slice(0, 8)}</span>
                  <span className="min-w-0 flex-1 truncate text-secondary-foreground select-text" title={c.subject}>
                    {c.subject}
                  </span>
                  <Button variant="ghost" size="icon-xs" aria-label="复制提交号" title="复制提交号" className="-mr-1 text-muted-foreground" onClick={() => void copyText(c.hash, "提交号")}>
                    <Copy />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px] text-muted-foreground">还没有提交。</p>
          )}
          {node.work.ahead > node.work.commits.length ? <p className="text-[12px] text-muted-foreground">共 {node.work.ahead} 个提交，这里列出最近的 {node.work.commits.length} 个。</p> : null}
          {node.work.uncommitted.length ? (
            <>
              <p className="text-[12px] font-medium text-attention">未提交 {node.work.uncommitted.length} 个文件：</p>
              <pre className="max-h-40 overflow-y-auto text-[12px] leading-[18px] text-secondary-foreground select-text" data-slot="work-uncommitted">
                {describeUncommittedAll(node.work.uncommitted)}
              </pre>
            </>
          ) : (
            <p className="text-[12px] text-muted-foreground">没有未提交的改动。</p>
          )}
        </Section>
      ) : null}

      <Section title="操作">
        <div className="flex flex-wrap gap-2">
          {(node.status === "none" || node.status === "exited") && !node.replacedBy ? (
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
          {(running || (node.status === "exited" && resumable)) && !node.replacedBy ? (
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
      repo: node?.repoId ? (state?.repos.find((r) => r.id === node.repoId) ?? null) : null,
      requirement: node ? (state?.requirements.find((r) => r.id === node.requirementId) ?? null) : null,
      project: null as Project | null,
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
