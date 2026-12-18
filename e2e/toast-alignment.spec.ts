// A one-line toast's icon, text and Dismiss ✕ share one centre line (src/components/Toasts.svelte):
// the first line is as tall as the Dismiss button, and the icon and text are centred in it.
import { expect, test } from "@playwright/test";
import { dialog, openApp } from "./helpers";

test("a one-line toast's icon, text and Dismiss are centred on one line", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+E");
  await dialog(page, "Environments").getByPlaceholder("Add variable").fill("apiKey");
  await dialog(page, "Environments").getByRole("button", { name: "Save" }).click();
  const toast = page.locator(".toast", { hasText: "Environments saved" });
  await expect(toast).toBeVisible();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));

  const mids = await toast.evaluate((t) => {
    const mid = (r: DOMRect) => r.top + r.height / 2;
    const range = document.createRange();
    range.selectNodeContents(t.querySelector("span")!);
    return {
      icon: mid(t.querySelector(":scope > svg")!.getBoundingClientRect()),
      text: mid(range.getClientRects()[0]),
      dismiss: mid(t.querySelector(".icon-btn")!.getBoundingClientRect()),
    };
  });
  expect(Math.abs(mids.icon - mids.dismiss)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(mids.text - mids.dismiss)).toBeLessThanOrEqual(1);
});
