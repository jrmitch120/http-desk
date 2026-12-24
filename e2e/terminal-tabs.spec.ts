// #254: several Terminals, one tab each in the Terminal panel's header. The
// mock's fake Terminals (src/dev/mock.ts) run `zsh`; a test tells one which
// program is in its foreground (`__mock.terminalProgram`), makes its shell exit
// (`terminalExit`) and makes starts fail (`__mock.terminalFails`).
// `?platform=windows` is where the foreground program can't be seen. Clicking
// Terminal in the panel switcher focuses the active Terminal; arrow keys there don't.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, menuItem, openApp, openRequest, urlBar, terminalText } from "./helpers";

type FakeTerminal = { id: number; cwd: string; written: string; program: string | null };
type TerminalMock = {
  terminals: FakeTerminal[];
  terminalFails: boolean;
  terminalForegroundAsked: number[];
  terminalOutput: (id: number, bytes: number[]) => void;
  terminalExit: (id: number, code: number | null) => void;
  terminalProgram: (id: number, program: string | null) => void;
};

const mock = <T,>(page: Page, read: (m: TerminalMock) => T): Promise<T> =>
  page.evaluate(`(${read})(window.__mock)`) as Promise<T>;
/** The ids of the Terminals running. */
const running = (page: Page) => mock(page, (m) => m.terminals.map((t) => t.id));
const program = (page: Page, id: number, name: string | null) =>
  page.evaluate(([i, n]) => (window as unknown as { __mock: TerminalMock }).__mock.terminalProgram(i as number, n as string | null), [id, name]);
const exit = (page: Page, id: number) => page.evaluate((i) => (window as unknown as { __mock: TerminalMock }).__mock.terminalExit(i, 0), id);

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const tabs = (page: Page) => page.getByRole("tablist", { name: "Terminals" }).getByRole("tab");
const selected = (page: Page) => page.getByRole("tablist", { name: "Terminals" }).getByRole("tab", { selected: true });

/** Shows the Terminal panel and starts `count` Terminals, each typed into with its number; the last is the active one. */
async function startTerminals(page: Page, count: number) {
  await page.keyboard.press("Control+`");
  for (let n = 1; n <= count; n++) {
    if (n > 1) await page.keyboard.press("Control+Shift+Backquote");
    await expect(tabs(page)).toHaveCount(n);
    await expect(input(page)).toBeFocused();
    await expect.poll(() => running(page)).toHaveLength(n);
    await page.keyboard.type(`terminal ${n}`);
    await expect.poll(() => terminalText(page)).toContain(`terminal ${n}`);
  }
}

for (const platform of ["mac", "windows", "linux"]) {
  test(`Ctrl+Shift+\` on ${platform} starts another Terminal in the workspace folder, in a tab of its own, and focuses it`, async ({ page }) => {
    await openApp(page, `?platform=${platform}`);
    await page.keyboard.press("Control+`");
    await expect(tabs(page)).toHaveCount(1);
    await page.keyboard.type("first");
    await expect.poll(() => terminalText(page)).toContain("first");

    // From inside a Terminal.
    await page.keyboard.press("Control+Shift+Backquote");

    await expect(tabs(page)).toHaveCount(2);
    await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(input(page)).toBeFocused();
    await expect.poll(() => mock(page, (m) => m.terminals)).toMatchObject([{ id: 1, cwd: "/demo" }, { id: 2, cwd: "/demo" }]);
    // The new one's own screen.
    await expect.poll(() => terminalText(page)).not.toContain("first");
    await page.keyboard.type("second");
    await expect.poll(() => mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["first", "second"]);
  });
}

test("Ctrl+Shift+` with the panel hidden shows it, with the new Terminal beside the ones already running", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 1);
  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden();
  await expect(urlBar(page)).not.toBeFocused();

  await page.keyboard.press("Control+Shift+Backquote");

  await expect(tabs(page)).toHaveCount(2);
  await expect(input(page)).toBeFocused();
  await expect.poll(() => running(page)).toEqual([1, 2]);
});

test("with no Terminal yet, Ctrl+Shift+` starts one, not two", async ({ page }) => {
  await openApp(page);

  await page.keyboard.press("Control+Shift+Backquote");

  await expect(input(page)).toBeFocused();
  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => running(page)).toEqual([1]);
});

test("View → New Terminal adds a Terminal tab and focuses it; the New Terminal button does too", async ({ page }) => {
  await openApp(page);

  await menuClick(page, "new-terminal");

  await expect(tabs(page)).toHaveCount(1);
  await expect(input(page)).toBeFocused();

  await menuClick(page, "new-terminal");

  await expect(tabs(page)).toHaveCount(2);
  await expect(input(page)).toBeFocused();

  await page.getByRole("button", { name: "New Terminal (⌃⇧`)" }).click();

  await expect(tabs(page)).toHaveCount(3);
  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => running(page)).toEqual([1, 2, 3]);
});

test("the View menu has the Terminal commands: New Terminal with its key, the others without, enabled when they apply", async ({ page }) => {
  await openApp(page);

  expect(await menuItem(page, "new-terminal")).toMatchObject({ label: "New Terminal", accelerator: "Ctrl+Shift+`", enabled: true });
  expect(await menuItem(page, "close-terminal")).toMatchObject({ label: "Close Terminal", accelerator: null, enabled: false });
  expect(await menuItem(page, "next-terminal")).toMatchObject({ label: "Next Terminal", accelerator: null, enabled: false });
  expect(await menuItem(page, "previous-terminal")).toMatchObject({ label: "Previous Terminal", accelerator: null, enabled: false });

  await startTerminals(page, 1);

  await expect.poll(() => menuItem(page, "close-terminal")).toMatchObject({ enabled: true });
  // Nowhere to go with one Terminal.
  expect(await menuItem(page, "next-terminal")).toMatchObject({ enabled: false });

  await page.keyboard.press("Control+Shift+Backquote");

  await expect.poll(() => menuItem(page, "next-terminal")).toMatchObject({ enabled: true });
  await expect.poll(() => menuItem(page, "previous-terminal")).toMatchObject({ enabled: true });
});

test("View → Next Terminal and Previous Terminal go through the tabs and round at the ends, focusing the one shown", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);

  await menuClick(page, "next-terminal");

  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  await expect(input(page)).toBeFocused();

  await menuClick(page, "next-terminal");

  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 2");

  await menuClick(page, "previous-terminal");
  await menuClick(page, "previous-terminal");

  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 3");
  await expect(input(page)).toBeFocused();
  // Typing goes to the one shown.
  await page.keyboard.type("!");
  await expect.poll(() => mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["terminal 1", "terminal 2", "terminal 3!"]);
});

test("clicking a tab shows that Terminal, with its output, and focuses it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(0).click();

  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  await expect.poll(() => terminalText(page)).not.toContain("terminal 2");
  await expect(input(page)).toBeFocused();
  // Nothing was restarted.
  expect(await running(page)).toEqual([1, 2]);
});

test("clicking Terminal in the panel switcher puts focus back in the Terminal last shown", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);
  await tabs(page).nth(1).click();
  await expect(input(page)).toBeFocused();

  await page.getByRole("radio", { name: "Session" }).click();
  await expect(panel(page)).toBeHidden();
  await page.getByRole("radio", { name: "Terminal" }).click();

  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("!");
  await expect.poll(() => mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["terminal 1", "terminal 2!", "terminal 3"]);
});

test("clicking Terminal in the panel switcher while the Terminal panel shows puts focus back in its Terminal", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 2);
  await tabs(page).nth(0).click();
  await urlBar(page).click();
  await expect(input(page)).not.toBeFocused();

  await page.getByRole("radio", { name: "Terminal" }).click();

  await expect(input(page)).toBeFocused();
  await page.keyboard.type("!");
  await expect.poll(() => mock(page, (m) => m.terminals.map((t) => t.written))).toEqual(["terminal 1!", "terminal 2"]);
});

test("clicking Terminal in the panel switcher with no Terminal yet starts one with focus in it", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+j");
  await page.getByRole("radio", { name: "Terminal" }).click();

  await expect(input(page)).toBeFocused();
  await expect.poll(() => running(page)).toEqual([1]);
});

test("arrow keys in the panel switcher leave focus there, on Terminal too", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await page.getByRole("radio", { name: "Problems" }).click();
  await page.keyboard.press("ArrowRight");

  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole("radio", { name: "Terminal" })).toBeFocused();
});

test("the tabs take arrow keys: Left and Right move focus round them, Enter shows the focused one", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);
  await tabs(page).nth(2).focus();

  await page.keyboard.press("ArrowRight");
  await expect(tabs(page).nth(0)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tabs(page).nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tabs(page).nth(0)).toBeFocused();
  // Focus alone shows nothing new.
  await expect(tabs(page).nth(2)).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Enter");

  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
});

test("View → Close Terminal ends the Terminal showing; the next one takes its place and the keyboard", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);
  await tabs(page).nth(1).click();
  await expect(input(page)).toBeFocused();

  await menuClick(page, "close-terminal");

  await expect(tabs(page)).toHaveCount(2);
  // Its shell is gone, not only its tab.
  await expect.poll(() => running(page)).toEqual([1, 3]);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 3");
  await expect(input(page)).toBeFocused();

  // The last tab: the one before takes its place.
  await menuClick(page, "close-terminal");

  await expect.poll(() => running(page)).toEqual([1]);
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  await expect(input(page)).toBeFocused();
});

test("a tab's × ends that Terminal, whether or not it's the one showing", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 3);

  // Not the one showing: the one showing stays.
  await tabs(page).nth(0).hover();
  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();

  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => running(page)).toEqual([2, 3]);
  await expect(selected(page)).toHaveCount(1);
  await expect.poll(() => terminalText(page)).toContain("terminal 3");

  await selected(page).getByRole("button", { name: "Close Terminal" }).click();

  await expect.poll(() => running(page)).toEqual([2]);
  await expect.poll(() => terminalText(page)).toContain("terminal 2");
  await expect(input(page)).toBeFocused();
});

test("a middle-click on a tab ends its Terminal", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);

  await tabs(page).nth(0).click({ button: "middle" });

  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => running(page)).toEqual([2]);
  await expect.poll(() => terminalText(page)).toContain("terminal 2");
});

test("closing the last Terminal hides the panel and gives focus back; showing the panel again starts a fresh one", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 2);

  await menuClick(page, "close-terminal");
  await expect(panel(page)).toBeVisible();
  await selected(page).getByRole("button", { name: "Close Terminal" }).click();

  await expect(panel(page)).toBeHidden();
  await expect.poll(() => running(page)).toEqual([]);
  await expect(page.getByRole("tab", { name: /List pets/ })).toBeFocused();

  await page.keyboard.press("Control+`");

  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => running(page)).toEqual([3]);
  await expect.poll(() => terminalText(page)).toContain("$");
  await expect.poll(() => terminalText(page)).not.toContain("terminal");
});

test("a shell that exits closes its tab and leaves the others; the keyboard isn't taken from elsewhere", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 3);
  await urlBar(page).click();

  // One that isn't showing, then the one that is.
  await exit(page, 1);

  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => terminalText(page)).toContain("terminal 3");

  await exit(page, 3);

  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => terminalText(page)).toContain("terminal 2");
  await expect(urlBar(page)).toBeFocused();
  expect(await running(page)).toEqual([2]);
});

test("a tab is named after the program running in its Terminal, and after its shell otherwise", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await expect(tabs(page)).toHaveText(["zsh", "zsh"]);

  await program(page, 2, "claude");

  await expect(tabs(page)).toHaveText(["zsh", "claude"]);
  await expect(page.getByRole("tab", { name: "claude", exact: true })).toHaveAttribute("aria-selected", "true");

  // The other Terminal's program shows once that Terminal does.
  await program(page, 1, "npm");
  await tabs(page).nth(0).click();

  await expect(tabs(page)).toHaveText(["npm", "claude"]);

  // The program ends: the shell's name again.
  await program(page, 1, null);

  await expect(tabs(page)).toHaveText(["zsh", "claude"]);
});

// Which Terminals are asked which program they run, and when: e2e/terminal-bottom-bar.spec.ts
// (#258: the bottom bar's Terminal slot tells of the ones the panel doesn't show, so they are asked too).

test("on Windows a tab keeps its shell's name whatever runs in it", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  const asked = (await mock(page, (m) => m.terminalForegroundAsked)).length;

  // It was asked again since.
  await expect.poll(async () => (await mock(page, (m) => m.terminalForegroundAsked)).length, { timeout: 10_000 }).toBeGreaterThan(asked);

  await expect(tabs(page)).toHaveText(["zsh"]);
});

test("a shell that can't start keeps its tab, which says why, beside the Terminals that did start", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await mock(page, (m) => (m.terminalFails = true));

  await page.keyboard.press("Control+Shift+Backquote");

  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("Could not start /bin/zsh: No such file or directory");
  await expect(tabs(page)).toHaveText(["zsh", "Terminal"]);
  expect(await running(page)).toEqual([1]);

  // The one that started is still there, and the failed one closes like any other.
  await tabs(page).nth(0).click();
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  await tabs(page).nth(1).click({ button: "middle" });
  await expect(tabs(page)).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
});

test("hiding the panel keeps every Terminal and its tab", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await tabs(page).nth(0).click();

  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press("Control+`");

  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(0)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  expect(await running(page)).toEqual([1, 2]);
});

test("the Terminal tabs show only with the Terminal panel", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  await page.getByRole("radio", { name: "Session" }).click();

  await expect(page.getByRole("tablist", { name: "Terminals" })).toBeHidden();
  await expect(page.getByRole("button", { name: /^New Terminal/ })).toBeHidden();
});

test("the Terminal's own menu starts another Terminal and closes the one showing", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  const rightClick = () => panel(page).locator(".xterm-screen").click({ button: "right", position: { x: 120, y: 30 } });

  await rightClick();
  await page.getByRole("menuitem", { name: "New Terminal" }).click();

  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => running(page)).toEqual([1, 2]);

  await rightClick();
  await page.getByRole("menuitem", { name: "Close Terminal" }).click();

  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => running(page)).toEqual([1]);
  await expect.poll(() => terminalText(page)).toContain("terminal 1");
  await expect(input(page)).toBeFocused();
});
