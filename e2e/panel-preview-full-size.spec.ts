// #435 (#429, GLOSSARY "Panel preview", "Filled panel"): a preview opens its panel at full
// size in one step, and works over a filled panel. What else a preview does is in
// panel-preview*.spec.ts and runner-preview.spec.ts, what restores a filled panel in
// filled-panel.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { hasRing, openApp, openRequest, tabTo, treeItem, treeMenu } from "./helpers";
import { away, card, cards, fullSize, openPanel, panelRegion, preview, slot, type PanelName } from "./panelPreviews";
import { input, startTerminals } from "./terminalTabs";

const PANELS: PanelName[] = ["Session", "Runner", "Terminal", "Problems"];
const restore = (page: Page) => page.getByRole("button", { name: "Restore panel size", exact: true });
const fillButton = (page: Page) => page.getByRole("button", { name: "Fill the content area", exact: true });

/** The open panel covers the content area, from the request tabs to the bottom bar, once it has slid up. */
async function expectFilled(page: Page) {
  await expect(restore(page)).toBeVisible();
  const tabs = (await page.locator(".tabbar").boundingBox())!;
  const bar = (await page.getByRole("contentinfo").boundingBox())!;
  await expect
    .poll(async () => {
      const { y, height } = (await page.locator("[data-panel-area]").boundingBox())!;
      return [y, y + height].map(Math.round);
    })
    .toEqual([tabs.y + tabs.height, bar.y].map(Math.round));
}

for (const panel of PANELS) {
  test(`${panel}: Open panel at full size, right of Open panel, opens the panel filled in one step, with focus in it`, async ({ page }) => {
    await openApp(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await preview(page, panel);
    const [open, full] = [(await openPanel(page, panel).boundingBox())!, (await fullSize(page, panel).boundingBox())!];
    expect(full.x).toBeGreaterThan(open.x + open.width);

    await fullSize(page, panel).click();

    await expect(cards(page)).toHaveCount(0);
    await expect(panelRegion(page, panel)).toBeVisible();
    await expectFilled(page);
    await expect(page.locator("[data-panel-area] :focus")).toHaveCount(1);

    // Hidden, it next opens at its normal size.
    await slot(page, panel).click();
    await expect(panelRegion(page, panel)).toHaveCount(0);
    await away(page);
    await preview(page, panel);
    await openPanel(page, panel).click();
    await expect(fillButton(page)).toBeVisible();
  });
}

test("over a panel open at its normal size, it opens the other panel filled", async ({ page }) => {
  await openApp(page);
  await slot(page, "Session").click();
  await preview(page, "Problems");
  await fullSize(page, "Problems").click();
  await expect(panelRegion(page, "Problems")).toBeVisible();
  await expectFilled(page);
});

test("over a filled panel the others have a preview without that button, and Open panel shows them filled", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await slot(page, "Problems").click();
  await fillButton(page).click();
  for (const panel of ["Session", "Runner", "Terminal", "Problems"] as const) {
    await preview(page, panel);
    await expect(fullSize(page, panel)).toHaveCount(0);
    await openPanel(page, panel).click();
    await expect(cards(page)).toHaveCount(0);
    await expect(panelRegion(page, panel)).toBeVisible();
    await expectFilled(page);
    if (panel === "Terminal") await expect(input(page)).toBeFocused();
  }

  // Restored, the button is back.
  await restore(page).click();
  await preview(page, "Session");
  await expect(fullSize(page, "Session")).toBeVisible();
});

test("from the keyboard: Tab goes from Open panel to it, and Enter opens the panel filled", async ({ page }) => {
  await openApp(page);
  await tabTo(page, slot(page, "Session"));
  await expect(card(page, "Session")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(openPanel(page, "Session")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(fullSize(page, "Session")).toBeFocused();
  expect(await hasRing(fullSize(page, "Session"))).toBe(true);
  await page.keyboard.press("Enter");
  await expect(panelRegion(page, "Session")).toBeVisible();
  await expectFilled(page);
});

test("its tooltip lies over the card, whole", async ({ page }) => {
  await openApp(page);
  await preview(page, "Session");
  await fullSize(page, "Session").hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText("Open panel at full size");
  // The card reaches into the tooltip's top: what is on top there, were the tooltip not see-through to the pointer?
  const covers = await tooltip.evaluate((tip) => {
    tip.style.pointerEvents = "auto";
    const { left, top, width } = tip.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + 2];
    const card = document.querySelector<HTMLElement>("[role=group][aria-label='Session preview']")!.getBoundingClientRect();
    return { overlaps: y < card.bottom && x < card.right, onTop: document.elementFromPoint(x, y) === tip };
  });
  expect(covers).toEqual({ overlaps: true, onTop: true });
});

test("every preview's bottom row fits inside the card, on one line, with all its buttons, at the smallest window too", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 600 });
  await openApp(page, "?trusted=1");
  // A Run with a failure: the Runner's row is at its widest.
  if ((await treeItem(page, "samples").getAttribute("aria-expanded")) !== "true") await treeItem(page, "samples").click();
  await treeMenu(page, "jetbrains.http", "Run file");
  await expect(slot(page, "Runner")).toContainText("✕ 1");
  await slot(page, "Runner").click();
  await away(page);

  const BUTTONS: Record<PanelName, string[]> = {
    Session: [],
    Runner: ["Re-run failed", "Run again"],
    Terminal: ["New Terminal", "Start Agent"],
    Problems: [],
  };
  for (const panel of PANELS) {
    const shown = await preview(page, panel);
    // Measured once it has risen into place.
    await shown.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const outer = (await shown.boundingBox())!;
    let end = outer.x;
    const middles: number[] = [];
    for (const name of [...BUTTONS[panel], "Open panel", "Open panel at full size"]) {
      const button = card(page, panel).getByRole("button", { name, exact: true });
      const b = (await button.boundingBox())!;
      expect(b.x, `${panel}: ${name} is past the one before`).toBeGreaterThan(end);
      expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth), `${panel}: ${name} isn't cut off`).toBe(true);
      end = b.x + b.width;
      middles.push(b.y + b.height / 2);
    }
    // The contents' right edge: the card's border and padding.
    expect(end, panel).toBeLessThanOrEqual(outer.x + outer.width - 15);
    expect(Math.max(...middles) - Math.min(...middles), panel).toBeLessThanOrEqual(1);
    expect(outer.x + outer.width).toBeLessThanOrEqual(960);
  }
});
