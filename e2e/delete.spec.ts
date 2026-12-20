import { expect, test } from "@playwright/test";
import { dialog, fileText, openApp, treeItem, treeMenu } from "./helpers";

test("Move to Trash removes the file after one confirmation", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();

  await treeMenu(page, "pets.http", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();

  await expect(treeItem(page, "pets.http")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("when the trash is unavailable, Cancel keeps the file and only an explicit yes deletes it", async ({ page }) => {
  await openApp(page, "?trash=unavailable");
  await treeItem(page, "api").click();

  await treeMenu(page, "pets.http", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();
  await dialog(page, "Couldn't Move to the Trash").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "pets.http")).toBeVisible();

  await treeMenu(page, "pets.http", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();
  await dialog(page, "Couldn't Move to the Trash").getByRole("button", { name: "Delete permanently" }).click();
  await expect(treeItem(page, "pets.http")).toHaveCount(0);
});

test("trashing an expanded file reports no error: its node doesn't read the gone file again", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await expect(treeItem(page, "List pets")).toBeVisible();

  await treeMenu(page, "pets.http", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();

  await expect(treeItem(page, "pets.http")).toHaveCount(0);
  // Give a late read of the gone file time to land its toast.
  await page.waitForTimeout(300);
  // Only the toast saying what happened (#415), no error.
  await expect(page.locator(".toast")).toHaveText([/^\s*Moved "pets.http" to the Trash.\s*Undo\s*$/]);
});

// #413: Delete acts on the whole Explorer selection, after one confirmation.

test("Delete in a selected row's menu deletes the whole selection: requests from their files, folders to the Trash", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });

  await treeMenu(page, "Create pet", "Delete");
  const confirm = dialog(page, "Delete");
  await expect(confirm).toContainText('Delete 1 request and 1 folder ("Create pet" and "samples")? The request is removed from its file. The folder goes to the Trash.');
  await confirm.getByRole("button", { name: "Delete" }).click();

  await expect(treeItem(page, "samples")).toHaveCount(0);
  await expect(treeItem(page, "Create pet")).toHaveCount(0);
  await expect(treeItem(page, "List pets")).toBeVisible();
  expect(await fileText(page, "/demo/api/pets.http")).not.toContain("Create pet");
  await expect(page.getByRole("treeitem", { selected: true })).toHaveCount(0);
});

test("Delete in a row that isn't selected deletes only that row", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "samples").click({ modifiers: ["Meta"] });

  await treeMenu(page, "Create pet", "Delete");
  await dialog(page, "Delete request").getByRole("button", { name: "Delete" }).click();

  await expect(treeItem(page, "Create pet")).toHaveCount(0);
  await expect(treeItem(page, "samples")).toBeVisible();
});

test("on macOS ⌘⌫ deletes the focused row with the same confirmation, plain Backspace does nothing, and focus moves to the next row", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();

  await treeItem(page, "Create pet").focus();
  await page.keyboard.press("Backspace");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("Meta+Backspace");
  await dialog(page, "Delete request").getByRole("button", { name: "Delete" }).click();

  await expect(treeItem(page, "Create pet")).toHaveCount(0);
  await expect(treeItem(page, "Get pet image")).toBeFocused();
});

test("on Linux Delete deletes the selection after one confirmation", async ({ page }) => {
  await openApp(page, "?platform=linux");
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "List pets").click({ modifiers: ["Control"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Control"] });

  await treeItem(page, "Create pet").focus();
  await page.keyboard.press("Delete");
  const confirm = dialog(page, "Delete");
  await expect(confirm).toContainText('Delete 2 requests ("List pets" and "Create pet")? The requests are removed from their files.');
  await confirm.getByRole("button", { name: "Delete" }).click();

  await expect(treeItem(page, "List pets")).toHaveCount(0);
  await expect(treeItem(page, "Create pet")).toHaveCount(0);
  await expect(treeItem(page, "Get pet image")).toBeFocused();
});
