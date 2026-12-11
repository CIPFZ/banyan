// What the page does to the workbench, and how it reports the outcome. Every failure is shown
// with what to do about it; nothing is reported as done before the server confirmed it.
import { toast } from "sonner";
import { api, type NodeInfo, type Repo } from "@/lib/api";
import { copyText as putOnClipboard } from "@/lib/clipboard";
import { getRoute } from "@/state/route";
import { terminals } from "@/terminal/term";

/** Requests in flight, so that a second click does not start a session twice. */
const pending = new Set<string>();

function once(key: string, title: string, run: () => Promise<void>): void {
  if (pending.has(key)) return;
  pending.add(key);
  run()
    .catch((e: Error) => toast.error(title, { description: e.message }))
    .finally(() => pending.delete(key));
}

/** Starts Claude Code in the session's directory, or continues its earlier conversation. */
export function startSession(node: NodeInfo, mode: "new" | "resume" = "new"): void {
  once(`start:${node.id}`, mode === "resume" ? "没能继续原会话" : "没能启动 Claude Code", async () => {
    const result = await api<{ restored?: string }>(`/api/nodes/${node.id}/start`, { mode });
    if (result.restored) toast("工作目录已重建", { description: result.restored });
    // The session on screen gets its screen (when it had none) and the keyboard. One that is not on
    // screen, started from its card in the tree, is left running: its screen comes when it is entered.
    if (getRoute().nodeId === node.id) terminals.select(node.id, true);
  });
}

/** Asks Claude Code to stop what it is doing and come back to the prompt. */
export function interruptSession(node: NodeInfo): void {
  once(`stop:${node.id}`, "没能中断", () => api(`/api/nodes/${node.id}/stop`, { method: "esc" }));
}

/** Ends the session's process. The directory and what was not committed stay. */
export function endSession(node: NodeInfo): void {
  once(`stop:${node.id}`, "没能结束会话", () => api(`/api/nodes/${node.id}/stop`, { method: "terminate" }));
}

/** Closes the record of a run whose terminal this workbench does not hold. No signal is sent. */
export function releaseSession(node: NodeInfo): void {
  once(`release:${node.id}`, "没能标记为已结束", () => api(`/api/nodes/${node.id}/release`, {}));
}

export function retryClone(repo: Repo): void {
  once(`clone:${repo.id}`, "没能重新克隆", () => api(`/api/repos/${repo.id}/clone`, {}));
}

/** Puts text on the clipboard and says so. */
export async function copyText(text: string, what: string): Promise<void> {
  if (await putOnClipboard(text)) toast(`已复制${what}`);
  else toast.error(`没能复制${what}`, { description: "浏览器没有允许访问剪贴板，请手动选择复制。", duration: 8000 });
}
