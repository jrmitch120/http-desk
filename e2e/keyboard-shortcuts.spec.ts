// The Keyboard Shortcuts window (GLOSSARY "Keyboard Shortcuts"): ⌥⌘/ · Ctrl+Alt+/
// or Help → Keyboard Shortcuts lists
// every command with a shortcut, grouped as the menu bar groups them, with its
// keys as key caps the way the OS writes them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, menuClick, openApp, openRequest, treeItem, urlBar } from "./helpers";

const shortcuts = (page: Page) => dialog(page, "Keyboard Shortcuts");
const MAC_KEY = "Meta+Alt+Slash";
const OTHER_KEY = "Control+Alt+Slash";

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
  for (const { platform, key } of [
    { platform: "mac", key: MAC_KEY },
    { platform: "windows", key: OTHER_KEY },
    { platform: "linux", key: OTHER_KEY },
  ]) {
    test(`on ${platform}: Help → Keyboard Shortcuts opens it, and closing it with Esc or its key puts focus back`, async ({ page }) => {
      await openApp(page, `?platform=${platform}`);
      await openRequest(page, ["api", "pets.http"], "List pets");
      await urlBar(page).click();

      await menuClick(page, "keyboard-shortcuts");
      await expect(shortcuts(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(shortcuts(page)).toBeHidden();
      await expect(urlBar(page)).toBeFocused();

      await menuClick(page, "keyboard-shortcuts");
      await expect(shortcuts(page)).toBeVisible();
      await page.keyboard.press(key);
      await expect(shortcuts(page)).toBeHidden();
      await expect(urlBar(page)).toBeFocused();
    });
  }

  test("each group is a section named by its title", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press(MAC_KEY);
    const window = shortcuts(page);
    const titles = await groupTitles(window);
    expect(titles).toContain("In the editor");
    for (const title of titles) await expect(window.getByRole("region", { name: title, exact: true }), title).toHaveCount(1);
  });

  test("⌥⌘/ opens it from the request editor, the sidebar and the response, and Esc or ⌥⌘/ again closes it, focus going back", async ({ page }) => {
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

  test("Ctrl+Alt+/ opens and closes it on Windows and Linux", async ({ page }) => {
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

    await expect(window.getByRole("heading", { level: 2 }).locator("kbd")).toHaveText(["⌥", "⌘", "/"]);
    expect(await groupTitles(window)).toEqual(["General", "HttpDesk", "File", "View", "Request", "Help", "In the editor"]);
    expect(await shortcutRow(window, "Search Requests")).toEqual({ caps: ["⌘", "P"], note: null });
    expect(await shortcutRow(window, "Settings…")).toEqual({ caps: ["⌘", ","], note: null });
    expect(await shortcutRow(window, "Save All")).toEqual({ caps: ["⇧", "⌘", "S"], note: null });
    expect(await shortcutRow(window, "Choose Environment")).toEqual({ caps: ["⌥", "⌘", "E"], note: null });
    expect(await shortcutRow(window, "New Terminal")).toEqual({ caps: ["⌃", "⇧", "`"], note: null });
    expect(await shortcutRow(window, "Clear Terminal")).toEqual({ caps: ["⌘", "K"], note: "Terminal focused" });
    expect(await shortcutRow(window, "Send")).toEqual({ caps: ["⌘", "↩"], note: null });
    expect(await shortcutRow(window, "Keyboard Shortcuts")).toEqual({ caps: ["⌥", "⌘", "/"], note: null });
  });

  test("on Windows: Ctrl, Alt and Shift caps, the menus without Edit, and no Clear Terminal (Ctrl+K is the shell's)", async ({ page }) => {
    await openApp(page, "?platform=windows");
    await page.keyboard.press(OTHER_KEY);
    const window = shortcuts(page);

    await expect(window.getByRole("heading", { level: 2 }).locator("kbd")).toHaveText(["Ctrl", "Alt", "/"]);
    expect(await groupTitles(window)).toEqual(["General", "File", "View", "Request", "Help", "In the editor"]);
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

    expect(await groupTitles(window)).toEqual(["General", "File", "View", "Request", "Help", "In the editor"]);
    expect(await shortcutRow(window, "Quit")).toEqual({ caps: ["Ctrl", "Q"], note: null });
  });
});

test.describe("the Keyboard Shortcuts window's filter", () => {
  const filter = (window: Locator) => window.getByRole("textbox", { name: "Filter shortcuts" });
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

    test(`on ${platform}: a Shift form finds the row whose note says Shift reverses it, its own key finds it, and Ctrl+Space finds Show completions`, async ({ page }) => {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(key);
      const window = shortcuts(page);
      const mac = platform === "mac";

      for (const query of mac ? ["⇧F8", "Shift+F8"] : ["Shift+F8"]) {
        await filter(window).fill(query);
        await expect(window.locator("li .label"), query).toHaveText(["Next / previous problem"]);
      }
      for (const query of mac ? ["⇧⌘G", "Shift+F3"] : ["Ctrl+Shift+G", "Shift+F3"]) {
        await filter(window).fill(query);
        await expect(window.locator("li .label"), query).toHaveText(["Find next / previous"]);
      }

      await filter(window).fill(mac ? "⌥⌘/" : "ctrl+alt+/");
      await expect(window.locator("li .label")).toHaveText(["Keyboard Shortcuts"]);

      await filter(window).fill("Ctrl+Space");
      await expect(window.locator("li .label")).toHaveText(["Show completions"]);
    });

    test(`on ${platform}: it filters the editor keys too`, async ({ page }) => {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(key);
      const window = shortcuts(page);
      await page.keyboard.type("comment");
      await expect(window.getByRole("heading", { level: 3 })).toHaveText(["In the editor"]);
      expect(await rowLabels(window)).toEqual(["Toggle comment"]);

      // Key text matches as a substring, so on macOS ⌘/ finds ⌥⌘/ too, as ⌘S finds ⇧⌘S.
      await filter(window).fill(platform === "mac" ? "⌘/" : "ctrl+/");
      await expect(window.getByRole("heading", { level: 3 })).toHaveText(platform === "mac" ? ["Help", "In the editor"] : ["In the editor"]);
      expect(await rowLabels(window)).toEqual(platform === "mac" ? ["Keyboard Shortcuts", "Toggle comment"] : ["Toggle comment"]);
    });
  }
});

test.describe("In the editor", () => {
  /** The group's rows as "label caps note", a row's keys joined by " or ". */
  async function editorRows(window: Locator): Promise<string[]> {
    const group = window.locator("section", { has: window.page().getByRole("heading", { level: 3, name: "In the editor" }) });
    return group.getByRole("listitem").evaluateAll((items) =>
      items.map((li) =>
        [
          li.querySelector(".label")!.textContent,
          [...li.querySelectorAll(".keys kbd, .keys .or")].map((el) => (el.classList.contains("or") ? " or " : el.textContent)).join(""),
          li.querySelector(".note")?.textContent ?? "",
        ]
          .join(" ")
          .trim(),
      ),
    );
  }

  test("on macOS: the last group, HttpDesk's editor keys as ⌘ caps, two keys joined by or", async ({ page }) => {
    await openApp(page);
    await page.keyboard.press(MAC_KEY);
    const window = shortcuts(page);

    expect((await groupTitles(window)).at(-1)).toBe("In the editor");
    expect(await editorRows(window)).toEqual([
      "Find ⌘F",
      "Find next / previous ⌘G or F3 Shift for previous",
      "Next / previous problem F8 Shift for previous",
      "Extract variable ⌥⌘V",
      "Show completions ⌃Space",
      "Fold all ⌃⌥[",
      "Toggle comment ⌘/",
    ]);
  });

  test("on Windows and Linux: Ctrl, Alt and Shift caps", async ({ page }) => {
    for (const platform of ["windows", "linux"]) {
      await openApp(page, `?platform=${platform}`);
      await page.keyboard.press(OTHER_KEY);
      const window = shortcuts(page);

      expect((await groupTitles(window)).at(-1), platform).toBe("In the editor");
      expect(await editorRows(window), platform).toEqual([
        "Find CtrlF",
        "Find next / previous CtrlG or F3 Shift for previous",
        "Next / previous problem F8 Shift for previous",
        "Extract variable CtrlAltV",
        "Show completions CtrlSpace",
        "Fold all CtrlAlt[",
        "Toggle comment Ctrl/",
      ]);
    }
  });
});

test.describe("⌘/ · Ctrl+/ stays Toggle comment", () => {
  const fileView = (page: Page) => page.locator(".file-view .file-code");
  const line = (page: Page, text: string) => fileView(page).locator(".cm-line", { hasText: new RegExp(`^${text}$`) });

  for (const { platform, navigatorPlatform, key } of [
    { platform: "mac", navigatorPlatform: "MacIntel", key: "Meta+Slash" },
    { platform: "windows", navigatorPlatform: "Win32", key: "Control+Slash" },
    { platform: "linux", navigatorPlatform: "Linux x86_64", key: "Control+Slash" },
  ]) {
    test(`on ${platform}, ${key} in a request editor comments the line with # and back, without opening the window`, async ({ page }) => {
      // CodeMirror's Mod follows the machine's navigator.platform, not ?platform=.
      await page.addInitScript((p) => Object.defineProperty(Navigator.prototype, "platform", { get: () => p }), navigatorPlatform);
      await openApp(page, `?platform=${platform}`);
      await openRequest(page, ["api", "pets.http"], "Create pet");
      await page.getByRole("button", { name: "View file as text" }).click();

      await line(page, "Content-Type: application/json").click();
      await page.keyboard.press(key);
      await expect(line(page, "# Content-Type: application/json")).toBeVisible();
      await expect(shortcuts(page)).toBeHidden();

      await page.keyboard.press(key);
      await expect(line(page, "Content-Type: application/json")).toBeVisible();
      await expect(shortcuts(page)).toBeHidden();
    });
  }
});
