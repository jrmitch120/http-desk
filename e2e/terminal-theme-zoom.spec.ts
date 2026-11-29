// #256: open Terminals follow the theme and app zoom live. The colours are the
// `--term-*` variables of src/app.css; the browser's emulated colour scheme stands
// in for the OS appearance (as in theme.spec.ts). `?zoom=page` has the mock zoom
// the page when the app sets the webview zoom, as the webview does.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, openApp } from "./helpers";

const DARK = { background: "rgb(34, 35, 39)", foreground: "rgb(228, 229, 232)" };
const LIGHT = { background: "rgb(255, 255, 255)", foreground: "rgb(31, 32, 36)" };

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const screen = (page: Page) => panel(page).locator(".xterm-rows");

/** The colour the Terminal's text is drawn in, and the colour behind it. */
const colours = (page: Page) =>
  screen(page).evaluate((rows) => {
    let behind: Element | null = rows;
    while (behind && getComputedStyle(behind).backgroundColor === "rgba(0, 0, 0, 0)") behind = behind.parentElement;
    return { background: behind ? getComputedStyle(behind).backgroundColor : null, foreground: getComputedStyle(rows).color };
  });

async function showTerminal(page: Page) {
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect(screen(page)).toContainText("$");
}

test("choosing another theme recolours an open Terminal", async ({ page }) => {
  await openApp(page, "?theme=dark");
  await showTerminal(page);
  expect(await colours(page)).toEqual(DARK);

  await menuClick(page, "theme-light");

  await expect.poll(() => colours(page)).toEqual(LIGHT);

  await menuClick(page, "theme-dark");

  await expect.poll(() => colours(page)).toEqual(DARK);
});

test("with System chosen, the OS appearance changing recolours an open Terminal", async ({ page }) => {
  await openApp(page);
  await showTerminal(page);
  expect(await colours(page)).toEqual(DARK);

  await page.emulateMedia({ colorScheme: "light" });

  await expect.poll(() => colours(page)).toEqual(LIGHT);
});

test("a Terminal hidden while the theme changed has the new colours when shown, with its output", async ({ page }) => {
  await openApp(page, "?theme=dark");
  await showTerminal(page);
  await page.keyboard.type("before");
  await expect(screen(page)).toContainText("before");
  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();

  await menuClick(page, "theme-light");
  await page.keyboard.press("Control+`");

  await expect(screen(page)).toContainText("before");
  expect(await colours(page)).toEqual(LIGHT);
});

type FakeTerminal = { cols: number; rows: number };
const shell = (page: Page) => page.evaluate(() => (window as unknown as { __mock: { terminals: FakeTerminal[] } }).__mock.terminals[0]);
/** How tall a line of the Terminal's text is drawn, in the window's pixels. */
const lineHeight = (page: Page) => screen(page).locator("> div").first().evaluate((line) => line.getBoundingClientRect().height);

test("Zoom In draws the Terminal's text larger and tells the shell the smaller grid; Actual Size puts both back", async ({ page }) => {
  await openApp(page, "?zoom=page");
  await showTerminal(page);
  const before = { ...(await shell(page)), line: await lineHeight(page) };

  await page.keyboard.press("Meta+Equal");
  await page.keyboard.press("Meta+Equal");

  // Two levels up from 100% is 125% (src/lib/zoom.ts).
  await expect.poll(() => lineHeight(page)).toBe(before.line * 1.25);
  await expect.poll(async () => (await shell(page)).cols).toBeLessThan(before.cols);

  await page.keyboard.press("Meta+0");

  await expect.poll(async () => ({ ...(await shell(page)), line: await lineHeight(page) })).toEqual(before);
});

test("a Terminal hidden while the zoom changed is refitted when shown, and its shell told", async ({ page }) => {
  await openApp(page, "?zoom=page");
  await showTerminal(page);
  const before = await shell(page);
  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();

  await page.keyboard.press("Meta+Equal");
  await page.keyboard.press("Control+`");

  await expect.poll(async () => (await shell(page)).cols).toBeLessThan(before.cols);
});
