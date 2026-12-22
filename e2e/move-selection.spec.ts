import { expect, test, type Page } from "@playwright/test";
import { openApp, treeItem } from "./helpers";

// #423: dragging a selected folder or file row, in a selection of several rows, moves
// every selected folder and file into the drop folder; selected requests stay put.
// `?subfolder=1` adds api/v2/orders.http above api/pets.http.

async function expand(page: Page, ...path: string[]) {
  for (const label of path) {
    const row = treeItem(page, label);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
}

const row = (page: Page, path: string) => page.locator(`.sidebar [data-path="${path}"]`);

test("dragging a selected file of a mixed selection moves the selected folder and file, and leaves the request in its file", async ({ page }) => {
  await openApp(page, "?subfolder=1");
  await expand(page, "api", "v2", "pets.http");

  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "orders.http").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });

  await treeItem(page, "orders.http").dragTo(treeItem(page, "api"));

  await expect(row(page, "/demo/samples")).toHaveCount(0);
  await expect(row(page, "/demo/api/v2/orders.http")).toHaveCount(0);
  await expect(row(page, "/demo/api/samples")).toBeVisible();
  await expect(row(page, "/demo/api/orders.http")).toBeVisible();
  await expect(treeItem(page, "Create pet")).toBeVisible();
  await expect(row(page, "/demo/api/pets.http")).toBeVisible();
});
