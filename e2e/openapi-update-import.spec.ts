// #397: Update import in the Import wizard (ADR-0019). Choosing an Output directory that
// already holds an OpenAPI import switches the wizard to update mode: last time's
// operations are picked again, new ones are marked, a review step shows what the update
// will do before anything is written, and Replace stays available. What an update does
// to each request is the core's (crates/httpdesk-core/tests/openapi_update.rs); the mock
// here holds an import in /demo/swagger-petstore (`?openapiImport=1`) whose pet.http has
// listPets, createPet (edited by the user) and findPetsByStatus (gone from the spec).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, fileText, importOpenApiButton, importSummaryShown, mockState, openApp, treeItem, urlBar } from "./helpers";

const IMPORT_DIR = "/demo/swagger-petstore";

/** Opens the importer and loads the mock's specification, up to the operations. */
async function loadSpec(page: Page, query: string): Promise<Locator> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByPlaceholder("Choose a folder")).toBeVisible();
  // Its dry run for the summary is done; what a test checks is asked for after it.
  await importSummaryShown(page, importer);
  return importer;
}

const operation = (importer: Locator, path: string, method: string) =>
  importer.getByRole("checkbox", { name: new RegExp(`^${method} ${path.replace(/[{}/]/g, "\\$&")} `) });

/** How the mock was asked to generate, in order: the mode, and whether it was a dry run. */
const calls = async (page: Page) => (await mockState(page, "openapiCalls")).map((c) => `${c.mode}${c.dryRun ? " (dry run)" : ""}`);

test("a folder with no import generates as before", async ({ page }) => {
  const importer = await loadSpec(page, "");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  await expect(importer.getByRole("button", { name: "Update import" })).toHaveCount(0);
  await expect(importer.getByText("New", { exact: true })).toHaveCount(0);
});

test("an Output directory holding an import switches to update mode, with last time's operations picked and new ones marked", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");

  // The default Output directory is the import's folder.
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue(IMPORT_DIR);
  await expect(importer.getByRole("button", { name: "Update import" })).toBeVisible();
  await expect(importer.getByRole("button", { name: "Replace" })).toBeVisible();
  await expect(importer.getByRole("button", { name: /^Generate/ })).toHaveCount(0);

  // Picked last time; left unpicked last time; new to the spec.
  await expect(operation(importer, "/pets", "GET")).toBeChecked();
  await expect(operation(importer, "/pets", "POST")).toBeChecked();
  await expect(operation(importer, "/pets/{petId}", "GET")).not.toBeChecked();
  await expect(operation(importer, "/pets/{petId}", "DELETE")).not.toBeChecked();
  const added = operation(importer, "/store/inventory", "GET");
  await expect(added).toBeChecked();
  await expect(importer.getByText("New", { exact: true })).toHaveCount(1);
  await expect(importer.locator(".op", { hasText: "/store/inventory" }).getByText("New", { exact: true })).toBeVisible();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();

  // The same spec: nothing to warn about.
  await expect(importer.getByText(/holds an OpenAPI import of/)).toHaveCount(0);

  // Another folder: a new import again, with every operation picked.
  await importer.getByPlaceholder("Choose a folder").fill("/demo/elsewhere");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  await expect(importer.getByText("New", { exact: true })).toHaveCount(0);
});

test("the review step shows what the update will do, and nothing is written until it is confirmed", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  const before = await fileText(page, `${IMPORT_DIR}/pet.http`);

  await importer.getByRole("button", { name: "Update import" }).click();

  const review = importer.getByRole("region", { name: "Review update" });
  await expect(review.getByText("Updated")).toBeVisible();
  await expect(review.locator(".count", { hasText: "Updated" })).toContainText("0");
  await expect(review.locator(".count", { hasText: "Added" })).toContainText("1");
  await expect(review.locator(".count", { hasText: "Removed" })).toContainText("1");
  await expect(review.locator(".count", { hasText: "Kept as yours" })).toContainText("1");
  // #399: what both the user and the spec changed is counted, and kept as the user's.
  await expect(review.locator(".count", { hasText: "Conflicts" })).toContainText("1");
  await expect(review.getByText("Header `Accept`: value")).toBeVisible();
  await expect(review.getByRole("group", { name: "createPet: Header `Accept`: value" }).getByRole("radio", { name: "Keep mine" })).toBeChecked();
  await expect(review.getByText("getInventory")).toBeVisible();
  await expect(review.getByText("findPetsByStatus")).toBeVisible();
  await expect(review.getByText("createPet").first()).toBeVisible();
  // Environment additions.
  await expect(review.getByText("staging")).toBeVisible();
  await expect(review.getByText("baseUrl")).toBeVisible();

  // Only the plan was asked for.
  expect(await calls(page)).toEqual(["update (dry run)"]);
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);

  // Back changes nothing either, and the selection is as it was.
  await importer.getByRole("button", { name: "Back" }).click();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
});

test("an update adds and removes operations, and an open tab of an updated file shows the new contents", async ({ page }) => {
  await openApp(page, "?openapiImport=1");
  // A request of the import is open in a tab.
  await treeItem(page, "swagger-petstore").click();
  await treeItem(page, "pet.http").click();
  await expect(treeItem(page, "Finds pets by status")).toBeVisible();
  await treeItem(page, "List all pets").dblclick();

  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await importSummaryShown(page, importer);
  await importer.getByRole("button", { name: "Update import" }).click();
  await expect(importer.getByRole("region", { name: "Review update" })).toBeVisible();
  await importer.getByRole("button", { name: "Update import" }).click();

  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["update (dry run)", "update"]);
  await expect(page.getByText("Import updated: 1 added, 1 removed, 1 kept as yours.")).toBeVisible();
  // The file in the Explorer, read again: the new operation's request is there, the removed one gone.
  await expect(treeItem(page, "Returns pet inventories")).toBeVisible();
  await expect(treeItem(page, "Finds pets by status")).toHaveCount(0);
  await expect(treeItem(page, "List all pets")).toBeVisible();
  const text = await fileText(page, `${IMPORT_DIR}/pet.http`);
  expect(text).toContain("# @name getInventory");
  expect(text).not.toContain("findPetsByStatus");
  expect(text).toContain("X-Mine: 1");
});

test("a specification with another title warns and suggests another folder, without blocking", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=other");

  await expect(importer.getByText("This folder holds an OpenAPI import of “Other API”, and the loaded specification is “Swagger Petstore”. Choose another folder to keep them apart.")).toBeVisible();
  const update = importer.getByRole("button", { name: "Update import" });
  await expect(update).toBeEnabled();
  await update.click();
  await expect(importer.getByRole("region", { name: "Review update" })).toBeVisible();
});

test("Replace is the secondary action: it asks before overwriting, then generates anew", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");

  await importer.getByRole("button", { name: "Replace" }).click();
  const overwrite = dialog(page, "Overwrite existing files?");
  await expect(overwrite).toBeVisible();
  await overwrite.getByRole("button", { name: "Overwrite" }).click();

  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["generate (dry run)", "generate"]);
  const text = await fileText(page, `${IMPORT_DIR}/pet.http`);
  expect(text).not.toContain("X-Mine: 1");
});

// #402: the review step lets the user decide. `?openapiImport=review` adds to the import
// above a second conflict, a request the user edited whose operation is gone from the
// spec (findPetsByTag), and a server URL the spec changed (production's).
test("the review step shows each conflict side by side and every removal, and defaults to keeping what is yours", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });

  const accept = review.getByRole("group", { name: "createPet: Header `Accept`: value" });
  await expect(accept.getByText("text/plain", { exact: true })).toBeVisible();
  await expect(accept.getByText("application/json", { exact: true })).toBeVisible();
  await expect(accept.getByRole("radio", { name: "Keep mine" })).toBeChecked();
  await expect(accept.getByRole("radio", { name: "Take spec's" })).not.toBeChecked();
  const body = review.getByRole("group", { name: "createPet: Body" });
  await expect(body.getByRole("radio", { name: "Keep mine" })).toBeChecked();

  // Every removal is listed: the unedited one as removed, the edited one with Remove anyway, off.
  await expect(review.getByRole("list", { name: "Removed" })).toContainText("findPetsByStatus");
  const edited = review.getByRole("listitem").filter({ hasText: "findPetsByTag" });
  await expect(edited.getByRole("checkbox", { name: "Remove anyway" })).not.toBeChecked();
  await expect(review.getByRole("checkbox", { name: "Remove anyway" })).toHaveCount(1);

  // The changed server URL, with its checkbox off.
  const server = review.getByRole("checkbox", { name: "Update baseUrl in production" });
  await expect(server).not.toBeChecked();
  await expect(review.getByText("https://api.petstore.example.com/v1")).toBeVisible();
  await expect(review.getByText("https://petstore.example.com/v1", { exact: true })).toBeVisible();

  await expect(review.locator(".count", { hasText: "Removed" })).toContainText("1");
  await expect(review.locator(".count", { hasText: "Kept as yours" })).toContainText("2");
});

test("the choices made in the review step go to the update, one conflict at a time", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });

  const accept = review.getByRole("group", { name: "createPet: Header `Accept`: value" });
  await accept.getByRole("radio", { name: "Take spec's" }).click();
  await expect(accept.getByRole("radio", { name: "Take spec's" })).toBeChecked();
  await expect(accept.getByRole("radio", { name: "Keep mine" })).not.toBeChecked();
  // The other conflict is still the user's.
  await expect(review.getByRole("group", { name: "createPet: Body" }).getByRole("radio", { name: "Keep mine" })).toBeChecked();
  await review.getByRole("checkbox", { name: "Remove anyway" }).click();
  await review.getByRole("checkbox", { name: "Update baseUrl in production" }).click();
  await expect(review.locator(".count", { hasText: "Removed" })).toContainText("2");
  await expect(review.locator(".count", { hasText: "Kept as yours" })).toContainText("1");

  await importer.getByRole("button", { name: "Update import" }).click();

  await expect(importer).toBeHidden();
  const sent = (await mockState(page, "openapiCalls")).map((c) => c.choices);
  expect(sent.at(-1)).toEqual({ takeSpec: ["createPet/header:Accept/value"], removeAnyway: ["findPetsByTag"], serverUrls: ["production"] });
  const text = await fileText(page, `${IMPORT_DIR}/pet.http`);
  expect(text).not.toContain("findPetsByTag");
  expect(text).not.toContain("findPetsByStatus");
});

test("an update confirmed without choices keeps everything that is yours", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  await importer.getByRole("button", { name: "Update import" }).click();

  await expect(importer).toBeHidden();
  const sent = (await mockState(page, "openapiCalls")).map((c) => c.choices);
  expect(sent.at(-1)).toEqual({ takeSpec: [], removeAnyway: [], serverUrls: [] });
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toContain("# @name findPetsByTag");
});

test("cancelling the review step writes nothing, whatever was chosen", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  const before = await fileText(page, `${IMPORT_DIR}/pet.http`);
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });
  await review.getByRole("group", { name: "createPet: Header `Accept`: value" }).getByRole("radio", { name: "Take spec's" }).click();
  await review.getByRole("checkbox", { name: "Remove anyway" }).click();
  await review.getByRole("checkbox", { name: "Update baseUrl in production" }).click();

  await importer.getByRole("button", { name: "Cancel" }).click();

  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["update (dry run)"]);
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
});

test("in update mode a changed grouping leaves only Replace, which applies it (story 82)", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  const grouping = importer.getByRole("radiogroup", { name: "Organize files by" });
  const update = importer.getByRole("button", { name: "Update import" });

  // The import's grouping, and Update import keeps it.
  await expect(grouping.getByRole("radio", { name: "Tag" })).toBeChecked();
  await expect(update).toBeEnabled();
  await expect(importer.getByText("Fixed for an import. Replace is how to change it.")).toBeVisible();

  // Another grouping: only Replace can write it.
  await grouping.getByRole("radio", { name: "Path" }).click();
  await expect(update).toBeDisabled();
  await expect(importer.getByText("Update import keeps the import's grouping; Replace applies this one.")).toBeVisible();
  // The other options stay open: their effect is merged like a spec change.
  await expect(importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio").first()).toBeEnabled();

  await importer.getByRole("button", { name: "Replace" }).click();
  await dialog(page, "Overwrite existing files?").getByRole("button", { name: "Overwrite" }).click();
  await expect(importer).toBeHidden();
  // The write, the last call, is grouped by path.
  expect(await calls(page)).toContain("generate");
  expect((await mockState(page, "openapiOptions")).at(-1)?.grouping).toBe("path");

});

test("a folder with no import is grouped as the user likes", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await importer.getByPlaceholder("Choose a folder").fill("/demo/elsewhere");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  const grouping = importer.getByRole("radiogroup", { name: "Organize files by" });
  for (const option of await grouping.getByRole("radio").all()) await expect(option).toBeEnabled();
  await expect(importer.getByText("Fixed for an import. Replace is how to change it.")).toHaveCount(0);
});

// #400: Update import… on an import folder's context menu in the Explorer, the refusal
// while the import's files have unsaved edits, and a recorded source that can't be reached.
// The mock's import records its source as `openapi.yaml` in the workspace (/demo); with
// `?openapiImport=moved` it records `old/openapi.yaml`, which can't be loaded.

/** Right-clicks a row of the Explorer. */
async function contextMenu(page: Page, label: string): Promise<void> {
  await treeItem(page, label).click({ button: "right" });
}

test("Update import… is on the menu of a folder holding an import, and opens update mode with the spec loaded", async ({ page }) => {
  await openApp(page, "?openapiImport=1");

  // Not on a folder without one.
  await contextMenu(page, "api");
  await expect(page.getByRole("menuitem", { name: "New folder" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Update import…" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();

  const importer = dialog(page, "Import OpenAPI specification");
  // Loaded from the recorded source, into the import's folder, in update mode.
  await expect(importer.getByText("Swagger Petstore", { exact: true })).toBeVisible();
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue(IMPORT_DIR);
  await expect(importer.getByRole("button", { name: "Update import" })).toBeVisible();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  await importer.getByRole("button", { name: "Back" }).click();
  await expect(importer.getByPlaceholder("/path/to/openapi.yaml")).toHaveValue("/demo/openapi.yaml");
});

test("unsaved edits in the import's files refuse the update, listing them, and nothing is written", async ({ page }) => {
  await openApp(page, "?openapiImport=1");
  await treeItem(page, "swagger-petstore").click();
  await treeItem(page, "pet.http").click();
  await treeItem(page, "List all pets").dblclick();
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?limit=1");
  await expect(treeItem(page, "pet.http").getByRole("img", { name: "Unsaved changes" })).toBeVisible();
  const before = await fileText(page, `${IMPORT_DIR}/pet.http`);

  // From the Explorer: refused before the wizard opens.
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();
  await expect(page.locator(".toast", { hasText: "pet.http has unsaved edits. Save or revert these first." })).toBeVisible();
  await expect(dialog(page, "Import OpenAPI specification")).toHaveCount(0);

  // From the wizard: refused before the plan is asked for.
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await importSummaryShown(page, importer);
  await importer.getByRole("button", { name: "Update import" }).click();
  await expect(page.locator(".toast", { hasText: "pet.http has unsaved edits. Save or revert these first." }).first()).toBeVisible();
  await expect(importer.getByRole("region", { name: "Review update" })).toHaveCount(0);

  expect(await calls(page)).toEqual([]);
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
});

// The backend takes the Output directory relative to the workspace and without its
// trailing slash; the refusal goes by the folder it names, not by how it is typed.
for (const typed of [`${IMPORT_DIR}/`, "swagger-petstore", "/demo/api/../swagger-petstore"]) {
  test(`unsaved edits refuse the update with the Output directory typed as ${typed}`, async ({ page }) => {
    await openApp(page, "?openapiImport=1");
    await treeItem(page, "swagger-petstore").click();
    await treeItem(page, "pet.http").click();
    await treeItem(page, "List all pets").dblclick();
    await urlBar(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type("?limit=1");
    await expect(treeItem(page, "pet.http").getByRole("img", { name: "Unsaved changes" })).toBeVisible();
    const before = await fileText(page, `${IMPORT_DIR}/pet.http`);

    await importOpenApiButton(page).click();
    const importer = dialog(page, "Import OpenAPI specification");
    await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
    await page.keyboard.press("Enter");
    await importSummaryShown(page, importer);
    await importer.getByPlaceholder("Choose a folder").fill(typed);
    await importSummaryShown(page, importer, /holds an OpenAPI import/);
    await importer.getByRole("button", { name: "Update import" }).click();

    await expect(page.locator(".toast", { hasText: "pet.http has unsaved edits. Save or revert these first." })).toBeVisible();
    await expect(importer.getByRole("region", { name: "Review update" })).toHaveCount(0);
    expect((await calls(page)).filter((c) => !c.endsWith("(dry run)"))).toEqual([]);
    expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
  });
}

test("an unreachable recorded source opens on the source step, filled in, with the error; the corrected source is recorded", async ({ page }) => {
  await openApp(page, "?openapiImport=moved");
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();

  const importer = dialog(page, "Import OpenAPI specification");
  const source = importer.getByPlaceholder("/path/to/openapi.yaml");
  await expect(source).toHaveValue("/demo/old/openapi.yaml");
  await expect(importer.getByText(/Could not read \/demo\/old\/openapi\.yaml/)).toBeVisible();
  await expect(importer.getByRole("button", { name: "Load specification" })).toBeVisible();

  // Fixed, the spec loads into update mode, and the update records the new source.
  await source.fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue(IMPORT_DIR);
  await importer.getByRole("button", { name: "Update import" }).click();
  await importer.getByRole("button", { name: "Update import" }).click();
  await expect(importer).toBeHidden();

  // The next Update import… loads from it.
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  await importer.getByRole("button", { name: "Back" }).click();
  await expect(source).toHaveValue("/demo/openapi.yaml");
});
