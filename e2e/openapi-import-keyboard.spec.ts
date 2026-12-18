// The Import wizard from the keyboard, and what Generate leaves behind (demo polish of
// #395). Focus starts at the field that needs an answer (docs/controls.md "Modal and
// Dialog"), ⌘Enter is each step's primary action, and the operations are one list
// (`use:rovingList`). After Generate the workspace keeps its environment (switching would
// leave other files' variables undefined), and the toast offers the import's: "Use production".
import { expect, test, type Locator, type Page } from "@playwright/test";
import { importOpenApiButton, importWizard, importSummaryShown, openApp, treeItem, urlBar } from "./helpers";

const SUBMIT = "Meta+Enter"; // openApp's platform is mac

async function openImporter(page: Page, query = ""): Promise<Locator> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  return importWizard(page);
}

/** Loads the mock's specification file from the keyboard, up to the operations. */
async function loadSpec(page: Page, query = ""): Promise<Locator> {
  const importer = await openImporter(page, query);
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press(SUBMIT);
  await expect(importer.getByRole("list", { name: "Operations" })).toBeVisible();
  await importSummaryShown(page, importer);
  return importer;
}

const operations = (importer: Locator) => importer.getByRole("list", { name: "Operations" });
const environment = (page: Page) => page.getByRole("combobox", { name: "Active environment" });

test("focus starts in the URL field, and moves to the File field when File is clicked", async ({ page }) => {
  const importer = await openImporter(page);
  await expect(importer.getByRole("textbox", { name: "Specification URL" })).toBeFocused();
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await expect(importer.getByRole("textbox", { name: "Specification file" })).toBeFocused();
});

test("⌘Enter loads, focus lands in the filter, and ⌘Enter then generates", async ({ page }) => {
  const importer = await loadSpec(page);
  await expect(importer.getByPlaceholder("Filter operations")).toBeFocused();
  await page.keyboard.press(SUBMIT);
  await expect(importer).toBeHidden();
  await expect(page.locator(".toast", { hasText: "Generated 5 requests" })).toBeVisible();
});

test("the operations are one Tab stop: the arrows move, Space picks, Enter folds a group", async ({ page }) => {
  const importer = await loadSpec(page);
  const list = operations(importer);
  const rows = list.getByRole("listitem");
  // The group heads and the operations, in order.
  await expect(rows).toHaveCount(7);

  // From the filter: None (Select all is disabled with everything picked), then the list.
  await page.keyboard.press("Tab");
  await expect(importer.getByRole("button", { name: "None" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows.nth(0)).toBeFocused();
  // One stop: the next Tab leaves the list for the Output folder.
  await page.keyboard.press("Tab");
  await expect(importer.getByRole("textbox", { name: "Output folder" })).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();
  const listPets = rows.nth(1).getByRole("checkbox");
  await expect(listPets).toBeChecked();
  await page.keyboard.press(" ");
  await expect(listPets).not.toBeChecked();
  await expect(importer.getByText("4 of 5 selected")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(listPets).toBeChecked();

  // The group head: Space picks the group, Enter folds it.
  await page.keyboard.press("ArrowUp");
  await expect(rows.nth(0)).toBeFocused();
  await page.keyboard.press(" ");
  await expect(importer.getByText("1 of 5 selected")).toBeVisible();
  const pet = rows.nth(0).getByRole("button", { name: "pet" });
  await expect(pet).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(pet).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toBeFocused();
});

test("the group's name is part of its disclosure button", async ({ page }) => {
  const importer = await loadSpec(page);
  const store = operations(importer).getByRole("button", { name: "store" });
  await expect(store).toHaveAttribute("aria-expanded", "true");
  await importer.getByText("store", { exact: true }).click();
  await expect(store).toHaveAttribute("aria-expanded", "false");
  await expect(importer.getByText("/store/inventory")).toHaveCount(0);
});

test("after Generate the workspace keeps its environment, and the toast offers the import's", async ({ page }) => {
  const importer = await loadSpec(page);
  // The demo workspace is on local, which the import doesn't write.
  await expect(environment(page)).toHaveText("local");
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const toast = page.locator(".toast", { hasText: "Generated 5 requests in swagger-petstore" });
  await expect(toast).toHaveText("Generated 5 requests in swagger-petstore · 3 environments added. Use production");
  await expect(environment(page)).toHaveText("local");
  await expect(toast).not.toContainText("http-client.private.env.json");
  await toast.getByRole("button", { name: "Use production" }).click();
  await expect(environment(page)).toHaveText("production");
  await expect(toast).toHaveCount(0);
});

test("after Generate on an environment the import wrote, the toast offers none", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  const toast = page.locator(".toast", { hasText: "Generated 5 requests in swagger-petstore" });
  await toast.getByRole("button", { name: "Use production" }).click();
  await expect(environment(page)).toHaveText("production");

  // Again, into another folder: production is the import's, with its base URL.
  await importOpenApiButton(page).click();
  const again = importWizard(page);
  await again.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await again.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press(SUBMIT);
  await importSummaryShown(page, again);
  await again.getByLabel("Output folder").fill("petstore-2");
  await again.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  const second = page.locator(".toast", { hasText: "Generated 5 requests in petstore-2" });
  await expect(second).toBeVisible();
  await expect(environment(page)).toHaveText("production");
  await expect(second.getByRole("button", { name: /^Use / })).toHaveCount(0);
});

test("after Generate the Explorer shows the request it opened, in the new folder", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();
  await expect(treeItem(page, "swagger-petstore")).toHaveAttribute("aria-expanded", "true");
  const opened = treeItem(page, "List all pets");
  await expect(opened).toBeInViewport();
  await expect(opened).toHaveAttribute("aria-selected", "true");
});

// Focus goes on to the request Generate opened, the work to do next, not back to the
// Explorer's Import OpenAPI button (whose tooltip would show): docs/controls.md "Modal and Dialog".
test("after Generate focus is in the opened request's URL, not on the Import OpenAPI button", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();
  await expect(page.getByRole("tab", { name: /List all pets/ })).toBeVisible();
  await expect(urlBar(page)).toBeFocused();
  await expect(importOpenApiButton(page)).not.toBeFocused();
});

test("closing the wizard without generating returns focus to the Import OpenAPI button", async ({ page }) => {
  const importer = await openImporter(page);
  await page.keyboard.press("Escape");
  await expect(importer).toBeHidden();
  await expect(importOpenApiButton(page)).toBeFocused();
});

test("an import's warnings come as a warning toast", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("switch", { name: "Generate Auth configurations" }).click();
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();
  const warning = page.locator(".toast.warning", { hasText: "Auth configuration \"petstore_auth\" signs in" });
  await expect(warning).toBeVisible();
});

test("the review step starts on the first conflict's choice, and ⌘Enter confirms the update", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await page.keyboard.press(SUBMIT);
  const review = importer.getByRole("region", { name: "Review update" });
  await expect(review).toBeVisible();
  await expect(review.locator(".conflict").first().getByRole("radio", { checked: true })).toBeFocused();
  await page.keyboard.press(SUBMIT);
  await expect(importer).toBeHidden();
  await expect(page.locator(".toast", { hasText: "Import updated" })).toBeVisible();
});

test("a failed Generate says so plainly", async ({ page }) => {
  // The backend can't write the files.
  const importer = await loadSpec(page, "?openapiWriteFails=1");
  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(page.locator(".toast.error", { hasText: "Couldn't generate: Could not write /demo/swagger-petstore/pet.http: Permission denied" })).toBeVisible();
});

test("after Update import focus is in the URL of the request it added", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await page.keyboard.press(SUBMIT);
  await expect(importer.getByRole("region", { name: "Review update" })).toBeVisible();
  await page.keyboard.press(SUBMIT);
  await expect(importer).toBeHidden();
  await expect(page.getByRole("tab", { name: /Returns pet inventories/ })).toBeVisible();
  await expect(urlBar(page)).toBeFocused();
});
