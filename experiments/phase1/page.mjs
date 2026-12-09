// Ways into the page for the acceptance scenario: the same clicks a person makes, found by the
// page's stable markers (data-action, data-node, data-req, data-project; see workbench/DESIGN.md).
//
// The tree of a requirement is its main view; a session's terminal is entered from a card and left
// with "回到树" (the session keeps running).
//
// What can be done to a project, a requirement, a repository or a feature is in the menu at the end
// of its row or at the corner of its card ("more"); right-clicking opens the same menu. Before
// something is taken out of the workbench, a confirmation says what leaves, what stays and what
// still runs.
export const entered = () => !!window.__banyan?.connected?.() && !!window.__banyan.state?.();

export const connected = (page, timeout = 20_000) => page.waitForFunction(entered, null, { timeout });

export const disconnected = (page, timeout = 20_000) =>
  page.waitForFunction(() => !!window.__banyan && window.__banyan.state && !window.__banyan.connected?.(), null, { timeout }).catch(() => undefined);

/** Brings a panel to a state through its own button; the page remembers the state, so it is read first. */
export async function ensurePanel(page, action, on) {
  // A button that is not on the page has nothing to bring to a state.
  const button = page.locator(`[data-action=${action}]`).first();
  if ((await button.count()) === 0) return;
  for (let i = 0; i < 2; i++) {
    const pressed = (await button.getAttribute("aria-pressed")) === "true";
    if (pressed === on) break;
    await button.click();
    await page.waitForTimeout(350);
  }
}

/** A project in the sidebar with what is under it. Another project is opened, and shown open, by a click on its row; the project the person is in is folded by such a click (since 2026-12-09), so its row is clicked only while it is folded. */
export async function showProject(page, projectId) {
  await ensurePanel(page, "toggle-sidebar", true);
  const row = page.locator(`[data-slot="sidebar"] [data-project="${projectId}"]`);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await page.waitForTimeout(500);
}

/** Whether the tree of a requirement is the view on screen. */
export const treeShown = (page) => page.evaluate(() => !!document.querySelector('[data-slot="tree-view"]'));

/** Shows the requirement's tree, from wherever the page is: its project in the sidebar, then the requirement. */
export async function showRequirement(page, requirementId) {
  const state = await page.evaluate(() => window.__banyan.state());
  const requirement = state.requirements.find((r) => r.id === requirementId);
  await showProject(page, requirement.projectId);
  await page.click(`[data-action="open-requirement"][data-req="${requirementId}"]`);
  await page.waitForSelector('[data-slot="tree-view"]', { timeout: 15_000 });
  await page.waitForTimeout(500);
}

/** Leaves the session on screen and returns to the tree of its requirement; the session keeps running. */
export async function backToTree(page) {
  if (!(await page.evaluate(() => window.__banyan.active())) && (await treeShown(page))) return;
  await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
  await page.waitForSelector('[data-slot="tree-view"]', { timeout: 15_000 });
  await page.waitForTimeout(500);
}

/** The session on screen shows its screen: since 2026-12-09 the page holds one terminal, and a session entered again gets its screen from the workbench before it is shown. */
export async function screenArrived(page) {
  await page.waitForSelector(".term-pane.active.ready", { timeout: 15_000 });
  await page.waitForTimeout(150);
}

/** Enters a session from its card in the tree. A session already on screen stays as it is. */
export async function selectSession(page, id) {
  if ((await page.evaluate(() => window.__banyan.active())) === id) return;
  if (!(await page.$(`[role="treeitem"][data-node="${id}"]`))) await backToTree(page);
  await page.click(`[role="treeitem"][data-node="${id}"]`);
  await page.waitForFunction((node) => window.__banyan.active() === node, id, { timeout: 15_000 });
  await screenArrived(page);
  await page.waitForTimeout(350);
}

/** The main action for the session on screen: on its empty screen when there is one, else in the bar above the terminal. */
export async function primary(page, action) {
  const selector = await page.evaluate(
    (a) => (document.querySelector(`[data-page="no-screen"] [data-action="${a}"]`) ? `[data-page="no-screen"] [data-action="${a}"]` : `[data-slot="active-controls"] [data-action="${a}"]`),
    action,
  );
  await page.click(selector);
}

/** An item of the session's "more" menu; answers the confirmation when one follows. */
export async function menuAction(page, item, confirm = false) {
  await page.click("[data-action=node-more]");
  await page.waitForTimeout(300);
  await page.click(`[role="menu"] [data-action="${item}"]`);
  await page.waitForTimeout(400);
  if (confirm) {
    await page.click('[role="alertdialog"] [data-action="confirm"]');
    await page.waitForTimeout(300);
  }
}

/** Goes to a waiting session from the bell's list, the one way the page offers. */
export async function gotoWaiting(page, nodeId) {
  await page.click("[data-action=attention]");
  await page.waitForSelector("[data-slot=attention-list]", { timeout: 5000 });
  await page.click(`[data-slot=attention-list] [data-action="goto"][data-node="${nodeId}"]`);
  await page.waitForFunction((id) => window.__banyan.active() === id, nodeId, { timeout: 15_000 });
  await screenArrived(page);
  await page.waitForTimeout(700);
}

const textOf = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim() ?? "", selector);

/** What the page says about the session on screen: its status and actions in the bar above the terminal, and the empty screen if there is one. */
export async function headText(page) {
  return [await textOf(page, '[data-slot="active-controls"]'), await textOf(page, '[data-page="no-screen"]')].filter(Boolean).join(" · ");
}

const readRows = (page) => page.evaluate(() => [...document.querySelectorAll('[role="treeitem"]')].map((e) => (e.getAttribute("title") ?? e.innerText).replace(/\s+/g, " ")));

/** The cards of the requirement's tree as they read: name, what it works on, status and what it waits for. */
export async function listRows(page) {
  const active = await page.evaluate(() => window.__banyan.active());
  if (!active) return readRows(page);
  // The tree is not on screen while a session is: show it, read it, and come back to the session.
  await backToTree(page);
  const rows = await readRows(page);
  await selectSession(page, active);
  return rows;
}

/** A screenshot of the requirement's tree while a session is on screen: shows the tree, saves, and comes back. */
export async function treeShot(page, file) {
  const active = await page.evaluate(() => window.__banyan.active());
  if (active) await backToTree(page);
  await page.waitForTimeout(600);
  await page.screenshot({ path: file });
  if (active) await selectSession(page, active);
}

/** The newest toast, if any (the newest comes first in the page). */
export const toastText = (page) => page.evaluate(() => document.querySelector("[data-sonner-toast]")?.textContent ?? "");

/** One text, as the page shows it, or "". */
export const shownText = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim() ?? "", selector);

/** What the menu on screen offers. */
export const menuItems = (page) =>
  page.evaluate(() => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((e) => ({ action: e.dataset.action, text: e.textContent.replace(/\s+/g, " ").trim(), disabled: e.getAttribute("aria-disabled") === "true" })));

const MENU_UP = { timeout: 5000 };

/** Opens the menu at the end of a row of the sidebar (the row is found by data-project, data-req or data-repo). Its button has its place only while the row is pointed at; right-clicking the row opens the same menu. */
export async function openRowMenu(page, attr, id, { rightClick = false } = {}) {
  const row = `[data-slot="sidebar"] [data-slot="item"]:has([${attr}="${id}"])`;
  await page.hover(row);
  await page.waitForTimeout(250);
  if (rightClick) await page.click(row, { button: "right" });
  else await page.click(`${row} [data-action="row-more"]`);
  await page.waitForSelector("[role=menu]", MENU_UP);
  await page.waitForTimeout(250);
  return menuItems(page);
}

/** Opens the menu of a session's card in the tree (a feature's), or the one at the right of the tree's title (the requirement's). */
export async function openTreeMenu(page, where, nodeId) {
  if (where === "card") {
    const card = `[role="treeitem"][data-node="${nodeId}"]`;
    await page.hover(card);
    await page.waitForTimeout(250);
    await page.click(`${card} [data-action="card-more"]`);
  } else await page.click('[data-slot="tree-view"] [data-action="tree-more"]');
  await page.waitForSelector("[role=menu]", MENU_UP);
  await page.waitForTimeout(250);
  return menuItems(page);
}

/** Chooses an item of the menu on screen. */
export async function choose(page, action) {
  await page.click(`[role="menu"] [data-action="${action}"]`);
  await page.waitForSelector("[role=menu]", { state: "detached", ...MENU_UP }).catch(() => undefined);
  await page.waitForTimeout(350);
}

/** Closes the menu on screen without choosing. */
export async function closeMenu(page) {
  await page.keyboard.press("Escape");
  await page.waitForSelector("[role=menu]", { state: "detached", ...MENU_UP }).catch(() => undefined);
  await page.waitForTimeout(350);
}

/** Closes a form or a confirmation that a failed step left open, without touching a session: nothing is sent to a terminal, and a key is pressed only while a form is open (it keeps the keyboard to itself). */
export async function dismissDialogs(page) {
  for (let i = 0; i < 3 && (await page.$("[role=alertdialog], [role=dialog]")); i++) {
    if (await page.$("[role=alertdialog]")) await page.click('[role="alertdialog"] button:has-text("取消")').catch(() => page.keyboard.press("Escape"));
    else await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}

/** The confirmation on screen: what it says, the button that answers it, and whether that button can be pressed. Null when there is none. */
export async function askText(page) {
  return page.evaluate(() => {
    const d = document.querySelector("[role=alertdialog]");
    if (!d) return null;
    const ok = d.querySelector('[data-action="confirm"]');
    return { kind: d.dataset.kind ?? "", text: d.textContent.replace(/\s+/g, " ").trim(), confirm: ok?.textContent.trim() ?? "", disabled: ok ? ok.disabled : null, kept: [...d.querySelectorAll('[data-slot="kept-list"] li')].map((e) => e.textContent.replace(/\s+/g, " ").trim()) };
  });
}

const ASK_GONE = { state: "detached", timeout: 30000 };

/** Answers the confirmation on screen with its own button. The dialog closes when the workbench has done it. */
export async function confirmAsk(page) {
  await page.click('[role="alertdialog"] [data-action="confirm"]');
  await page.waitForSelector("[role=alertdialog]", ASK_GONE);
  await page.waitForTimeout(350);
}

/** Answers the confirmation on screen with "取消". */
export async function cancelAsk(page) {
  await page.click('[role="alertdialog"] [data-action="cancel"], [role="alertdialog"] button:has-text("取消")');
  await page.waitForSelector("[role=alertdialog]", { state: "detached", ...MENU_UP });
  await page.waitForTimeout(350);
}
