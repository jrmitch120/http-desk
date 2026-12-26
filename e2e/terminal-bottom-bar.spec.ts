// #258, #430: the bottom bar's Terminal slot, always there, with a Terminal or not. It
// shows how many Terminals there are, in the text colour while a program runs in one, and
// its name says which, also while the Terminal panel is hidden. A click shows the panel
// (starting a Terminal with none) or hides it.
// The mock's fake Terminals (src/dev/mock.ts) run `zsh`; a test tells one which
// program is in its foreground (`__mock.terminalProgram`). `?platform=windows`
// is where the foreground program can't be seen.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { hasRing, openApp, tabTo, terminalText } from "./helpers";
import { tabs } from "./terminalTabs";

type TerminalMock = {
  terminals: { id: number }[];
  terminalForegroundAsked: number[];
  terminalProgram: (id: number, program: string | null) => void;
};
const mock = (page: Page) => page.evaluateHandle(() => (window as unknown as { __mock: TerminalMock }).__mock);
/** The ids of the Terminals running. */
const running = async (page: Page) => (await mock(page)).evaluate((m) => m.terminals.map((t) => t.id));
const program = async (page: Page, id: number, name: string | null) =>
  (await mock(page)).evaluate((m, [id, name]) => m.terminalProgram(id as number, name as string | null), [id, name]);

const bottomBar = (page: Page) => page.getByRole("contentinfo", { name: "Bottom bar" });
const terminalItem = (page: Page) => bottomBar(page).getByRole("button", { name: /^Terminal:/ });
/** What a count of Terminals doesn't move: all but the slots after it. */
const others = (page: Page) => [/^Session:/, /^Portability/, /^History/, /^Scripts/].map((name) => bottomBar(page).getByRole("button", { name }));
const box = async (l: Locator) => (await l.boundingBox())!;
const boxes = (page: Page) => Promise.all(others(page).map(box));

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });

/** Shows the Terminal panel and starts `count` Terminals; the last is the active one. */
async function startTerminals(page: Page, count: number) {
  await page.keyboard.press("Control+`");
  for (let n = 1; n <= count; n++) {
    if (n > 1) await page.keyboard.press("Control+Shift+Backquote");
    await expect(tabs(page)).toHaveCount(n);
    await expect(input(page)).toBeFocused();
    await expect.poll(() => running(page)).toHaveLength(n);
  }
}

const colour = (l: Locator) => l.evaluate((el) => getComputedStyle(el).color);

test("the slot is there with no Terminal and counts them as they come and go, in place", async ({ page }) => {
  await openApp(page);
  await expect(terminalItem(page)).toHaveText("Terminal");
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: opens a shell in the workspace folder (⌃`)");
  const places = async () => [(await box(terminalItem(page))).x, ...(await boxes(page))];
  const before = await places();
  const unmoved = async (when: string) => expect(await places(), when).toEqual(before);

  await startTerminals(page, 1);
  await expect(terminalItem(page)).toHaveText("Terminal 1");
  await unmoved("one Terminal");

  await page.keyboard.press("Control+Shift+Backquote");
  await expect(terminalItem(page)).toHaveText("Terminal 2");
  await unmoved("two Terminals");
  await program(page, 1, "a-program-with-a-very-long-name");
  await expect(terminalItem(page)).toHaveAccessibleName(/a-program-with-a-very-long-name running/);
  await expect(terminalItem(page)).toHaveText("Terminal 2");
  await unmoved("a program running");

  await tabs(page).nth(1).getByRole("button", { name: "Close Terminal" }).click();
  await expect(terminalItem(page)).toHaveText("Terminal 1");
  await program(page, 1, null);
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 1 Terminal (⌃`)");
  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();

  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveText("Terminal");
  await unmoved("none again");
});

test("with no Terminal, a click starts one, with the keyboard in it", async ({ page }) => {
  await openApp(page);
  await terminalItem(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(tabs(page)).toHaveCount(1);
  await expect(input(page)).toBeFocused();
  await expect(terminalItem(page)).toHaveText("Terminal 1");
});

test("its name says which programs run, in whichever Terminal and with the panel hidden", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 2 Terminals (⌃`)");

  // In the Terminal not on screen: only the slot asks about that one.
  await program(page, 1, "claude");
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 2 Terminals, claude running (⌃`)");

  // With the panel hidden, no tab is asked about; the slot still follows.
  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden();
  await program(page, 2, "npm");
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 2 Terminals, claude and npm running (⌃`)");

  await program(page, 1, null);
  await program(page, 2, null);
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 2 Terminals (⌃`)");
});

// The Terminal the panel shows is asked for its tab; the rest for the slot, and
// all of them while the panel is hidden. With no Terminal there's nothing to ask.
test("every Terminal is asked which program it runs while there is one, and none is once the last has gone", async ({ page }) => {
  await openApp(page);
  const asked = async () => (await mock(page)).evaluate((m) => m.terminalForegroundAsked);
  await page.waitForTimeout(2500);
  expect(await asked()).toEqual([]);

  await startTerminals(page, 2);
  const shown = (await asked()).length;
  await expect.poll(async () => new Set((await asked()).slice(shown)), { timeout: 10_000 }).toEqual(new Set([1, 2]));

  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden();
  const hidden = (await asked()).length;
  await expect.poll(async () => new Set((await asked()).slice(hidden)), { timeout: 10_000 }).toEqual(new Set([1, 2]));

  await page.keyboard.press("Control+`");
  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();
  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();
  await expect(terminalItem(page)).toHaveText("Terminal");
  const gone = (await asked()).length;
  await page.waitForTimeout(2500);
  expect(await asked()).toHaveLength(gone);
});

test("on Windows the slot tells only the count, whatever runs in a Terminal", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  const asked = async () => (await mock(page)).evaluate((m) => m.terminalForegroundAsked.length);
  const before = await asked();
  // It was asked again since.
  await expect.poll(asked, { timeout: 10_000 }).toBeGreaterThan(before);

  await expect(terminalItem(page)).toHaveText("Terminal 1");
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 1 Terminal (Ctrl+`)");
});

test("a click on the slot shows the Terminal panel and its Terminal, and another hides it, wherever focus is", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await page.keyboard.type("still here");
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "true");

  await terminalItem(page).click();

  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "false");
  await expect(terminalItem(page)).toHaveText("Terminal 1");

  await terminalItem(page).click();

  await expect(panel(page)).toBeVisible();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "true");
  // The same Terminal, not a new one, with the keyboard in it.
  await expect(tabs(page)).toHaveCount(1);
  await expect.poll(() => terminalText(page)).toContain("still here");
  await expect(input(page)).toBeFocused();

  // Another panel showing: the click shows the Terminal panel instead.
  await page.getByRole("radio", { name: "Session" }).click();
  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "false");
  await terminalItem(page).click();
  await expect(panel(page)).toBeVisible();
});

test("the slot is as quiet as the others until a program runs, then in the text colour, and its name names the program", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await terminalItem(page).click();
  await expect(panel(page)).toBeHidden();
  await page.mouse.move(0, 0);
  const quiet = await colour(bottomBar(page).getByRole("button", { name: /^Session:/ }));
  await expect.poll(() => colour(terminalItem(page))).toBe(quiet);

  await program(page, 1, "claude");
  await expect.poll(() => colour(terminalItem(page))).not.toBe(quiet);

  await page.locator("body").press("Tab");
  await tabTo(page, terminalItem(page));
  expect(await hasRing(terminalItem(page))).toBe(true);
  await expect(terminalItem(page)).toHaveAccessibleName("Terminal: 2 Terminals, claude running (⌃`)");

  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
});
