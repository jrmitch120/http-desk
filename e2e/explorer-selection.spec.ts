import { expect, test, type Page } from "@playwright/test";
import { openApp, treeItem } from "./helpers";

// #410: the Explorer selection holds folders, files and requests, mixed. The mock
// workspace shows api/ (pets.http: List pets, Create pet, Get pet image) above samples/.

/** Expands each folder or file of `path` that isn't expanded yet. */
async function expand(page: Page, ...path: string[]) {
  for (const label of path) {
    const row = treeItem(page, label);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
}

const selectedRows = (page: Page) => page.getByRole("treeitem", { selected: true });

test("⌘-click toggles folders and files without expanding them, Shift-click selects across row kinds, a plain click drops it", async ({ page }) => {
  await openApp(page);
  await expand(page, "api", "pets.http");

  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "pets.http").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await expect(selectedRows(page)).toHaveText([/pets\.http/, /Create pet/, /samples/]);
  await expect(treeItem(page, "samples")).toHaveAttribute("aria-expanded", "false");
  await expect(treeItem(page, "pets.http")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("tab")).toHaveCount(0);

  await treeItem(page, "pets.http").click({ modifiers: ["Meta"] }); // and back out
  await expect(selectedRows(page)).toHaveText([/Create pet/, /samples/]);

  await treeItem(page, "api").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Shift"] });
  await expect(selectedRows(page)).toHaveText([/api/, /pets\.http/, /List pets/, /Create pet/]);
  // Every kind of row is highlighted the same way.
  for (const label of ["api", "pets.http", "List pets"]) await expect(treeItem(page, label)).toHaveClass(/\bselected\b/);

  await treeItem(page, "samples").click();
  await expect(treeItem(page, "samples")).toHaveAttribute("aria-expanded", "true");
  await expect(selectedRows(page)).toHaveCount(0);
});

test("from the keyboard: Space toggles a folder or file, Shift+arrows extend across row kinds, collapsing deselects what it hides, Escape clears", async ({ page }) => {
  await openApp(page);
  await expand(page, "api", "pets.http");

  await treeItem(page, "api").focus();
  await page.keyboard.press(" ");
  await expect(selectedRows(page)).toHaveText([/api/]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(selectedRows(page)).toHaveText([/api/, /pets\.http/, /List pets/]);

  // Collapsing pets.http drops List pets; pets.http stays selected.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowLeft");
  await expect(treeItem(page, "pets.http")).toHaveAttribute("aria-expanded", "false");
  await expect(selectedRows(page)).toHaveText([/api/, /pets\.http/]);

  await page.keyboard.press(" ");
  await expect(selectedRows(page)).toHaveText([/api/]);
  await page.keyboard.press("Escape");
  await expect(selectedRows(page)).toHaveCount(0);
});
