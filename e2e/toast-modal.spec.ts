// Toasts never cover an open modal's footer (docs/controls.md "Toasts"): while a modal is
// open the stack sits above its footer, and opening one clears the success and info toasts
// shown before it, which report what came before it (UX re-review N1).
import { expect, test, type Page } from "@playwright/test";
import { importOpenApiButton, importSummaryShown, importWizard, openApp } from "./helpers";

async function loadSpec(page: Page, query = "") {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = importWizard(page);
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Meta+Enter");
  await importSummaryShown(page, importer);
  return importer;
}

test("a toast raised while a modal is open sits above its footer, and back at the bottom once it closes", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiWriteFails=1");
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  const toast = page.locator(".toast.error", { hasText: "Couldn't generate" });
  await expect(toast).toBeVisible();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  const footer = (await importer.locator("footer").boundingBox())!;
  const t = (await toast.boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual(footer.y);
  // The footer's buttons take the click.
  await importer.getByRole("button", { name: "Cancel" }).click();
  await expect(importer).toBeHidden();
  await expect(async () => {
    const after = (await toast.boundingBox())!;
    // Its place above the Bottom bar.
    expect(Math.round(after.y + after.height)).toBe(720 - 36);
  }).toPass();
});

test("opening a modal clears the success toast shown before it", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  const toast = page.locator(".toast.success", { hasText: "Generated 5 requests" });
  await expect(toast).toBeVisible();
  await importOpenApiButton(page).click();
  await expect(importWizard(page)).toBeVisible();
  await expect(toast).toHaveCount(0);
});
