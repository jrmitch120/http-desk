// #315: a Terminal name (GLOSSARY "Terminal name"), given by renaming a Terminal's
// tab in place. The mock's fake Terminals (src/dev/mock.ts) run `zsh`; a test tells
// one which program is in its foreground (`__mock.terminalProgram`) and makes its
// shell exit (`terminalExit`). The tab's text and tooltip: `terminalTab`
// (src/lib/terminalTab.ts, unit-tested there).
import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./helpers";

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
