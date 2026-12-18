// #397: Update import in the Import wizard (ADR-0019). Choosing an Output folder that
// already holds an OpenAPI import switches the wizard to update mode: last time's
// operations are picked again, new ones are marked, a review step shows what the update
// will do before anything is written, and Replace stays available. What an update does
// to each request is the core's (crates/httpdesk-core/tests/openapi_update.rs); the mock
// here holds an import in /demo/swagger-petstore (`?openapiImport=1`) whose pet.http has
// listPets, createPet (edited by the user) and findPetsByStatus (gone from the spec).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, fileText, importWizard, importOpenApiButton, importSummary, importSummaryShown, mockState, openApp, treeItem, urlBar } from "./helpers";

const IMPORT_DIR = "/demo/swagger-petstore";

/** Opens the importer and loads the mock's specification, up to the operations. */
async function loadSpec(page: Page, query: string): Promise<Locator> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = importWizard(page);
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByPlaceholder("Choose a folder")).toBeVisible();
  // Its dry run for the summary is done; what a test checks is asked for after it.
  await importSummaryShown(page, importer);
  return importer;
}

/** The review step's Summary: its rows, and the files below them. */
const rowsOf = (review: Locator) => review.getByRole("list", { name: "Changes" }).getByRole("listitem");
const row = (review: Locator, text: string | RegExp) => rowsOf(review).filter({ hasText: text });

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

test("an Output folder holding an import switches to update mode, with last time's operations picked and new ones marked", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");

  // The default Output folder is the import's folder, relative to the workspace.
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue("swagger-petstore");
  await expect(dialog(page, "Update import")).toHaveAccessibleDescription("swagger-petstore");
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
  await expect(importer.getByText(/Holds “/)).toHaveCount(0);

  // Another folder: a new import again, with every operation picked.
  await importer.getByPlaceholder("Choose a folder").fill("/demo/elsewhere");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  await expect(importer.getByText("New", { exact: true })).toHaveCount(0);
  await expect(dialog(page, "Import OpenAPI specification")).toBeVisible();
});

// Stable layout (docs/controls.md): what appears once the Output folder's import is read
// (the New marks, the grouping's note, the other specification's title) moves nothing.
for (const query of ["?openapiImport=1", "?openapiImport=other"]) {
  test(`reading the folder's import moves nothing in the wizard (${query})`, async ({ page }) => {
    const importer = await loadSpec(page, query);
    const folder = importer.getByPlaceholder("Choose a folder");
    const watched = [
      folder,
      importer.locator(".ops-toolbar"),
      importer.locator(".op"),
      importer.locator(".op .path"),
      importer.locator(".op .summary"),
      importer.getByRole("radiogroup", { name: "Organize files by" }),
      importer.getByRole("radiogroup", { name: "Base URL" }),
      importer.getByRole("textbox", { name: "Base URL variable" }),
      importer.getByRole("switch", { name: "Included" }),
      importer.getByRole("switch", { name: "Generate Auth configurations" }),
    ];
    const boxes = async () => {
      const all = await Promise.all(watched.map(async (l) => Promise.all((await l.all()).map((e) => e.boundingBox()))));
      return all.flat();
    };

    await folder.fill("/demo/elsewhere");
    await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
    const before = await boxes();

    await folder.fill(IMPORT_DIR);
    // An import of another title is updated too, with a warning (stories 20, 21).
    await expect(importer.getByRole("button", { name: "Update import" })).toBeVisible();
    await expect(importer.getByText("New", { exact: true })).toHaveCount(1);
    await expect(importSummary(importer)).toContainText("Update import →");
    if (query.endsWith("other")) await expect(importer.getByText(/Holds “Other API”/)).toBeVisible();
    expect(await boxes()).toEqual(before);
  });
}

test("the review step shows what the update will do, and nothing is written until it is confirmed", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  const before = await fileText(page, `${IMPORT_DIR}/pet.http`);

  await importer.getByRole("button", { name: "Update import" }).click();

  const review = importer.getByRole("region", { name: "Review update" });
  // A Summary (docs/controls.md): the total, a row per group that isn't empty (nothing is
  // updated here), and the files to write.
  await expect(review.getByRole("status")).toHaveText("2 requests in pet.http will change.");
  await expect(rowsOf(review)).toHaveText([
    "1 request is added (new in the specification).",
    "1 request is removed (gone from the specification, or unpicked).",
    "1 request is kept as yours.",
    // #399: what both the user and the spec changed is counted, and kept as the user's.
    "1 conflict keeps yours unless you choose below.",
    // Environment additions.
    "sandbox environment is added, with baseUrl.",
  ]);
  // The folder is in the title, not repeated in the intro.
  await expect(review.getByText(IMPORT_DIR)).toHaveCount(0);
  await expect(review.getByRole("list", { name: "Files to write" })).toHaveText("swagger-petstore/pet.httpUpdated");
  // The part is plain text, its name in monospace (#5.5), and the request is named by its title.
  const accept = review.getByRole("group", { name: "Create a pet: Header Accept: value" });
  await expect(accept.locator(".part")).toHaveText("Header Accept: value");
  await expect(accept.locator(".part .mono")).toHaveText("Accept");
  await expect(accept.getByRole("radio", { name: "Mine" })).toBeChecked();
  // Each count opens its requests, by title.
  await row(review, "is added").getByRole("button", { name: "1 request" }).click();
  await expect(row(review, "is added").getByRole("group", { name: "1 request" })).toHaveText("Returns pet inventories");
  await row(review, "is removed").getByRole("button", { name: "1 request" }).click();
  await expect(row(review, "is removed").getByRole("group", { name: "1 request" })).toHaveText("Finds pets by status");
  await row(review, "kept as yours").getByRole("button", { name: "1 request" }).click();
  await expect(row(review, "kept as yours").getByRole("group", { name: "1 request" })).toHaveText("Create a pet");

  // Only the plan was asked for.
  expect(await calls(page)).toEqual(["update (dry run)"]);
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);

  // Back changes nothing either, and the selection is as it was.
  await importer.getByRole("button", { name: "Back" }).click();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
});

test("Escape in the review step goes back to the operations, keeping the wizard open (#5.9)", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });
  await review.getByRole("group", { name: "Create a pet: Body" }).getByRole("radio", { name: "Specification" }).click();

  await page.keyboard.press("Escape");

  await expect(review).toHaveCount(0);
  await expect(importer).toBeVisible();
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  // A second Escape closes the wizard, as anywhere else.
  await page.keyboard.press("Escape");
  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["update (dry run)"]);
});

test("an update adds and removes operations, and an open tab of an updated file shows the new contents", async ({ page }) => {
  await openApp(page, "?openapiImport=1");
  // A request of the import is open in a tab.
  await treeItem(page, "swagger-petstore").click();
  await treeItem(page, "pet.http").click();
  await expect(treeItem(page, "Finds pets by status")).toBeVisible();
  await treeItem(page, "List all pets").dblclick();

  await importOpenApiButton(page).click();
  const importer = importWizard(page);
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await importSummaryShown(page, importer);
  await importer.getByRole("button", { name: "Update import" }).click();
  await expect(importer.getByRole("region", { name: "Review update" })).toBeVisible();
  await importer.getByRole("button", { name: "Update import" }).click();

  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["update (dry run)", "update"]);
  await expect(page.getByText("Import updated: 1 added, 1 removed, 1 kept as yours, sandbox added.")).toBeVisible();
  // The first request it added opens, as Generate opens its first (#5.10).
  await expect(page.getByRole("tab", { name: /Returns pet inventories/ })).toBeVisible();
  // The file in the Explorer, read again: the new operation's request is there, the removed one gone.
  await expect(treeItem(page, "Returns pet inventories")).toBeVisible();
  await expect(treeItem(page, "Finds pets by status")).toHaveCount(0);
  await expect(treeItem(page, "List all pets")).toBeVisible();
  const text = await fileText(page, `${IMPORT_DIR}/pet.http`);
  expect(text).toContain("# @name getInventory");
  expect(text).not.toContain("findPetsByStatus");
  expect(text).toContain("X-Mine: 1");
});

test("a specification with another title warns, naming both, and doesn't block the update (stories 20, 21)", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=other");

  await expect(importer.getByText("Holds “Other API”, not “Swagger Petstore”")).toBeVisible();
  // A renamed specification is still the same API: Update import goes ahead…
  await importer.getByRole("button", { name: "Update import" }).click();
  await expect(importer.getByRole("region", { name: "Review update" })).toBeVisible();
  await importer.getByRole("button", { name: "Back" }).click();
  // …and Replace is there for another API.
  await importer.getByRole("button", { name: "Replace", exact: true }).click();
  await expect(dialog(page, "Replace the import in swagger-petstore?")).toBeVisible();
});

test("Replace is the secondary action: it asks before overwriting, then generates anew", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");

  await importer.getByRole("button", { name: "Replace" }).click();
  // What Replace throws away, in its own words, and not the import's record file (#5.11).
  const confirm = dialog(page, "Replace the import in swagger-petstore?");
  await expect(confirm).toContainText("The import's files are written again from the specification, and your changes to 1 request are lost.");
  await expect(confirm).not.toContainText("openapi-import.json");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Replace" }).click();

  await expect(importer).toBeHidden();
  expect(await calls(page)).toEqual(["generate (dry run)", "generate"]);
  const text = await fileText(page, `${IMPORT_DIR}/pet.http`);
  expect(text).not.toContain("X-Mine: 1");
  // Said as a Replace, counting only the environment that is new, as the footer did (N3).
  await expect(page.locator(".toast.success")).toHaveText("Replaced the import in swagger-petstore: 3 requests · sandbox added.");
});

// #402: the review step lets the user decide. `?openapiImport=review` adds to the import
// above a second conflict, a request the user edited whose operation is gone from the
// spec (findPetsByTag), and a server URL the spec changed (production's).
test("the review step shows each conflict side by side and every removal, and defaults to keeping what is yours", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });

  const accept = review.getByRole("group", { name: "Create a pet: Header Accept: value" });
  await expect(accept.getByText("text/plain", { exact: true })).toBeVisible();
  await expect(accept.getByText("application/json", { exact: true })).toBeVisible();
  await expect(accept.getByRole("radio", { name: "Mine" })).toBeChecked();
  await expect(accept.getByRole("radio", { name: "Specification" })).not.toBeChecked();
  // The side that is kept says so; both stay readable (#5.7).
  await expect(accept.locator(".side.chosen")).toContainText("Will keep");
  await expect(accept.locator(".side.chosen")).toContainText("text/plain");
  const body = review.getByRole("group", { name: "Create a pet: Body" });
  await expect(body.getByRole("radio", { name: "Mine" })).toBeChecked();

  // Every removal is listed: the unedited one as removed, the edited one with Remove anyway, off.
  await row(review, "is removed").getByRole("button", { name: "1 request" }).click();
  await expect(row(review, "is removed").getByRole("group", { name: "1 request" })).toHaveText("Finds pets by status");
  const edited = row(review, "Finds pets by tag");
  await expect(edited).toHaveText("Finds pets by tag is gone or unpicked, but you changed it, so it's kept. Remove anyway");
  await expect(edited.getByRole("checkbox", { name: "Remove anyway" })).not.toBeChecked();
  await expect(review.getByRole("checkbox", { name: "Remove anyway" })).toHaveCount(1);

  // The changed server URL, whole, as a choice of its own, keeping the environment's (#5.8).
  await expect(row(review, "server URL")).toHaveText("1 server URL changed in the specification: yours is kept unless you choose below.");
  const server = review.getByRole("group", { name: "production · baseUrl" });
  await expect(server.getByText("https://petstore.example.com/v1", { exact: true })).toBeVisible();
  await expect(server.getByText("https://api.petstore.example.com/v1", { exact: true })).toBeVisible();
  await expect(server.getByRole("radio", { name: "Mine" })).toBeChecked();

  await expect(row(review, "kept as yours")).toHaveText("1 request is kept as yours.");
  await expect(row(review, "conflict")).toHaveText("2 conflicts keep yours unless you choose below.");
});

test("the choices made in the review step go to the update, one conflict at a time", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=review");
  await importer.getByRole("button", { name: "Update import" }).click();
  const review = importer.getByRole("region", { name: "Review update" });

  const accept = review.getByRole("group", { name: "Create a pet: Header Accept: value" });
  await accept.getByRole("radio", { name: "Specification" }).click();
  await expect(accept.getByRole("radio", { name: "Specification" })).toBeChecked();
  await expect(accept.getByRole("radio", { name: "Mine" })).not.toBeChecked();
  await expect(accept.locator(".side.chosen")).toContainText("application/json");
  // The other conflict is still the user's.
  await expect(review.getByRole("group", { name: "Create a pet: Body" }).getByRole("radio", { name: "Mine" })).toBeChecked();
  await review.getByRole("checkbox", { name: "Remove anyway" }).click();
  await review.getByRole("group", { name: "production · baseUrl" }).getByRole("radio", { name: "Specification" }).click();
  await expect(row(review, "Finds pets by tag")).toHaveText("Finds pets by tag is gone or unpicked, and is removed although you changed it. Remove anyway");

  await importer.getByRole("button", { name: "Update import" }).click();

  await expect(importer).toBeHidden();
  // The toast says what was decided (#5.10).
  await expect(page.getByText("Import updated: 1 updated, 1 added, 2 removed, 1 conflict took the specification's, production's baseUrl updated, sandbox added.")).toBeVisible();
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
  await review.getByRole("group", { name: "Create a pet: Header Accept: value" }).getByRole("radio", { name: "Specification" }).click();
  await review.getByRole("checkbox", { name: "Remove anyway" }).click();
  await review.getByRole("group", { name: "production · baseUrl" }).getByRole("radio", { name: "Specification" }).click();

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
  await expect(importSummary(importer)).toHaveText("Update import → 1 file updated · sandbox added");

  // Another grouping: only Replace can write it.
  await grouping.getByRole("radio", { name: "Path" }).click();
  await expect(update).toBeDisabled();
  await expect(importSummary(importer)).toHaveText("Replace → 2 files · sandbox added");
  await expect(importer.getByText("Grouped by Tag · to regroup, use Replace")).toBeVisible();
  // The other options stay open: their effect is merged like a spec change.
  await expect(importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio").first()).toBeEnabled();

  // Its files are all new, but it writes over the import's record: still confirmed (story 80).
  await importer.getByRole("button", { name: "Replace" }).click();
  const confirm = dialog(page, "Replace the import in swagger-petstore?");
  await expect(confirm).toContainText("The import's files are written again from the specification. pet.http is left as it is.");
  await confirm.getByRole("button", { name: "Replace" }).click();
  await expect(importer).toBeHidden();
  // The write, the last call, is grouped by path.
  expect(await calls(page)).toContain("generate");
  expect((await mockState(page, "openapiOptions")).at(-1)?.grouping).toBe("path");
  await expect(treeItem(page, "pets.http")).toBeVisible();
});

test("Replace cancelled at its confirmation writes nothing", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await importer.getByRole("radiogroup", { name: "Organize files by" }).getByRole("radio", { name: "Single file" }).click();
  await importer.getByRole("button", { name: "Replace" }).click();
  await dialog(page, "Replace the import in swagger-petstore?").getByRole("button", { name: "Cancel" }).click();

  await expect(importer).toBeVisible();
  expect(await calls(page)).not.toContain("generate");
});

test("a folder with no import is grouped as the user likes", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await importer.getByPlaceholder("Choose a folder").fill("/demo/elsewhere");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  const grouping = importer.getByRole("radiogroup", { name: "Organize files by" });
  for (const option of await grouping.getByRole("radio").all()) await expect(option).toBeEnabled();
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files · 3 environments");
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

  const importer = importWizard(page);
  // Loaded from the recorded source, into the import's folder, in update mode.
  await expect(importer.getByText("Swagger Petstore", { exact: true })).toBeVisible();
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue("swagger-petstore");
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
  await expect(page.locator(".toast", { hasText: "pet.http has unsaved edits. Save or revert it first." })).toBeVisible();
  await expect(importWizard(page)).toHaveCount(0);

  // From the wizard: refused before the plan is asked for.
  await importOpenApiButton(page).click();
  const importer = importWizard(page);
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await importSummaryShown(page, importer);
  // Said at the button as soon as the folder is read (#5.4), not after it is pressed.
  await expect(importer.getByRole("button", { name: "Save pet.http first" })).toBeDisabled();
  await expect(importer.getByRole("button", { name: "Update import" })).toHaveCount(0);
  await expect(importer.getByRole("region", { name: "Review update" })).toHaveCount(0);

  expect(await calls(page)).toEqual([]);
  expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
});

test("the Explorer's refusal offers to save the import's file, after which Update import… opens", async ({ page }) => {
  await openApp(page, "?openapiImport=1");
  await treeItem(page, "swagger-petstore").click();
  await treeItem(page, "pet.http").click();
  await treeItem(page, "List all pets").dblclick();
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?limit=1");
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();

  await page.locator(".toast", { hasText: "pet.http has unsaved edits." }).getByRole("button", { name: "Save pet.http" }).click();
  await expect(treeItem(page, "pet.http").getByRole("img", { name: "Unsaved changes" })).toHaveCount(0);
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();
  await expect(dialog(page, "Update import")).toBeVisible();
});

// The backend takes the Output folder relative to the workspace and without its
// trailing slash; the refusal goes by the folder it names, not by how it is typed.
for (const typed of [`${IMPORT_DIR}/`, "swagger-petstore", "/demo/api/../swagger-petstore"]) {
  test(`unsaved edits refuse the update with the Output folder typed as ${typed}`, async ({ page }) => {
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
    const importer = importWizard(page);
    // The source is a URL by default; these load the mock's spec file.
    await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
    await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
    await page.keyboard.press("Enter");
    await importSummaryShown(page, importer);
    await importer.getByPlaceholder("Choose a folder").fill(typed);
    await importSummaryShown(page, importer, "Update import →");
    await expect(importer.getByRole("button", { name: "Save pet.http first" })).toBeDisabled();
    await expect(importer.getByRole("region", { name: "Review update" })).toHaveCount(0);
    expect((await calls(page)).filter((c) => !c.endsWith("(dry run)"))).toEqual([]);
    expect(await fileText(page, `${IMPORT_DIR}/pet.http`)).toBe(before);
  });
}

test("an unreachable recorded source opens on the source step, filled in, with the error; the corrected source is recorded", async ({ page }) => {
  await openApp(page, "?openapiImport=moved");
  await contextMenu(page, "swagger-petstore");
  await page.getByRole("menuitem", { name: "Update import…" }).click();

  const importer = importWizard(page);
  const source = importer.getByPlaceholder("/path/to/openapi.yaml");
  await expect(source).toHaveValue("/demo/old/openapi.yaml");
  // Said as the import's source, with what to do (#5.3); the system's error stays readable.
  const banner = importer.getByRole("alert");
  await expect(banner).toContainText("Can't read this import's specification.");
  await expect(banner).toContainText("It was imported from old/openapi.yaml, which can't be read now. Choose where it is now; the import will remember it.");
  await expect(banner).toContainText(/Could not read \/demo\/old\/openapi\.yaml/);
  await expect(source).toBeFocused();
  await expect(importer.getByRole("button", { name: "Load specification" })).toBeVisible();

  // Fixed, the spec loads into update mode, and the update records the new source.
  await source.fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByPlaceholder("Choose a folder")).toHaveValue("swagger-petstore");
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
