// #315: a Terminal name (GLOSSARY "Terminal name"), given by renaming a Terminal's
// tab in place. The mock's fake Terminals (src/dev/mock.ts) run `zsh`; a test tells
// one which program is in its foreground (`__mock.terminalProgram`) and makes its
// shell exit (`terminalExit`). The tab's text and tooltip: `terminalTab`
// (src/lib/terminalTab.ts, unit-tested there).
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, openApp } from "./helpers";

type FakeTerminal = { id: number; written: string };
type TerminalMock = {
  terminals: FakeTerminal[];
  terminalExit: (id: number, code: number | null) => void;
  terminalProgram: (id: number, program: string | null) => void;
};
const mock = <T,>(page: Page, read: (m: TerminalMock) => T): Promise<T> =>
  page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
const running = (page: Page) => mock(page, (m) => m.terminals.map((t) => t.id));
const program = (page: Page, id: number, name: string | null) =>
  page.evaluate(([i, n]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalProgram(i as number, n as string | null), [id, name]);
const exit = (page: Page, id: number) => page.evaluate((i) => (window as unknown as { __mock: TerminalMock }).__mock.terminalExit(i, 0), id);

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const screen = (page: Page) => panel(page).locator(".xterm-rows");
const strip = (page: Page) => page.getByRole("tablist", { name: "Terminals" });
const tabs = (page: Page) => strip(page).getByRole("tab");
const field = (page: Page) => strip(page).getByRole("textbox", { name: "Terminal name" });

/** Shows the Terminal panel and starts `count` Terminals, each typed into with its number; the last is the active one. */
async function startTerminals(page: Page, count: number) {
  await page.keyboard.press("Control+`");
  for (let n = 1; n <= count; n++) {
    if (n > 1) await page.keyboard.press("Control+Shift+Backquote");
    await expect(tabs(page)).toHaveCount(n);
    await expect(input(page)).toBeFocused();
    await expect.poll(() => running(page)).toHaveLength(n);
    await page.keyboard.type(`terminal ${n}`);
    await expect(screen(page)).toContainText(`terminal ${n}`);
  }
  await expect(tabs(page)).toHaveText(Array(count).fill("zsh"));
}

test("double-clicking a tab renames its Terminal in the tab; Enter gives it the name and focus goes back to the Terminal", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(1).dblclick();

  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toHaveAttribute("placeholder", "zsh");
  await page.keyboard.type("api server");
  await page.keyboard.press("Enter");

  await expect(field(page)).toHaveCount(0);
  await expect(tabs(page)).toHaveText(["zsh", "api server"]);
  await expect(strip(page).getByRole("tab", { name: "api server", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(input(page)).toBeFocused();
  // Nothing typed into the field reached the Terminal.
  expect(await mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["terminal 1", "terminal 2"]);
});

/** Gives the `n`th Terminal (from 0) the name `name` by double-clicking its tab. */
async function rename(page: Page, n: number, name: string) {
  await tabs(page).nth(n).dblclick();
  await field(page).fill(name);
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveCount(0);
}

/** Expects the tooltip of the `n`th tab (from 0) to come to say `text`, hovering it afresh until it does. */
async function expectTooltip(page: Page, n: number, text: string) {
  await expect(async () => {
    await page.mouse.move(0, 0);
    await tabs(page).nth(n).locator(".name").hover();
    await expect(page.getByRole("tooltip")).toHaveText(text, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
}

test("double-clicking a tab that isn't showing shows its Terminal and renames it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(0).dblclick();

  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(screen(page)).toContainText("terminal 1");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("scratch");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["scratch", "zsh"]);
  await expect(input(page)).toBeFocused();
  await expect(screen(page)).toContainText("terminal 1");
});

test("a tab's context menu renames its Terminal, and closes it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(0).click({ button: "right" });
  const tabMenu = page.getByRole("menu", { name: "Terminal zsh" });
  await expect(tabMenu.getByRole("menuitem")).toHaveText(["Rename…", "Close"]);
  await tabMenu.getByRole("menuitem", { name: "Rename…" }).click();

  await expect(field(page)).toBeFocused();
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.type("logs");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["logs", "zsh"]);
  await expect(input(page)).toBeFocused();
  await expect(screen(page)).toContainText("terminal 1");

  await tabs(page).nth(1).click({ button: "right" });
  await page.getByRole("menu", { name: "Terminal zsh" }).getByRole("menuitem", { name: "Close" }).click();

  await expect(tabs(page)).toHaveText(["logs"]);
  await expect.poll(() => running(page)).toEqual([1]);
});

test("F2 on a focused tab renames its Terminal, and focus goes back to the tab", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await tabs(page).nth(1).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tabs(page).nth(0)).toBeFocused();

  await page.keyboard.press("F2");

  await expect(field(page)).toBeFocused();
  await page.keyboard.type("db");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["db", "zsh"]);
  await expect(tabs(page).nth(0)).toBeFocused();
  // Renaming showed nothing new.
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");

  // Escape too.
  await page.keyboard.press("F2");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Escape");

  await expect(tabs(page).nth(0)).toBeFocused();
  await expect(tabs(page)).toHaveText(["db", "zsh"]);
});

test("F2 typed in a Terminal reaches the program in it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  await page.keyboard.press("F2");

  await expect.poll(() => mock(page, (m) => m.terminals[0].written)).toBe("terminal 1\x1bOQ");
  await expect(field(page)).toHaveCount(0);
  await expect(input(page)).toBeFocused();
});

test("Escape leaves the tab as it was, and focus goes back to the Terminal", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await rename(page, 1, "api server");

  await tabs(page).nth(1).dblclick();
  await page.keyboard.type("something else");
  await page.keyboard.press("Escape");

  await expect(field(page)).toHaveCount(0);
  await expect(tabs(page)).toHaveText(["zsh", "api server"]);
  await expect(input(page)).toBeFocused();
  // Escape didn't reach the Terminal, nor hide the panel.
  await expect(panel(page)).toBeVisible();
  expect(await mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["terminal 1", "terminal 2"]);
});

test("clicking away gives the Terminal the name typed", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(1).dblclick();
  await page.keyboard.type("web");
  await panel(page).locator(".xterm-screen").click();

  await expect(field(page)).toHaveCount(0);
  await expect(tabs(page)).toHaveText(["zsh", "web"]);
  await expect(input(page)).toBeFocused();
});

test("the field starts with the Terminal name selected, so typing replaces it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await rename(page, 0, "api server");

  await tabs(page).nth(0).dblclick();

  await expect(field(page)).toHaveValue("api server");
  expect(await field(page).evaluate((f: HTMLInputElement) => [f.selectionStart, f.selectionEnd])).toEqual([0, 10]);
  await page.keyboard.type("api");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["api"]);
});

test("Enter in the empty field leaves the Terminal unnamed: its tab still follows the program", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  await expect(tabs(page)).toHaveText(["claude"]);

  await tabs(page).nth(0).dblclick();
  await expect(field(page)).toHaveAttribute("placeholder", "claude");
  await page.keyboard.press("Enter");
  await program(page, 1, null);

  await expect(tabs(page)).toHaveText(["zsh"]);
});

test("a name is trimmed, and an empty one clears the Terminal name: the tab follows the program or shell again", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  await rename(page, 0, "  api server  ");

  await expect(tabs(page)).toHaveText(["api server"]);
  await expect(strip(page).getByRole("tab", { name: "api server", exact: true })).toBeVisible();

  await program(page, 1, "npm");
  await rename(page, 0, "   ");

  await expect(tabs(page)).toHaveText(["npm"]);
  await program(page, 1, null);
  await expect(tabs(page)).toHaveText(["zsh"]);
});

test("two Terminals can have the same name, and a long name is cut with an ellipsis", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);

  await rename(page, 0, "server");
  await rename(page, 1, "server");
  await rename(page, 2, "a very long name for a Terminal that runs the whole stack");

  await expect(tabs(page)).toHaveText(["server", "server", "a very long name for a Terminal that runs the whole stack"]);
  const name = tabs(page).nth(2).locator(".name");
  expect(await name.evaluate((n) => [getComputedStyle(n).textOverflow, n.scrollWidth > n.clientWidth])).toEqual(["ellipsis", true]);
  expect((await tabs(page).nth(2).boundingBox())!.width).toBeLessThanOrEqual(160);
});

test("a named Terminal's tab keeps its name while programs start and end in it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await rename(page, 0, "api server");

  await program(page, 1, "npm");

  // The tooltip shows the program was seen.
  await expectTooltip(page, 0, "api server — npm");
  await expect(tabs(page)).toHaveText(["api server"]);

  await program(page, 1, null);

  await expectTooltip(page, 0, "api server");
  await expect(tabs(page)).toHaveText(["api server"]);
});

test("the tooltip gives the full tab text, and the running program when the tab doesn't say it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await program(page, 2, "claude");
  await rename(page, 0, "a very long name for a Terminal that runs the whole stack");
  await program(page, 1, "npm");

  await expectTooltip(page, 1, "claude");
  await expectTooltip(page, 0, "a very long name for a Terminal that runs the whole stack — npm");
  // The tab's name is still only what it shows.
  await expect(tabs(page).nth(0)).toHaveAccessibleName("a very long name for a Terminal that runs the whole stack");
});

test("while the field shows, the tab strip's keys and the tab's clicks are the field's", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);
  await tabs(page).nth(1).dblclick();
  await expect(field(page)).toBeFocused();

  await page.keyboard.type("ab cd");
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", "ArrowLeft"]) await page.keyboard.press(key);
  await page.keyboard.type("X");
  await field(page).click();
  await field(page).dblclick();

  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("ab cXd");

  // (On Linux this pastes the primary selection, whatever it holds: the value isn't checked after it.)
  await field(page).click({ button: "middle" });

  await expect(field(page)).toBeFocused();
  await expect(tabs(page)).toHaveCount(3);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await field(page).fill("ab cXd");

  // The right-click gives the field the edit menu, not the tab's.
  await field(page).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Select all" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(tabs(page)).toHaveText(["zsh", "ab cXd", "zsh"]);

  // Leaving the edit menu for somewhere else commits, like leaving the field.
  await tabs(page).nth(1).dblclick();
  await field(page).fill("cd");
  await field(page).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Select all" })).toBeVisible();
  await panel(page).locator(".xterm-screen").click();

  await expect(field(page)).toHaveCount(0);
  await expect(tabs(page)).toHaveText(["zsh", "cd", "zsh"]);
});

test("a rename survives the tab's text changing underneath, and ends without error when its Terminal ends", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(1).dblclick();
  await page.keyboard.type("my");
  await program(page, 2, "claude");
  await expect(field(page)).toHaveAttribute("placeholder", "claude", { timeout: 10_000 });
  await page.keyboard.type(" agent");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["zsh", "my agent"]);

  await tabs(page).nth(0).dblclick();
  await page.keyboard.type("gone soon");
  await exit(page, 1);

  await expect(tabs(page)).toHaveText(["my agent"]);
  await expect(field(page)).toHaveCount(0);
  await expect(screen(page)).toContainText("terminal 2");
  // The next one is renamed afresh.
  await tabs(page).nth(0).dblclick();
  await expect(field(page)).toHaveValue("my agent");
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
});

test("a new Terminal never inherits a name, and a Terminal's name goes with it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await rename(page, 0, "api server");

  await page.keyboard.press("Control+Shift+Backquote");
  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => running(page)).toEqual([1, 2]);

  await expect(tabs(page)).toHaveText(["api server", "zsh"]);

  await tabs(page).nth(0).click({ button: "middle" });
  await page.keyboard.press("Control+Shift+Backquote");

  await expect(tabs(page)).toHaveText(["zsh", "zsh"]);
});

test("the bottom bar's Terminal item and the leave-workspace warning still name programs, not Terminal names", async ({ page }) => {
  await openApp(page, "?roots=/work/shop&recent=/work/shop&platform=mac");
  await startTerminals(page, 2);
  await rename(page, 1, "api server");
  await program(page, 2, "npm");
  const item = page.getByRole("contentinfo", { name: "Bottom bar" }).getByRole("button", { name: /^Show Terminal panel/ });

  await expect(item).toHaveText("2 · npm running", { timeout: 10_000 });
  await expect(item).toHaveAccessibleName("Show Terminal panel: 2 Terminals, npm running");

  await menuClick(page, "open-recent:/work/shop");

  await expect(dialog(page, "Program still running")).toContainText("npm is still running in a Terminal.");
  await expect(dialog(page, "Program still running")).not.toContainText("api server");
});

test("on Windows a Terminal is renamed the same way, and its tab keeps the name", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 2);

  await tabs(page).nth(0).dblclick();
  await page.keyboard.type("build");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["build", "zsh"]);
  await expect(input(page)).toBeFocused();

  await tabs(page).nth(1).focus();
  await page.keyboard.press("F2");
  await page.keyboard.type("server");
  await page.keyboard.press("Enter");

  await expect(tabs(page)).toHaveText(["build", "server"]);
  await expect(tabs(page).nth(1)).toBeFocused();
  await expectTooltip(page, 0, "build");
});
