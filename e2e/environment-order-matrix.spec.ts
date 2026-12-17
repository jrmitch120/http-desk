// #379: the Matrix view's environment columns follow the Environment order, with
// Shared first; a pending reorder (made in the List view) already shows there.
// `?moreEnvs=1`: the root's files define `local`, `staging` and `prod`, in that order.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, showEnvironmentList, showEnvironmentMatrix } from "./helpers";

const environments = (page: Page) => dialog(page, "Environments");
const matrix = (page: Page) => environments(page).getByRole("group", { name: "Environments matrix" });
const row = (page: Page, name: string) =>
  environments(page)
    .locator("aside .list .env")
    .filter({ has: page.locator(".ellipsis", { hasText: new RegExp(`^${name}$`) }) });
/** The environment columns' headers, left to right (Variable and "+ Environment" left out). */
const columnNames = async (page: Page) =>
  (await matrix(page).locator(".kv-head > span").allTextContents())
    .map((t) => t.trim())
    .filter((t) => t && t !== "Variable" && !t.includes("Environment"));
const resizer = (page: Page, column: string) => matrix(page).getByRole("separator", { name: `Resize ${column} column` });

async function openEnvironments(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await expect(environments(page)).toBeVisible();
}

test("Matrix columns follow a pending reorder, Shared first, and Cancel restores the saved order", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await showEnvironmentMatrix(page);
  await expect.poll(() => columnNames(page)).toEqual(["Shared", "local", "staging", "prod"]);

  await showEnvironmentList(page);
  await row(page, "prod").click();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await showEnvironmentMatrix(page);
  await expect.poll(() => columnNames(page)).toEqual(["Shared", "prod", "local", "staging"]);

  await environments(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
  await expect(environments(page)).toBeHidden();
  await openEnvironments(page);
  await showEnvironmentMatrix(page);
  await expect.poll(() => columnNames(page)).toEqual(["Shared", "local", "staging", "prod"]);
});

test("Matrix columns follow the saved order, keep their widths, and headers aren't draggable", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await showEnvironmentMatrix(page);
  await resizer(page, "prod").focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await mockState(page, "settings")).envMatrixWidths?.["/demo"]?.columns).toEqual({ prod: 116 });

  await showEnvironmentList(page);
  await row(page, "staging").click();
  await page.keyboard.press("Alt+ArrowDown");
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();

  await openEnvironments(page);
  await showEnvironmentMatrix(page);
  await expect.poll(() => columnNames(page)).toEqual(["Shared", "local", "prod", "staging"]);
  await expect(resizer(page, "prod")).toHaveAttribute("aria-valuenow", "116");
  const head = matrix(page).locator(".kv-head > span").filter({ hasText: /^\s*prod\s*$/ });
  await expect(head).not.toHaveAttribute("draggable", "true");
});
