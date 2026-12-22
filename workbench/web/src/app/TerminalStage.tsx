// Where the sessions' terminals are shown, and what the page says when there is no screen to
// show: a session never started, one that has ended, one whose directory is gone.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { FolderX, Play, RotateCcw, Terminal as TerminalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { NodeInfo } from "@/lib/api";
import { endText, shortPath } from "@/lib/status";
import { terminals } from "@/terminal/term";
import { releaseSession, startSession } from "@/app/actions";
import { takeFocus } from "@/app/useView";

const subscribeTerminals = (listener: () => void) => terminals.subscribe(listener);

export function TerminalStage({ node }: { node: NodeInfo | null }) {
  const host = useRef<HTMLDivElement>(null);

  // The element stays mounted for the life of the page; React puts nothing inside it.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    terminals.attach(el);
    return () => terminals.detach();
  }, []);

  const id = node?.id ?? null;
  useEffect(() => {
    if (!id) {
      terminals.select(null, false);
      return;
    }
    // The one terminal shows this session now; the keyboard goes to it when the person came for it.
    terminals.select(id, takeFocus());
  }, [id]);

  const hasScreen = useSyncExternalStore(subscribeTerminals, () => terminals.hasScreen(id));
  // Until the workbench has said whether the session has a screen, the page keeps quiet: it does
  // not say that Claude Code is starting when the session is merely being shown for the first
  // time in this page.
  const settled = useSyncExternalStore(subscribeTerminals, () => terminals.settled(id));

  return (
    <>
      <div ref={host} className="term-host" data-slot="terminals" />
      {node && !hasScreen && settled ? <NoScreen node={node} /> : null}
    </>
  );
}

function NoScreen({ node }: { node: NodeInfo }) {
  const resumable = !!node.run?.prompts;
  let title = "正在启动…";
  let text = "Claude Code 正在启动，稍等片刻。";
  if (!node.cwdExists) {
    title = "工作目录不存在";
    text = `${shortPath(node.cwd, 64)} 已经不在了。再启动时 Banyan 会按分支重建它；原来没提交的改动找不回。`;
  } else if (node.status === "none") {
    title = "还没有启动";
    text = "在这个目录里启动 Claude Code，开始这项工作。";
  } else if (node.status === "unverified") {
    title = "运行待核实";
    text = "记录里它的进程仍在，但终端不由此服务持有，所以这里没有画面。确认它已经结束后可以标记掉。";
  } else if (node.status === "exited") {
    title = "会话已结束";
    text = `工作目录和未提交的改动都还在。${resumable ? "可以继续原来的对话。" : ""}`;
  }
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-terminal px-8 text-center select-none" data-page="no-screen" data-status={node.status}>
      <TerminalIcon className="size-8 text-[#7d8c84]" aria-hidden="true" />
      <h2 className="mt-3 text-[15px] font-medium text-[#f4f6f4]">{title}</h2>
      <p className="mt-1 max-w-md text-[13px] leading-5 text-[#a3ada7]">{text}</p>
      {node.status === "exited" ? <p className="mt-1.5 max-w-md text-[12px] text-[#8a958e]">{endText(node.run)}</p> : null}
      {node.cwdExists ? (
        <p className="mt-3 max-w-lg truncate rounded bg-white/[0.06] px-2 py-1 font-mono text-[12px] text-[#a3ada7]" title={node.cwd}>
          {shortPath(node.cwd, 58)}
        </p>
      ) : null}
      <div className="mt-4 flex items-center gap-2">
        {(node.status === "none" || node.status === "exited") && !node.replacedBy ? (
          <Button size="lg" data-action={resumable ? "resume" : "start"} disabled={!node.cwdExists} className={resumable ? "" : "bg-[#2c8a5e] hover:bg-[#277a54]"} onClick={() => startSession(node, resumable ? "resume" : "new")}>
            {resumable ? <RotateCcw /> : <Play />}
            {resumable ? "继续会话" : "启动 Claude Code"}
          </Button>
        ) : null}
        {node.status === "exited" && resumable && !node.replacedBy ? (
          <Button size="lg" variant="ghost" className="text-[#c9d1cc] hover:bg-white/10 hover:text-white" data-action="new-session" onClick={() => startSession(node, "new")}>
            另开新会话
          </Button>
        ) : null}
        {node.status === "unverified" ? (
          <Button size="lg" variant="outline" className="border-white/25 bg-transparent text-[#e6ebe8] hover:bg-white/10 hover:text-white" data-action="release" onClick={() => releaseSession(node)}>
            标记为已结束
          </Button>
        ) : null}
        {!node.cwdExists ? <FolderX className="mr-1 size-4 text-attention" aria-hidden="true" /> : null}
      </div>
    </div>
  );
}
