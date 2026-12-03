// The Keyboard Shortcuts window (GLOSSARY "Keyboard Shortcuts"): ⌘? / Ctrl+?
// (⇧⌘/ · Ctrl+Shift+/ on a US keyboard) or Help → Keyboard Shortcuts lists
// every command with a shortcut, grouped as the menu bar groups them, with its
// keys as key caps the way the OS writes them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, menuClick, openApp, openRequest, treeItem, urlBar } from "./helpers";

const shortcuts = (page: Page) => dialog(page, "Keyboard Shortcuts");
const MAC_KEY = "Meta+Shift+Slash";
const OTHER_KEY = "Control+Shift+Slash";

/** The group headings, in order. */
const groupTitles = (window: Locator) => window.getByRole("heading", { level: 3 }).allTextContents();

/** A command's row: its label and key caps ("Save", ["⌘", "S"]), and its note, if any. */
async function shortcutRow(window: Locator, label: string): Promise<{ caps: string[]; note: string | null }> {
  const row = window.getByRole("listitem").filter({ has: window.page().locator(".label", { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) });
  await expect(row).toHaveCount(1);
  const note = row.locator(".note");
  return { caps: await row.locator("kbd").allTextContents(), note: (await note.count()) ? await note.textContent() : null };
}

test.describe("the Keyboard Shortcuts window", () => {
  test("Help → Keyboard Shortcuts opens it", async ({ page }) => {
    await openApp(page);
    await menuClick(page, "keyboard-shortcuts");
    await expect(shortcuts(page)).toBeVisible();
  });

  test("⌘? opens it from the request editor, the sidebar and the response, and Esc or ⌘? again closes it, focus going back", async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");

    // The request editor.
    await urlBar(page).click();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcuts(page)).toBeHidden();
    await expect(urlBar(page)).toBeFocused();

    // The sidebar.
    const row = treeItem(page, "pets.http");
    await row.focus();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeVisible();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeHidden();
    await expect(row).toBeFocused();

    // The response.
    await page.keyboard.press("Meta+Enter");
    const response = page.locator(".body .cm-content");
    await response.click();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeVisible();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeHidden();
    await expect(response).toBeFocused();
  });

  test("Ctrl+? opens and closes it on Windows and Linux", async ({ page }) => {
    for (const platform of ["windows", "linux"]) {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(OTHER_KEY);
      await expect(shortcuts(page), platform).toBeVisible();
      await page.keyboard.press(OTHER_KEY);
      await expect(shortcuts(page), platform).toBeHidden();
    }
  });

  test("neither the key nor the menu item opens it over another modal", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press("Meta+Comma");
    await expect(dialog(page, "Settings")).toBeVisible();

    await page.keyboard.press(MAC_KEY);
    await menuClick(page, "keyboard-shortcuts");
    await page.waitForTimeout(200);
    await expect(shortcuts(page)).toBeHidden();
    await expect(dialog(page, "Settings")).toBeVisible();

    // Once it's closed, the same key opens the window.
    await page.keyboard.press("Escape");
    await expect(dialog(page, "Settings")).toBeHidden();
    await page.keyboard.press(MAC_KEY);
    await expect(shortcuts(page)).toBeVisible();
  });

  test("on macOS: its key in the title, General first, then the menus without Edit and Window, keys as ⌃⌥⇧⌘ caps", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press(MAC_KEY);
    const window = shortcuts(page);

    await expect(window.getByRole("heading", { level: 2 }).locator("kbd")).toHaveText(["⇧", "⌘", "?"]);
    expect(await groupTitles(window)).toEqual(["General", "HttpDesk", "File", "View", "Request", "Help"]);
    expect(await shortcutRow(window, "Search Requests")).toEqual({ caps: ["⌘", "P"], note: null });
    expect(await shortcutRow(window, "Settings…")).toEqual({ caps: ["⌘", ","], note: null });
    expect(await shortcutRow(window, "Save All")).toEqual({ caps: ["⇧", "⌘", "S"], note: null });
    expect(await shortcutRow(window, "Choose Environment")).toEqual({ caps: ["⌥", "⌘", "E"], note: null });
    expect(await shortcutRow(window, "New Terminal")).toEqual({ caps: ["⌃", "⇧", "`"], note: null });
    expect(await shortcutRow(window, "Clear Terminal")).toEqual({ caps: ["⌘", "K"], note: "Terminal focused" });
    expect(await shortcutRow(window, "Send")).toEqual({ caps: ["⌘", "↩"], note: null });
    expect(await shortcutRow(window, "Keyboard Shortcuts")).toEqual({ caps: ["⇧", "⌘", "?"], note: null });
  });

  test("on Windows: Ctrl, Alt and Shift caps, the menus without Edit, and no Clear Terminal (Ctrl+K is the shell's)", async ({ page }) => {
    await openApp(page, "?platform=windows");
    await page.keyboard.press(OTHER_KEY);
    const window = shortcuts(page);

    await expect(window.getByRole("heading", { level: 2 }).locator("kbd")).toHaveText(["Ctrl", "Shift", "?"]);
    expect(await groupTitles(window)).toEqual(["General", "File", "View", "Request", "Help"]);
    expect(await shortcutRow(window, "Settings…")).toEqual({ caps: ["Ctrl", ","], note: null });
    expect(await shortcutRow(window, "Save All")).toEqual({ caps: ["Ctrl", "Shift", "S"], note: null });
    expect(await shortcutRow(window, "Choose Environment")).toEqual({ caps: ["Ctrl", "Alt", "E"], note: null });
    expect(await shortcutRow(window, "Send")).toEqual({ caps: ["Ctrl", "Enter"], note: null });
    await expect(window.getByText("Clear Terminal")).toHaveCount(0);
    await expect(window.getByText("Exit")).toHaveCount(0);
  });

  test("on Linux: Quit's Ctrl+Q under File", async ({ page }) => {
    await openApp(page, "?platform=linux");
    await page.keyboard.press(OTHER_KEY);
    const window = shortcuts(page);

    expect(await groupTitles(window)).toEqual(["General", "File", "View", "Request", "Help"]);
    expect(await shortcutRow(window, "Quit")).toEqual({ caps: ["Ctrl", "Q"], note: null });
  });
});

test.describe("the Keyboard Shortcuts window's filter", () => {
  const filter = (window: Locator) => window.getByRole("searchbox", { name: "Filter shortcuts" });
  const rowLabels = (window: Locator) => window.locator("li .label").allTextContents();

  for (const { platform, key, saveQueries } of [
    { platform: "mac", key: MAC_KEY, saveQueries: ["⌘s", "CTRL+S"] },
    { platform: "windows", key: OTHER_KEY, saveQueries: ["ctrl+s", "Ctrl+S"] },
    { platform: "linux", key: OTHER_KEY, saveQueries: ["Ctrl+S", "ctrl+s"] },
  ]) {
    test(`on ${platform}: focused on open, it filters by name and by key text as typed, and clearing it brings everything back`, async ({ page }) => {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(key);
      const window = shortcuts(page);
      const all = await groupTitles(window);
      const allRows = await rowLabels(window);
      await expect(filter(window)).toBeFocused();

      // By name, typed straight away: only matching rows, and only the groups that still have one.
      await page.keyboard.type("terminal");
      await expect(window.getByRole("heading", { level: 3 })).toHaveText(["View"]);
      expect(await rowLabels(window)).toEqual(
        platform === "mac" ? ["Toggle Terminal Panel", "New Terminal", "Clear Terminal"] : ["Toggle Terminal Panel", "New Terminal"],
      );

      // By key text, in either form, any case.
      for (const query of saveQueries) {
        await filter(window).fill(query);
        await expect(window.getByRole("heading", { level: 3 }).first(), query).toHaveText("File");
        expect(await rowLabels(window), query).toContain("Save");
        expect(await rowLabels(window), query).not.toContain("Show Sidebar");
      }

      // Nothing matches.
      await filter(window).fill("no such shortcut");
      await expect(window.getByText("No shortcuts match")).toBeVisible();
      await expect(window.getByRole("heading", { level: 3 })).toHaveCount(0);

      // Cleared: every group and row again.
      await filter(window).fill("");
      await expect(window.getByText("No shortcuts match")).toHaveCount(0);
      expect(await groupTitles(window)).toEqual(all);
      expect(await rowLabels(window)).toEqual(allRows);
    });

    test(`on ${platform}: Esc closes it while the filter has focus`, async ({ page }) => {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(key);
      const window = shortcuts(page);
      await page.keyboard.type("save");
      await expect(filter(window)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(window).toBeHidden();
    });
  }
});
