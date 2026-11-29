// #260: HttpDesk asks before ending a program a Terminal is running, when another
// workspace opens and when the window closes (which quits). The mock's fake
// Terminals (src/dev/mock.ts) run `zsh`; a test tells one which program is in its
// foreground (`__mock.terminalProgram`). `?roots=/work/shop&recent=/work/shop`
// gives a second workspace to open from Open Recent. `?platform=windows` is where
// the foreground program can't be seen, so nothing is asked.
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, mockState, openApp, openRequest, urlBar } from "./helpers";

type FakeTerminal = { id: number; program: string | null };
type TerminalMock = { terminals: FakeTerminal[]; terminalProgram: (id: number, program: string | null) => void };

/** The ids of the Terminals running. */
const running = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: TerminalMock }).__mock.terminals.map((t) => t.id));
const program = (page: Page, id: number, name: string | null) =>
  page.evaluate(([i, n]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalProgram(i as number, n as string | null), [id, name]);

const tabs = (page: Page) => page.getByRole("tablist", { name: "Terminals" }).getByRole("tab");
const workspace = (page: Page) => mockState(page, "settings").then((s) => s.recentWorkspaces[0]);
const anyDialog = (page: Page) => page.getByRole("dialog");

const OTHER = "?roots=/work/shop&recent=/work/shop";

/** Shows the Terminal panel and starts `count` Terminals; the last is the active one. */
async function startTerminals(page: Page, count: number) {
  await page.keyboard.press("Control+`");
  for (let n = 1; n <= count; n++) {
    if (n > 1) await page.keyboard.press("Control+Shift+Backquote");
    await expect(tabs(page)).toHaveCount(n);
    await expect.poll(() => running(page)).toHaveLength(n);
  }
}

/** Leaves an open file with an unsaved edit. */
async function edit(page: Page) {
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&page=2");
}

test("opening another workspace asks first when a Terminal runs a program, naming it, and Cancel keeps the workspace and the Terminal", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=mac`);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await menuClick(page, "open-recent:/work/shop");

  const question = dialog(page, "Program still running");
  await expect(question).toContainText("claude is still running in a Terminal. Opening another workspace ends it.");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await question.getByRole("button", { name: "Cancel" }).click();

  await expect(anyDialog(page)).toHaveCount(0);
  expect(await workspace(page)).toBe("/demo");
  await expect(tabs(page)).toHaveCount(1);
  expect(await running(page)).toEqual([1]);
});

test("going ahead opens the other workspace and ends the Terminals", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=linux`);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await menuClick(page, "open-recent:/work/shop");
  await dialog(page, "Program still running").getByRole("button", { name: "Open workspace" }).click();

  await expect.poll(() => workspace(page)).toBe("/work/shop");
  await expect(tabs(page)).toHaveCount(0);
  expect(await running(page)).toEqual([]);
});

test("the question names every running program, also a Terminal's that isn't the one showing, once each", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=mac`);
  await startTerminals(page, 4);
  // The first three aren't showing, so nothing has asked about them: the question does.
  await program(page, 1, "claude");
  await program(page, 2, "npm");
  await program(page, 3, "npm");

  await menuClick(page, "open-recent:/work/shop");

  await expect(dialog(page, "Programs still running")).toContainText("claude and npm are still running in Terminals. Opening another workspace ends them.");
});

test("Terminals with only an idle shell cause no question: the other workspace opens at once", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=mac`);
  await startTerminals(page, 2);
  // It ran something, and is back at its prompt.
  await program(page, 1, "npm");
  await program(page, 1, null);

  await menuClick(page, "open-recent:/work/shop");

  await expect.poll(() => workspace(page)).toBe("/work/shop");
  await expect(anyDialog(page)).toHaveCount(0);
  expect(await running(page)).toEqual([]);
});

test("closing the window asks first when a Terminal runs a program, and Cancel keeps the app open", async ({ page }) => {
  await openApp(page, "?platform=mac");
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await page.keyboard.press("Meta+Shift+W");

  const question = dialog(page, "Program still running");
  await expect(question).toContainText("claude is still running in a Terminal. Quitting ends it.");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await question.getByRole("button", { name: "Cancel" }).click();

  await expect(anyDialog(page)).toHaveCount(0);
  expect(await mockState(page, "windowCloseRequests")).toBe(1);
  expect(await mockState(page, "windowClosed")).toBe(false);
  await expect(tabs(page)).toHaveCount(1);
  expect(await running(page)).toEqual([1]);
});

test("Quit in the question closes the window", async ({ page }) => {
  await openApp(page, "?platform=linux");
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await menuClick(page, "quit");
  await dialog(page, "Program still running").getByRole("button", { name: "Quit" }).click();

  await expect.poll(() => mockState(page, "windowClosed")).toBe(true);
});

test("the window closes at once with only idle shells", async ({ page }) => {
  await openApp(page, "?platform=mac");
  await startTerminals(page, 2);

  await page.keyboard.press("Meta+Shift+W");

  await expect.poll(() => mockState(page, "windowClosed")).toBe(true);
  await expect(anyDialog(page)).toHaveCount(0);
});

test("with unsaved changes too, closing the window asks one question about both, and Cancel keeps both", async ({ page }) => {
  await openApp(page, "?platform=mac");
  await edit(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await page.keyboard.press("Meta+Shift+W");

  const question = dialog(page, "Unsaved changes");
  await expect(question).toContainText("1 file has unsaved changes. claude is still running in a Terminal. Quitting ends it.");
  await expect(anyDialog(page)).toHaveCount(1);
  await question.getByRole("button", { name: "Cancel" }).click();

  await expect(anyDialog(page)).toHaveCount(0);
  expect(await mockState(page, "windowClosed")).toBe(false);
  expect(await running(page)).toEqual([1]);
});

test("one answer to the combined question is enough: Don't save closes the window", async ({ page }) => {
  await openApp(page, "?platform=mac");
  await edit(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await page.keyboard.press("Meta+Shift+W");
  await dialog(page, "Unsaved changes").getByRole("button", { name: "Don't save" }).click();

  await expect.poll(() => mockState(page, "windowClosed")).toBe(true);
  await expect(anyDialog(page)).toHaveCount(0);
});

test("with unsaved changes too, opening another workspace asks one question about both", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=mac`);
  await edit(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await menuClick(page, "open-recent:/work/shop");

  const question = dialog(page, "Unsaved changes");
  await expect(question).toContainText(
    "1 file has unsaved changes. claude is still running in a Terminal. Opening another workspace ends it. Save them before opening another workspace?",
  );
  await question.getByRole("button", { name: "Save all" }).click();

  await expect.poll(() => workspace(page)).toBe("/work/shop");
  await expect(anyDialog(page)).toHaveCount(0);
  expect(await running(page)).toEqual([]);
});

test("Windows can't see what a Terminal runs, so it never asks", async ({ page }) => {
  await openApp(page, `${OTHER}&platform=windows`);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  await menuClick(page, "open-recent:/work/shop");
  await expect.poll(() => workspace(page)).toBe("/work/shop");
  await expect(anyDialog(page)).toHaveCount(0);

  await startTerminals(page, 1);
  await program(page, 2, "claude");
  await page.keyboard.press("Control+Shift+W");

  await expect.poll(() => mockState(page, "windowClosed")).toBe(true);
  await expect(anyDialog(page)).toHaveCount(0);
});
