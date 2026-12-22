// Show all files (#285): one app setting, off by default, in Settings → General and on
// the Explorer's toolbar. While it's on, the Explorer also lists every other file in the
// workspace, muted with a generic icon. Selecting one works; activating an environment file
// opens the Environment editor on its folder, and activating any other file opens nothing.
// Search, Problems, Run and usages still see only Request files. Every Explorer row has
// Copy path and Copy relative path (the mock's workspace folder is /demo).
//
// The mock workspace (src/dev/mock.ts) has, besides its Request files, `.env`,
// `http-client.env.json` and `http-client.private.env.json` at its root,
// `api/check-status.js`, `api/deploy.sh` and `samples/request-form-data.json`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { clipboard, dialog, fileText, menuClick, mockState, openApp, searchBox, searchResults, showAllFiles, showAllFilesButton, showSettingsPage, treeItem, treeMenu } from "./helpers";

const tabs = (page: Page) => page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
/** The labels of the Explorer's top-level rows, in order. */
const rootRows = (page: Page) => page.locator('.sidebar [role="treeitem"][aria-level="1"] .label').allTextContents();
const labelColor = (row: Locator) => row.locator(".label").evaluate((el) => getComputedStyle(el).color);

async function generalSwitch(page: Page): Promise<Locator> {
  await page.keyboard.press("Meta+Comma");
  const general = await showSettingsPage(page, "General");
  return general.getByRole("switch", { name: "Show all files" });
}

test("Show all files is off by default, and the toolbar toggle and Settings → General stay in sync", async ({ page }) => {
  await openApp(page);
  await expect(showAllFilesButton(page)).toHaveAttribute("aria-pressed", "false");
  expect(await rootRows(page)).toEqual(["api", "samples"]);

  await showAllFiles(page);
  await expect.poll(async () => (await mockState(page, "settings")).showAllFiles).toBe(true);
  expect(await rootRows(page)).toEqual(["api", "samples", ".env", "http-client.env.json", "http-client.private.env.json"]);
  const toggle = await generalSwitch(page);
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  // Off from Settings: the toolbar follows, and the tree is back to what it was.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await mockState(page, "settings")).showAllFiles).toBe(false);
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
  await expect(showAllFilesButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(treeItem(page, ".env")).toHaveCount(0);
  expect(await rootRows(page)).toEqual(["api", "samples"]);

  // On from Settings: the toolbar follows.
  await (await generalSwitch(page)).click();
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
  await expect(showAllFilesButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(treeItem(page, ".env")).toBeVisible();
});

test("other files are listed in their folders, muted, with a generic file icon", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "samples").click();
  for (const name of ["check-status.js", "request-form-data.json", "pets.http", "jetbrains.http"]) await expect(treeItem(page, name)).toBeVisible();

  const other = treeItem(page, "check-status.js");
  expect(await labelColor(other)).not.toBe(await labelColor(treeItem(page, "pets.http")));
  // Not a Request file's row: no chevron to expand, no New request button.
  await expect(other).not.toHaveAttribute("aria-expanded");
  await expect(other.getByRole("button", { name: "New request in this file" })).toHaveCount(0);
});

test("clicking an other file selects it; double-click and Enter open no tab", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  const env = treeItem(page, ".env");

  await env.click();
  await expect(env).toHaveAttribute("aria-selected", "true");
  await expect(env).toBeFocused();
  await env.dblclick();
  await page.keyboard.press("Enter");
  await expect(tabs(page)).toHaveCount(0);
  await expect(env).toHaveAttribute("aria-selected", "true");

  // Selecting a request takes the selection back.
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "List pets").click();
  await expect(env).toHaveAttribute("aria-selected", "false");
  await expect(tabs(page)).toHaveCount(1);
  await expect(treeItem(page, "List pets")).toHaveAttribute("aria-selected", "true");
});

test("keyboard navigation and type-ahead reach other files", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "samples").focus();

  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, ".env")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, "http-client.env.json")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(treeItem(page, ".env")).toBeFocused();

  // Type-ahead: the next row whose name starts with what was typed.
  await page.keyboard.type("http-client.p");
  await expect(treeItem(page, "http-client.private.env.json")).toBeFocused();
  await page.waitForTimeout(800);
  await page.keyboard.type("a");
  await expect(treeItem(page, "api")).toBeFocused();
  await expect(tabs(page)).toHaveCount(0);
});

test("when other files are left out of a large workspace, a muted note says so at the end of the tree", async ({ page }) => {
  const note = (p: Page) => p.locator(".sidebar .tree").getByText("Some files aren't shown");
  // `?otherFilesCap=4`: the mock lists at most four files beyond folders and Request files
  // (environment and other files), as the core caps them.
  await openApp(page, "?otherFilesCap=4");
  await expect(note(page)).toHaveCount(0);
  await showAllFilesButton(page).click();
  await expect(note(page)).toBeVisible();
  await expect(page.locator(".sidebar .tree > :last-child")).toHaveText("Some files aren't shown");
  expect(await note(page).evaluate((el) => getComputedStyle(el).color)).not.toBe(await labelColor(treeItem(page, "api")));
  // Past the fourth, `.env`, the environment files are left out; every Request file is listed.
  expect(await rootRows(page)).toEqual(["api", "samples", ".env"]);
  await treeItem(page, "api").click();
  await treeItem(page, "samples").click();
  for (const name of ["check-status.js", "pets.http", "request-form-data.json", "jetbrains.http"]) await expect(treeItem(page, name)).toBeVisible();

  await showAllFilesButton(page).click();
  await expect(treeItem(page, "check-status.js")).toHaveCount(0);
  await expect(note(page)).toHaveCount(0);

  // With every file listed, there's no note.
  await showAllFilesButton(page).click();
  await expect.poll(async () => (await mockState(page, "settings")).showAllFiles).toBe(true);
  await openApp(page);
  await expect(treeItem(page, ".env")).toBeVisible();
  await expect(note(page)).toHaveCount(0);
});

test("Search still lists only requests while Show all files is on", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await searchBox(page).fill("check-status");
  await expect(page.getByText("No requests match “check-status”.")).toBeVisible();
  await searchBox(page).fill("pets");
  await expect(searchResults(page).first()).toBeVisible();
  for (const text of await searchResults(page).allTextContents()) expect(text).toContain("pets.http");
});

test("an other file's menu offers Reveal and Open in default app, which open it in the OS", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "samples").click();
  const body = treeItem(page, "request-form-data.json");
  const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });

  await body.click({ button: "right" });
  await expect(menuItem("Reveal in Finder")).toBeVisible();
  await menuItem("Open in default app").click();
  await expect.poll(() => mockState(page, "openedInDefaultApp")).toEqual(["/demo/samples/request-form-data.json"]);

  await body.click({ button: "right" });
  await menuItem("Reveal in Finder").click();
  await expect.poll(() => mockState(page, "revealedPaths")).toEqual(["/demo/samples/request-form-data.json"]);
  await expect(tabs(page)).toHaveCount(0);
});

test("a file the system would run offers Reveal but not Open in default app", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();

  await treeItem(page, "deploy.sh").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Reveal in Finder", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Open in default app" })).toHaveCount(0);
});

test("an other file's and an environment file's menus hold only the file actions", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  const menuOf = async (name: string) => {
    await treeItem(page, name).click({ button: "right" });
    const items = await page.getByRole("menuitem").allTextContents();
    await page.keyboard.press("Escape");
    return items.map((t) => t.trim());
  };
  const fileActions = ["Rename…", "Reveal in Finder", "Copy path", "Copy relative path", "Move to Trash"];

  expect(await menuOf("check-status.js")).toEqual(["Open in default app", ...fileActions]);
  expect(await menuOf("deploy.sh")).toEqual(fileActions);
  expect(await menuOf("http-client.env.json")).toEqual(fileActions);
});

// #293: turning the switch off never leaves you on a row that's gone.
test("turning Show all files off with an other file selected selects its folder", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "check-status.js").click();
  await expect(treeItem(page, "check-status.js")).toHaveAttribute("aria-selected", "true");

  await showAllFilesButton(page).click();
  await expect(treeItem(page, "check-status.js")).toHaveCount(0);
  await expect(treeItem(page, "api")).toHaveAttribute("aria-selected", "true");
  // Focus Explorer goes back to the folder, not to a row that's gone.
  await page.keyboard.press("Meta+Shift+E");
  await expect(treeItem(page, "api")).toBeFocused();
});

test("turning Show all files off in Settings moves keyboard focus from an other file to its folder", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "samples").click();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, "jetbrains.http")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(treeItem(page, "request-form-data.json")).toBeFocused();

  await (await generalSwitch(page)).click();
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
  await expect(treeItem(page, "request-form-data.json")).toHaveCount(0);
  await expect(treeItem(page, "samples")).toBeFocused();
});

test("turning Show all files off with a root-level other file selected leaves nothing selected", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, ".env").click();
  await expect(treeItem(page, ".env")).toBeFocused();

  await showAllFilesButton(page).click();
  await expect(treeItem(page, ".env")).toHaveCount(0);
  await expect(page.locator('.sidebar [role="treeitem"][aria-selected="true"]')).toHaveCount(0);
  await page.keyboard.press("Meta+Shift+E");
  await expect(treeItem(page, "api")).toBeFocused();
});

test("turning Show all files off leaves a selected request alone", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "List pets").click();
  await expect(treeItem(page, "List pets")).toHaveAttribute("aria-selected", "true");

  await showAllFilesButton(page).click();
  await expect(treeItem(page, ".env")).toHaveCount(0);
  await expect(treeItem(page, "List pets")).toHaveAttribute("aria-selected", "true");
  await expect(treeItem(page, "api")).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Meta+Shift+E");
  await expect(treeItem(page, "List pets")).toBeFocused();
});

// #289: the environment files show the globe that environments have elsewhere (the top
// bar's environment control), and activating one opens the Environment editor on its folder.
const environmentsModal = (page: Page) => dialog(page, "Environments");
const envFolderPicker = (page: Page) => environmentsModal(page).getByRole("combobox", { name: "Folder" });
const iconOf = (where: Locator) => where.locator("svg").first().evaluate((el) => el.innerHTML);

test("environment files show the environments' globe icon", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  const globe = await iconOf(page.locator(".topbar .env"));
  for (const name of ["http-client.env.json", "http-client.private.env.json"]) expect(await iconOf(treeItem(page, name).locator(".ico"))).toBe(globe);
  expect(await iconOf(treeItem(page, ".env").locator(".ico"))).not.toBe(globe);
});

test("double-click or Enter on an environment file opens the Environment editor on its folder", async ({ page }) => {
  await openApp(page, "?folderEnvs=1");
  await showAllFiles(page);

  await treeItem(page, "http-client.env.json").dblclick();
  await expect(environmentsModal(page)).toBeVisible();
  await expect(envFolderPicker(page)).toHaveText("Workspace root");
  await page.keyboard.press("Escape");
  await expect(environmentsModal(page)).toBeHidden();

  // api/ has its own pair of env files: the editor opens on api/.
  await treeItem(page, "api").click();
  await page.locator('[role="treeitem"][data-path="/demo/api/http-client.private.env.json"]').focus();
  await page.keyboard.press("Enter");
  await expect(environmentsModal(page)).toBeVisible();
  await expect(envFolderPicker(page)).toHaveText("api/");
  await expect(tabs(page)).toHaveCount(0);
});

// #291: Rename, move by drag and Move to Trash work on other files as on Request files.
// A File line that reads the file is left as written, and Problems reports it missing.
const problemsGroup = (page: Page, file: string) => page.getByRole("region", { name: "Problems" }).getByRole("group", { name: file });
/** samples/jetbrains.http's File line that reads samples/request-form-data.json, as a Problems entry. */
const formDataMissing = (page: Page) => problemsGroup(page, "samples/jetbrains.http").getByRole("listitem").filter({ hasText: "./request-form-data.json" });
const JETBRAINS = "/demo/samples/jetbrains.http";

test("renaming an other file leaves the File line that reads it as written, and Problems reports it missing", async ({ page }) => {
  // `?problems=1`: problems/upload.http's missing body file is listed once Problems has looked.
  await openApp(page, "?problems=1");
  await showAllFiles(page);
  await treeItem(page, "samples").click();
  await menuClick(page, "toggle-problems");
  await expect(problemsGroup(page, "problems/upload.http")).toBeVisible();
  await expect(formDataMissing(page)).toHaveCount(0);
  const before = await fileText(page, JETBRAINS);

  // The same validation as a Request file's name.
  await treeMenu(page, "request-form-data.json", "Rename…");
  await dialog(page, "Rename").getByRole("textbox").fill("bad/name.json");
  await page.keyboard.press("Enter");
  await expect(page.locator(".toast", { hasText: "Names can't contain /" })).toBeVisible();
  await expect(treeItem(page, "request-form-data.json")).toBeVisible();

  await treeMenu(page, "request-form-data.json", "Rename…");
  await dialog(page, "Rename").getByRole("textbox").fill("form.json");
  await page.keyboard.press("Enter");
  await expect(treeItem(page, "form.json")).toBeVisible();
  await expect(treeItem(page, "request-form-data.json")).toHaveCount(0);

  expect(await fileText(page, JETBRAINS)).toBe(before);
  await expect(formDataMissing(page)).toContainText("Line");
});

test("dragging an other file onto a folder moves it there", async ({ page }) => {
  // `?problems=1`: problems/upload.http's missing body file is listed once Problems has looked.
  await openApp(page, "?problems=1");
  await showAllFiles(page);
  await treeItem(page, "samples").click();
  await menuClick(page, "toggle-problems");
  await expect(problemsGroup(page, "problems/upload.http")).toBeVisible();
  await expect(formDataMissing(page)).toHaveCount(0);
  const before = await fileText(page, JETBRAINS);

  await treeItem(page, "request-form-data.json").dragTo(treeItem(page, "api"));
  await expect(page.locator('.sidebar [data-path="/demo/samples/request-form-data.json"]')).toHaveCount(0);
  await treeItem(page, "api").click();
  await expect(page.locator('.sidebar [data-path="/demo/api/request-form-data.json"]')).toBeVisible();

  expect(await fileText(page, JETBRAINS)).toBe(before);
  await expect(formDataMissing(page)).toContainText("Line");
});

test("Move to Trash removes an other file after one confirmation", async ({ page }) => {
  // `?problems=1`: problems/upload.http's missing body file is listed once Problems has looked.
  await openApp(page, "?problems=1");
  await showAllFiles(page);
  await treeItem(page, "samples").click();
  await menuClick(page, "toggle-problems");
  await expect(problemsGroup(page, "problems/upload.http")).toBeVisible();
  await expect(formDataMissing(page)).toHaveCount(0);
  const before = await fileText(page, JETBRAINS);

  await treeMenu(page, "request-form-data.json", "Move to Trash");
  await dialog(page, "Move to Trash").getByRole("button", { name: "Move to Trash" }).click();
  await expect(treeItem(page, "request-form-data.json")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(await fileText(page, JETBRAINS)).toBe(before);
  await expect(formDataMissing(page)).toContainText("Line");
});

// #287: Copy path and Copy relative path on every Explorer row.
test("Copy path and Copy relative path on a folder", async ({ page }) => {
  await openApp(page);

  await treeMenu(page, "api", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api");

  await treeMenu(page, "api", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api");
});

test("Copy path and Copy relative path on a Request file", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();

  await treeMenu(page, "pets.http", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api/pets.http");

  await treeMenu(page, "pets.http", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api/pets.http");
});

// #422: on a row of a selection of several rows, the copy items copy the selection's
// paths, one per line, in Explorer order, a request standing for its file, each once.
test("Copy path and Copy relative path on a mixed selection copy every selected row's path", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "samples").click({ modifiers: ["Meta"] });
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await treeItem(page, "List pets").click({ modifiers: ["Meta"] });
  await treeItem(page, "api").click({ modifiers: ["Meta"] });

  await treeMenu(page, "List pets", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api\n/demo/api/pets.http\n/demo/samples");

  await treeMenu(page, "samples", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api\napi/pets.http\nsamples");
});

// A plain click selects an other file; ⌘-click on another adds it to that selection.
test("Copy path on two other files picked by a click and a ⌘-click copies both paths", async ({ page }) => {
  await openApp(page);
  await showAllFiles(page);
  await treeItem(page, "api").click();
  await treeItem(page, "check-status.js").click();
  await treeItem(page, "deploy.sh").click({ modifiers: ["Meta"] });
  await expect(treeItem(page, "check-status.js")).toHaveAttribute("aria-selected", "true");

  await treeMenu(page, "deploy.sh", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api/check-status.js\n/demo/api/deploy.sh");
  await expect(page.locator(".toast")).toHaveCount(0);
});

test("a request row's copy items copy its file's path", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();

  await treeMenu(page, "List pets", "Copy path");
  await expect.poll(() => clipboard(page)).toBe("/demo/api/pets.http");

  await treeMenu(page, "List pets", "Copy relative path");
  await expect.poll(() => clipboard(page)).toBe("api/pets.http");
});
