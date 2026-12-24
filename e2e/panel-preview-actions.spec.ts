// #433 (#429, GLOSSARY "Panel preview"): what the rows and buttons of the Session, Terminal
// and Problems previews do. What each preview lists is in panel-preview-contents.spec.ts,
// when it shows and closes in panel-preview.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { agentStarts, CLAUDE_CHOSEN } from "./askAgent";
import { activeTab, clipboard, hasRing, italic, openApp, openRequest, requestTabs, setClipboardFails, tabTo } from "./helpers";
import { away, card, cards, panelRegion, preview, slot } from "./panelPreviews";
import { input, mock, program, rename, running, startTerminals, tabs } from "./terminalTabs";

test.describe("Session", () => {
  const variable = (page: Page) => card(page, "Session").getByRole("button", { name: /^loginToken: / });
  const exchange = (page: Page) => card(page, "Session").getByRole("button", { name: "createPet 201: Open Session panel", exact: true });

  /** A Global variable, loginToken (abc123), and a named exchange, createPet, in the Session. */
  async function fillSession(page: Page) {
    await openApp(page, "?globals=1&chain=1&trusted=1");
    for (const request of ["Create pet", "List pets"]) {
      await openRequest(page, ["api", "pets.http"], request);
      await page.getByRole("button", { name: "Send", exact: true }).click();
    }
  }

  test("a click on a Global variable copies its value, says Copied and leaves the preview open; the value never shows", async ({ page }) => {
    await fillSession(page);
    await preview(page, "Session");
    await expect(variable(page)).toHaveAccessibleName("loginToken: Copy value");
    await expect(variable(page)).toContainText("Copy value");

    await variable(page).click();
    await expect(variable(page)).toHaveAccessibleName("loginToken: Copied");
    await expect(variable(page)).toContainText("Copied");
    expect(await clipboard(page)).toBe("abc123");
    // Past the time a preview takes to close.
    await page.waitForTimeout(400);
    await expect(card(page, "Session")).toBeVisible();
    await expect(panelRegion(page, "Session")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain("abc123");

    // Shown again, it offers the value again.
    await away(page);
    await expect(cards(page)).toHaveCount(0);
    await preview(page, "Session");
    await expect(variable(page)).toHaveAccessibleName("loginToken: Copy value");
  });

  test("a value that can't be copied says so, and not Copied", async ({ page }) => {
    await fillSession(page);
    await setClipboardFails(page, true);
    await preview(page, "Session");
    await variable(page).click();
    await expect(page.locator(".toast", { hasText: "Couldn't copy the value" })).toBeVisible();
    await expect(variable(page)).toHaveAccessibleName("loginToken: Copy value");
  });

  test("a click on a named exchange opens the Session panel and closes the preview", async ({ page }) => {
    await fillSession(page);
    await preview(page, "Session");
    await exchange(page).click();
    await expect(panelRegion(page, "Session")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
  });

  test("from the keyboard: Enter copies and keeps focus on the row, and opens the panel with focus in it", async ({ page }) => {
    await fillSession(page);
    await tabTo(page, slot(page, "Session"), 80);
    await expect(variable(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(variable(page)).toBeFocused();
    expect(await hasRing(variable(page))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(variable(page)).toHaveAccessibleName("loginToken: Copied");
    await expect(variable(page)).toBeFocused();
    expect(await clipboard(page)).toBe("abc123");

    await page.keyboard.press("Tab");
    await expect(exchange(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(cards(page)).toHaveCount(0);
    await expect(panelRegion(page, "Session").locator(":focus")).toHaveCount(1);
  });
});

test.describe("Terminal", () => {
  const button = (page: Page, name: string) => card(page, "Terminal").getByRole("button", { name, exact: true });
  const hideTerminals = async (page: Page) => {
    await page.keyboard.press("Control+`");
    await expect(panelRegion(page, "Terminal")).toHaveCount(0);
  };
  const selected = (page: Page, n: number) => expect(tabs(page).nth(n)).toHaveAttribute("aria-selected", "true");

  test("a click on a Terminal shows it with focus in it, whichever one was active", async ({ page }) => {
    await openApp(page);
    await startTerminals(page, 2);
    const ids = await running(page);
    await rename(page, 0, "api server");
    await program(page, ids[0], "node");
    await tabs(page).nth(1).click();
    await hideTerminals(page);

    await preview(page, "Terminal");
    await button(page, "1 api server Running: Show Terminal").click();
    await expect(cards(page)).toHaveCount(0);
    await selected(page, 0);
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("typed");
    await expect.poll(() => mock(page, (m) => m.terminals[0].written)).toMatch(/typed$/);

    // The active one too.
    await hideTerminals(page);
    await preview(page, "Terminal");
    await button(page, "1 api server Running: Show Terminal").click();
    await selected(page, 0);
    await expect(input(page)).toBeFocused();
  });

  test("New Terminal starts one, with none open or beside the others, and shows it with focus in it", async ({ page }) => {
    await openApp(page);
    for (const count of [1, 2]) {
      await preview(page, "Terminal");
      await button(page, "New Terminal").click();
      await expect(cards(page)).toHaveCount(0);
      await expect(tabs(page)).toHaveCount(count);
      await selected(page, count - 1);
      await expect(input(page)).toBeFocused();
      await expect.poll(() => running(page)).toHaveLength(count);
      await hideTerminals(page);
    }
  });

  test("Start Agent starts the user's agent, with no Terminal open or beside the others, and shows it with focus in it", async ({ page }) => {
    await openApp(page, CLAUDE_CHOSEN);
    const start = { cwd: "/demo", command: "claude {prompt}", prompt: null };
    for (const count of [1, 2]) {
      await preview(page, "Terminal");
      await button(page, "Start Agent").click();
      await expect(cards(page)).toHaveCount(0);
      await expect(tabs(page)).toHaveCount(count);
      await selected(page, count - 1);
      await expect(input(page)).toBeFocused();
      await expect.poll(() => agentStarts(page)).toEqual(Array(count).fill(start));
      await hideTerminals(page);
    }
  });

  test("from the keyboard: Tab reaches each row and button, and Enter shows the Terminal without typing in it", async ({ page }) => {
    await openApp(page);
    await startTerminals(page, 2);
    const written = await mock(page, (m) => m.terminals.map((t) => t.written));
    await hideTerminals(page);
    await tabTo(page, slot(page, "Terminal"), 80);
    await expect(card(page, "Terminal")).toBeVisible();
    for (const name of ["1 zsh Ready: Show Terminal", "2 zsh Ready: Show Terminal", "New Terminal", "Start Agent", "Open panel"]) {
      await page.keyboard.press("Tab");
      await expect(button(page, name)).toBeFocused();
      expect(await hasRing(button(page, name))).toBe(true);
    }
    await button(page, "1 zsh Ready: Show Terminal").focus();
    await page.keyboard.press("Enter");
    await selected(page, 0);
    await expect(input(page)).toBeFocused();
    expect(await mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(written);
  });

  test("the bottom row has room for one more button, 26 px wide, inside the card", async ({ page }) => {
    await openApp(page);
    await preview(page, "Terminal");
    const box = async (name: string) => (await button(page, name).boundingBox())!;
    const [agent, open] = [await box("Start Agent"), await box("Open panel")];
    // The button and the 6 px between it and each neighbour.
    expect(open.x - (agent.x + agent.width)).toBeGreaterThanOrEqual(6 + 26 + 6);
  });

  test("over another panel filled, a Terminal's row shows it filled", async ({ page }) => {
    await openApp(page);
    await startTerminals(page, 1);
    await slot(page, "Session").click();
    await page.getByRole("button", { name: "Fill the content area", exact: true }).click();
    await preview(page, "Terminal");
    await button(page, "1 zsh Ready: Show Terminal").click();
    await expect(input(page)).toBeFocused();
    await expect(page.getByRole("button", { name: "Restore panel size", exact: true })).toBeVisible();
  });
});

test.describe("Problems", () => {
  const row = (page: Page, at: string) => card(page, "Problems").getByRole("button", { name: new RegExp(`${at}: Go to line$`) });
  const line = (page: Page) => page.locator(".file-view .file-code .cm-activeLine");

  test("a click on a problem opens its file view at the line, in the Preview tab, and closes the preview", async ({ page }) => {
    await openApp(page, "?problems=1");
    await preview(page, "Problems");
    await expect(row(page, "upload.http, line 5")).toHaveAccessibleName(/^\.\/missing\.json doesn't exist/);
    await row(page, "upload.http, line 5").click();
    await expect(cards(page)).toHaveCount(0);
    await expect(activeTab(page)).toContainText("upload.http");
    await expect(line(page)).toHaveText("< ./missing.json");
    expect(await italic(activeTab(page))).toBe(true);
    await expect(panelRegion(page, "Problems")).toHaveCount(0);

    // The next one replaces it there.
    await preview(page, "Problems");
    await row(page, "broken.http, line 2").click();
    await expect(activeTab(page)).toContainText("broken.http");
    await expect(line(page)).toContainText("search for pets");
    await expect(requestTabs(page)).toHaveCount(1);
  });

  test("from the keyboard: Enter goes to the line, with focus there", async ({ page }) => {
    await openApp(page, "?problems=1");
    await tabTo(page, slot(page, "Problems"), 80);
    await expect(card(page, "Problems")).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(row(page, "upload.http, line 5")).toBeFocused();
    expect(await hasRing(row(page, "upload.http, line 5"))).toBe(true);
    await page.keyboard.press("Enter");
    await expect(cards(page)).toHaveCount(0);
    await expect(line(page)).toHaveText("< ./missing.json");
    await expect(page.locator(".file-view .file-code .cm-content")).toBeFocused();
  });

  test("over a filled panel, going to a problem restores the panel, even in the file already open", async ({ page }) => {
    await openApp(page, "?problems=1");
    await slot(page, "Session").click();
    for (let time = 0; time < 2; time++) {
      await page.getByRole("button", { name: "Fill the content area", exact: true }).click();
      await preview(page, "Problems");
      await row(page, "upload.http, line 5").click();
      await expect(page.getByRole("button", { name: "Fill the content area", exact: true })).toBeVisible();
      await expect(panelRegion(page, "Session")).toBeVisible();
      await expect(line(page)).toHaveText("< ./missing.json");
    }
  });
});
