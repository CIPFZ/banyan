// What the page does to the workbench, and how it reports the outcome. Every failure is shown
// with what to do about it; nothing is reported as done before the server confirmed it.
import { toast } from "sonner";
import { api, request, type NodeInfo, type Repo } from "@/lib/api";
import { getWorkbench } from "@/state/store";
import { closeTab } from "@/state/tabs";
import { navigate } from "@/state/route";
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
    terminals.ensure(node.id);
    terminals.select(node.id, true);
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

/** Takes the feature and its session out of the workbench. Its worktree, branch and commits stay. */
export function removeFeature(node: NodeInfo, featureId: string): void {
  once(`remove:${featureId}`, "没能移除功能", async () => {
    const result = await request<{ kept: { path: string; branch: string } }>("DELETE", `/api/features/${featureId}`);
    closeTab(node.requirementId, node.id);
    const state = getWorkbench().state;
    const requirement = state?.requirements.find((r) => r.id === node.requirementId);
    if (window.location.hash.includes(`/n/${node.id}`)) navigate({ projectId: requirement?.projectId ?? null, requirementId: node.requirementId, nodeId: null }, true);
    toast(`已移除“${node.name}”`, { description: `worktree、分支和提交保留在 ${result.kept.path}` });
  });
}

export function retryClone(repo: Repo): void {
  once(`clone:${repo.id}`, "没能重新克隆", () => api(`/api/repos/${repo.id}/clone`, {}));
}

export function removeRepo(repo: Repo): void {
  once(`removerepo:${repo.id}`, "没能移除仓库", () => request("DELETE", `/api/repos/${repo.id}`));
}

/** Puts text on the clipboard and says so. */
export async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(`已复制${what}`);
  } catch {
    toast.error(`没能复制${what}`, { description: "浏览器没有允许访问剪贴板，请手动选择复制。", duration: 8000 });
  }
}
