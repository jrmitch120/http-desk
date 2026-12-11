import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, treeItem } from "./helpers";

// #332: "Let programs in Terminals use HttpDesk" (Settings → General), on by default.
// The shell opens or closes its socket when the saved setting changes (seam 1 covers that);
// here: the switch, what it saves, and that it is remembered.

const settings = (page: Page) => dialog(page, "Settings");
const accessSwitch = (page: Page) =>
  settings(page).getByRole("tabpanel", { name: "General" }).getByRole("switch", { name: "Let programs in Terminals use HttpDesk" });

async function openSettings(page: Page) {
  await page.keyboard.press("Meta+Comma");
  await expect(settings(page)).toBeVisible();
}

test("Terminal access is on by default in General; turned off it is saved off and stays off after a restart", async ({ page }) => {
  await openApp(page);
  await openSettings(page);
  await expect(accessSwitch(page)).toBeChecked();

  await accessSwitch(page).click();
  await expect(accessSwitch(page)).not.toBeChecked();
  await expect.poll(async () => (await mockState(page, "settings")).terminalAccess).toBe(false);

  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  await openSettings(page);
  await expect(accessSwitch(page)).not.toBeChecked();

  await accessSwitch(page).click();
  await expect.poll(async () => (await mockState(page, "settings")).terminalAccess).toBe(true);
});

test("settings saved before the switch existed show Terminal access on", async ({ page }) => {
  await openApp(page);
  await openSettings(page);
  await accessSwitch(page).click();
  await expect.poll(async () => (await mockState(page, "settings")).terminalAccess).toBe(false);
  // As an older version saved them: no such key.
  await page.evaluate(() => {
    const saved = JSON.parse(sessionStorage.getItem("httpdesk-mock-settings")!);
    delete saved.terminalAccess;
    sessionStorage.setItem("httpdesk-mock-settings", JSON.stringify(saved));
  });

  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  await openSettings(page);
  await expect(accessSwitch(page)).toBeChecked();
});
