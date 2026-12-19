// #377: the Environment order. In the Environments dialog, at the workspace root,
// Alt+↑ / Alt+↓ move the focused environment row; Save keeps the order as an app
// setting per workspace (never in the env files) and the top-bar picker follows it.
// `?moreEnvs=1`: the root's files define `local`, `staging` and `prod`, in that
// order; the mocked workspace (`/demo`) starts with `local` selected.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, treeItem, markProtected } from "./helpers";

const environments = (page: Page) => dialog(page, "Environments");
/** The sidebar's rows, Shared variables first. */
const rows = (page: Page) => environments(page).locator("aside .list .env");
const row = (page: Page, name: string) => rows(page).filter({ has: page.locator(".ellipsis", { hasText: new RegExp(`^${name}$`) }) });
const rowNames = (page: Page) => rows(page).locator(".ellipsis");
const saveButton = (page: Page) => environments(page).getByRole("button", { name: "Save", exact: true });
const control = (page: Page) => page.getByRole("combobox", { name: "Active environment" });
const pickerOptions = (page: Page) => page.getByRole("listbox", { name: "Active environment" }).getByRole("option");

async function openEnvironments(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await expect(environments(page)).toBeVisible();
}

async function save(page: Page) {
  await saveButton(page).click();
  await expect(environments(page)).toBeHidden();
}

/** The options of the top-bar picker, then closes it. */
async function pickerNames(page: Page): Promise<string[]> {
  await control(page).click();
  const names = await pickerOptions(page).allTextContents();
  await page.keyboard.press("Escape");
  return names;
}

/** Saved app settings as the next start reads them, with `patch` applied; then restarts. */
async function restartWithSettings(page: Page, patch: Record<string, unknown>) {
  const settings = { ...(await mockState(page, "settings")), ...patch };
  await page.evaluate((s) => sessionStorage.setItem("httpdesk-mock-settings", JSON.stringify(s)), settings);
  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
}

test("Alt+↑ / Alt+↓ move the focused row, focus stays on it, and Save keeps the order out of the env files", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  const filesBefore = await mockState(page, "envFiles");
  await openEnvironments(page);
  await expect(rowNames(page)).toHaveText(["Shared variables", "local", "staging", "prod"]);
  await expect(saveButton(page)).toBeDisabled();

  await row(page, "prod").click();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rowNames(page)).toHaveText(["Shared variables", "local", "prod", "staging"]);
  await expect(row(page, "prod")).toBeFocused();
  await expect(saveButton(page)).toBeEnabled();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  await expect(row(page, "prod")).toBeFocused();
  // Nothing moves above the shared variables, which stay pinned at the top.
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  await expect(row(page, "prod")).toBeFocused();

  // Nothing happens at the last row either.
  await row(page, "staging").click();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  // The shared variables can't be moved.
  await rows(page).first().focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);

  await save(page);
  expect((await mockState(page, "settings")).envOrder).toEqual({ "/demo": ["prod", "local", "staging"] });
  expect(await mockState(page, "envFiles")).toEqual(filesBefore);
  // The picker follows the order, and the selected environment stays selected.
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "local", "staging"]);
  await expect(control(page)).toHaveText("local");

  // It survives a restart.
  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "local", "staging"]);
  await openEnvironments(page);
  await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  await expect(saveButton(page)).toBeDisabled();
});

test("Cancel discards a move", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await row(page, "local").click();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(rowNames(page)).toHaveText(["Shared variables", "staging", "local", "prod"]);

  await environments(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
  await expect(environments(page)).toBeHidden();
  expect((await mockState(page, "settings")).envOrder).toEqual({});
  expect(await pickerNames(page)).toEqual(["No environment", "local", "staging", "prod"]);
  await openEnvironments(page);
  await expect(rowNames(page)).toHaveText(["Shared variables", "local", "staging", "prod"]);
});

test("the Protected shield and colour move with the environment", async ({ page }) => {
  await openApp(page, "?moreEnvs=1");
  await openEnvironments(page);
  await row(page, "prod").click();
  await markProtected(environments(page));
  await environments(page).getByRole("radio", { name: "Blue", exact: true }).click();
  await row(page, "prod").click();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(rows(page).nth(1)).toHaveText(/^\s*prod\s+1$/);
  await expect(rows(page).nth(1).getByRole("img", { name: "Protected" })).toBeVisible();
  await expect(rows(page).nth(1).locator(".env-icon")).toHaveCSS("color", "rgb(91, 157, 255)");
  await save(page);
  expect((await mockState(page, "settings")).environmentSettings["/demo"]).toEqual({ prod: { production: true, color: "blue" } });
  expect(await pickerNames(page)).toEqual(["No environment", "prod", "local", "staging"]);
  await control(page).click();
  await expect(pickerOptions(page).nth(1).getByRole("img", { name: "Protected" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("environments the order doesn't include come after it in first-found order, and other workspaces' orders are kept", async ({ page }) => {
  // `?folderEnvs=1`: api/ also defines `qa`. The saved order names `gone`, which no file defines.
  await openApp(page, "?moreEnvs=1&folderEnvs=1");
  await restartWithSettings(page, { envOrder: { "/elsewhere": ["b", "a"], "/demo": ["staging", "gone"] } });
  expect(await pickerNames(page)).toEqual(["No environment", "staging", "local", "prod", "qa"]);

  await openEnvironments(page);
  await expect(rowNames(page)).toHaveText(["Shared variables", "staging", "local", "prod"]);
  await row(page, "prod").click();
  await page.keyboard.press("Alt+ArrowUp");
  await save(page);
  // Saving keeps the missing `gone` in its place and leaves the other workspace's order alone.
  expect((await mockState(page, "settings")).envOrder).toEqual({ "/elsewhere": ["b", "a"], "/demo": ["staging", "gone", "prod", "local", "qa"] });
  expect(await pickerNames(page)).toEqual(["No environment", "staging", "prod", "local", "qa"]);
});

// #378: drag to reorder. Any part of an environment row can be grabbed; a line shows where it
// will drop (above the row's upper half, below its lower half). Shared variables stay pinned.
test.describe("drag to reorder", () => {
  /** Drops `name` on the upper (`before`) or lower (`after`) half of the row of `target`. */
  async function drag(page: Page, name: string, target: string, where: "before" | "after") {
    const box = (await row(page, target).boundingBox())!;
    await row(page, name).dragTo(row(page, target), { targetPosition: { x: box.width / 2, y: where === "before" ? 3 : box.height - 3 } });
  }

  test("dropping a row between two others moves it there; Save keeps it out of the env files and the picker follows", async ({ page }) => {
    await openApp(page, "?moreEnvs=1");
    const filesBefore = await mockState(page, "envFiles");
    await openEnvironments(page);
    await expect(saveButton(page)).toBeDisabled();

    await drag(page, "prod", "staging", "before");
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "prod", "staging"]);
    await expect(saveButton(page)).toBeEnabled();
    await drag(page, "local", "staging", "after");
    await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "staging", "local"]);

    await save(page);
    expect((await mockState(page, "settings")).envOrder).toEqual({ "/demo": ["prod", "staging", "local"] });
    expect(await mockState(page, "envFiles")).toEqual(filesBefore);
    expect(await pickerNames(page)).toEqual(["No environment", "prod", "staging", "local"]);
    await expect(control(page)).toHaveText("local");
  });

  test("a line shows where the row will drop while dragging", async ({ page }) => {
    await openApp(page, "?moreEnvs=1");
    await openEnvironments(page);
    const line = (name: string, where: "before" | "after") => row(page, name).and(environments(page).locator(`.drop-${where}`));
    await expect(environments(page).locator(".drop-before, .drop-after")).toHaveCount(0);

    // Grabbed by its name, not a grip: any part of the row drags.
    await row(page, "prod").locator(".ellipsis").hover();
    await page.mouse.down();
    const box = (await row(page, "local").boundingBox())!;
    await row(page, "local").hover({ position: { x: box.width / 2, y: box.height - 3 } });
    await expect(line("local", "after")).toBeVisible();
    await expect(environments(page).locator(".drop-before, .drop-after")).toHaveCount(1);
    await row(page, "local").hover({ position: { x: box.width / 2, y: 3 } });
    await expect(line("local", "before")).toBeVisible();
    await expect(environments(page).locator(".drop-before, .drop-after")).toHaveCount(1);
    await page.mouse.up();
    await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
    // The line goes once the row is dropped.
    await expect(environments(page).locator(".drop-before, .drop-after")).toHaveCount(0);
  });

  test("Shared variables can't be dragged, and nothing drops above them", async ({ page }) => {
    await openApp(page, "?moreEnvs=1");
    await openEnvironments(page);
    const shared = rows(page).first();
    await expect(shared).not.toHaveAttribute("draggable", "true");
    await shared.dragTo(row(page, "staging"));
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "staging", "prod"]);

    await row(page, "prod").dragTo(shared, { targetPosition: { x: 10, y: 2 } });
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "staging", "prod"]);
    await expect(saveButton(page)).toBeDisabled();
    // The highest a row can go is right below them.
    await drag(page, "prod", "local", "before");
    await expect(rowNames(page)).toHaveText(["Shared variables", "prod", "local", "staging"]);
  });

  test("Cancel discards a drag", async ({ page }) => {
    await openApp(page, "?moreEnvs=1");
    await openEnvironments(page);
    await drag(page, "local", "prod", "after");
    await expect(rowNames(page)).toHaveText(["Shared variables", "staging", "prod", "local"]);
    await expect(saveButton(page)).toBeEnabled();

    await environments(page).getByRole("button", { name: "Cancel" }).click();
    await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
    await expect(environments(page)).toBeHidden();
    expect((await mockState(page, "settings")).envOrder).toEqual({});
    expect(await pickerNames(page)).toEqual(["No environment", "local", "staging", "prod"]);
    await openEnvironments(page);
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "staging", "prod"]);
  });
});

// #381: one order per workspace, used by every folder. `?folderEnvs=1`: api/ has env files
// of its own defining `local` and `qa`, so with `?moreEnvs=1` the workspace's names are
// local, staging, prod (the root's) and qa (api/'s).
test.describe("in a sub-folder", () => {
  const folderPicker = (page: Page) => environments(page).getByRole("combobox", { name: "Folder" });
  async function showFolder(page: Page, label: string) {
    await folderPicker(page).click();
    await page.getByRole("listbox", { name: "Folder" }).getByRole("option", { name: label, exact: true }).click();
    await expect(folderPicker(page)).toHaveText(label);
  }

  test("the sidebar lists the folder's environments in the workspace's order", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await restartWithSettings(page, { envOrder: { "/demo": ["qa", "prod", "staging", "local"] } });
    await openEnvironments(page);
    await showFolder(page, "api/");
    await expect(rowNames(page)).toHaveText(["Shared variables", "qa", "local"]);
  });

  test("a move there rearranges only its names in the one workspace order, and the picker follows after Save", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    const filesBefore = { root: await mockState(page, "envFiles"), folders: await mockState(page, "folderPairs") };
    await openEnvironments(page);
    await showFolder(page, "api/");
    await expect(rowNames(page)).toHaveText(["Shared variables", "local", "qa"]);

    await row(page, "qa").click();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(rowNames(page)).toHaveText(["Shared variables", "qa", "local"]);
    await expect(row(page, "qa")).toBeFocused();
    await expect(saveButton(page)).toBeEnabled();
    // Nothing moves past either end of the folder's list.
    await page.keyboard.press("Alt+ArrowUp");
    await expect(rowNames(page)).toHaveText(["Shared variables", "qa", "local"]);

    // The order is the workspace's: the root's sidebar shows the move too (staging and prod,
    // which api/ doesn't show, keep their places), and showing another folder doesn't lose it.
    await showFolder(page, "Workspace root");
    await expect(rowNames(page)).toHaveText(["Shared variables", "staging", "prod", "local"]);

    await save(page);
    expect((await mockState(page, "settings")).envOrder).toEqual({ "/demo": ["qa", "staging", "prod", "local"] });
    expect({ root: await mockState(page, "envFiles"), folders: await mockState(page, "folderPairs") }).toEqual(filesBefore);
    expect(await pickerNames(page)).toEqual(["No environment", "qa", "staging", "prod", "local"]);
  });

  test("a drag there moves within the workspace order too", async ({ page }) => {
    await openApp(page, "?moreEnvs=1&folderEnvs=1");
    await openEnvironments(page);
    await showFolder(page, "api/");
    const box = (await row(page, "local").boundingBox())!;
    await row(page, "qa").dragTo(row(page, "local"), { targetPosition: { x: box.width / 2, y: 3 } });
    await expect(rowNames(page)).toHaveText(["Shared variables", "qa", "local"]);
    await save(page);
    expect((await mockState(page, "settings")).envOrder).toEqual({ "/demo": ["qa", "staging", "prod", "local"] });
  });
});
