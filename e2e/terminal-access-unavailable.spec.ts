import { expect, test, type Page } from "@playwright/test";
import { dialog, openApp } from "./helpers";

// #350: when the shell couldn't open its socket for Terminals, Settings → General says so
// beside "Let programs in Terminals use HttpDesk", and why. (Seam 1 covers the shell keeping
// the reason and the Terminals' `httpdesk status`.)

const settings = (page: Page) => dialog(page, "Settings");
const general = (page: Page) => settings(page).getByRole("tabpanel", { name: "General" });
const accessSwitch = (page: Page) => general(page).getByRole("switch", { name: "Let programs in Terminals use HttpDesk" });
const problem = (page: Page) => general(page).getByRole("status").filter({ hasText: "Terminal access isn't available" });

const WHY = "the socket's path is too long: /tmp/a-very-long-folder/httpdesk-501/4242.sock";

function socketFails(page: Page, why: string | null) {
  return page.evaluate((why) => {
    (window as unknown as { __mock: { terminalAccessProblem: string | null } }).__mock.terminalAccessProblem = why;
  }, why);
}

async function openSettings(page: Page) {
  await page.keyboard.press("Meta+Comma");
  await expect(settings(page)).toBeVisible();
}

test("General says Terminal access isn't available, and why, while the switch is on and the socket couldn't open", async ({ page }) => {
  await openApp(page);
  await socketFails(page, WHY);
  await openSettings(page);

  await expect(accessSwitch(page)).toBeChecked();
  await expect(problem(page)).toHaveText(`Terminal access isn't available: ${WHY}. Programs in Terminals can't use HttpDesk; httpdesk status in a Terminal says why.`);

  // Off, nothing is wrong: the switch itself says there's no access.
  await accessSwitch(page).click();
  await expect(accessSwitch(page)).not.toBeChecked();
  await expect(problem(page)).toHaveCount(0);

  // On again, the shell tries again, and says why it failed again.
  await accessSwitch(page).click();
  await expect(problem(page)).toContainText(WHY);
});

test("General says nothing about Terminal access while the socket is open", async ({ page }) => {
  await openApp(page);
  await openSettings(page);

  await expect(accessSwitch(page)).toBeChecked();
  await expect(general(page).getByText("Terminal access isn't available")).toHaveCount(0);
});
