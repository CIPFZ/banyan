// Ways into the page for the acceptance scenario: the same clicks a person makes, found by the
// page's stable markers (data-action, data-node, data-req, data-project; see workbench/DESIGN.md).
//
// The tree of a requirement is its main view; a session's terminal is entered from a card and left
// with "回到树" (the session keeps running).
export const entered = () => !!window.__banyan?.connected?.() && !!window.__banyan.state?.();

export const connected = (page, timeout = 20_000) => page.waitForFunction(entered, null, { timeout });

export const disconnected = (page, timeout = 20_000) =>
  page.waitForFunction(() => !!window.__banyan && window.__banyan.state && !window.__banyan.connected?.(), null, { timeout }).catch(() => undefined);

/** Brings a panel to a state through the toolbar's own button; the page remembers the state, so it is read first. */
export async function ensurePanel(page, action, on) {
  // A button that is not on the page (the inspector exists only while a session is on screen)
  // has nothing to bring to a state.
  const button = page.locator(`[data-action=${action}]`).first();
  if ((await button.count()) === 0) return;
  // The inspector cannot be opened while focus mode is on.
  if (on && action !== "toggle-focus") await ensurePanel(page, "toggle-focus", false);
  for (let i = 0; i < 2; i++) {
    const pressed = (await button.getAttribute("aria-pressed")) === "true";
    if (pressed === on) break;
    await button.click();
    await page.waitForTimeout(350);
  }
}

export async function showProject(page, projectId) {
  await ensurePanel(page, "toggle-focus", false);
  await ensurePanel(page, "toggle-sidebar", true);
  // The chosen project's row says "collapse-project"; either way a click shows the project.
  await page.click(`[data-slot="sidebar"] [data-project="${projectId}"]`);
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

/** Enters a session from its card in the tree. A session already on screen stays as it is. */
export async function selectSession(page, id) {
  if ((await page.evaluate(() => window.__banyan.active())) === id) return;
  if (!(await page.$(`[role="treeitem"][data-node="${id}"]`))) await backToTree(page);
  await page.click(`[role="treeitem"][data-node="${id}"]`);
  await page.waitForFunction((node) => window.__banyan.active() === node, id, { timeout: 15_000 });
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

/** The newest toast, if any. */
export const toastText = (page) => page.evaluate(() => document.querySelector("[data-sonner-toast]")?.textContent ?? "");
