import { expect, test } from "@playwright/test";
import { clipboard, openApp, treeItem, treeMenu } from "./helpers";

// Copy path and Copy relative path on every Explorer row (#287). The dev mock's
// workspace folder is /demo.

test("Copy path and Copy relative path on a folder", async ({ page }) => {
  await openApp(page);

  await treeMenu(page, "api", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api");
  await expect(page.locator(".toast", { hasText: "Copied /demo/api" })).toBeVisible();

  await treeMenu(page, "api", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api");
  await expect(page.locator(".toast", { hasText: "Copied api" })).toBeVisible();
});

test("Copy path and Copy relative path on a Request file", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();

  await treeMenu(page, "pets.http", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api/pets.http");
  await expect(page.locator(".toast", { hasText: "Copied /demo/api/pets.http" })).toBeVisible();

  await treeMenu(page, "pets.http", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api/pets.http");
  await expect(page.locator(".toast", { hasText: "Copied api/pets.http" })).toBeVisible();
});

test("a request row's copy items copy its file's path", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();

  await treeMenu(page, "List pets", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api/pets.http");

  await treeMenu(page, "List pets", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api/pets.http");
  await expect(page.locator(".toast", { hasText: "Copied api/pets.http" })).toBeVisible();
});
