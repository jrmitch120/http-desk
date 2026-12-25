// #431 (#429, GLOSSARY "Panel preview"): pointing at a panel's slot in the bottom bar shows
// a card above it with what is in the panel now, kept up to date, and Open panel. It works
// from the keyboard and by touch too. This file has the card itself: when it shows, when it
// closes, where focus goes. What each panel's preview lists is in panel-preview-contents.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { hasRing, openApp, openRequest, tabTo, urlBar } from "./helpers";
import { PANELS, away, card, cards, fullSize, openPanel, panelRegion, slot } from "./panelPreviews";
import { mock, startTerminals } from "./terminalTabs";

const box = async (l: ReturnType<typeof slot>) => (await l.boundingBox())!;
const focusInPanel = (page: Page) => page.evaluate(() => !!document.activeElement?.closest("[data-panel-area]"));

test("pointing at a slot shows its panel's preview above it, and the panel stays closed", async ({ page }) => {
  await openApp(page);
  await slot(page, "Runner").hover();
  await expect(card(page, "Runner")).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  await expect(panelRegion(page, "Runner")).toHaveCount(0);

  const at = await box(slot(page, "Runner"));
  await expect.poll(async () => {
    const { x, y, width, height } = await box(card(page, "Runner"));
    return { x: Math.round(x), width, gap: Math.round(at.y - (y + height)) };
  }).toEqual({ x: Math.round(at.x), width: 370, gap: 6 });
  // It takes the tooltip's place.
  await page.waitForTimeout(600);
  await expect(page.getByRole("tooltip")).toBeHidden();
});

test("the preview is kept inside the window", async ({ page }) => {
  await openApp(page);
  await page.setViewportSize({ width: 640, height: 480 });
  await slot(page, "Problems").hover();
  await expect(card(page, "Problems")).toBeVisible();
  const { x, width } = await box(card(page, "Problems"));
  expect(x + width).toBeLessThanOrEqual(640);
});

test("crossing the bar shows no preview", async ({ page }) => {
  await openApp(page);
  for (const panel of PANELS) await slot(page, panel).hover();
  await page.mouse.move(700, 300);
  await page.waitForTimeout(400);
  await expect(cards(page)).toHaveCount(0);
});

test("the first preview waits until the pointer has rested on the slot for 300 ms", async ({ page }) => {
  await openApp(page);
  // Timed in the page, so a slow machine only makes the wait longer.
  await slot(page, "Runner").evaluate((el) => {
    const w = window as unknown as { waited: Promise<number> };
    w.waited = new Promise((done) =>
      el.addEventListener("pointerenter", () => {
        const from = performance.now();
        new MutationObserver(() => {
          if (document.querySelector('[role=group][aria-label="Runner preview"]')) done(performance.now() - from);
        }).observe(document.body, { childList: true, subtree: true });
      }, { once: true }),
    );
  });
  await slot(page, "Runner").hover();
  await expect(card(page, "Runner")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { waited: Promise<number> }).waited)).toBeGreaterThanOrEqual(295);
});

test("once one shows, the next slot's replaces it", async ({ page }) => {
  await openApp(page);
  for (const panel of PANELS) {
    await slot(page, panel).hover();
    await expect(card(page, panel)).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
  }
});

test("the pointer can move into the preview, slowly too; leaving it closes it", async ({ page }) => {
  await openApp(page);
  await slot(page, "Runner").hover();
  await expect(card(page, "Runner")).toBeVisible();
  const [from, to] = [await box(slot(page, "Runner")), await box(card(page, "Runner"))];
  // Rests in the gap between them for longer than leaving takes to close it.
  await page.mouse.move(from.x + 30, from.y - 3);
  await page.waitForTimeout(500);
  await expect(card(page, "Runner")).toBeVisible();
  await page.mouse.move(to.x + 30, to.y + 20, { steps: 5 });
  await page.waitForTimeout(500);
  await expect(card(page, "Runner")).toBeVisible();

  await away(page);
  await expect(cards(page)).toHaveCount(0);
});

test("leaving for a moment doesn't close it", async ({ page }) => {
  await openApp(page);
  await slot(page, "Runner").hover();
  await expect(card(page, "Runner")).toBeVisible();
  await page.mouse.move(900, 300);
  await slot(page, "Runner").hover();
  await page.waitForTimeout(500);
  await expect(card(page, "Runner")).toBeVisible();
});

test("a click elsewhere closes it, and so does Escape", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cards(page)).toHaveCount(0);

  // Shown by the keyboard, so the pointer leaving isn't what closes it.
  await tabTo(page, slot(page, "Session"), 100);
  await expect(card(page, "Session")).toBeVisible();
  await urlBar(page).click();
  await expect(cards(page)).toHaveCount(0);
  await expect(urlBar(page)).toBeFocused();
});

for (const panel of PANELS) {
  test(`${panel}: Open panel shows the panel with focus in it, and closes the preview`, async ({ page }) => {
    await openApp(page);
    await slot(page, panel).hover();
    await openPanel(page, panel).click();
    await expect(panelRegion(page, panel)).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    await expect.poll(() => focusInPanel(page)).toBe(true);
  });
}

test("a click on the slot opens the panel and closes the preview", async ({ page }) => {
  await openApp(page);
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  await slot(page, "Session").click();
  await expect(panelRegion(page, "Session")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
});

test("the open panel has no preview, and the other three have; hiding it from its slot shows none", async ({ page }) => {
  await openApp(page);
  await slot(page, "Runner").click();
  await expect(panelRegion(page, "Runner")).toBeVisible();
  for (const panel of ["Session", "Terminal", "Problems"] as const) {
    await slot(page, panel).hover();
    await expect(card(page, panel)).toBeVisible();
    await expect(panelRegion(page, "Runner")).toBeVisible();
  }
  // From another's preview, the open panel's slot only closes it.
  await slot(page, "Runner").hover();
  await expect(cards(page)).toHaveCount(0);
  await slot(page, "Runner").click();
  await expect(panelRegion(page, "Runner")).toHaveCount(0);
  await page.waitForTimeout(400);
  await expect(cards(page)).toHaveCount(0);
});

test("a panel opened by its shortcut while previewed closes the preview, which stays closed after it", async ({ page }) => {
  await openApp(page);
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  await page.keyboard.press("Meta+j");
  await expect(panelRegion(page, "Session")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await page.keyboard.press("Meta+j");
  await expect(panelRegion(page, "Session")).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(cards(page)).toHaveCount(0);
});

test("with the keyboard: a focused slot shows its preview, Tab goes into it, then to the next slot, and past the last one on along the bar", async ({ page }) => {
  await openApp(page);
  await tabTo(page, slot(page, "Session"));
  for (const panel of PANELS) {
    await expect(slot(page, panel)).toBeFocused();
    expect(await hasRing(slot(page, panel))).toBe(true);
    await expect(card(page, panel)).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await page.keyboard.press("Tab");
    // The Terminal's has two buttons of its own before Open panel.
    for (const name of panel === "Terminal" ? ["New Terminal", "Start Agent"] : []) {
      await expect(card(page, panel).getByRole("button", { name, exact: true })).toBeFocused();
      await page.keyboard.press("Tab");
    }
    await expect(openPanel(page, panel)).toBeFocused();
    expect(await hasRing(openPanel(page, panel))).toBe(true);
    await page.keyboard.press("Tab");
    await expect(fullSize(page, panel)).toBeFocused();
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("contentinfo").getByRole("button", { name: /^Portability/ })).toBeFocused();
  await expect(cards(page)).toHaveCount(0);
});

test("Shift+Tab goes from the preview back to its slot, then to the slot before", async ({ page }) => {
  await openApp(page);
  await tabTo(page, slot(page, "Runner"));
  await expect(card(page, "Runner")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(openPanel(page, "Runner")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(slot(page, "Runner")).toBeFocused();
  await expect(card(page, "Runner")).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(slot(page, "Problems")).toBeFocused();
  await expect(card(page, "Problems")).toBeVisible();
});

test("Escape in the preview closes it with focus back on its slot; Enter there opens the panel", async ({ page }) => {
  await openApp(page);
  await tabTo(page, slot(page, "Problems"));
  await expect(card(page, "Problems")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(openPanel(page, "Problems")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(slot(page, "Problems")).toBeFocused();
  await page.waitForTimeout(300);
  await expect(cards(page)).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(panelRegion(page, "Problems")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
});

test("pointing at Terminal with none starts no shell, from the keyboard neither", async ({ page }) => {
  await openApp(page);
  await slot(page, "Terminal").hover();
  await expect(card(page, "Terminal")).toBeVisible();
  await away(page);
  await tabTo(page, slot(page, "Terminal"));
  await expect(card(page, "Terminal")).toBeVisible();
  await page.waitForTimeout(300);
  expect(await mock(page, (m) => m.terminals.length)).toBe(0);
  await expect(slot(page, "Terminal")).toHaveText("Terminal");
});

test("over a filled panel, another's preview shows and leaves it filled", async ({ page }) => {
  await openApp(page);
  await slot(page, "Runner").click();
  await page.getByRole("button", { name: "Fill the content area" }).click();
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore panel size" })).toBeVisible();
});

test("the slot whose preview shows looks pointed at, also with the pointer in the preview", async ({ page }) => {
  await openApp(page);
  const background = () => slot(page, "Session").evaluate((e) => getComputedStyle(e).backgroundColor);
  const rest = await background();
  await slot(page, "Session").hover();
  const pointed = await background();
  expect(pointed).not.toBe(rest);
  await openPanel(page, "Session").hover();
  expect(await background()).toBe(pointed);
});

test.describe("by touch", () => {
  test.use({ hasTouch: true });

  test("the first tap shows the preview, a tap in it leaves it open, and Open panel opens the panel", async ({ page }) => {
    await openApp(page);
    await slot(page, "Runner").tap();
    await expect(card(page, "Runner")).toBeVisible();
    await expect(panelRegion(page, "Runner")).toHaveCount(0);
    await card(page, "Runner").tap({ position: { x: 20, y: 15 } });
    await page.waitForTimeout(500);
    await expect(card(page, "Runner")).toBeVisible();

    await slot(page, "Session").tap();
    await expect(card(page, "Session")).toBeVisible();
    await expect(cards(page)).toHaveCount(1);
    await openPanel(page, "Session").tap();
    await expect(panelRegion(page, "Session")).toBeVisible();
    // The open panel's slot has nothing to preview: a tap hides the panel.
    await slot(page, "Session").tap();
    await expect(panelRegion(page, "Session")).toHaveCount(0);
  });

  test("a tap elsewhere closes the preview", async ({ page }) => {
    await openApp(page);
    await slot(page, "Runner").tap();
    await expect(card(page, "Runner")).toBeVisible();
    await page.touchscreen.tap(700, 300);
    await expect(cards(page)).toHaveCount(0);
  });
});

test("it rises into place, and under reduced motion just shows", async ({ page }) => {
  await openApp(page);
  const animation = () => card(page, "Session").evaluate((e) => getComputedStyle(e).animationName);
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  expect(await animation()).not.toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animation()).toBe("none");
});

test("with a Terminal in use, Escape goes to the preview first, then to the Terminal", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await slot(page, "Session").hover();
  await expect(card(page, "Session")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cards(page)).toHaveCount(0);
  const written = () => mock(page, (m) => m.terminals[0].written);
  expect(await written()).not.toContain("\x1b");
  await page.keyboard.press("Escape");
  await expect.poll(written).toContain("\x1b");
});
