// #316: a Terminal title (GLOSSARY "Terminal title"), set by a program in the
// Terminal with the standard title escape sequences. The mock's fake Terminals
// (src/dev/mock.ts) run `zsh`; a test makes one print a title sequence
// (`__mock.terminalOutput`) and tells it which program is in its foreground
// (`terminalProgram`). `?platform=windows` is where the foreground can't be seen.
// The tab's text, tooltip and title cleaning: `terminalTab` (src/lib/terminalTab.ts,
// unit-tested there).
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, openApp } from "./helpers";

type FakeTerminal = { id: number; written: string };
type TerminalMock = {
  terminals: FakeTerminal[];
  terminalForegroundAsked: number[];
  terminalOutput: (id: number, bytes: Uint8Array) => void;
  terminalProgram: (id: number, program: string | null) => void;
};
const mock = <T,>(page: Page, read: (m: TerminalMock) => T): Promise<T> =>
  page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
const running = (page: Page) => mock(page, (m) => m.terminals.map((t) => t.id));
const program = (page: Page, id: number, name: string | null) =>
  page.evaluate(([i, n]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalProgram(i as number, n as string | null), [id, name]);
/** Terminal `id` prints `text` (escape sequences and all). */
const print = (page: Page, id: number, text: string) =>
  page.evaluate(([i, t]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalOutput(i as number, new TextEncoder().encode(t as string)), [id, text]);
/** A program in Terminal `id` sets its title (OSC 0, as Claude Code does; `osc` 2 is the title alone). */
const setTitle = (page: Page, id: number, title: string, osc = 0) => print(page, id, `\x1b]${osc};${title}\x07`);

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const screen = (page: Page) => panel(page).locator(".xterm-rows");
const strip = (page: Page) => page.getByRole("tablist", { name: "Terminals" });
const tabs = (page: Page) => strip(page).getByRole("tab");
const field = (page: Page) => strip(page).getByRole("textbox", { name: "Terminal name" });
/** Well under the 1.5 s the showing Terminal's program is polled every: the tab didn't wait for the poll. */
const PROMPTLY = { timeout: 1000 };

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

test("a program that sets its title has it on its Terminal's tab, which follows the title as it changes", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  // The program starts and titles itself before the poll has seen it.
  await program(page, 2, "claude");
  await setTitle(page, 2, "✳ Fix the login bug");

  await expect(tabs(page)).toHaveText(["zsh", "✳ Fix the login bug"], PROMPTLY);
  await expect(strip(page).getByRole("tab", { name: "✳ Fix the login bug", exact: true })).toHaveAttribute("aria-selected", "true");

  await setTitle(page, 2, "✶ Write the tests", 2);

  await expect(tabs(page)).toHaveText(["zsh", "✶ Write the tests"], PROMPTLY);
});

test("a title set while only the shell runs isn't shown: the tab keeps the shell's name", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  // A prompt that titles the Terminal after the folder.
  await setTitle(page, 1, "me@host: ~/code");
  await print(page, 1, "prompt done");

  await expect(screen(page)).toContainText("prompt done");
  await expect(tabs(page)).toHaveText(["zsh"]);
  await expect(tabs(page).nth(0)).toHaveAccessibleName("zsh");

  // Nor once a program starts that doesn't title itself.
  await program(page, 1, "vim");

  await expect(tabs(page)).toHaveText(["vim"], { timeout: 10_000 });
});

test("when the titled program ends the tab says the shell's name, and the old title doesn't come back with the next program", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  await setTitle(page, 1, "✳ Fix the login bug");
  await expect(tabs(page)).toHaveText(["✳ Fix the login bug"]);

  await program(page, 1, null);

  await expect(tabs(page)).toHaveText(["zsh"], { timeout: 10_000 });

  await program(page, 1, "npm");

  await expect(tabs(page)).toHaveText(["npm"], { timeout: 10_000 });
});
