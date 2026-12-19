// #253: one Terminal in the Terminal panel. The mock's fake Terminal
// (src/dev/mock.ts) echoes what is written to it; `__mock.terminals` lists the
// ones running, and `__mock.terminalOutput` / `terminalExit` stand in for a shell.
import { expect, test, type Page } from "@playwright/test";
import { hasRing, menuClick, menuItem, openApp, openRequest, pixel, terminalCell, terminalFind, terminalText, treeItem, urlBar } from "./helpers";

type FakeTerminal = { id: number; cwd: string; cols: number; rows: number; written: string; bytes: number[]; acked: number };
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

test("Ctrl+` from a clicked Explorer row and back shows the focus ring on the row: the command moved focus", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const row = treeItem(page, "Create pet");
  await row.click();
  await expect(row).toBeFocused();
  expect(await hasRing(row)).toBe(false);

  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Control+`");

  await expect(row).toBeFocused();
  await expect.poll(() => hasRing(row)).toBe(true);
});

test("View → Toggle Terminal Panel is ticked while the Terminal panel shows, like the other panels' items", async ({ page }) => {
  await openApp(page);
  expect(await menuItem(page, "toggle-terminal")).toMatchObject({ checked: false });

  await page.keyboard.press("Control+`");

  await expect.poll(() => menuItem(page, "toggle-terminal")).toMatchObject({ checked: true });

  await page.getByRole("radio", { name: "Session" }).click();

  await expect.poll(() => menuItem(page, "toggle-terminal")).toMatchObject({ checked: false });
});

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
  await expect.poll(() => terminalText(page)).toContain("$ echo héllo");
});

test("hiding the panel, or switching to another, keeps the Terminal and its output; showing it again starts no new shell", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);
  await page.keyboard.type("still here");
  await expect.poll(() => terminalText(page)).toContain("still here");

  await page.getByRole("radio", { name: "Session" }).click();
  await expect(panel(page)).toBeHidden();
  // Written while the Terminal isn't on screen.
  await mock(page, (m) => m.terminalOutput(1, [...new TextEncoder().encode(" and more")]));
  await page.getByRole("radio", { name: "Terminal" }).click();

  await expect.poll(() => terminalText(page)).toContain("still here and more");

  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press("Control+`");

  await expect.poll(() => terminalText(page)).toContain("still here and more");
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

test("block elements fill their cells, with no seam between cells side by side or one above the other (the Claude Code logo)", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await showTerminal(page);

  // On a line of their own after the prompt: two rows of two full blocks (█), then a quadrant pair (▛▜) as the logo draws.
  await mock(page, (m) => m.terminalOutput(1, [...new TextEncoder().encode("\r\n██\r\n██\r\n▛▜\r\n")]));
  await expect.poll(() => terminalText(page)).toContain("██\n██\n▛▜");

  const { row, col } = (await terminalFind(page, "██"))!;
  expect(col).toBe(0);
  const cell = await terminalCell(page, row, col);
  const block = await pixel(page, cell.x + cell.width / 2, cell.y + cell.height / 2);
  const right = cell.x + cell.width;
  const bottom = cell.y + cell.height;
  // Just either side of the line between the first two cells, and between the two rows; and the top of the quadrants.
  for (const [x, y] of [
    [right - 0.5, cell.y + cell.height / 2],
    [right + 0.5, cell.y + cell.height / 2],
    [cell.x + cell.width / 2, bottom - 0.5],
    [cell.x + cell.width / 2, bottom + 0.5],
    [right, bottom],
    [right - 0.5, bottom + cell.height + 0.5],
    [right + 0.5, bottom + cell.height + 0.5],
    // Inside ▛, where its two upper quadrants meet: mid-pixel when a cell's width is odd.
    [cell.x + cell.width / 2 - 0.5, bottom + cell.height + cell.height / 4],
    [cell.x + cell.width / 2 + 0.5, bottom + cell.height + cell.height / 4],
  ] as const) {
    expect(await pixel(page, x, y), `at ${x - cell.x}, ${y - cell.y} from the first block's corner`).toBe(block);
  }
});

test("a character whose bytes arrive in two messages shows whole", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);

  // "✓" is E2 9C 93, "😀" is F0 9F 98 80.
  await mock(page, (m) => m.terminalOutput(1, [0x3c, 0xe2, 0x9c]));
  await mock(page, (m) => m.terminalOutput(1, [0x93, 0xf0]));
  await mock(page, (m) => m.terminalOutput(1, [0x9f, 0x98, 0x80, 0x3e]));

  await expect.poll(() => terminalText(page)).toContain("<✓😀>");
  await expect.poll(() => terminalText(page)).not.toContain("�");
});

test("opening another workspace ends the Terminal and hides the panel; the new workspace starts none", async ({ page }) => {
  await openApp(page, "?roots=/work/shop&recent=/work/shop");
  await showTerminal(page);
  await page.keyboard.type("old workspace");
  await expect.poll(() => terminalText(page)).toContain("old workspace");

  await menuClick(page, "open-recent:/work/shop");

  await expect(panel(page)).toBeHidden();
  await expect.poll(() => terminals(page)).toEqual([]);
  expect(await started(page)).toBe(1);

  // The new workspace gets its own, in its folder, once the panel is shown.
  await page.keyboard.press("Control+`");
  await expect.poll(() => terminals(page)).toMatchObject([{ id: 2, cwd: "/work/shop" }]);
  await expect.poll(() => terminalText(page)).toContain("$");
  await expect.poll(() => terminalText(page)).not.toContain("old workspace");
});

test("restoring a workspace starts no shell, and nothing about the Terminal is saved", async ({ page }) => {
  await openApp(page);
  expect(await started(page)).toBe(0);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await showTerminal(page);
  await page.keyboard.type("secret");
  await expect.poll(() => terminalText(page)).toContain("secret");
  // The Layout is saved as it changes.
  await page.getByRole("radio", { name: "Session" }).click();
  await page.getByRole("radio", { name: "Terminal" }).click();
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).length)).toBeGreaterThan(0);

  const saved = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify((window as unknown as { __mock: { settings: unknown } }).__mock.settings));
  // The Terminal access switch is an app setting, not something about the Terminal.
  expect(saved.replace(/terminalAccess\\?":(true|false)/g, "")).not.toMatch(/terminal|secret/i);

  await page.reload();
  await expect(page.getByRole("tab", { name: /List pets/ })).toBeVisible();

  await expect(panel(page)).toBeHidden();
  // The reloaded page's own count (the mock starts again with the page): none started
  // while the workspace was restored, and none a moment later either.
  expect(await started(page)).toBe(0);
  await page.waitForTimeout(500);
  expect(await started(page)).toBe(0);
  expect(await terminals(page)).toEqual([]);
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

  await expect.poll(() => terminalText(page)).toContain("Could not start /bin/zsh: No such file or directory");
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

  await expect.poll(() => terminalText(page), { timeout: 20_000 }).toContain("line 200000");
});

test("the page tells the shell side how much output it has drawn, as it draws it, and nothing for a little", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);
  const acked = async () => (await terminals(page))[0].acked;
  await page.keyboard.type("a few keys");
  await expect.poll(() => terminalText(page)).toContain("a few keys");
  // A quiet Terminal costs no messages.
  expect(await acked()).toBe(0);

  const lines = 50_000;
  await mock(page, (m) => m.terminalFlood(1, 50_000));

  // "$ ", the keys echoed, then "line N\r\n" for each line.
  const sent = 2 + "a few keys".length + Array.from({ length: lines }, (_, i) => `line ${i + 1}\r\n`.length).reduce((a, b) => a + b);
  await expect.poll(() => terminalText(page), { timeout: 20_000 }).toContain(`line ${lines}`);
  // All of it but the last step's worth, which waits for more.
  await expect.poll(acked).toBeGreaterThan(sent - 128 * 1024);
  expect(await acked()).toBeLessThanOrEqual(sent);
});

test("a mouse report with bytes that are no text reaches the shell byte for byte", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);
  const { cols } = (await terminals(page))[0];
  expect(cols).toBeGreaterThan(110);
  // A program asks for mouse clicks (as `vim` and `htop` do), in the encoding of one byte per coordinate.
  await mock(page, (m) => m.terminalOutput(1, [...new TextEncoder().encode("\x1b[?1000h")]));
  const cell = await terminalCell(page, 0, 100);
  const before = (await terminals(page))[0].bytes.length;

  // In column 101 of the first row: its byte is 32 + the column, above 127.
  await page.mouse.click(cell.x + cell.width / 2, cell.y + cell.height / 2);

  await expect.poll(async () => (await terminals(page))[0].bytes.length).toBe(before + 12);
  const report = (await terminals(page))[0].bytes.slice(before);
  // Press, then release: ESC [ M, the button, the column, the row.
  expect(report).toEqual([27, 91, 77, 32, 133, 33, 27, 91, 77, 35, 133, 33]);
});

test("the Terminal's input is one the OS doesn't autocomplete, autocorrect, capitalize or spell-check", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);

  // xterm.js draws it, not the app, so it's given what every text field of the app's has (src/lib/textField.ts).
  for (const [name, value] of [["autocomplete", "off"], ["autocorrect", "off"], ["autocapitalize", "off"], ["spellcheck", "false"]]) {
    await expect(input(page)).toHaveAttribute(name, value);
  }
});
