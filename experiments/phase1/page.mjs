// Ways into the React page for the acceptance scenario: the same clicks a person makes, found by
// the page's stable markers (data-action, data-node, data-req, data-project; see workbench/DESIGN.md).
export const entered = () => !!window.__banyan?.connected?.() && !!window.__banyan.state?.();

export const connected = (page, timeout = 20_000) => page.waitForFunction(entered, null, { timeout });

export const disconnected = (page, timeout = 20_000) =>
  page.waitForFunction(() => !!window.__banyan && window.__banyan.state && !window.__banyan.connected?.(), null, { timeout }).catch(() => undefined);

/** Brings a panel to a state through the toolbar's own button; the page remembers the state, so it is read first. */
export async function ensurePanel(page, action, on) {
  // A button that is not on the page (the list and the inspector exist only inside a requirement)
  // has nothing to bring to a state.
  const button = page.locator(`[data-action=${action}]`).first();
  if ((await button.count()) === 0) return;
  // The other panels cannot be opened while focus mode is on.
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

/** Shows the requirement's sessions, from wherever the page is: its project in the sidebar, then the requirement. */
export async function showRequirement(page, requirementId) {
  const state = await page.evaluate(() => window.__banyan.state());
  const requirement = state.requirements.find((r) => r.id === requirementId);
  await showProject(page, requirement.projectId);
  await page.click(`[data-action="open-requirement"][data-req="${requirementId}"]`);
  await page.waitForTimeout(500);
  await ensurePanel(page, "toggle-sessions", true);
}

/** Shows a session: its tab when it is open, else its row in the list. */
export async function selectSession(page, id) {
  if (await page.$(`[role="tab"][data-node="${id}"]`)) await page.click(`[role="tab"][data-node="${id}"]`);
  else {
    await ensurePanel(page, "toggle-sessions", true);
    await page.click(`[role="treeitem"][data-node="${id}"]`);
  }
  await page.waitForTimeout(350);
}

/** The main action for the session on screen: on its empty screen when there is one, else in the tab strip. */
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
  await page.click(`[data-slot="attention-list"] [data-action="goto"][data-node="${nodeId}"]`);
  await page.waitForTimeout(700);
}

const textOf = (page, selector) => page.evaluate((s) => document.querySelector(s)?.textContent?.replace(/\s+/g, " ").trim() ?? "", selector);

/** What the page says about the session on screen: its status and actions in the tab strip, and the empty screen if there is one. */
export async function headText(page) {
  return [await textOf(page, '[data-slot="active-controls"]'), await textOf(page, '[data-page="no-screen"]')].filter(Boolean).join(" · ");
}

/** The session rows of the list as they read, one line each. */
export async function listRows(page) {
  return page.evaluate(() => [...document.querySelectorAll("[role=treeitem]")].map((e) => (e.getAttribute("title") ?? e.innerText).replace(/\s+/g, " ")));
}

/** The newest toast, if any. */
export const toastText = (page) => page.evaluate(() => document.querySelector("[data-sonner-toast]")?.textContent ?? "");
