// Shared helpers for the panel preview tests (panel-preview*.spec.ts): the bottom bar's
// slots and the card each shows (GLOSSARY "Panel preview").
import { expect, type Locator, type Page } from "@playwright/test";

export type PanelName = "Session" | "Runner" | "Terminal" | "Problems";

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

/** Points at `panel`'s slot until its preview shows. */
export async function preview(page: Page, panel: PanelName): Promise<Locator> {
  await slot(page, panel).hover();
  await expect(card(page, panel)).toBeVisible();
  return card(page, panel);
}

/** Moves the pointer off the bar and its previews. */
export const away = (page: Page): Promise<void> => page.mouse.move(700, 20);
