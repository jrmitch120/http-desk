// #434 (#429, GLOSSARY "Filled panel"): the button in the panel area's header, or a
// double-click on the header's empty part, makes the open panel fill the content area
// below the request tabs, and restores it. It restores itself when the user turns to
// something it covers, and not for what happens in the panels or for a Terminal.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  activeTab,
  answered,
  forwarded,
  menuClick,
  mockState,
  openApp,
  openRequest,
  sendCommand,
  sentRequests,
  tab,
  terminalCommand,
  treeItem,
  treeMenu,
  urlBar,
} from "./helpers";
import { area, expectFilled, fillButton, panelRegion, restoreButton } from "./panelPreviews";
import { startTerminals, input as terminalInput } from "./terminalTabs";

const separator = (page: Page) => page.getByRole("separator", { name: "Resize panel" });
const sendButton = (page: Page) => page.getByRole("button", { name: "Send", exact: true });
const box = async (el: Locator) => (await el.boundingBox())!;

/** The panel has its normal size, and the request shows above it. */
async function expectRestored(page: Page) {
  await expect(fillButton(page)).toBeVisible();
  await expect(separator(page)).toBeVisible();
  expect((await box(area(page))).height).toBe(260);
}

async function fill(page: Page) {
  await fillButton(page).click();
  await expectFilled(page);
}

/** Two kept request tabs (Create pet active, List pets) under a filled Session panel. */
async function filledOverRequests(page: Page, query = "") {
  await openApp(page, query);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await tab(page, "List pets").dblclick();
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await tab(page, "Create pet").dblclick();
  await menuClick(page, "toggle-session");
  await fill(page);
}

// ---------------------------------------------------------------- filling and restoring

test("the header's button fills the content area below the request tabs and restores the panel to the box it had", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await menuClick(page, "toggle-session");
  // A height of the user's own, which filling leaves alone.
  await separator(page).focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await mockState(page, "settings")).panelHeight).toBe(276);
  const before = await box(area(page));
  const hide = area(page).getByRole("button", { name: /^Hide panel/ });
  expect((await box(fillButton(page))).x).toBeLessThan((await box(hide)).x);

  await fill(page);

  await expect(separator(page)).toBeHidden();
  await expect(activeTab(page)).toBeVisible();
  await expect(treeItem(page, "api")).toBeVisible();
  await expect(page.getByRole("contentinfo")).toBeVisible();
  await expect(sendButton(page)).toBeHidden();
  await expect(urlBar(page)).toBeHidden();

  await restoreButton(page).click();

  await expect(fillButton(page)).toBeFocused();
  expect(await box(area(page))).toEqual(before);
  await expect(separator(page)).toHaveAttribute("aria-valuenow", "276");
  expect((await mockState(page, "settings")).panelHeight).toBe(276);
});

test("a double-click on the header's empty part fills and restores; one on the panel switcher doesn't", async ({ page }) => {
  await openApp(page);
  await menuClick(page, "toggle-session");
  const header = await box(area(page));
  // Between the switcher and the buttons at the end.
  await page.mouse.dblclick(header.x + header.width * 0.7, header.y + 16);
  await expectFilled(page);

  await area(page).getByRole("radio", { name: "Session" }).dblclick();
  await expectFilled(page);

  const filled = await box(area(page));
  await page.mouse.dblclick(filled.x + filled.width * 0.7, filled.y + 16);
  await expectRestored(page);
});

test("Tab never reaches what a filled panel covers", async ({ page }) => {
  await filledOverRequests(page);
  await activeTab(page).focus();

  const reached = new Set<string>();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    reached.add(
      await page.evaluate(() => {
        const on = document.activeElement!;
        if (on === document.body) return "outside";
        const place = on.closest("[data-panel-area]") ? "panel" : on.closest(".tabbar") ? "tabs" : on.closest("aside") ? "sidebar" : on.closest("footer") ? "bottom bar" : on.closest("header") ? "top bar" : null;
        return place ?? on.getAttribute("aria-label") ?? on.outerHTML.slice(0, 80);
      }),
    );
  }

  reached.delete("Resize sidebar");
  reached.delete("outside");
  expect([...reached].sort()).toEqual(["bottom bar", "panel", "sidebar", "tabs", "top bar"]);
});

test("the response's scroll position and an unsaved edit are as they were once the panel is restored", async ({ page }) => {
  await openApp(page, "?response=bigJson");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&mine=1");
  await page.keyboard.press("Meta+Enter");
  await menuClick(page, "toggle-session");
  const response = page.locator(".response .body .cm-scroller");
  await expect(response).toContainText("{");
  // To the very end: a covered pane that grew would pull it back.
  const end = await response.evaluate(async (s) => {
    for (let last = -1; last !== s.scrollTop; ) {
      last = s.scrollTop;
      s.scrollTop = s.scrollHeight;
      await new Promise((r) => setTimeout(r, 100));
    }
    return s.scrollTop;
  });
  expect(end).toBeGreaterThan(500);

  await fill(page);
  await restoreButton(page).click();

  await expectRestored(page);
  expect(await response.evaluate((s) => s.scrollTop)).toBe(end);
  await expect(urlBar(page)).toHaveText("{{baseUrl}}/pets?limit=20&mine=1");
});

test("the panel slides up in about 200 ms", async ({ page }) => {
  await openApp(page);
  await menuClick(page, "toggle-session");
  const slides = await fillButton(page).evaluate(async (button: HTMLElement) => {
    button.click();
    await new Promise(requestAnimationFrame);
    const pane = document.querySelector("[data-panel-area]")!.parentElement!;
    return pane.getAnimations().map((a) => a.effect!.getComputedTiming().duration);
  });
  expect(slides).toEqual([200]);
});

test("under reduced motion it fills at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(page);
  await menuClick(page, "toggle-session");
  const slides = await fillButton(page).evaluate(async (button: HTMLElement) => {
    button.click();
    await new Promise(requestAnimationFrame);
    return document.querySelector("[data-panel-area]")!.parentElement!.getAnimations().length;
  });
  expect(slides).toBe(0);
  await expectFilled(page);
});

test("a Terminal redraws at the size it has, filled and restored", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  const size = () => page.evaluate(() => (window as unknown as { __mock: { terminals: { cols: number; rows: number }[] } }).__mock.terminals.map((t) => [t.cols, t.rows])[0]);
  const [cols, rows] = await size();

  await fill(page);
  await expect.poll(async () => (await size())[1]).toBeGreaterThan(rows * 2);

  await restoreButton(page).click();
  await expect.poll(size).toEqual([cols, rows]);
});

test("a Terminal has the keyboard again once filled or restored, by the button or the header", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  // The header's empty part, between the Terminal tabs and the fill button.
  const emptyPart = async () => {
    const button = await box(area(page).getByRole("button", { name: /^(Fill the content area|Restore panel size)$/ }));
    return [button.x - 40, button.y + button.height / 2] as const;
  };

  await fillButton(page).click();
  await expectFilled(page);
  await expect(terminalInput(page)).toBeFocused();
  await restoreButton(page).click();
  await expectRestored(page);
  await expect(terminalInput(page)).toBeFocused();

  // Its focus elsewhere first.
  await treeItem(page, "api").focus();
  await page.mouse.dblclick(...(await emptyPart()));
  await expectFilled(page);
  await expect(terminalInput(page)).toBeFocused();
});

test("a panel closed while filled opens at its normal size next time, and nothing about filling is saved", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await menuClick(page, "toggle-session");
  const saved = async () => JSON.stringify([await mockState(page, "settings"), await mockState(page, "layouts")]);
  await expect.poll(async () => Object.keys(await mockState(page, "layouts")).length).toBeGreaterThan(0);
  // Longer than a Layout takes to settle and be saved.
  await page.waitForTimeout(1000);
  const before = await saved();

  await fill(page);
  await page.waitForTimeout(1000);
  expect(await saved()).toBe(before);
  await area(page).getByRole("button", { name: /^Hide panel/ }).click();
  await expect(area(page)).toBeHidden();
  await expect(sendButton(page)).toBeVisible();
  await menuClick(page, "toggle-problems");
  await expectRestored(page);

  // Hidden by its command, from inside, the same.
  await fill(page);
  await panelRegion(page, "Problems").focus();
  await menuClick(page, "toggle-problems");
  await expect(area(page)).toBeHidden();
  await menuClick(page, "toggle-session");
  await expectRestored(page);
});

// ---------------------------------------------------------------- what restores it

const RESTORES: [string, (page: Page) => Promise<void>][] = [
  ["choosing another request tab", (page) => tab(page, "List pets").click()],
  ["choosing the active request tab", (page) => tab(page, "Create pet").click()],
  [
    "choosing the active request tab from the keyboard",
    async (page) => {
      await tab(page, "Create pet").focus();
      await page.keyboard.press("Enter");
    },
  ],
  ["picking another request in the Explorer", (page) => treeItem(page, "List pets").click()],
  ["picking the active request in the Explorer", (page) => treeItem(page, "Create pet").click()],
  [
    "picking the active request in the Explorer from the keyboard",
    async (page) => {
      await treeItem(page, "Create pet").focus();
      await page.keyboard.press("Enter");
    },
  ],
  ["the user's own Send by shortcut", (page) => page.keyboard.press("Meta+Enter")],
  ["the user's own Send from the menu", (page) => menuClick(page, "send")],
  ["a new request", (page) => page.locator(".tabbar").getByRole("button", { name: "New request" }).click()],
  ["View file as text", (page) => menuClick(page, "view-file-as-text")],
  ["Show .http Source by shortcut", (page) => page.keyboard.press("Meta+Alt+KeyU")],
  ["Show .http Source from the menu", (page) => menuClick(page, "show-source")],
  ["Toggle Response Position by shortcut", (page) => page.keyboard.press("Meta+Alt+KeyR")],
  ["Response Position, Below", (page) => menuClick(page, "response-below")],
  ["Response Position, where it already is", (page) => menuClick(page, "response-right")],
  ["closing the active tab, which switches to another", (page) => menuClick(page, "close-tab")],
  [
    "a search result, the active request",
    async (page) => {
      await page.getByPlaceholder("Search requests").fill("Create pet");
      await page.locator("aside").getByText("Create pet").first().click();
    },
  ],
  [
    "deleting the active request in the Explorer, which switches to another tab",
    async (page) => {
      await treeMenu(page, "Create pet", "Delete");
      const ask = page.getByRole("dialog");
      if (await ask.isVisible()) await ask.getByRole("button", { name: "Delete" }).click();
    },
  ],
];

for (const [what, act] of RESTORES) {
  test(`restores it: ${what}`, async ({ page }) => {
    await filledOverRequests(page);
    await act(page);
    await expectRestored(page);
  });
}

test("restores it: Reopen Closed Tab", async ({ page }) => {
  await filledOverRequests(page);
  // Closing a tab that isn't the active one shows nothing new: it stays filled.
  await tab(page, "List pets").click({ button: "middle" });
  await expect(tab(page, "List pets")).toHaveCount(0);
  await expectFilled(page);

  await menuClick(page, "reopen-tab");

  await expect(activeTab(page)).toContainText("List pets");
  await expectRestored(page);
});

test("restores it: going to a problem, even in the file already open", async ({ page }) => {
  await openApp(page, "?problems=1");
  await menuClick(page, "toggle-problems");
  const problem = panelRegion(page, "Problems").getByRole("listitem").filter({ hasText: "Line 5" });
  for (const _ of ["opens its file view", "in the file view already open"]) {
    await fill(page);
    await problem.click();
    await expect(activeTab(page)).toContainText("upload.http");
    await expectRestored(page);
    await expect(page.locator(".file-view .cm-activeLine")).toHaveText("< ./missing.json");
  }
});

test("restores it: the user's own Send of the request under a file view's cursor", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await menuClick(page, "view-file-as-text");
  await expect(page.locator(".file-view .cm-activeLine")).toBeVisible();
  await menuClick(page, "toggle-session");
  await fill(page);

  await page.keyboard.press("Meta+Enter");

  await expectRestored(page);
  await expect.poll(async () => (await sentRequests(page)).length).toBe(1);
});

// ---------------------------------------------------------------- what leaves it filled

test("leaves it filled: switching panels by the switcher, a shortcut, the menu and the bottom bar", async ({ page }) => {
  await openApp(page, "?problems=1");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await menuClick(page, "toggle-session");
  await fill(page);

  await area(page).getByRole("radio", { name: "Runner" }).click();
  await expect(panelRegion(page, "Runner")).toBeVisible();
  await expectFilled(page);
  await page.keyboard.press("Meta+j");
  await expect(panelRegion(page, "Session")).toBeVisible();
  await expectFilled(page);
  await menuClick(page, "toggle-runner");
  await expect(panelRegion(page, "Runner")).toBeVisible();
  await expectFilled(page);
  await page.getByRole("contentinfo").getByRole("button", { name: /Problems/ }).click();
  await expect(panelRegion(page, "Problems")).toBeVisible();
  await expectFilled(page);
  await page.keyboard.press("Control+`");
  await expect(terminalInput(page)).toBeFocused();
  await expectFilled(page);
});

test("leaves it filled: starting, watching and stopping a Run, and picking a result", async ({ page }) => {
  await filledOverRequests(page, "?download=slow");
  const runner = panelRegion(page, "Runner");

  await treeMenu(page, "pets.http", "Run file");
  await expect(runner.getByRole("img", { name: "Sending…" })).toBeVisible();
  await expectFilled(page);
  await expect(runner.getByRole("img", { name: "Passed" })).toBeVisible();
  await expectFilled(page);
  await runner.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runner).toContainText("Run stopped");
  await runner.getByRole("listitem").filter({ hasText: "List pets" }).click();
  await expect(runner.locator(".result .statusbar")).toContainText("200");
  await expectFilled(page);
});

test("leaves it filled: folding in the Explorer, and collapsing or resizing the sidebar", async ({ page }) => {
  await filledOverRequests(page);

  await treeItem(page, "pets.http").click();
  await expect(treeItem(page, "Create pet")).toHaveCount(0);
  await treeItem(page, "api").click();
  await expect(treeItem(page, "pets.http")).toHaveCount(0);
  await treeItem(page, "api").click();
  await expectFilled(page);

  await page.getByRole("separator", { name: "Resize sidebar" }).focus();
  await page.keyboard.press("ArrowRight");
  await expectFilled(page);
  await page.keyboard.press("Meta+b");
  await expect(page.locator("aside")).toBeHidden();
  await expectFilled(page);
  await page.keyboard.press("Meta+b");
  await expect(page.locator("aside")).toBeVisible();
  await expectFilled(page);
});

test("leaves it filled: a Terminal send and a Terminal run, a tab it opens included, with focus still in the Terminal", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 1);
  await fill(page);
  await terminalInput(page).focus();

  // In the active tab, then in one it opens (which replaces the Preview tab).
  await answered(page, sendCommand("api/pets.http", "List pets"));
  await expectFilled(page);
  await answered(page, sendCommand("api/pets.http", "Create pet"));
  await expect(activeTab(page)).toContainText("Create pet");
  await expectFilled(page);
  await expect(terminalInput(page)).toBeFocused();

  // A Terminal run shows the Runner, as big.
  await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api/pets.http" }] }));
  await expect(panelRegion(page, "Runner")).toContainText("Run: 3 passed");
  await expectFilled(page);
});
