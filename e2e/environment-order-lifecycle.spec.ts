// #380: the Environment order through the Environments dialog's add, rename,
// duplicate and delete (all pending until Save), and names missing from the files.
// `?moreEnvs=1`: the root's files define `local`, `staging` and `prod`, in that order.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, treeItem } from "./helpers";

const environments = (page: Page) => dialog(page, "Environments");
const rows = (page: Page) => environments(page).locator("aside .list .env");
const row = (page: Page, name: string) => rows(page).filter({ has: page.locator(".ellipsis", { hasText: new RegExp(`^${name}$`) }) });
const rowNames = (page: Page) => rows(page).locator(".ellipsis");
const head = (page: Page) => environments(page).locator(".main-head");
const control = (page: Page) => page.getByRole("combobox", { name: "Active environment" });
const pickerOptions = (page: Page) => page.getByRole("listbox", { name: "Active environment" }).getByRole("option");
const savedOrder = async (page: Page) => (await mockState(page, "settings")).envOrder?.["/demo"];

async function openEnvironments(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await expect(environments(page)).toBeVisible();
}

async function save(page: Page) {
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}

async function pickerNames(page: Page): Promise<string[]> {
  await control(page).click();
  const names = await pickerOptions(page).allTextContents();
  await page.keyboard.press("Escape");
  return names;
}

async function answerPrompt(page: Page, title: string, text: string) {
  await page.getByRole("dialog", { name: title }).getByRole("textbox").fill(text);
  await page.keyboard.press("Enter");
}

async function addEnvironment(page: Page, name: string) {
  await environments(page).getByRole("button", { name: "New environment" }).click();
  await answerPrompt(page, "New environment", name);
}

/** Moves `name` to the top of the sidebar with Alt+↑. */
async function moveToTop(page: Page, name: string) {
  await row(page, name).click();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+ArrowUp");
}

test("a new environment goes at the end of the order", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await moveToTop(page, "prod");
  await addEnvironment(page, "dev");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging", "dev"]);
  await save(page);
  expect(await savedOrder(page)).toEqual(["prod", "local", "staging", "dev"]);
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "local", "staging", "dev"]);
});

test("a renamed environment keeps its position", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await moveToTop(page, "prod");
  await row(page, "local").click();
  await head(page).getByRole("button", { name: "Rename" }).click();
  await answerPrompt(page, "Rename environment", "dev");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "dev", "staging"]);
  await save(page);
  expect(await savedOrder(page)).toEqual(["prod", "dev", "staging"]);
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "dev", "staging"]);
});

test("a duplicate goes right after the original", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await moveToTop(page, "prod");
  await row(page, "prod").click();
  await head(page).getByRole("button", { name: "Duplicate" }).click();
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "prod copy", "local", "staging"]);
  await save(page);
  expect(await savedOrder(page)).toEqual(["prod", "prod copy", "local", "staging"]);
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "prod copy", "local", "staging"]);
});

test("deleting an environment takes it out of the order, so a new one of that name goes at the end", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await moveToTop(page, "staging");
  await save(page);
  expect(await savedOrder(page)).toEqual(["staging", "local", "prod"]);

  await openEnvironments(page);
  await row(page, "staging").click();
  await head(page).getByRole("button", { name: "Delete" }).click();
  await dialog(page, "Delete environment").getByRole("button", { name: "Delete" }).click();
  await expect(rowNames(page)).toHaveText(["Shared variables", "local", "prod"]);
  await save(page);
  expect(await savedOrder(page)).toEqual(["local", "prod"]);

  await openEnvironments(page);
  await addEnvironment(page, "staging");
  await expect(rowNames(page)).toHaveText(["Shared variables", "local", "prod", "staging"]);
  await save(page);
  expect(await pickerNames(page)).toEqual(["No environment", "local", "prod", "staging"]);
});

test("a name in the order that's missing from the files isn't shown, is kept on Save, and regains its place when it reappears", async ({ page }) => {
  // The saved order names `qa`, which only api/'s files define with `?folderEnvs=1`.
  await openApp(page, "?moreEnvs=1");
  const settings = { ...(await mockState(page, "settings")), envOrder: { "/demo": ["prod", "qa", "local", "staging"] } };
  await page.evaluate((s) => sessionStorage.setItem("httpdesk-mock-settings", JSON.stringify(s)), settings);
  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "local", "staging"]);

  await openEnvironments(page);
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  await addEnvironment(page, "dev");
  await row(page, "local").click();
  await head(page).getByRole("button", { name: "Rename" }).click();
  await answerPrompt(page, "Rename environment", "local2");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local2", "staging", "dev"]);
  await save(page);
  expect(await savedOrder(page)).toEqual(["prod", "qa", "local2", "staging", "dev"]);

  // Another branch's files define `qa` again (and `local`, as the mock's files start over).
  await openApp(page, "?moreEnvs=1&folderEnvs=1");
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "qa", "staging", "local"]);
});

// One order for the workspace, edited from any folder. `?folderEnvs=1`: api/'s files define
// `local` (which the root's define too) and `qa`; with `?moreEnvs=1` the workspace's names
// are local, staging, prod, qa.
test.describe("across folders", () => {
  const folderPicker = (page: Page) => environments(page).getByRole("combobox", { name: "Folder" });
  async function showFolder(page: Page, label: string) {
    await folderPicker(page).click();
    await page.getByRole("listbox", { name: "Folder" }).getByRole("option", { name: label, exact: true }).click();
  }
  async function discardOnSwitch(page: Page, label: string) {
    await showFolder(page, label);
    await dialog(page, "Unsaved changes").getByRole("button", { name: "Discard" }).click();
    await expect(folderPicker(page)).toHaveText(label);
  }
  async function deleteEnvironment(page: Page, name: string) {
    await row(page, name).click();
    await head(page).getByRole("button", { name: "Delete" }).click();
    await dialog(page, "Delete environment").getByRole("button", { name: "Delete" }).click();
  }

  test("deleting a folder's environment another folder still defines keeps its place", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await showFolder(page, "api/");
    // api/ shows local, qa: moving qa up swaps their slots in the workspace order.
    await row(page, "qa").click();
    await page.keyboard.press("Alt+ArrowUp");
    await deleteEnvironment(page, "local");
    await save(page);
    expect(await savedOrder(page)).toEqual(["qa", "staging", "prod", "local"]);
    expect(await pickerNames(page)).toEqual(["No environment", "qa", "staging", "prod", "local"]);
  });

  test("renaming a folder's environment another folder still defines puts the new name right after it", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await showFolder(page, "api/");
    await row(page, "local").click();
    await head(page).getByRole("button", { name: "Rename" }).click();
    await answerPrompt(page, "Rename environment", "dev");
    await save(page);
    expect(await savedOrder(page)).toEqual(["local", "dev", "staging", "prod", "qa"]);
    expect(await pickerNames(page)).toEqual(["No environment", "local", "dev", "staging", "prod", "qa"]);
  });

  test("deleting the root's environment takes it out of the order though sub-folders' requests inherit it", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await deleteEnvironment(page, "staging");
    await save(page);
    expect(await savedOrder(page)).toEqual(["local", "prod", "qa"]);
  });

  test("discarding a folder's changes on switching folders takes a new environment out of the order again", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await addEnvironment(page, "dev");
    await discardOnSwitch(page, "api/");
    await row(page, "qa").click();
    await page.keyboard.press("Alt+ArrowUp");
    await save(page);
    expect(await savedOrder(page)).toEqual(["qa", "staging", "prod", "local"]);
  });

  test("discarding a folder's changes on switching folders puts a deleted environment back in its place", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await deleteEnvironment(page, "staging");
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "prod"]);
    await discardOnSwitch(page, "api/");
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "qa"]);
    await row(page, "qa").click();
    await page.keyboard.press("Alt+ArrowUp");
    await save(page);
    expect(await savedOrder(page)).toEqual(["qa", "staging", "prod", "local"]);
  });

  test("Discard undoes the order moves made in that folder, but keeps those made before showing it", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await moveToTop(page, "prod");
    await showFolder(page, "api/");
    await expect(folderPicker(page)).toHaveText("api/");
    await row(page, "qa").click();
    await page.keyboard.press("Alt+ArrowUp");
    await addEnvironment(page, "dev");
    await discardOnSwitch(page, "Workspace root");
    await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
    await save(page);
    expect(await savedOrder(page)).toEqual(["prod", "local", "staging", "qa"]);
  });
});
