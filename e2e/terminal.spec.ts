// #253: one Terminal in the Terminal panel. The mock's fake Terminal
// (src/dev/mock.ts) echoes what is written to it; `__mock.terminals` lists the
// ones running, and `__mock.terminalOutput` / `terminalExit` stand in for a shell.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, openApp, openRequest, urlBar } from "./helpers";

type FakeTerminal = { id: number; cwd: string; cols: number; rows: number; written: string };
type TerminalMock = {
  terminals: FakeTerminal[];
  terminalsStarted: number;
  terminalOutput: (id: number, bytes: number[]) => void;
  terminalExit: (id: number, code: number | null) => void;
  terminalFlood: (id: number, lines: number) => void;
};

const mock = <T,>(page: Page, read: (m: TerminalMock) => T): Promise<T> =>
  page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
const terminals = (page: Page) => mock(page, (m) => m.terminals);
const started = (page: Page) => mock(page, (m) => m.terminalsStarted);

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
/** Where a Terminal takes the keyboard (xterm.js's own input). */
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
/** What the Terminal shows. */
const screen = (page: Page) => panel(page).locator(".xterm-rows");

/** Shows the Terminal panel with Ctrl+` and waits for its Terminal to be running. */
async function showTerminal(page: Page) {
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toHaveLength(1);
}

for (const platform of ["mac", "windows", "linux"]) {
  test(`Ctrl+\` on ${platform} shows the Terminal panel and focuses its Terminal, focuses it from elsewhere, and hides it from inside with focus back where it was`, async ({ page }) => {
    await openApp(page, `?platform=${platform}`);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await urlBar(page).click();

    await page.keyboard.press("Control+`");

    await expect(panel(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
    await expect.poll(() => terminals(page)).toMatchObject([{ cwd: "/demo" }]);

    await urlBar(page).click();
    await page.keyboard.press("Control+`");

    await expect(input(page)).toBeFocused();
    expect(await started(page)).toBe(1);

    await page.keyboard.press("Control+`");

    await expect(panel(page)).toBeHidden();
    await expect(urlBar(page)).toBeFocused();
    // Hidden, not ended.
    expect(await terminals(page)).toHaveLength(1);
  });
}

test("View → Toggle Terminal Panel shows the panel and starts a Terminal", async ({ page }) => {
  await openApp(page);

  await menuClick(page, "toggle-terminal");

  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminals(page)).toMatchObject([{ cwd: "/demo" }]);

  await menuClick(page, "toggle-terminal");

  await expect(panel(page)).toBeHidden();
});

test("what is typed goes to the shell, and what the shell writes shows", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);

  await page.keyboard.type("echo héllo");
  await page.keyboard.press("Enter");

  await expect.poll(async () => (await terminals(page))[0].written).toBe("echo héllo\r");
  // The fake Terminal echoes it.
  await expect(screen(page)).toContainText("$ echo héllo");
});

test("hiding the panel, or switching to another, keeps the Terminal and its output; showing it again starts no new shell", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);
  await page.keyboard.type("still here");
  await expect(screen(page)).toContainText("still here");

  await page.getByRole("radio", { name: "Session" }).click();
  await expect(panel(page)).toBeHidden();
  // Written while the Terminal isn't on screen.
  await mock(page, (m) => m.terminalOutput(1, [...new TextEncoder().encode(" and more")]));
  await page.getByRole("radio", { name: "Terminal" }).click();

  await expect(screen(page)).toContainText("still here and more");

  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press("Control+`");

  await expect(screen(page)).toContainText("still here and more");
  await expect(input(page)).toBeFocused();
  // Typing still reaches the same shell.
  await page.keyboard.type("!");
  await expect.poll(async () => (await terminals(page))[0].written).toBe("still here!");
  expect(await started(page)).toBe(1);
});

test("the shell is started at the size the Terminal has, and follows the panel when it's resized", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await openApp(page);
  await showTerminal(page);
  const [first] = await terminals(page);
  expect(first.cols).toBeGreaterThan(40);
  expect(first.rows).toBeGreaterThan(3);

  await page.setViewportSize({ width: 1400, height: 700 });

  await expect.poll(async () => (await terminals(page))[0].cols).toBeGreaterThan(first.cols);
  expect((await terminals(page))[0].rows).toBe(first.rows);

  // A taller panel: more rows.
  const separator = page.getByRole("separator", { name: "Resize panel" });
  const box = (await separator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 120, { steps: 4 });
  await page.mouse.up();

  await expect.poll(async () => (await terminals(page))[0].rows).toBeGreaterThan(first.rows);
});

test("a character whose bytes arrive in two messages shows whole", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);

  // "✓" is E2 9C 93, "😀" is F0 9F 98 80.
  await mock(page, (m) => m.terminalOutput(1, [0x3c, 0xe2, 0x9c]));
  await mock(page, (m) => m.terminalOutput(1, [0x93, 0xf0]));
  await mock(page, (m) => m.terminalOutput(1, [0x9f, 0x98, 0x80, 0x3e]));

  await expect(screen(page)).toContainText("<✓😀>");
  await expect(screen(page)).not.toContainText("�");
});

test("opening another workspace ends the Terminal and hides the panel; the new workspace starts none", async ({ page }) => {
  await openApp(page, "?roots=/work/shop&recent=/work/shop");
  await showTerminal(page);
  await page.keyboard.type("old workspace");
  await expect(screen(page)).toContainText("old workspace");

  await menuClick(page, "open-recent:/work/shop");

  await expect(panel(page)).toBeHidden();
  await expect.poll(() => terminals(page)).toEqual([]);
  expect(await started(page)).toBe(1);

  // The new workspace gets its own, in its folder, once the panel is shown.
  await page.keyboard.press("Control+`");
  await expect.poll(() => terminals(page)).toMatchObject([{ id: 2, cwd: "/work/shop" }]);
  await expect(screen(page)).toContainText("$");
  await expect(screen(page)).not.toContainText("old workspace");
});

test("restoring a workspace starts no shell, and nothing about the Terminal is saved", async ({ page }) => {
  await openApp(page);
  expect(await started(page)).toBe(0);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await showTerminal(page);
  await page.keyboard.type("secret");
  await expect(screen(page)).toContainText("secret");
  // The Layout is saved as it changes.
  await page.getByRole("radio", { name: "Session" }).click();
  await page.getByRole("radio", { name: "Terminal" }).click();
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).length)).toBeGreaterThan(0);

  const saved = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify((window as unknown as { __mock: { settings: unknown } }).__mock.settings));
  expect(saved).not.toMatch(/terminal|secret/i);

  await page.reload();
  await expect(page.getByRole("tab", { name: /List pets/ })).toBeVisible();

  await expect(panel(page)).toBeHidden();
  expect(await started(page)).toBe(0);
});

test("when the shell exits, the panel has nothing to show and hides", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await showTerminal(page);

  await mock(page, (m) => m.terminalExit(1, 0));

  await expect(panel(page)).toBeHidden();
  // Showing it again is a new Terminal.
  await page.keyboard.press("Control+`");
  await expect.poll(() => terminals(page)).toMatchObject([{ id: 2 }]);
});

test("a shell that can't start leaves the Terminal open, saying why", async ({ page }) => {
  await openApp(page, "?terminal=fail");

  await page.keyboard.press("Control+`");

  await expect(screen(page)).toContainText("Could not start /bin/zsh: No such file or directory");
  await expect(panel(page)).toBeVisible();
});

test("a flood of output leaves the window responsive, and the Terminal ends on its last line", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await showTerminal(page);

  await mock(page, (m) => m.terminalFlood(1, 200_000));
  // While the emulator works through it, the app still answers.
  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden({ timeout: 2000 });
  await page.keyboard.press("Control+`");

  await expect(screen(page)).toContainText("line 200000", { timeout: 20_000 });
});

test("the Terminal's input is one the OS doesn't autocomplete, autocorrect, capitalize or spell-check", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);

  // xterm.js draws it, not the app, so it's given what every text field of the app's has (src/lib/textField.ts).
  for (const [name, value] of [["autocomplete", "off"], ["autocorrect", "off"], ["autocapitalize", "off"], ["spellcheck", "false"]]) {
    await expect(input(page)).toHaveAttribute(name, value);
  }
});
