// #316: a Terminal title (GLOSSARY "Terminal title"), set by a program in the
// Terminal with the standard title escape sequences. The mock's fake Terminals
// (src/dev/mock.ts) run `zsh`; a test makes one print a title sequence
// (`__mock.terminalOutput`) and tells it which program is in its foreground
// (`terminalProgram`). `?platform=windows` is where the foreground can't be seen.
// The tab's text, tooltip and title cleaning: `terminalTab` (src/lib/terminalTab.ts,
// unit-tested there).
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, openApp, terminalText } from "./helpers";
import { expectTooltip, field, mock, program, rename,  startTerminals, strip, tabs, type TerminalMock } from "./terminalTabs";

/** Terminal `id` prints `text` (escape sequences and all). */
const print = (page: Page, id: number, text: string) =>
  page.evaluate(([i, t]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalOutput(i as number, new TextEncoder().encode(t as string)), [id, text]);
/** A program in Terminal `id` sets its title (OSC 0, as Claude Code does; `osc` 2 is the title alone). */
const setTitle = (page: Page, id: number, title: string, osc = 0) => print(page, id, `\x1b]${osc};${title}\x07`);
/** Well under the 1.5 s the showing Terminal's program is polled every: the tab didn't wait for the poll. */
const PROMPTLY = { timeout: 1000 };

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

  await expect.poll(() => terminalText(page)).toContain("prompt done");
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

test("when the titled program ends and another starts before the next poll, the old title goes with it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "vim");
  await setTitle(page, 1, "x.txt - VIM");
  await expect(tabs(page)).toHaveText(["x.txt - VIM"], PROMPTLY);

  // `vim x.txt; less y.txt`: no poll sees only the shell in between.
  await program(page, 1, "less");

  await expect(tabs(page)).toHaveText(["less"], { timeout: 10_000 });
});

test("a burst of titles asks for the foreground no more than twice, and the tab follows the last", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  const asked = (await mock(page, (m) => m.terminalForegroundAsked)).length;

  // A spinner in the title: 50 titles, one message each.
  await page.evaluate(() => {
    const m = (window as unknown as { __mock: TerminalMock }).__mock;
    for (let n = 1; n <= 50; n++) m.terminalOutput(1, new TextEncoder().encode(`\x1b]0;working ${n}\x07`));
  });

  await expect(tabs(page)).toHaveText(["working 50"], PROMPTLY);
  // Allowing for a poll meanwhile.
  expect((await mock(page, (m) => m.terminalForegroundAsked)).length - asked).toBeLessThanOrEqual(3);
});

test("on Windows a title doesn't ask for the foreground, which can't be seen there", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 1);
  const asked = (await mock(page, (m) => m.terminalForegroundAsked)).length;

  await page.evaluate(() => {
    const m = (window as unknown as { __mock: TerminalMock }).__mock;
    for (let n = 1; n <= 20; n++) m.terminalOutput(1, new TextEncoder().encode(`\x1b]0;build ${n}\x07`));
  });

  await expect(tabs(page)).toHaveText(["build 20"], PROMPTLY);
  // Allowing for a poll meanwhile.
  expect((await mock(page, (m) => m.terminalForegroundAsked)).length - asked).toBeLessThanOrEqual(1);
});

test("a program setting an empty title gives the tab back to the program's name, then the shell's", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  await setTitle(page, 1, "✳ Fix the login bug");
  await expect(tabs(page)).toHaveText(["✳ Fix the login bug"]);

  await setTitle(page, 1, "");

  await expect(tabs(page)).toHaveText(["claude"], PROMPTLY);

  await program(page, 1, null);

  await expect(tabs(page)).toHaveText(["zsh"], { timeout: 10_000 });
});

test("on Windows a title shows as it is set and stays until a program sets an empty one", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 2);

  await setTitle(page, 2, "Administrator: build");

  await expect(tabs(page)).toHaveText(["zsh", "Administrator: build"], PROMPTLY);
  await expectTooltip(page, 1, "Administrator: build (Terminal 2)");

  // The foreground is asked again and again meanwhile; the title stays.
  const asked = (await mock(page, (m) => m.terminalForegroundAsked)).length;
  await expect.poll(async () => (await mock(page, (m) => m.terminalForegroundAsked)).length, { timeout: 10_000 }).toBeGreaterThan(asked + 1);
  await expect(tabs(page)).toHaveText(["zsh", "Administrator: build"]);

  await setTitle(page, 2, "  ");

  await expect(tabs(page)).toHaveText(["zsh", "zsh"], PROMPTLY);
});

test("a Terminal name wins over a title; clearing the name shows the program's current title", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  await setTitle(page, 1, "✳ Fix the login bug");
  await expect(tabs(page)).toHaveText(["✳ Fix the login bug"]);

  await rename(page, 0, "agent");
  await setTitle(page, 1, "✶ Write the tests");
  await print(page, 1, "working");

  await expect.poll(() => terminalText(page)).toContain("working");
  await expect(tabs(page)).toHaveText(["agent"]);
  await expectTooltip(page, 0, "agent — claude");

  await rename(page, 0, "");

  await expect(tabs(page)).toHaveText(["✶ Write the tests"]);
});

test("renaming a tab that shows a title starts with an empty field and the title as placeholder", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  await setTitle(page, 1, "✳ Fix the login bug");
  await expect(tabs(page)).toHaveText(["✳ Fix the login bug"]);

  await tabs(page).nth(0).dblclick();

  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toHaveAttribute("placeholder", "✳ Fix the login bug");
  // Enter without typing doesn't freeze the passing title as a name.
  await page.keyboard.press("Enter");
  await setTitle(page, 1, "✶ Write the tests");

  await expect(tabs(page)).toHaveText(["✶ Write the tests"], PROMPTLY);
});

test("a title reaches the tab as plain single-line text, capped; one empty once cleaned counts as none", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");

  // The emulator itself ends the sequence at an escape byte or a C1 CSI and leaves out C0 controls (\r, \n);
  // cleanTitle removes those all the same (unit-tested). A Unicode line break, tabs and DEL get here.
  await setTitle(page, 1, "<b>one</b> two \t\t three\x7ffour");

  await expect(tabs(page)).toHaveText(["<b>one</b> two threefour"], PROMPTLY);
  await expect(tabs(page).locator("b")).toHaveCount(0);

  await setTitle(page, 1, "x".repeat(300));

  await expect(tabs(page).nth(0)).toHaveAccessibleName("x".repeat(256), PROMPTLY);
  await expectTooltip(page, 0, `${"x".repeat(256)} — claude (Terminal 1)`);

  await setTitle(page, 1, "\x01\x02 \x03");

  await expect(tabs(page)).toHaveText(["claude"], PROMPTLY);
});

test("the tooltip gives the full title, and the running program", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  const title = "✳ Fix the login bug that sends people back to the sign-in page after they reset their password";

  await setTitle(page, 1, title);

  await expect(tabs(page).nth(0)).toHaveAccessibleName(title);
  await expectTooltip(page, 0, `${title} — claude (Terminal 1)`);
});

test("the bottom bar's Terminal item and the leave-workspace warning still name programs, not titles", async ({ page }) => {
  await openApp(page, "?roots=/work/shop&recent=/work/shop&platform=mac");
  await startTerminals(page, 2);
  await program(page, 2, "claude");
  await setTitle(page, 2, "✳ Fix the login bug");
  await expect(tabs(page)).toHaveText(["zsh", "✳ Fix the login bug"]);
  const item = page.getByRole("contentinfo", { name: "Bottom bar" }).getByRole("button", { name: /^Show Terminal panel/ });

  await expect(item).toHaveText("2 · claude running", { timeout: 10_000 });
  await expect(item).toHaveAccessibleName("Show Terminal panel: 2 Terminals, claude running");

  await menuClick(page, "open-recent:/work/shop");

  await expect(dialog(page, "Program still running")).toContainText("claude is still running in a Terminal.");
  await expect(dialog(page, "Program still running")).not.toContainText("Fix the login bug");
});
