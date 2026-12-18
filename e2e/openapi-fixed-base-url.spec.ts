// #396: the OpenAPI import dialog's base URL choice, Environment variable or Fixed URL.
// What the core generates in each mode is covered by crates/httpdesk-core/tests/openapi.rs;
// the mock's generation mirrors it for the mock's petstore, which has no Secrets.
import { expect, test, type Page } from "@playwright/test";
import { dialog, fileText, importOpenApiButton, importSummaryShown, mockState, openApp } from "./helpers";

const PET_FILE = "/demo/swagger-petstore/pet.http";

/** Opens the importer and loads the mock's specification, up to the options. */
async function loadSpec(page: Page) {
  await openApp(page);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByRole("radiogroup", { name: "Base URL" })).toBeVisible();
  // Its dry run for the summary is done; what a test checks is asked for after it.
  await importSummaryShown(page, importer);
  return importer;
}

test("the base URL is an environment variable by default, one environment per server", async ({ page }) => {
  const importer = await loadSpec(page);
  const mode = importer.getByRole("radiogroup", { name: "Base URL" });
  await expect(mode.getByRole("radio", { name: "Environment variable" })).toBeChecked();
  await expect(importer.getByRole("combobox", { name: "Server" })).toHaveCount(0);

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const options = await mockState(page, "openapiOptions");
  expect(options.map((o) => o.baseUrlMode)).toEqual(["variable", "variable"]);
  await expect(page.locator(".toast", { hasText: "Base URL added to environment production" })).toBeVisible();
  expect(await fileText(page, PET_FILE)).not.toContain("@baseUrl");
});

test("Fixed URL offers the spec's servers, writes @baseUrl into the file, and no environment", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();

  // The first server is picked; the others are offered.
  const url = importer.getByRole("textbox", { name: "Fixed URL" });
  await expect(url).toHaveValue("https://petstore.example.com/v1");
  await importer.getByRole("combobox", { name: "Server" }).click();
  await page.getByRole("option", { name: /localhost:8080/ }).click();
  await expect(url).toHaveValue("http://localhost:8080/v1");

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const options = await mockState(page, "openapiOptions");
  expect(options.map((o) => [o.baseUrlMode, o.fixedBaseUrl])).toEqual([
    ["fixed", "http://localhost:8080/v1"],
    ["fixed", "http://localhost:8080/v1"],
  ]);
  const text = await fileText(page, PET_FILE);
  expect(text).toContain("@baseUrl = http://localhost:8080/v1");
  expect(text).toContain("GET {{baseUrl}}/pets");
  const toast = page.locator(".toast", { hasText: "Generated" });
  await expect(toast).toBeVisible();
  await expect(toast).not.toContainText("environment");
});

test("a typed URL is used as it is", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await importer.getByRole("textbox", { name: "Fixed URL" }).fill("https://staging.internal:9000/api");

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  expect((await mockState(page, "openapiOptions")).at(-1)?.fixedBaseUrl).toBe("https://staging.internal:9000/api");
  expect(await fileText(page, PET_FILE)).toContain("@baseUrl = https://staging.internal:9000/api");
});

test("with Auth configurations, Fixed URL writes the single default environment", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await importer.getByRole("switch", { name: "Generate Auth configurations" }).click();

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const toast = page.locator(".toast", { hasText: "Generated" });
  await expect(toast).toContainText("environment default");
  await expect(toast).not.toContainText("Base URL");
});
