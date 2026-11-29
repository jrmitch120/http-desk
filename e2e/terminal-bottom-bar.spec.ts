// #258: the bottom bar's Terminal item. Only there while the workspace has a
// Terminal, at the left end of the right group in a slot of fixed width, so
// nothing else in the bar moves as it comes, changes and goes. It shows how many
// Terminals there are and which program one runs ("2 · claude running"), also
// while the Terminal panel is hidden, and a click shows or hides the panel.
// The mock's fake Terminals (src/dev/mock.ts) run `zsh`; a test tells one which
// program is in its foreground (`__mock.terminalProgram`). `?platform=windows`
// is where the foreground program can't be seen.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { hasRing, openApp, tabTo } from "./helpers";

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
const terminalItem = (page: Page) => bottomBar(page).getByRole("button", { name: /^Show Terminal panel/ });
/** The rest of the right group, left to right. */
const others = (page: Page) => [/^Portability/, /^History/, /^Scripts/, /^Show Problems/].map((name) => bottomBar(page).getByRole("button", { name }));
const box = async (l: Locator) => (await l.boundingBox())!;
const boxes = (page: Page) => Promise.all(others(page).map(box));

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const tabs = (page: Page) => page.getByRole("tablist", { name: "Terminals" }).getByRole("tab");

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

test("the Terminal item isn't there with no Terminals, comes with the first and goes with the last; nothing else moves", async ({ page }) => {
  await openApp(page);
  await expect(bottomBar(page)).toBeVisible();
  await expect(terminalItem(page)).toHaveCount(0);
  const before = await boxes(page);

  await startTerminals(page, 1);

  await expect(terminalItem(page)).toHaveText("1 Terminal");
  expect(await boxes(page)).toEqual(before);
  // Left of the rest of the right group.
  const item = await box(terminalItem(page));
  expect(item.x + item.width).toBeLessThanOrEqual(before[0].x);

  await page.keyboard.press("Control+Shift+Backquote");
  await expect(terminalItem(page)).toHaveText("2 Terminals");
  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();
  await expect(terminalItem(page)).toHaveText("1 Terminal");

  await tabs(page).nth(0).getByRole("button", { name: "Close Terminal" }).click();

  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveCount(0);
  expect(await boxes(page)).toEqual(before);
});

test("the item names the program a Terminal runs, whichever Terminal it is and with the panel hidden, and says so in its name", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await expect(terminalItem(page)).toHaveText("2 Terminals");
  await expect(terminalItem(page)).toHaveAccessibleName("Show Terminal panel: 2 Terminals");

  // In the Terminal not on screen: only the item asks about that one.
  await program(page, 1, "claude");
  await expect(terminalItem(page)).toHaveText("2 · claude running");
  await expect(terminalItem(page)).toHaveAccessibleName("Show Terminal panel: 2 Terminals, claude running");

  // With the panel hidden, no tab is asked about; the item still follows.
  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden();
  await program(page, 2, "npm");
  await expect(terminalItem(page)).toHaveText("2 · 2 running");
  await expect(terminalItem(page)).toHaveAccessibleName("Show Terminal panel: 2 Terminals, claude and npm running");

  await program(page, 1, null);
  await program(page, 2, null);
  await expect(terminalItem(page)).toHaveText("2 Terminals");
});

// The panel asks the Terminal it shows (for its tab); the item asks the rest, and
// all of them while the panel is hidden. With no Terminal there's no item and nothing to ask.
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
  await expect(terminalItem(page)).toHaveCount(0);
  const gone = (await asked()).length;
  await page.waitForTimeout(2500);
  expect(await asked()).toHaveLength(gone);
});

test("on Windows the item shows only the count, whatever runs in a Terminal", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await startTerminals(page, 1);
  await program(page, 1, "claude");
  const asked = async () => (await mock(page)).evaluate((m) => m.terminalForegroundAsked.length);
  const before = await asked();
  // It was asked again since.
  await expect.poll(asked, { timeout: 10_000 }).toBeGreaterThan(before);

  await expect(terminalItem(page)).toHaveText("1 Terminal");
});

test("a click on the item shows the Terminal panel and its Terminal, and another hides it, wherever focus is", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await page.keyboard.type("still here");
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "true");

  await terminalItem(page).click();

  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "false");
  await expect(terminalItem(page)).toHaveText("1 Terminal");

  await terminalItem(page).click();

  await expect(panel(page)).toBeVisible();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "true");
  // The same Terminal, not a new one, with the keyboard in it.
  await expect(tabs(page)).toHaveCount(1);
  await expect(panel(page).locator(".xterm-rows")).toContainText("still here");
  await expect(input(page)).toBeFocused();

  // Another panel showing: the click shows the Terminal panel instead.
  await page.getByRole("radio", { name: "Session" }).click();
  await expect(panel(page)).toBeHidden();
  await expect(terminalItem(page)).toHaveAttribute("aria-pressed", "false");
  await terminalItem(page).click();
  await expect(panel(page)).toBeVisible();
});

test("the item keeps its place and width whatever it says, a long program name is cut off, and nothing else moves", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await expect(terminalItem(page)).toHaveText("1 Terminal");
  const item = await box(terminalItem(page));
  const rest = await boxes(page);
  const unmoved = async (when: string) => {
    expect(await box(terminalItem(page)), when).toEqual(item);
    expect(await boxes(page), when).toEqual(rest);
  };

  await program(page, 1, "claude");
  await expect(terminalItem(page)).toHaveText("1 · claude running");
  await unmoved("claude running");

  await page.keyboard.press("Control+Shift+Backquote");
  await expect(terminalItem(page)).toHaveText("2 · claude running");
  await unmoved("two Terminals");

  await program(page, 1, "a-program-with-a-very-long-name");
  await expect(terminalItem(page)).toHaveText("2 · a-program-with-a-very-long-name running");
  await unmoved("a long name");
  // Cut off with an ellipsis, not spilling over its neighbours.
  const shown = terminalItem(page).locator(".shown");
  expect(await shown.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis")).toBe(true);

  await terminalItem(page).click();
  await expect(panel(page)).toBeHidden();
  await unmoved("panel hidden");
});

test("the item is reached with Tab, shows a focus ring and a tooltip with the whole of it, and is muted until a program runs", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  const colour = (l: Locator) => l.evaluate((el) => getComputedStyle(el).color);
  const muted = await colour(bottomBar(page).getByRole("button", { name: /^History/ }));
  // Pressed, it looks as when not: opening the panel changes nothing in the bar.
  expect(await colour(terminalItem(page))).toBe(muted);
  await terminalItem(page).click();
  await expect(panel(page)).toBeHidden();
  await page.mouse.move(0, 0);
  await expect.poll(() => colour(terminalItem(page))).toBe(muted);

  await program(page, 1, "claude");
  await expect(terminalItem(page)).toHaveText("2 · claude running");
  await expect.poll(() => colour(terminalItem(page))).not.toBe(muted);

  await page.locator("body").press("Tab");
  await tabTo(page, terminalItem(page));
  expect(await hasRing(terminalItem(page))).toBe(true);
  await expect(page.getByRole("tooltip")).toHaveText("2 Terminals, claude running. Click to show the Terminal panel");

  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
});
