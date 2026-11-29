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
