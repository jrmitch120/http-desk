// #256: open Terminals follow the theme and app zoom live. The colours are the
// `--term-*` variables of src/app.css; the browser's emulated colour scheme stands
// in for the OS appearance (as in theme.spec.ts). `?zoom=page` has the mock zoom
// the page when the app sets the webview zoom, as the webview does.
import { expect, test, type Page } from "@playwright/test";
import { menuClick, openApp, pixel, terminalCell, terminalFind, terminalText } from "./helpers";

const DARK = { background: "rgb(34, 35, 39)", foreground: "rgb(228, 229, 232)" };
const LIGHT = { background: "rgb(255, 255, 255)", foreground: "rgb(31, 32, 36)" };

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });

/** The middle of a cell. */
const middle = (cell: { x: number; y: number; width: number; height: number }) => [cell.x + cell.width / 2, cell.y + cell.height / 2] as const;

/**
 * The colour the Terminal's text is drawn in and the colour behind it, as the
 * screen shows them: the middle of the full block `showTerminal` printed, and of
 * the last cell, where nothing is.
 */
async function colours(page: Page) {
  const block = (await terminalFind(page, "█"))!;
  const empty = (await terminalText(page)).split("\n").length;
  return {
    background: await pixel(page, ...middle(await terminalCell(page, empty, 0))),
    foreground: await pixel(page, ...middle(await terminalCell(page, block.row, block.col))),
  };
}

/** Shows the Terminal panel, and has its shell print a full block (█) in the text's colour. */
async function showTerminal(page: Page) {
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => terminalText(page)).toContain("$");
  await page.evaluate((bytes) => {
    (window as unknown as { __mock: { terminalOutput: (id: number, bytes: number[]) => void } }).__mock.terminalOutput(1, bytes);
  }, [...new TextEncoder().encode("█\r\n")]);
  await expect.poll(() => terminalText(page)).toContain("█");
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
  await expect.poll(() => terminalText(page)).toContain("before");
  await page.getByRole("button", { name: /^Hide panel/ }).click();
  await expect(panel(page)).toBeHidden();

  await menuClick(page, "theme-light");
  await page.keyboard.press("Control+`");

  await expect.poll(() => terminalText(page)).toContain("before");
  expect(await colours(page)).toEqual(LIGHT);
});

type FakeTerminal = { cols: number; rows: number };
const shell = (page: Page) => page.evaluate(() => (window as unknown as { __mock: { terminals: FakeTerminal[] } }).__mock.terminals[0]);
/** How tall a line of the Terminal's text is drawn, in the window's pixels. */
const lineHeight = async (page: Page) => (await terminalCell(page, 0, 0)).height;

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
