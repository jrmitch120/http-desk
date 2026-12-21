// Discard changes in the Explorer menus (#411): offered only on a row with unsaved
// edits (or something under it with some), it puts what's there back as on disk.
import { expect, test, type Page } from "@playwright/test";
import {
  dialog,
  openApp,
  openRequest,
  tab,
  treeItem,
  treeMenu,
  urlBar,
} from "./helpers";

/** Types at the end of the active request tab's URL. */
async function editUrl(page: Page) {
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
}

async function menuItems(page: Page, label: string): Promise<string[]> {
  await treeItem(page, label).click({ button: "right" });
  const items = await page.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  return items.map((s) => s.trim());
}

test("a request's menu offers Discard changes only while it has unsaved edits, which it throws away", async ({
  page,
}) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const url = await urlBar(page).innerText();
  expect(await menuItems(page, "List pets")).not.toContain("Discard changes");
  expect(await menuItems(page, "pets.http")).not.toContain("Discard changes");
  expect(await menuItems(page, "api")).not.toContain("Discard changes");

  await editUrl(page);
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();
  expect(await menuItems(page, "Create pet")).not.toContain("Discard changes");

  await treeMenu(page, "List pets", "Discard changes");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(urlBar(page)).toHaveText(url);
  await expect(treeItem(page, "List pets").locator(".dot")).toHaveCount(0);
  await expect(treeItem(page, "pets.http").locator(".dot")).toHaveCount(0);
});

test("a file's menu discards every unsaved edit in it without asking; its tabs stay open", async ({
  page,
}) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const url = await urlBar(page).innerText();
  await editUrl(page);
  await expect(treeItem(page, "pets.http").locator(".dot")).toBeVisible();

  await treeMenu(page, "pets.http", "Discard changes");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "pets.http").locator(".dot")).toHaveCount(0);
  await expect(urlBar(page)).toHaveText(url);
});

test("a folder's menu asks once, naming how many files, before discarding them all", async ({
  page,
}) => {
  await openApp(page, "?subfolder=1");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page);
  await openRequest(page, ["v2", "orders.http"], "List orders");
  await editUrl(page);
  await expect(treeItem(page, "orders.http").locator(".dot")).toBeVisible();

  await treeMenu(page, "api", "Discard changes");
  const confirm = dialog(page, "Discard changes");
  await expect(confirm).toContainText("2 files");
  await confirm.getByRole("button", { name: "Discard changes" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "pets.http").locator(".dot")).toHaveCount(0);
  await expect(treeItem(page, "orders.http").locator(".dot")).toHaveCount(0);
});

// #414: on a row of the Explorer selection, Discard changes acts on the whole selection.
test("a selected row's menu discards the selection's edits, asking once when several files are affected", async ({
  page,
}) => {
  await openApp(page, "?subfolder=1");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page);
  await openRequest(page, ["v2", "orders.http"], "List orders");
  await editUrl(page);
  // ⌘-click keeps the active request (List orders) in the selection.
  await treeItem(page, "List pets").click({ modifiers: ["Meta"] });
  await treeItem(page, "orders.http").click({ modifiers: ["Meta"] });

  await treeMenu(page, "List pets", "Discard changes");
  const confirm = dialog(page, "Discard changes");
  await expect(confirm).toContainText("2 files");
  await confirm.getByRole("button", { name: "Discard changes" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "pets.http").locator(".dot")).toHaveCount(0);
  await expect(treeItem(page, "orders.http").locator(".dot")).toHaveCount(0);
});

test("a selected row with no edits of its own offers Discard changes for the rest of the selection; one file asks nothing", async ({
  page,
}) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const url = await urlBar(page).innerText();
  await editUrl(page);
  expect(await menuItems(page, "Create pet")).not.toContain("Discard changes");
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });

  await treeMenu(page, "Create pet", "Discard changes");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "List pets").locator(".dot")).toHaveCount(0);
  await expect(urlBar(page)).toHaveText(url);
});

test("Discard changes sits with Delete in each menu's last group, the danger items together", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page);
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();
  for (const label of ["List pets", "pets.http", "api"]) {
    const items = await menuItems(page, label);
    // The last two items, after the menu's last separator.
    expect(items.slice(-2)[0], label).toBe("Discard changes");
    expect(["Delete", "Move to Trash"], label).toContain(items.at(-1));
  }
});

test("a request tab's menu ends with Discard changes while the request has unsaved edits", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const url = await urlBar(page).innerText();
  const tabItems = async () => {
    await tab(page, "List pets").click({ button: "right" });
    const items = (await page.getByRole("menu").getByRole("menuitem").allInnerTexts()).map((s) => s.trim());
    return items;
  };
  expect(await tabItems()).not.toContain("Discard changes");
  await page.keyboard.press("Escape");

  await editUrl(page);
  await expect(treeItem(page, "List pets").locator(".dot")).toBeVisible();
  expect((await tabItems()).at(-1)).toBe("Discard changes");
  await page.getByRole("menuitem", { name: "Discard changes", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(urlBar(page)).toHaveText(url);
  await expect(treeItem(page, "List pets").locator(".dot")).toHaveCount(0);
  await expect(tab(page, "List pets")).toBeVisible();
});
