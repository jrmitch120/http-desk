// The Import wizard's operation picker: Select all and Clear act on what a filter shows,
// and in update mode it says why last time's unpicked operations are unchecked.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, importOpenApiButton, importSummaryShown, openApp } from "./helpers";

async function loadSpec(page: Page, query = ""): Promise<Locator> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await importSummaryShown(page, importer);
  return importer;
}

const checked = (importer: Locator) => importer.locator(".op-list").getByRole("checkbox", { checked: true, name: /^(GET|POST|PUT|PATCH|DELETE) / });

test("while a filter is set, Select all and Clear act on the operations it shows", async ({ page }) => {
  const importer = await loadSpec(page);
  const filter = importer.getByPlaceholder("Filter operations");

  await importer.getByRole("button", { name: "None" }).click();
  await expect(importer.getByText("0 of 5 selected")).toBeVisible();

  await filter.fill("store");
  await expect(importer.getByText("0 of 5 selected · 1 shown")).toBeVisible();
  await importer.getByRole("button", { name: "Select 1 shown" }).click();
  await expect(importer.getByText("1 of 5 selected")).toBeVisible();

  // Cleared, the others are still unpicked.
  await filter.fill("");
  await expect(checked(importer)).toHaveCount(1);
  await expect(checked(importer)).toHaveAccessibleName(/^GET \/store\/inventory/);

  // Clear shown unpicks only the matches.
  await importer.getByRole("button", { name: "Select all" }).click();
  await filter.fill("pets/{petId}");
  await importer.getByRole("button", { name: "Clear 2 shown" }).click();
  await filter.fill("");
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
});

test("in update mode the toolbar says the operations are picked as last time, and unpicked rows say why", async ({ page }) => {
  const importer = await loadSpec(page, "?openapiImport=1");
  await expect(importer.getByText("3 of 5 selected")).toBeVisible();
  await expect(importer.getByText("As last time, plus 1 new")).toBeVisible();

  await importer.locator(".op", { hasText: "Info for a specific pet" }).locator(".box").hover();
  await expect(page.getByRole("tooltip")).toHaveText("Not picked in the last import");

  // A new import: no such note.
  await importer.getByPlaceholder("Choose a folder").fill("elsewhere");
  await expect(importer.getByRole("button", { name: /^Generate 5 requests$/ })).toBeVisible();
  await expect(importer.getByText(/As last time/)).toHaveCount(0);
});
