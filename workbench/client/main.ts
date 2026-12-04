// Browser side of the Banyan workbench: projects, repositories, requirements, their Claude Code
// nodes, and the terminals. The page only shows state the workbench pushes; every action is an
// authenticated API call, and keyboard input goes to one node's terminal and nowhere else.
import { api, request, onAuthLost, session, SESSION_KEY, type Feature, type NodeInfo, type Project, type Repo, type Requirement, type State, type TimelineEntry } from "./api.ts";
import { h, clear, button, field } from "./dom.ts";
import { TermManager } from "./term.ts";
import { attentionText, chip, describe, endText, shortPath, shortTime, unconfirmedText } from "./status.ts";

interface Route {
  projectId: string | null;
  requirementId: string | null;
  nodeId: string | null;
}

const HOME: Route = { projectId: null, requirementId: null, nodeId: null };
const ROUTE_KEY = "banyan.route";

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function parseHash(hash: string): Route {
  const r: Route = { ...HOME };
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const key = parts[i];
    const value = parts[i + 1];
    if (key === "p" && value) r.projectId = value;
    else if (key === "r" && value) r.requirementId = value;
    else if (key === "n" && value) r.nodeId = value;
    else continue;
    i++;
  }
  return r;
}

function hashOf(r: Route): string {
  let s = "#/";
  if (r.projectId) {
    s += `p/${r.projectId}`;
    if (r.requirementId) {
      s += `/r/${r.requirementId}`;
      if (r.nodeId) s += `/n/${r.nodeId}`;
    }
  }
  return s;
}

let state: State | null = null;
let route = parseHash(location.hash);
let connected = false;
let loggedOut = false;
/** Whether the next render should put the keyboard focus into the node's terminal. */
let wantFocus = false;
let control: WebSocket | null = null;
/** Last node the person opened in each requirement, so reopening a requirement returns to it. */
const lastNode = new Map<string, string>();
const signatures = { nav: "", tree: "", head: "", notices: "" };

const term = new TermManager($("terminals"), (n) => {
  if (!n) return "节点不存在。";
  if (!n.cwdExists) return `工作目录不存在：${n.cwd}`;
  if (n.status === "exited") return `上次运行已结束（${endText(n)}）。工作目录和未提交改动保留，可继续原会话或另开新会话。`;
  return "尚未启动。点击上方“启动 Claude Code”。";
});

// ---------- selection ----------

function nodesOf(requirementId: string): NodeInfo[] {
  return (state?.nodes ?? []).filter((n) => n.requirementId === requirementId);
}

function current() {
  const project = state?.projects.find((p) => p.id === route.projectId) ?? null;
  const requirement = project ? (state?.requirements.find((r) => r.id === route.requirementId && r.projectId === project.id) ?? null) : null;
  const node = requirement ? (state?.nodes.find((n) => n.id === route.nodeId && n.requirementId === requirement.id) ?? null) : null;
  return { project, requirement, node };
}

/** Brings the route back to something that exists, e.g. after a restart or a deleted record. */
function resolveRoute(): void {
  if (!state) return;
  const project = state.projects.find((p) => p.id === route.projectId) ?? null;
  if (!project) {
    route = { ...HOME };
    return;
  }
  const requirement = route.requirementId ? (state.requirements.find((r) => r.id === route.requirementId && r.projectId === project.id) ?? null) : null;
  if (!requirement) {
    route = { projectId: project.id, requirementId: null, nodeId: null };
    return;
  }
  const own = state.nodes.find((n) => n.id === route.nodeId && n.requirementId === requirement.id);
  if (own) return;
  const remembered = lastNode.get(requirement.id);
  const fallback = state.nodes.find((n) => n.id === remembered && n.requirementId === requirement.id) ?? state.nodes.find((n) => n.kind === "project" && n.requirementId === requirement.id);
  route = { projectId: project.id, requirementId: requirement.id, nodeId: fallback?.id ?? null };
  history.replaceState(null, "", hashOf(route));
}

function navigate(r: Route): void {
  route = r;
  const hash = hashOf(r);
  if (location.hash === hash) render();
  else location.hash = hash;
}

function openRequirement(id: string): void {
  const req = state?.requirements.find((r) => r.id === id);
  if (!req) return;
  const remembered = lastNode.get(id);
  const node = state!.nodes.find((n) => n.requirementId === id && (n.id === remembered || n.kind === "project"));
  navigate({ projectId: req.projectId, requirementId: id, nodeId: node?.id ?? null });
}

function selectNode(id: string, focus: boolean): void {
  const n = state?.nodes.find((x) => x.id === id);
  if (!n) return;
  lastNode.set(n.requirementId, id);
  if (route.nodeId === id) {
    if (focus) term.focus();
    return;
  }
  wantFocus = focus;
  navigate({ projectId: route.projectId, requirementId: n.requirementId, nodeId: id });
}

// ---------- rendering ----------

function patch(el: HTMLElement, key: keyof typeof signatures, value: string, build: () => void): void {
  if (signatures[key] === value) return;
  signatures[key] = value;
  clear(el);
  build();
}

function render(): void {
  if (!state) return;
  resolveRoute();
  try {
    localStorage.setItem(ROUTE_KEY, hashOf(route));
  } catch {
    /* storage unavailable: the route still lives in the address bar */
  }
  const { project, requirement, node } = current();
  renderHeader(project, requirement, node);
  // Each region is rebuilt only when what it shows changed, so that an unrelated state push does
  // not disturb a half-open menu or a row under the pointer.
  const nodeDigest = state.nodes.map((n) => [n.id, n.requirementId, !!n.attention, n.status, n.unseen]);
  const inReq = state.nodes.filter((n) => n.requirementId === requirement?.id);
  const feats = state.features.filter((f) => f.requirementId === requirement?.id);
  const feature = node?.featureId ? state.features.find((f) => f.id === node.featureId) : undefined;
  const repo = node?.repoId ? state.repos.find((r) => r.id === node.repoId) : undefined;
  const lists = node ? null : [state.projects, state.requirements, state.repos, nodeDigest];
  const items = noticeItems();
  $("stage").classList.toggle("plain", !node);
  $("tree").hidden = !project;
  if (!loggedOut) {
    patch($("nav"), "nav", JSON.stringify([route.projectId, route.requirementId, state.projects, state.repos, state.requirements, nodeDigest]), () => buildNav(project));
    patch($("tree"), "tree", JSON.stringify([route, requirement, feats, inReq]), () => buildTree(project, requirement));
    patch($("stage-head"), "head", JSON.stringify([route, project, requirement, node, feature, repo, lists]), () => buildHead(project, requirement, node));
    patch($("notices"), "notices", JSON.stringify([connected, loggedOut, items]), () => buildNotices(items));
  }
  const active = loggedOut ? null : node;
  if (active) term.ensure(active.id);
  term.select(active?.id ?? null, wantFocus);
  wantFocus = false;
  $("events").hidden = !active;
  // The event log follows the node on screen; it is re-read when that node changes.
  if (active && eventsNode !== active.id) {
    eventsNode = active.id;
    watchEvents();
  }
  if (active?.unseen) void api(`/api/nodes/${active.id}/seen`, {}).catch(() => undefined);
}

function renderHeader(project: Project | null, requirement: Requirement | null, node: NodeInfo | null): void {
  $("crumb").textContent = project ? [project.name, requirement?.title, node && node.kind === "repo" ? node.name : null].filter(Boolean).join(" / ") : "";
  const conn = $("conn");
  conn.textContent = connected ? "● 本地连接正常" : "○ 与服务断开";
  conn.classList.toggle("bad", !connected);
  const toggle = $("toggle-collapse");
  toggle.hidden = !node;
  toggle.textContent = term.collapsed ? "展开终端" : "收起终端";
}

function section(title: string, action?: HTMLElement): HTMLElement {
  return h("div", { class: "nav-section" }, h("span", {}, title), action ?? null);
}

function buildNav(project: Project | null): void {
  const nav = $("nav");
  const picker = h("select", { class: "picker", "aria-label": "项目" });
  if (!project) picker.append(h("option", { value: "", selected: true }, state!.projects.length ? "选择项目…" : "还没有项目"));
  for (const p of state!.projects) picker.append(h("option", { value: p.id, selected: p.id === project?.id }, p.name));
  picker.append(h("option", { value: "__new" }, "＋ 新建项目…"));
  picker.addEventListener("change", () => {
    if (picker.value === "__new") openProjectDialog();
    else if (picker.value) navigate({ projectId: picker.value, requirementId: null, nodeId: null });
  });
  nav.append(picker);
  if (!project) {
    nav.append(
      h(
        "div",
        { class: "nav-help" },
        h("p", {}, "一个项目登记多个仓库。在每个需求下，可以开项目级 Claude Code 讨论方案，也可以选一个仓库开 Claude Code 写代码。"),
        h("p", {}, "每个功能使用该仓库里独立的 worktree 和分支，多个 Claude Code 互不干扰。"),
      ),
    );
    return;
  }
  const requirements = state!.requirements.filter((r) => r.projectId === project.id);
  const repos = state!.repos.filter((r) => r.projectId === project.id);
  const reqList = h("div", { class: "rows" });
  for (const r of requirements) {
    const ns = nodesOf(r.id);
    const cls = ns.some((n) => n.attention) ? "warn" : ns.some((n) => n.status === "running") ? "run" : "off";
    reqList.append(
      h("div", { class: `row${r.id === route.requirementId ? " active" : ""}`, dataset: { req: r.id }, title: r.title, $click: () => openRequirement(r.id) },
        h("span", { class: `dot ${cls}` }),
        h("span", { class: "row-text" }, r.title),
      ),
    );
  }
  if (!requirements.length) reqList.append(h("div", { class: "empty" }, "还没有需求"));
  const repoList = h("div", { class: "rows" });
  for (const r of repos) {
    const tag = r.kind === "local" ? "本地" : r.cloneStatus === "ready" ? "克隆" : r.cloneStatus === "pending" ? "克隆中" : "克隆失败";
    repoList.append(
      h(
        "div",
        { class: "row", title: [r.location, r.note].filter(Boolean).join("\n"), $click: () => openRepoDialog(project.id, r) },
        h("span", { class: "row-text" }, r.name),
        h("span", { class: `tag ${r.kind === "git" ? r.cloneStatus : "ready"}` }, tag),
      ),
    );
  }
  if (!repos.length) repoList.append(h("div", { class: "empty" }, "还没有仓库"));
  nav.append(
    section("需求", button("＋ 新建", () => openRequirementDialog(project.id), "link")) ,
    reqList,
    section("项目仓库", button("＋ 添加", () => openRepoDialog(project.id), "link")),
    repoList,
  );
}

function worktreeLine(f: Feature | undefined): HTMLElement | null {
  if (!f) return null;
  const w = f.worktree;
  if (!w) return h("div", { class: "nc-meta warn-text" }, "工作目录不存在");
  const unstaged = w.staged + w.unstaged + w.untracked;
  return h(
    "div",
    { class: `nc-meta${w.dirty ? " dirty" : ""}` },
    `${w.commits ? `已提交 ${w.commits}` : "尚无新提交"} · ${unstaged ? `未提交 ${unstaged}` : "无未提交改动"}`,
  );
}

function nodeCard(n: NodeInfo): HTMLElement {
  const c = chip(n);
  const repo = n.repoId ? state!.repos.find((r) => r.id === n.repoId) : undefined;
  const feature = n.featureId ? state!.features.find((f) => f.id === n.featureId) : undefined;
  return h(
    "div",
    { class: `node-card${n.id === route.nodeId ? " active" : ""}${n.unseen ? " unseen" : ""}`, dataset: { node: n.id }, $click: () => selectNode(n.id, true) },
    h("div", { class: "nc-top" }, h("span", { class: "nc-kind" }, n.kind === "project" ? "项目 CC" : "仓库 CC"), h("span", { class: `chip ${c.cls}` }, c.label)),
    h("div", { class: "nc-title" }, n.name),
    feature && repo ? h("div", { class: "nc-meta" }, `${repo.name} · `, h("code", {}, feature.branch)) : h("div", { class: "nc-meta" }, "讨论需求与方案"),
    n.kind === "repo" ? worktreeLine(feature) : null,
    n.attention ? h("div", { class: "nc-attn" }, attentionText(n.attention)) : null,
  );
}

function buildTree(project: Project | null, requirement: Requirement | null): void {
  const tree = $("tree");
  if (!project) return;
  if (!requirement) {
    tree.append(
      h("h2", {}, "需求"),
      h("p", { class: "muted" }, "在左侧选择一个需求，或新建需求后开 Claude Code 会话。"),
      button("＋ 新建需求", () => openRequirementDialog(project.id), "block"),
    );
    return;
  }
  const root = state!.nodes.find((n) => n.kind === "project" && n.requirementId === requirement.id);
  const children = state!.nodes.filter((n) => n.kind === "repo" && n.requirementId === requirement.id);
  tree.append(
    h("div", { class: "req-head" }, h("h2", {}, requirement.title), requirement.brief ? h("p", { class: "brief", title: requirement.brief }, requirement.brief) : null),
    h("div", { class: "tree" }, root ? nodeCard(root) : null, children.length ? h("div", { class: "children" }, ...children.map(nodeCard)) : null),
    button("＋ 新建功能（选仓库开 CC）", () => openFeatureDialog(requirement), "block"),
  );
}

function confirmButton(label: string, confirmLabel: string, action: () => void, cls = ""): HTMLButtonElement {
  const b = button(label, () => {
    if (b.dataset.confirm === "1") {
      action();
      return;
    }
    b.dataset.confirm = "1";
    b.textContent = confirmLabel;
    b.classList.add("confirming");
    setTimeout(() => {
      if (!b.isConnected) return;
      delete b.dataset.confirm;
      b.textContent = label;
      b.classList.remove("confirming");
    }, 4000);
  }, cls);
  return b;
}

async function startNode(id: string, mode: "new" | "resume" = "new"): Promise<void> {
  try {
    const result = await api<{ restored?: string }>(`/api/nodes/${id}/start`, { mode });
    if (result.restored) toast(result.restored);
    term.focus();
  } catch (e) {
    toast((e as Error).message);
  }
}

async function stopNode(id: string, method: string): Promise<void> {
  try {
    await api(`/api/nodes/${id}/stop`, { method });
  } catch (e) {
    toast((e as Error).message);
  }
}

/** Takes the feature and its session out of the workbench; the worktree, branch and commits stay. */
async function removeFeature(n: NodeInfo, feature: Feature): Promise<void> {
  try {
    await request("DELETE", `/api/features/${feature.id}`);
    toast(`已移除功能“${n.name}”。worktree、分支和提交保留：${feature.path}`);
    navigate({ projectId: route.projectId, requirementId: n.requirementId, nodeId: null });
  } catch (e) {
    toast((e as Error).message);
  }
}

async function releaseNode(id: string): Promise<void> {
  try {
    await api(`/api/nodes/${id}/release`, {});
  } catch (e) {
    toast((e as Error).message);
  }
}

function info(label: string, value: string, title = value): HTMLElement {
  return h("span", { class: "info" }, h("span", { class: "info-label" }, label), h("code", { title }, value));
}

function buildNodeHead(n: NodeInfo, project: Project, requirement: Requirement): void {
  const head = $("stage-head");
  const c = chip(n);
  const repo = n.repoId ? state!.repos.find((r) => r.id === n.repoId) : undefined;
  const feature = n.featureId ? state!.features.find((f) => f.id === n.featureId) : undefined;
  const actions = h("div", { class: "nh-actions" });
  const noDir = !n.cwdExists;
  switch (n.status) {
    case "none":
      actions.append(button("启动 Claude Code", () => void startNode(n.id), "primary"));
      break;
    case "running":
      actions.append(button("中断本轮（Esc）", () => void stopNode(n.id, "esc")), confirmButton("结束会话", "确认结束会话？进程会被终止", () => void stopNode(n.id, "terminate")));
      break;
    case "unverified":
      actions.append(button("标记为已结束", () => void releaseNode(n.id)));
      break;
    case "exited":
      if (n.run?.prompts) actions.append(button("继续原会话", () => void startNode(n.id, "resume"), "primary"));
      if (n.run?.prompts) actions.append(confirmButton("另开新会话", "确认另开新会话？", () => void startNode(n.id), ""));
      else actions.append(button("启动 Claude Code", () => void startNode(n.id), "primary"));
      break;
  }
  if (feature && n.status !== "running" && n.status !== "unverified") {
    actions.append(confirmButton("移除功能", "确认移除？worktree、分支和提交会保留", () => void removeFeature(n, feature)));
  }
  if (noDir) for (const b of actions.querySelectorAll("button")) b.disabled = true;
  const notes: (string | null)[] = [describe(n), unconfirmedText(n) || null];
  if (noDir) notes.push(`工作目录不存在：${n.cwd}`);
  if (n.attention) notes.push(attentionText(n.attention));
  head.append(
    h(
      "div",
      { class: "nh-row" },
      h("h1", {}, n.name),
      h("span", { class: `chip ${c.cls}` }, c.label),
      h("span", { class: "nh-kind" }, n.kind === "project" ? "项目级 CC · 讨论需求与方案" : `仓库 CC · ${repo?.name ?? ""}`),
      actions,
    ),
    h(
      "div",
      { class: "nh-meta" },
      info("归属", `${project.name} / ${requirement.title}`),
      feature ? info("分支", feature.branch) : null,
      feature?.worktree ? info("提交", `${feature.worktree.commit.slice(0, 8)}${feature.worktree.commits ? `（比基线多 ${feature.worktree.commits} 个提交）` : ""}`) : null,
      info("目录", shortPath(n.cwd), n.cwd),
    ),
    h("div", { class: `nh-status${n.attention ? " has-attn" : ""}` }, notes.filter(Boolean).join(" · ")),
  );
}

function repoStatus(r: Repo): string {
  if (r.kind === "local") return "本地仓库";
  return r.cloneStatus === "ready" ? "已克隆到 Banyan 数据目录" : r.cloneStatus === "pending" ? "克隆中…" : r.cloneStatus === "error" ? `克隆失败：${r.cloneError ?? "未知原因"}` : "等待克隆";
}

function buildOverview(project: Project): void {
  const head = $("stage-head");
  const requirements = state!.requirements.filter((r) => r.projectId === project.id);
  const repos = state!.repos.filter((r) => r.projectId === project.id);
  const reqRows = h("div", { class: "list" });
  for (const r of requirements) {
    const ns = nodesOf(r.id);
    const running = ns.filter((n) => n.status === "running").length;
    const waiting = ns.filter((n) => n.attention).length;
    reqRows.append(
      h(
        "div",
        { class: "list-row" },
        h("div", { class: "list-main" }, h("div", { class: "list-title" }, r.title), h("div", { class: "muted" }, `${ns.length - 1} 个功能会话 · ${running} 个运行中${waiting ? ` · ${waiting} 个待人回应` : ""}`)),
        button("打开", () => openRequirement(r.id)),
      ),
    );
  }
  if (!requirements.length) reqRows.append(h("div", { class: "empty" }, "还没有需求。新建需求后，可以开项目级 CC，或选仓库开 CC。"));
  const repoRows = h("div", { class: "list" });
  for (const r of repos) {
    repoRows.append(
      h(
        "div",
        { class: "list-row" },
        h(
          "div",
          { class: "list-main" },
          h("div", { class: "list-title" }, r.name, h("span", { class: `tag ${r.kind === "git" ? r.cloneStatus : "ready"}` }, r.kind === "local" ? "本地路径" : "Git 地址")),
          h("div", { class: "muted mono", title: r.location }, r.location),
          r.note ? h("div", { class: "muted" }, r.note) : null,
          r.kind === "git" ? h("div", { class: `muted${r.cloneStatus === "error" ? " warn-text" : ""}` }, repoStatus(r)) : null,
        ),
        button("编辑", () => openRepoDialog(project.id, r)),
      ),
    );
  }
  if (!repos.length) repoRows.append(h("div", { class: "empty" }, "还没有仓库。可以登记本地路径或 Git 地址，并备注用途。"));
  head.append(
    h("div", { class: "overview" },
      h("h1", {}, project.name),
      h("p", { class: "muted" }, "项目级 CC 的工作目录：", h("code", { title: project.dir }, project.dir)),
      h("div", { class: "ov-actions" }, button("＋ 新建需求", () => openRequirementDialog(project.id), "primary"), button("＋ 添加仓库", () => openRepoDialog(project.id))),
      h("h3", {}, "需求"),
      reqRows,
      h("h3", {}, "项目仓库"),
      repoRows,
    ),
  );
}

function buildHome(): void {
  const head = $("stage-head");
  const cards = h("div", { class: "list" });
  for (const p of state!.projects) {
    const requirements = state!.requirements.filter((r) => r.projectId === p.id).length;
    const repos = state!.repos.filter((r) => r.projectId === p.id).length;
    cards.append(
      h(
        "div",
        { class: "list-row" },
        h("div", { class: "list-main" }, h("div", { class: "list-title" }, p.name), h("div", { class: "muted mono", title: p.dir }, `${requirements} 个需求 · ${repos} 个仓库 · ${p.dir}`)),
        button("打开", () => navigate({ projectId: p.id, requirementId: null, nodeId: null })),
      ),
    );
  }
  head.append(
    h("div", { class: "overview" },
      h("h1", {}, "项目"),
      h("p", { class: "muted" }, "重新打开项目可以找到已登记的仓库和需求；每个需求的对话和会话各自独立。"),
      h("div", { class: "ov-actions" }, button("＋ 新建项目", () => openProjectDialog(), "primary")),
      cards,
    ),
  );
}

function buildHead(project: Project | null, requirement: Requirement | null, node: NodeInfo | null): void {
  const head = $("stage-head");
  if (!project) return buildHome();
  if (!requirement) return buildOverview(project);
  if (!node) {
    head.append(h("div", { class: "overview" }, h("p", { class: "muted" }, "这个需求下还没有会话节点。")));
    return;
  }
  buildNodeHead(node, project, requirement);
}

interface Notice {
  node: string;
  kind: "warn" | "reply";
  text: string;
}

/** What waits for this person in nodes they are not looking at. */
function noticeItems(): Notice[] {
  const items: Notice[] = [];
  for (const n of state?.nodes ?? []) {
    if (n.id === route.nodeId) continue;
    if (n.attention) items.push({ node: n.id, kind: "warn", text: `「${n.name}」${attentionText(n.attention)}` });
    else if (n.unseen) items.push({ node: n.id, kind: "reply", text: `「${n.name}」已回复，等你继续` });
  }
  return items;
}

function buildNotices(items: Notice[]): void {
  const box = $("notices");
  if (loggedOut) {
    box.append(h("div", { class: "banner" }, "工作台会话无效或已过期，需要重新登录。以下为断开前的状态，不代表当前情况。"));
    return;
  }
  if (!connected && state) {
    box.append(h("div", { class: "banner" }, "与 Banyan 服务的连接已断开，正在重连。以下为断开前的状态，不代表当前情况。"));
  }
  // Notices never move focus or switch the visible node; "前往" only navigates.
  for (const item of items) {
    box.append(
      h("div", { class: `item ${item.kind}`, dataset: { node: item.node } }, h("span", {}, item.text), button("前往", () => selectNode(item.node, true), "link")),
    );
  }
}

// ---------- dialogs ----------

let toastTimer: number | undefined;
/** A short message at the bottom of the page; it disappears on its own and takes no focus. */
function toast(message: string): void {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  el.classList.remove("show");
  void el.offsetWidth;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => (el.hidden = true), 250);
  }, 7000);
}

function formDialog(opts: {
  title: string;
  submit: string;
  fields: HTMLElement[];
  /** Returns false to keep the dialog open; errors go into the message line. */
  onSubmit: () => Promise<boolean | void>;
  /** Further actions offered beside the main one, e.g. retrying a failed clone. */
  extras?: (close: () => void) => HTMLElement[];
}): void {
  const modal = $<HTMLDialogElement>("modal");
  const error = h("div", { class: "form-error", role: "alert" });
  const close = () => modal.close();
  const submit = h("button", { type: "submit", class: "primary" }, opts.submit);
  const cancel = h("button", { type: "button" }, "取消");
  cancel.addEventListener("click", close);
  const form = h("form", { class: "dialog-form" }, h("h2", {}, opts.title), ...opts.fields, error, h("div", { class: "dialog-actions" }, ...(opts.extras?.(close) ?? []), h("span", { class: "spacer" }), cancel, submit));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = "";
    submit.disabled = true;
    try {
      if ((await opts.onSubmit()) === false) return;
      modal.close();
    } catch (err) {
      error.textContent = (err as Error).message;
    } finally {
      submit.disabled = false;
    }
  });
  clear(modal);
  modal.append(form);
  modal.addEventListener(
    "close",
    () => {
      clear(modal);
      term.focus();
    },
    { once: true },
  );
  modal.showModal();
  (opts.fields[0]?.querySelector("input:not([disabled]), select:not([disabled]), textarea") as HTMLElement | null)?.focus();
}

function waitUntil(cond: () => boolean, ms = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (cond()) return resolve();
      if (Date.now() - started > ms) return reject(new Error("工作台没有及时更新状态，请刷新页面"));
      setTimeout(tick, 50);
    };
    tick();
  });
}

function openProjectDialog(): void {
  const name = h("input", { name: "name", required: true, maxlength: 80, placeholder: "例如：账号池" });
  const dir = h("input", { name: "dir", placeholder: "留空使用 Banyan 数据目录下的 projects/<编号>" });
  formDialog({
    title: "新建项目",
    submit: "创建",
    fields: [
      field("项目名称", name),
      field("项目目录（可选）", dir, "项目级 Claude Code 在这里工作，可以写方案和笔记。填已有的目录时请用绝对路径。"),
    ],
    onSubmit: async () => {
      const { project } = await api<{ project: Project }>("/api/projects", { name: name.value.trim(), dir: dir.value.trim() });
      await waitUntil(() => state!.projects.some((p) => p.id === project.id));
      navigate({ projectId: project.id, requirementId: null, nodeId: null });
    },
  });
}

function openRequirementDialog(projectId: string): void {
  const title = h("input", { name: "title", required: true, maxlength: 120, placeholder: "例如：授权续期" });
  const brief = h("textarea", { name: "brief", rows: 4, maxlength: 4000, placeholder: "可选。需求说明、约束或背景，供你自己参考。" });
  formDialog({
    title: "新建需求",
    submit: "创建",
    fields: [field("需求名称", title), field("说明（可选）", brief)],
    onSubmit: async () => {
      const { requirement } = await api<{ requirement: Requirement }>("/api/requirements", { projectId, title: title.value.trim(), brief: brief.value.trim() });
      await waitUntil(() => state!.requirements.some((r) => r.id === requirement.id));
      navigate({ projectId, requirementId: requirement.id, nodeId: null });
    },
  });
}

function openRepoDialog(projectId: string, repo?: Repo): void {
  const editing = !!repo;
  const kindLocal = h("input", { type: "radio", name: "kind", value: "local", checked: repo?.kind !== "git" });
  const kindGit = h("input", { type: "radio", name: "kind", value: "git", checked: repo?.kind === "git" });
  const location = h("input", { name: "location", required: true, value: repo?.location ?? "", disabled: editing, placeholder: "/path/to/repo 或 git@host:group/repo.git" });
  const name = h("input", { name: "name", maxlength: 80, value: repo?.name ?? "", placeholder: "留空使用目录名" });
  const note = h("textarea", { name: "note", rows: 2, maxlength: 500, placeholder: "用途备注，例如：订单后端服务" }, repo?.note ?? "");
  const kindRow = h("div", { class: "radios" }, h("label", {}, kindLocal, " 本地路径"), h("label", {}, kindGit, " Git 地址（Banyan 克隆到数据目录）"));
  formDialog({
    title: editing ? `仓库：${repo!.name}` : "添加仓库",
    submit: editing ? "保存" : "添加",
    fields: editing
      ? [field("名称", name), field("用途备注", note), field("地址", h("input", { value: repo!.location, readOnly: true }))]
      : [
          field("类型", kindRow, "同一个仓库只需要添加一次：填它的本地路径或 Git 地址都可以，Banyan 会认出已经登记过的。"),
          field("路径或地址", location),
          field("名称（可选）", name),
          field("用途备注（可选）", note),
        ],
    onSubmit: async () => {
      if (editing) {
        await request("PATCH", `/api/repos/${repo!.id}`, { name: name.value.trim(), note: note.value.trim() });
        return;
      }
      const { repo: created } = await api<{ repo: Repo }>(`/api/projects/${projectId}/repos`, { kind: kindGit.checked ? "git" : "local", location: location.value.trim(), name: name.value.trim(), note: note.value.trim() });
      await waitUntil(() => state!.repos.some((r) => r.id === created.id));
    },
    extras: editing
      ? (close) => {
          const out: HTMLElement[] = [];
          if (repo!.kind === "git" && repo!.cloneStatus === "error") {
            out.push(
              button("重试克隆", () => {
                void api(`/api/repos/${repo!.id}/clone`, {}).then(close).catch((e: Error) => toast(e.message));
              }),
            );
          }
          // The workbench refuses while a feature is being developed in this repository.
          out.push(
            confirmButton("移除仓库", "确认移除？", () =>
              request("DELETE", `/api/repos/${repo!.id}`)
                .then(close)
                .catch((e: Error) => toast(e.message)),
            ),
          );
          return out;
        }
      : undefined,
  });
}

function openFeatureDialog(req: Requirement): void {
  const repos = state!.repos.filter((r) => r.projectId === req.projectId);
  const usable = (r: Repo) => r.kind === "local" || r.cloneStatus === "ready";
  const select = h("select", { name: "repo", required: true });
  for (const r of repos) {
    const suffix = r.kind === "local" ? "本地" : r.cloneStatus === "ready" ? "克隆" : r.cloneStatus === "pending" ? "克隆中，暂不可用" : "克隆失败，暂不可用";
    select.append(h("option", { value: r.id, disabled: !usable(r) }, `${r.name}（${suffix}）`));
  }
  if (!repos.some(usable)) select.append(h("option", { value: "", disabled: true }, "项目里还没有可用的仓库"));
  const title = h("input", { name: "title", required: true, maxlength: 120, placeholder: "例如：后端取消订单" });
  const branch = h("input", { name: "branch", maxlength: 200, placeholder: "留空自动生成：banyan/<功能名>-<编号>" });
  formDialog({
    title: "新建功能并打开 Claude Code",
    submit: "创建并打开 Claude Code",
    fields: [
      field("仓库", select, "功能从仓库当前的提交新建分支和 worktree；同一仓库的其他功能不受影响。"),
      field("功能名称", title),
      field("分支（可选）", branch),
    ],
    onSubmit: async () => {
      if (!select.value) throw new Error("请选择一个可用的仓库");
      const created = await api<{ feature: Feature; node: NodeInfo }>(`/api/requirements/${req.id}/features`, { repoId: select.value, title: title.value.trim(), branch: branch.value.trim() });
      await waitUntil(() => state!.nodes.some((n) => n.id === created.node.id));
      lastNode.set(req.id, created.node.id);
      navigate({ projectId: req.projectId, requirementId: req.id, nodeId: created.node.id });
      void startNode(created.node.id);
    },
  });
}

// ---------- events, collapse, connection ----------

async function loadEvents(): Promise<void> {
  const body = $("events-body");
  const id = route.nodeId;
  if (!id) return;
  try {
    const data = await api<{ timeline: TimelineEntry[] }>(`/api/nodes/${id}/timeline`);
    if (route.nodeId !== id || !$<HTMLDetailsElement>("events").open) return;
    clear(body);
    body.append(
      h("div", { class: "ev-hint" }, "Claude Code 的 hook 事件，由工作台核对会话标识后记录；只存在内存中。"),
      ...data.timeline.slice(-200).reverse().map((e) => h("div", { class: `ev effect-${e.effect}` }, `${shortTime(e.at)} ${e.matched ? " " : "!"} ${e.event}${e.detail ? ` ${e.detail}` : ""}`)),
    );
  } catch (e) {
    body.textContent = (e as Error).message;
  }
}

let eventsTimer: number | undefined;
let eventsNode: string | null = null;
function watchEvents(): void {
  clearInterval(eventsTimer);
  if ($<HTMLDetailsElement>("events").open) {
    void loadEvents();
    eventsTimer = setInterval(() => void loadEvents(), 2000);
  }
}

function toggleCollapse(): void {
  term.collapsed = !term.collapsed;
  $("terminals").classList.toggle("collapsed", term.collapsed);
  renderHeader(current().project, current().requirement, current().node);
  term.refit();
  if (!term.collapsed) term.focus();
}

/**
 * Shows the entry form. Without a session this page can do nothing: its sockets are closed and
 * the panes stay as they are, for when the person has entered again.
 */
function showLoginNeeded(reason = ""): void {
  loggedOut = true;
  connected = false;
  term.stopped = true;
  control?.close();
  control = null;
  $("logout").hidden = true;
  $("stage").classList.add("plain");
  const head = $("stage-head");
  clear(head);
  signatures.head = "login";
  const passphrase = h("input", { type: "password", name: "passphrase", autocomplete: "current-password", placeholder: "进入口令", "aria-label": "进入口令" });
  const error = h("div", { class: "form-error", role: "alert" }, reason);
  const how = h("p", { class: "muted" }, "正在确认是否已设置进入口令…");
  const form = h("form", { class: "login-form" }, passphrase, h("button", { type: "submit", class: "primary" }, "进入"), error);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.textContent = "";
    try {
      const res = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ passphrase: passphrase.value }) });
      const data = (await res.json().catch(() => ({}))) as { session?: string; error?: string };
      if (!res.ok || !data.session) throw new Error(data.error ?? (res.status === 429 ? "尝试次数过多，请稍后再试" : "进不去"));
      localStorage.setItem(SESSION_KEY, data.session);
      passphrase.value = "";
      await entered();
    } catch (e2) {
      error.textContent = (e2 as Error).message;
      passphrase.select();
    }
  });
  head.append(
    h("div", { class: "overview" },
      h("h1", {}, "Banyan"),
      h("p", {}, "输入进入口令。"),
      form,
      how,
    ),
  );
  // What there is to do depends on whether the owner has set a passphrase yet.
  const setHere = h("code", {}, "sh workbench/scripts/banyan.sh passwd");
  void fetch("/api/auth-status")
    .then((r) => r.json() as Promise<{ configured?: boolean }>)
    .then((status) => {
      if (status.configured) {
        how.textContent = "忘了口令或想换一个，在运行 Banyan 的终端里重新设置（已进入的浏览器都要重新输入）：";
        how.append(setHere);
      } else {
        how.textContent = "还没有设置进入口令。在能运行 Banyan 的终端里执行下面这条命令，按提示输入（只需一次）：";
        how.append(setHere);
      }
    })
    .catch(() => (how.textContent = "无法连接 Banyan 服务。"));
  patch($("notices"), "notices", "", () => buildNotices(noticeItems()));
  term.select(null, false);
  passphrase.focus();
}

async function logout(): Promise<void> {
  try {
    await api("/api/logout", {});
  } catch {
    /* the session may already be gone */
  }
  localStorage.removeItem(SESSION_KEY);
  showLoginNeeded("已退出。");
}

/** After entering in this page: it keeps its panes, only the sockets are reopened. */
async function entered(): Promise<void> {
  loggedOut = false;
  // A page opened without a place in the address bar returns to where the person last was.
  if (!location.hash || location.hash === "#") {
    const saved = localStorage.getItem(ROUTE_KEY);
    if (saved) history.replaceState(null, "", saved);
  }
  route = parseHash(location.hash);
  $("logout").hidden = false;
  term.resume();
  connectControl();
}

function connectControl(attempt = 0): void {
  if (loggedOut) return;
  control?.close();
  const ws = new WebSocket(`ws://${location.host}/ws/control`, ["banyan.v1", `banyan.auth.${session() ?? ""}`]);
  control = ws;
  ws.onopen = () => {
    attempt = 0;
    connected = true;
    render();
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.t !== "state") return;
    state = msg as State;
    render();
  };
  ws.onclose = () => {
    if (control !== ws) return;
    control = null;
    connected = false;
    if (loggedOut) return;
    render();
    // A rejected handshake gives no reason to the page; ask the API whether the session is valid.
    void api("/api/state").catch(() => undefined);
    setTimeout(() => connectControl(attempt + 1), Math.min(5000, 300 * 2 ** attempt));
  };
}

async function onHashChange(first: boolean): Promise<void> {
  if (!session()) return showLoginNeeded();
  if (first) {
    // Without a place in the address bar, return to where the person last was.
    if (!parseHash(location.hash).projectId && localStorage.getItem(ROUTE_KEY)) {
      const saved = parseHash(localStorage.getItem(ROUTE_KEY)!);
      if (saved.projectId) {
        route = saved;
        history.replaceState(null, "", hashOf(saved));
      }
    }
    $("logout").hidden = false;
    connectControl();
  }
  route = parseHash(location.hash);
  render();
}

async function main(): Promise<void> {
  onAuthLost(() => showLoginNeeded());
  $("toggle-collapse").addEventListener("click", toggleCollapse);
  $("logout").addEventListener("click", () => void logout());
  $("events").addEventListener("toggle", watchEvents);
  $("events-refresh")?.addEventListener("click", () => void loadEvents());
  window.addEventListener("hashchange", () => void onHashChange(false));
  await onHashChange(true);
  // Read-only access for an automated browser driver and for troubleshooting.
  (window as unknown as { __banyan: unknown }).__banyan = {
    ...term.inspect(),
    route: () => ({ ...route }),
    /** The last state the workbench pushed, as the page received it. */
    state: () => state,
    notices: () => [...document.querySelectorAll("#notices .item")].map((e) => ({ node: (e as HTMLElement).dataset.node ?? "", text: e.querySelector("span")?.textContent ?? "" })),
    chips: () => Object.fromEntries([...document.querySelectorAll(".node-card")].map((e) => [(e as HTMLElement).dataset.node, e.querySelector(".chip")?.textContent])),
  };
}

void main();
