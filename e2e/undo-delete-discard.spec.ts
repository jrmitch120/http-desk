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

// #416: Undo of a Delete brings trashed files and folders back from the Trash (Windows and Linux).
test("Undo brings a trashed file back from the Trash with its unsaved edits and dirty dot, opening no tab", async ({ page }) => {
  await openApp(page, "?platform=linux");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();

  await treeMenu(page, "pets.http", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();
  await expect(treeItem(page, "pets.http")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /List pets/ })).toHaveCount(0);

  await page.locator(".toast", { hasText: 'Moved "pets.http" to the Trash.' }).getByRole("button", { name: "Undo" }).click();

  await expect(treeItem(page, "pets.http")).toBeVisible();
  await expect.poll(() => fileText(page, "/demo/api/pets.http")).toContain("List pets");
  await expect.poll(() => fileText(page, "/demo/api/pets.http")).not.toContain("?x=1");
  await expect(page.getByRole("tab", { name: /List pets/ })).toHaveCount(0);
  await treeItem(page, "pets.http").click();
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();
  await treeItem(page, "List pets").click();
  await expect(urlBar(page)).toContainText("?x=1");
});

test("Ctrl+Z in the Explorer brings a trashed folder back with everything in it", async ({ page }) => {
  await openApp(page, "?platform=windows");
  await treeItem(page, "samples").click();
  await expect(treeItem(page, "jetbrains.http")).toBeVisible();

  await treeMenu(page, "samples", "Delete");
  await dialog(page, "Delete").getByRole("button", { name: "Delete" }).click();
  await expect(treeItem(page, "samples")).toHaveCount(0);

  await treeItem(page, "api").focus();
  await page.keyboard.press("Control+z");

  await expect(treeItem(page, "samples")).toBeVisible();
  await treeItem(page, "samples").click();
  await expect(treeItem(page, "jetbrains.http")).toBeVisible();
  await expect(page.locator(".toast", { hasText: "Not restored" })).toHaveCount(0);
});

test("Undo names a trashed item that is no longer in the Trash", async ({ page }) => {
  await openApp(page, "?platform=linux&trash=forgetful");
  await treeMenu(page, "api", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();
  await expect(treeItem(page, "api")).toHaveCount(0);

  await page.locator(".toast", { hasText: 'Moved "api" to the Trash.' }).getByRole("button", { name: "Undo" }).click();

  await expect(page.locator(".toast", { hasText: 'Not restored: "api" is no longer in the Trash.' })).toBeVisible();
  await expect(treeItem(page, "api")).toHaveCount(0);
});
