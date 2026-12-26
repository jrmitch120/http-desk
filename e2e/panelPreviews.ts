// Shared helpers for the tests of the bottom bar's panel slots, the card each shows
// (GLOSSARY "Panel preview") and the Filled panel.
import { expect, type Locator, type Page } from "@playwright/test";

/** The panels, in the order of their slots, left to right. */
export const PANELS = ["Session", "Terminal", "Problems", "Runner"] as const;
export type PanelName = (typeof PANELS)[number];

/** The panels' slots in the bottom bar. */
export const slots = (page: Page): Locator => page.getByRole("contentinfo", { name: "Bottom bar" }).getByRole("group", { name: "Panels" });
export const slot = (page: Page, panel: PanelName): Locator => slots(page).getByRole("button", { name: new RegExp(`^${panel}:`) });
/** The preview of `panel`, while it shows. */
export const card = (page: Page, panel: PanelName): Locator => page.getByRole("group", { name: `${panel} preview`, exact: true });
/** Every preview showing: one at most. */
export const cards = (page: Page): Locator => page.getByRole("group", { name: /^(Session|Runner|Terminal|Problems) preview$/ });
export const openPanel = (page: Page, panel: PanelName): Locator => card(page, panel).getByRole("button", { name: "Open panel", exact: true });
export const fullSize = (page: Page, panel: PanelName): Locator => card(page, panel).getByRole("button", { name: "Open panel at full size", exact: true });
/** The panel itself, open. */
export const panelRegion = (page: Page, panel: PanelName): Locator => page.getByRole("region", { name: panel, exact: true });

/** The panel area, whichever panel it shows, and the button that makes it a Filled panel, then restores it. */
export const area = (page: Page): Locator => page.locator("[data-panel-area]");
export const fillButton = (page: Page): Locator => area(page).getByRole("button", { name: "Fill the content area", exact: true });
export const restoreButton = (page: Page): Locator => area(page).getByRole("button", { name: "Restore panel size", exact: true });

/** The panel fills the content area: from the request tabs to the bottom bar, once it has slid up. */
export async function expectFilled(page: Page) {
  await expect(restoreButton(page)).toBeVisible();
  const tabs = (await page.locator(".tabbar").boundingBox())!;
  const bar = (await page.getByRole("contentinfo").boundingBox())!;
  await expect
    .poll(async () => {
      const { x, y, width, height } = (await area(page).boundingBox())!;
      return [x, y, width, y + height].map(Math.round);
    })
    .toEqual([tabs.x, tabs.y + tabs.height, tabs.width, bar.y].map(Math.round));
}

/** Points at `panel`'s slot until its preview shows. */
export async function preview(page: Page, panel: PanelName): Promise<Locator> {
  await slot(page, panel).hover();
  await expect(card(page, panel)).toBeVisible();
  return card(page, panel);
}

/** Moves the pointer off the bar and its previews. */
export const away = (page: Page): Promise<void> => page.mouse.move(700, 20);
