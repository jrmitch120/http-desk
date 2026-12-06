// #312: the Session panel's Acquired tokens section lists every token the Session
// holds, one row per set of values it was acquired with: its Auth configuration, its
// environment, when it expires, and a mark on one no send will use (a Test of edits
// never saved). A row is discarded on its own, the section's Clear discards them all,
// and no token value is ever shown. The mocked `local` environment has configuration
// `api`; the mock makes its tokens up (`mock-token-1`, …) and they last an hour.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, mockState, openApp } from "./helpers";

const panel = (page: Page) => page.getByRole("region", { name: "Session" });
const rows = (page: Page) => panel(page).getByRole("list", { name: "Acquired tokens" }).getByRole("listitem");
const modal = (page: Page) => page.getByRole("dialog", { name: "Environments" });
const head = (page: Page) => modal(page).getByRole("group", { name: "Acquired token" });
const scope = (page: Page) => modal(page).getByRole("group", { name: "Auth configuration api", exact: true }).getByRole("textbox", { name: "Scope", exact: true });

/** The Environments window on `local`'s Auth configurations. */
async function showAuth(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await modal(page).locator("aside .env", { hasText: "local" }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
}

async function retype(page: Page, box: Locator, text: string): Promise<void> {
  await box.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

/** Test in the Environments window: once for `api` as saved, once with a Scope that is never saved. */
async function testSavedAndEdited(page: Page): Promise<void> {
  await showAuth(page);
  await head(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(head(page).getByRole("status")).toHaveText("Works · access token · expires in 1 h");
  await retype(page, scope(page), "pets:write");
  await head(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(head(page).getByRole("status")).toHaveText("Works · access token · expires in 1 h · save to use it");
  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
}

test("the panel lists each Acquired token with its configuration, environment and expiry, marks one no send uses, and shows no token", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+j");
  await expect(panel(page)).toContainText("No Acquired tokens");
  await expect(panel(page).getByRole("button", { name: "Clear Acquired tokens" })).toBeDisabled();

  await testSavedAndEdited(page);

  // The one a send uses first, then the Test's whose edits were never saved.
  await expect(rows(page)).toHaveCount(2);
  await expect(panel(page).getByRole("heading", { name: /^Acquired tokens/ })).toContainText("2");
  await expect(panel(page).getByRole("list", { name: "Acquired tokens" }).locator("thead th")).toHaveText(["Auth configuration", "Environment", "Status", ""]);
  await expect(rows(page).nth(0).locator("td")).toHaveText(["api", "local", "Expires in 1 h", ""]);
  await expect(rows(page).nth(1).locator("td")).toHaveText(["api", "local", "Expires in 1 h · not used by sends", ""]);
  await expect(panel(page)).not.toContainText("mock-token");

  // Scrolled to first: a scroll hides a tooltip, and hovering would scroll the mark into view.
  const mark = rows(page).nth(1).getByText("not used by sends", { exact: true });
  await mark.scrollIntoViewIfNeeded();
  await mark.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Acquired with values the saved configuration doesn't have now. A send acquires another token.");
});

test("Discard drops one token, which the configuration then has to acquire again, and Clear Acquired tokens drops them all", async ({ page }) => {
  await openApp(page);
  await testSavedAndEdited(page);
  await page.keyboard.press("Meta+j");
  await expect(rows(page)).toHaveCount(2);

  await rows(page).nth(0).getByRole("button", { name: "Discard the Acquired token of api" }).click();

  // The Test's token is still held; the saved configuration has none any more.
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText("not used by sends");
  await showAuth(page);
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
  // Its last token request is still there to look at.
  await head(page).getByRole("button", { name: "Last token request" }).click();
  await expect(head(page).getByRole("group", { name: "Last token request" })).toContainText("grant_type=client_credentials");
  await head(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(head(page).getByRole("status")).toHaveText("Works · access token · expires in 1 h");
  expect(await mockState(page, "tokenRequests")).toHaveLength(3);
  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await expect(rows(page)).toHaveCount(2);

  // A row's menu has Discard alone: there is nothing of a token to open or copy.
  await rows(page).nth(1).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Discard"]);
  await expect(page.getByRole("menu").getByRole("separator")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Delete on a focused row discards it, like the other sections' rows.
  await page.keyboard.press("Delete");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).not.toContainText("not used by sends");

  await panel(page).getByRole("button", { name: "Clear Acquired tokens" }).click();
  await expect(panel(page)).toContainText("No Acquired tokens");
  await showAuth(page);
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
  await head(page).getByRole("button", { name: "Last token request" }).click();
  await expect(head(page)).toContainText("No token request for this Auth configuration in this Session.");
});
