// Save on the Explorer selection (#424): in a selection of several rows, folder,
// Request file and request menus offer Save, which saves every unsaved Request file
// the selection covers. Greyed out with nothing to save; environment-file and
// other-file menus don't offer it. Outside such a selection, menus are as before.
import { expect, test, type Page } from "@playwright/test";
import { openApp, openRequest, showAllFiles, treeItem, treeMenu, urlBar } from "./helpers";

/** Whether row `label`'s menu offers Save, and whether it's greyed out. */
async function saveItem(page: Page, label: string): Promise<"absent" | "enabled" | "disabled"> {
  await treeItem(page, label).first().click({ button: "right" });
  const save = page.getByRole("menuitem", { name: "Save", exact: true });
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  const state = (await save.count()) === 0 ? "absent" : (await save.isDisabled()) ? "disabled" : "enabled";
  await page.keyboard.press("Escape");
  return state;
}

async function editUrl(page: Page) {
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
}

test("in a selection of several rows, folder, Request file and request menus offer Save, greyed out with nothing to save; environment-file and other-file menus don't", async ({
  page,
}) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "pets.http").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await treeItem(page, "http-client.env.json").click({ modifiers: ["Meta"] });
  await treeItem(page, "deploy.sh").click({ modifiers: ["Meta"] });

  for (const label of ["samples", "pets.http", "Create pet"]) expect(await saveItem(page, label), label).toBe("disabled");
  for (const label of ["http-client.env.json", "deploy.sh"]) expect(await saveItem(page, label), label).toBe("absent");
});

test("Save on a selection saves the unsaved files it covers, from a folder, a file or a request", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page);
  await expect(treeItem(page, "pets.http").locator(".dot")).toBeVisible();
  // With the edited List pets: pets.http is the one unsaved file the selection covers.
  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });

  for (const label of ["samples", "Create pet"]) expect(await saveItem(page, label), label).toBe("enabled");
  await treeMenu(page, "samples", "Save");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(treeItem(page, "pets.http").locator(".dot")).toHaveCount(0);
  expect(await saveItem(page, "Create pet")).toBe("disabled");
});

test("outside a selection of several rows, only a Request file's menu has Save, for that file", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page);
  await expect(treeItem(page, "pets.http").locator(".dot")).toBeVisible();

  // The only selected row (List pets), and rows outside the selection.
  expect(await saveItem(page, "List pets")).toBe("absent");
  expect(await saveItem(page, "Create pet")).toBe("absent");
  expect(await saveItem(page, "api")).toBe("absent");
  expect(await saveItem(page, "pets.http")).toBe("enabled");
});
