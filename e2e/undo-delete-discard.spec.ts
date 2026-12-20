// #415: the latest Explorer Delete or Discard changes can be undone, one step back:
// from the toast that follows it, or with ⌘Z (Ctrl+Z off macOS) while the Explorer
// has focus. In an editor ⌘Z stays the editor's own.
import { expect, test } from "@playwright/test";
import { dialog, fileText, menuClick, menuItem, openApp, openRequest, treeItem, treeMenu, urlBar } from "./helpers";

test("the toast after a Delete says what happened, and its Undo button puts the request back in its file", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();

  await treeMenu(page, "Create pet", "Delete");
  await dialog(page, "Delete request").getByRole("button", { name: "Delete" }).click();
  await expect(treeItem(page, "Create pet")).toHaveCount(0);

  const toast = page.locator(".toast", { hasText: 'Deleted "Create pet" from pets.http.' });
  await toast.getByRole("button", { name: "Undo" }).click();

  await expect(treeItem(page, "Create pet")).toBeVisible();
  await expect.poll(() => fileText(page, "/demo/api/pets.http")).toContain("Create pet");
  await expect(toast).toHaveCount(0);
});

// Ctrl+Z (off macOS): the editors' own undo key in this browser, whatever the app's platform.
test("Ctrl+Z in an editor undoes typing; in the Explorer it undoes Discard changes", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();

  await treeMenu(page, "List pets", "Discard changes");
  await expect(treeItem(page, "List pets").locator(".dot")).toHaveCount(0);
  await expect(page.locator(".toast", { hasText: 'Discarded the unsaved changes to "List pets".' })).toBeVisible();

  // In the URL bar, ⌘Z is the editor's: it takes back typing, not the Discard.
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&y");
  await page.keyboard.press("Control+z");
  await expect(urlBar(page)).not.toContainText("&y");
  await expect(treeItem(page, "List pets").locator(".dot")).toHaveCount(0);

  await treeItem(page, "List pets").focus();
  await page.keyboard.press("Control+z");
  await expect(urlBar(page)).toContainText("?x=1");
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();
});

test("on Linux, Edit → Undo reads Undo Delete while the Explorer has focus, and runs it", async ({ page }) => {
  await openApp(page, "?platform=linux");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await expect.poll(async () => (await menuItem(page, "undo"))?.label).toBe("Undo");

  await treeMenu(page, "Create pet", "Delete");
  await dialog(page, "Delete request").getByRole("button", { name: "Delete" }).click();
  await expect(treeItem(page, "Create pet")).toHaveCount(0);

  await treeItem(page, "List pets").focus();
  await expect.poll(async () => (await menuItem(page, "undo"))?.label).toBe("Undo Delete");
  // In a text field, Undo is the field's again.
  await urlBar(page).click();
  await expect.poll(async () => (await menuItem(page, "undo"))?.label).toBe("Undo");

  await treeItem(page, "List pets").focus();
  await expect.poll(async () => (await menuItem(page, "undo"))?.enabled).toBe(true);
  await menuClick(page, "undo");
  await expect(treeItem(page, "Create pet")).toBeVisible();
  await expect.poll(async () => (await menuItem(page, "undo"))?.label).toBe("Undo");
});
