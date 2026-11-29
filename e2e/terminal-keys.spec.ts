// #255: a focused Terminal takes the keyboard (ADR-0005's amendment), and its
// context menu is the app's own (ADR-0002). On macOS ⌘ keys stay the app's and
// every Ctrl key is the shell's; on Windows and Linux (`?platform=`) Ctrl+Shift
// keys stay the app's and plain Ctrl keys are the shell's; Esc is always the
// shell's. The mock's fake Terminal records what is written to it
// (`__mock.terminals[].written`) and echoes it.
import { expect, test, type Page } from "@playwright/test";
import { activeTab, clipboard, menuClick, menuItem, mockState, openApp, openRequest, searchBox, setClipboard, urlBar } from "./helpers";

type FakeTerminal = { id: number; cwd: string; cols: number; rows: number; written: string };
type TerminalMock = { terminals: FakeTerminal[]; terminalOutput: (id: number, bytes: number[]) => void };
type Keys = { __lastKeyDown: KeyboardEvent | null };

const mock = <T,>(page: Page, read: (m: TerminalMock) => T): Promise<T> => page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
const terminals = (page: Page) => mock(page, (m) => m.terminals);
/** Everything the Terminal's shell was sent. */
const written = async (page: Page) => (await terminals(page))[0].written;

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
/** Where a Terminal takes the keyboard (xterm.js's own input). */
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
/** What the Terminal shows. */
const screen = (page: Page) => panel(page).locator(".xterm-rows");
const tabs = (page: Page) => page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
const menuItems = (page: Page) => page.getByRole("menu").getByRole("menuitem");
const item = (page: Page, name: string) => page.getByRole("menu").getByRole("menuitem", { name, exact: true });

/** Whether the last key pressed had its default prevented (on macOS, what keeps the menu from running it too). */
const lastKeyPrevented = (page: Page) => page.evaluate(() => (window as unknown as Keys).__lastKeyDown?.defaultPrevented ?? null);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Keys & { __lastContextMenu: MouseEvent | null };
    w.__lastKeyDown = null;
    window.addEventListener("keydown", (e) => (w.__lastKeyDown = e), true);
    w.__lastContextMenu = null;
    window.addEventListener("contextmenu", (e) => (w.__lastContextMenu = e), true);
  });
});

/** Opens a request, then shows the Terminal panel with Ctrl+` and waits for its Terminal to be running. */
async function openWithTerminal(page: Page, platform: string) {
  await openApp(page, `?platform=${platform}`);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await showTerminal(page);
}

async function showTerminal(page: Page) {
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toHaveLength(1);
}

/** Makes the open request unsaved, and puts focus back in the Terminal. */
async function editUrlThenTerminal(page: Page) {
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&page=2");
  await expect(activeTab(page).locator(".dot")).toBeVisible();
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
}

for (const platform of ["mac", "windows", "linux"]) {
  test(`on ${platform}, Ctrl+W, Ctrl+C, Ctrl+R and Esc go to the focused Terminal, not the app`, async ({ page }) => {
    await openWithTerminal(page, platform);

    for (const [key, sent] of [
      ["Control+W", "\x17"],
      ["Control+C", "\x17\x03"],
      ["Control+R", "\x17\x03\x12"],
      ["Escape", "\x17\x03\x12\x1b"],
    ]) {
      await page.keyboard.press(key);
      await expect.poll(() => written(page), key).toBe(sent);
      expect(await lastKeyPrevented(page), key).toBe(true);
    }

    // Long enough for the macOS menu to have run a key the page left alone.
    await page.waitForTimeout(200);
    await expect(tabs(page)).toHaveCount(1);
    await expect(panel(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
  });

  test(`on ${platform}, typing in a Terminal still types, capitals included`, async ({ page }) => {
    await openWithTerminal(page, platform);

    await page.keyboard.type("Echo A-b ~`");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("ArrowUp");

    await expect.poll(() => written(page)).toBe("Echo A-b ~`\x1b[Z\x1b[A");
  });
}

for (const platform of ["windows", "linux"]) {
  test(`on ${platform}, plain Ctrl shortcuts of the app don't run while a Terminal is focused`, async ({ page }) => {
    await openWithTerminal(page, platform);

    // New Request, Save, Search Requests, Settings, Toggle Sidebar.
    for (const key of ["Control+T", "Control+S", "Control+P", "Control+,", "Control+B"]) {
      await page.keyboard.press(key);
      expect(await lastKeyPrevented(page), key).toBe(true);
    }

    await expect.poll(() => written(page)).toContain("\x14\x13\x10");
    await expect(tabs(page)).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(searchBox(page)).not.toBeFocused();
    await expect(page.getByRole("tree", { name: "Explorer" })).toBeVisible();
    await expect(input(page)).toBeFocused();
  });

  test(`on ${platform}, Ctrl+Shift+S still saves everything while a Terminal is focused`, async ({ page }) => {
    await openWithTerminal(page, platform);
    await editUrlThenTerminal(page);

    await page.keyboard.press("Control+Shift+S");

    await expect(activeTab(page).locator(".dot")).toHaveCount(0);
    expect(await mockState(page, "savedPaths")).toEqual(["/demo/api/pets.http"]);
    expect(await written(page)).toBe("");
    await expect(input(page)).toBeFocused();
  });
}

test("on macOS, ⌘S still saves and ⌘T still opens a tab while a Terminal is focused, once each", async ({ page }) => {
  await openWithTerminal(page, "mac");
  await editUrlThenTerminal(page);

  await page.keyboard.press("Meta+S");

  await expect(activeTab(page).locator(".dot")).toHaveCount(0);
  await page.waitForTimeout(200);
  expect(await mockState(page, "savedPaths")).toEqual(["/demo/api/pets.http"]);
  expect(await written(page)).toBe("");

  await page.keyboard.press("Control+`");
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Meta+T");

  await page.waitForTimeout(200);
  await expect(tabs(page)).toHaveCount(2);
});

/** Runs `echo hello` in the fake Terminal, which echoes it. */
async function echoHello(page: Page) {
  await page.keyboard.type("echo hello");
  await page.keyboard.press("Enter");
  await expect(screen(page)).toContainText("$ echo hello");
}

test("on macOS, ⌘K clears the focused Terminal and doesn't search; with focus elsewhere it still searches", async ({ page }) => {
  await openWithTerminal(page, "mac");
  await echoHello(page);

  await page.keyboard.press("Meta+K");

  await expect(screen(page)).not.toContainText("echo hello");
  // The prompt's own line stays.
  await expect(screen(page)).toContainText("$");
  expect(await lastKeyPrevented(page)).toBe(true);
  await page.waitForTimeout(200);
  await expect(input(page)).toBeFocused();
  expect(await written(page)).toBe("echo hello\r");

  await urlBar(page).click();
  await page.keyboard.press("Meta+K");

  await expect(searchBox(page)).toBeFocused();
});

for (const platform of ["windows", "linux"]) {
  test(`on ${platform}, Ctrl+K is the shell's, not Clear Terminal or search`, async ({ page }) => {
    await openWithTerminal(page, platform);
    await echoHello(page);

    await page.keyboard.press("Control+K");

    await expect.poll(() => written(page)).toBe("echo hello\r\x0b");
    await expect(screen(page)).toContainText("echo hello");
    await expect(input(page)).toBeFocused();
  });
}

test("View → Clear Terminal clears the Terminal; it's greyed out without one, and shows ⌘K on macOS only", async ({ page }) => {
  await openApp(page);
  await expect.poll(() => menuItem(page, "clear-terminal")).toMatchObject({ label: "Clear Terminal", enabled: false, accelerator: "Cmd+K" });
  await showTerminal(page);
  await echoHello(page);
  await expect.poll(() => menuItem(page, "clear-terminal")).toMatchObject({ enabled: true });

  await menuClick(page, "clear-terminal");

  await expect(screen(page)).not.toContainText("echo hello");

  await openApp(page, "?platform=windows");
  await expect.poll(() => menuItem(page, "clear-terminal")).toMatchObject({ label: "Clear Terminal" });
});

test("on macOS, ⌘A selects everything in the Terminal, ⌘C copies it and ⌘V pastes", async ({ page }) => {
  await openWithTerminal(page, "mac");
  await echoHello(page);
  await setClipboard(page, "nothing copied yet");

  // Nothing is selected: nothing to copy.
  await page.keyboard.press("Meta+C");
  expect(await lastKeyPrevented(page)).toBe(true);
  await page.keyboard.press("Meta+A");
  expect(await lastKeyPrevented(page)).toBe(true);
  expect(await clipboard(page)).toBe("nothing copied yet");
  await page.keyboard.press("Meta+C");

  await expect.poll(() => clipboard(page)).toMatch(/^\$ echo hello\n\$\s*$/);

  await setClipboard(page, "ls -la");
  await page.keyboard.press("Meta+V");

  await expect.poll(() => written(page)).toBe("echo hello\rls -la");
  expect(await lastKeyPrevented(page)).toBe(true);
  await expect(input(page)).toBeFocused();
});

for (const platform of ["windows", "linux"]) {
  test(`on ${platform}, Ctrl+Shift+C copies the Terminal's selection and Ctrl+Shift+V pastes; Ctrl+C and Ctrl+V are the shell's`, async ({ page }) => {
    await openWithTerminal(page, platform);
    await echoHello(page);
    // A double-click on the "l" of "$ echo hello" selects the word.
    const row = (await screen(page).locator("> div").first().boundingBox())!;
    const { cols } = (await terminals(page))[0];
    await page.mouse.dblclick(row.x + (row.width / cols) * 9.5, row.y + row.height / 2);

    await page.keyboard.press("Control+Shift+C");

    await expect.poll(() => clipboard(page)).toBe("hello");

    await setClipboard(page, "ls -la");
    await page.keyboard.press("Control+Shift+V");

    await expect.poll(() => written(page)).toBe("echo hello\rls -la");

    await page.keyboard.press("Control+V");
    await page.keyboard.press("Control+C");

    await expect.poll(() => written(page)).toBe("echo hello\rls -la\x16\x03");
    expect(await clipboard(page)).toBe("ls -la");
  });
}

/** Right-clicks in the Terminal. */
const rightClick = (page: Page) => panel(page).locator(".xterm-screen").click({ button: "right", position: { x: 120, y: 30 } });

const MENU = ["Copy", "Paste", "Select all", "Clear", "New Terminal", "Close Terminal", "Hide panel"];
const contextMenuPrevented = (page: Page) => page.evaluate(() => (window as unknown as { __lastContextMenu: MouseEvent | null }).__lastContextMenu?.defaultPrevented ?? null);

test("a right-click on a Terminal opens the app's own menu, never the webview's or a text field's edit menu", async ({ page }) => {
  await openWithTerminal(page, "mac");
  await echoHello(page);

  await rightClick(page);

  await expect(menuItems(page)).toHaveText(MENU);
  // Every item draws an icon.
  await expect(menuItems(page).filter({ has: page.locator(".ico svg path:not([d=''])") })).toHaveText(MENU);
  expect(await contextMenuPrevented(page)).toBe(true);
  // Nothing is selected yet.
  await expect(item(page, "Copy")).toBeDisabled();
  await expect(item(page, "Paste")).toBeEnabled();

  await page.keyboard.press("Escape");

  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  // Esc closed the menu; it wasn't the shell's.
  expect(await written(page)).toBe("echo hello\r");
});

test("the Terminal's menu selects all, copies, pastes and clears, and leaves focus in the Terminal", async ({ page }) => {
  await openWithTerminal(page, "mac");
  await echoHello(page);
  // From elsewhere: the menu's actions are the Terminal's all the same.
  await urlBar(page).click();

  await rightClick(page);
  await item(page, "Select all").click();
  await rightClick(page);
  await item(page, "Copy").click();

  await expect.poll(() => clipboard(page)).toMatch(/^\$ echo hello\n\$\s*$/);
  await expect(input(page)).toBeFocused();

  await setClipboard(page, "ls -la");
  await rightClick(page);
  await item(page, "Paste").click();

  await expect.poll(() => written(page)).toBe("echo hello\rls -la");
  await expect(input(page)).toBeFocused();

  await rightClick(page);
  await item(page, "Clear").click();

  await expect(screen(page)).not.toContainText("echo hello");
  await expect(screen(page)).toContainText("$ ls -la");
  await expect(input(page)).toBeFocused();
});

test("the Terminal's menu hides the panel, with the Terminal still running and focus back in the requests", async ({ page }) => {
  await openWithTerminal(page, "mac");

  await rightClick(page);
  await item(page, "Hide panel").click();

  await expect(panel(page)).toBeHidden();
  await expect(activeTab(page)).toBeFocused();
  expect(await terminals(page)).toHaveLength(1);
});

test("on Linux, the Edit menu acts on the focused Terminal: Copy, Paste and Select All, with no Undo, Redo or Cut", async ({ page }) => {
  await openWithTerminal(page, "linux");
  await echoHello(page);

  await expect.poll(() => menuItem(page, "select-all")).toMatchObject({ enabled: true });
  for (const id of ["undo", "redo", "cut", "copy"]) expect(await menuItem(page, id), id).toMatchObject({ enabled: false });
  expect(await menuItem(page, "paste")).toMatchObject({ enabled: true });

  await menuClick(page, "select-all");
  await expect.poll(() => menuItem(page, "copy")).toMatchObject({ enabled: true });
  await menuClick(page, "copy");

  await expect.poll(() => clipboard(page)).toMatch(/^\$ echo hello\n\$\s*$/);

  await setClipboard(page, "ls -la");
  await menuClick(page, "paste");

  await expect.poll(() => written(page)).toBe("echo hello\rls -la");
});
