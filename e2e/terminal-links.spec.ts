// #257: links in Terminal output. ⌘-click (Ctrl-click on Windows and Linux,
// `?platform=`) on an http(s) URL opens it in the browser through the shell's
// `open_terminal_link`; the mock records what it was asked to open
// (`__mock.openedUrls`) and refuses what the shell refuses.
import { expect, test, type Page } from "@playwright/test";
import { mockState, openApp } from "./helpers";

const LOGIN = "https://claude.ai/oauth/authorize?code=true&client_id=9d1c";

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const input = (page: Page) => panel(page).getByRole("textbox", { name: "Terminal input" });
const screen = (page: Page) => panel(page).locator(".xterm-rows");

/** Shows the Terminal panel, and has its shell print `text`. */
async function terminalPrinting(page: Page, text: string) {
  await page.keyboard.press("Control+`");
  await expect(input(page)).toBeFocused();
  await expect(screen(page)).toContainText("$");
  await page.evaluate((bytes) => {
    (window as unknown as { __mock: { terminalOutput: (id: number, bytes: number[]) => void } }).__mock.terminalOutput(1, bytes);
  }, [...new TextEncoder().encode(text)]);
  await expect(screen(page)).toContainText(text.trim().split(/\s+/).at(-1)!);
}

/** Clicks the middle of `text` on the Terminal's screen, holding `modifiers`. */
async function clickText(page: Page, text: string, modifiers: ("Meta" | "Control" | "Shift" | "Alt")[] = []) {
  const cols = await page.evaluate(() => (window as unknown as { __mock: { terminals: { cols: number }[] } }).__mock.terminals[0].cols);
  const at = await screen(page).evaluate((rows, [text, cols]) => {
    for (const row of rows.children) {
      const start = (row.textContent ?? "").indexOf(text);
      if (start < 0) continue;
      // The emulator's cells are all one width: the screen's over its columns.
      const box = row.getBoundingClientRect();
      const cell = document.querySelector(".xterm-screen")!.getBoundingClientRect().width / cols;
      return { x: box.left + (start + text.length / 2) * cell, y: box.top + box.height / 2 };
    }
    return null;
  }, [text, cols] as const);
  expect(at, `${text} is on the screen`).not.toBeNull();
  // A person's pointer arrives before it presses.
  await page.mouse.move(at!.x, at!.y);
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(at!.x, at!.y);
  for (const key of modifiers) await page.keyboard.up(key);
}

for (const [platform, modifier, other] of [
  ["mac", "Meta", "Control"],
  ["windows", "Control", "Meta"],
  ["linux", "Control", "Meta"],
] as const) {
  test(`on ${platform}, ${modifier}-click on a link in a Terminal opens it in the browser; a plain click and a ${other}-click open nothing`, async ({ page }) => {
    await openApp(page, `?platform=${platform}`);
    await terminalPrinting(page, `Sign in at ${LOGIN} to continue`);

    await clickText(page, LOGIN);
    await clickText(page, LOGIN, [other]);
    await clickText(page, LOGIN, ["Shift"]);
    // Not a link at all.
    await clickText(page, "continue", [modifier]);

    await clickText(page, LOGIN, [modifier]);

    await expect.poll(() => mockState(page, "openedUrls")).toEqual([LOGIN]);
  });
}

test("a link too long for one line opens whole", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await openApp(page);
  const long = `${LOGIN}&state=${"0123456789".repeat(8)}&end=1`;
  await terminalPrinting(page, `\r\n${long}`);

  // Its first line; the Terminal is narrower than the link.
  await clickText(page, "https://claude.ai/oauth", ["Meta"]);

  await expect.poll(() => mockState(page, "openedUrls")).toEqual([long]);
});

test("only http and https links are links: ⌘-click on a file: or app URL opens nothing", async ({ page }) => {
  await openApp(page);
  await terminalPrinting(page, "file:///etc/passwd vscode://file/etc/passwd http://localhost:3000/pets");

  await clickText(page, "file:///etc/passwd", ["Meta"]);
  await clickText(page, "vscode://file/etc/passwd", ["Meta"]);
  await clickText(page, "http://localhost:3000/pets", ["Meta"]);

  await expect.poll(() => mockState(page, "openedUrls")).toEqual(["http://localhost:3000/pets"]);
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("a link the browser can't open says so in a toast", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => ((window as unknown as { __mock: { browserFails: boolean } }).__mock.browserFails = true));
  await terminalPrinting(page, "https://example.com/docs");

  await clickText(page, "https://example.com/docs", ["Meta"]);

  await expect(page.locator(".toast", { hasText: "Couldn't open https://example.com/docs: No application knows how to open the URL" })).toBeVisible();
  expect(await mockState(page, "openedUrls")).toEqual([]);
});

test("a link still opens after the panel was hidden and shown again", async ({ page }) => {
  await openApp(page);
  await terminalPrinting(page, LOGIN);
  await page.keyboard.press("Control+`");
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press("Control+`");

  await clickText(page, LOGIN, ["Meta"]);

  await expect.poll(() => mockState(page, "openedUrls")).toEqual([LOGIN]);
});
