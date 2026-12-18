// #396: the OpenAPI import dialog's base URL choice, Environment variable or Fixed URL,
// which is written straight into each request.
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
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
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
  await expect(importer.getByRole("textbox", { name: "Fixed URL" })).toHaveCount(0);
  await expect(importer.getByText("One environment per server.")).toBeVisible();

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const options = await mockState(page, "openapiOptions");
  expect(options.map((o) => o.baseUrlMode)).toEqual(["variable", "variable"]);
  await expect(page.locator(".toast", { hasText: "Generated 5 requests in swagger-petstore · 3 environments added." })).toBeVisible();
  expect(await fileText(page, PET_FILE)).not.toContain("@baseUrl");
});

test("the variable's name is typed between the braces, across the panel under the switch", async ({ page }) => {
  const importer = await loadSpec(page);
  const mode = await importer.getByRole("radiogroup", { name: "Base URL" }).boundingBox();
  const name = importer.getByRole("textbox", { name: "Base URL variable" });
  const box = await importer.locator(".var-braces").boundingBox();
  const field = await importer.locator(".field:has(.var-braces)").boundingBox();
  // Right under the switch, across the whole field.
  expect(Math.abs(box!.x - mode!.x)).toBeLessThan(1);
  expect(Math.abs(box!.width - field!.width)).toBeLessThan(1);
  expect(box!.y).toBeGreaterThan(mode!.y + mode!.height);
  await expect(importer.locator(".var-braces .input-start")).toHaveText("{{");
  await expect(importer.locator(".var-braces .input-end")).toHaveText("}}");
  // The braces hug the name.
  const [open, close, input] = await Promise.all([
    importer.locator(".var-braces .input-start").boundingBox(),
    importer.locator(".var-braces .input-end").boundingBox(),
    name.boundingBox(),
  ]);
  expect(open!.x + open!.width).toBeLessThanOrEqual(input!.x + 1);
  expect(close!.x).toBeGreaterThanOrEqual(input!.x + input!.width - 1);
  expect(close!.x - (input!.x + input!.width)).toBeLessThan(2);

  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await expect(name).toHaveCount(0);
});

test("Fixed URL is one field with the spec's first server, written into each request, and no environment", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();

  const url = importer.getByRole("textbox", { name: "Fixed URL" });
  await expect(url).toHaveValue("https://petstore.example.com/v1");
  await expect(importer.getByRole("combobox", { name: "Server" })).toHaveCount(0);
  await expect(importer.getByText("Written into each request.")).toBeVisible();
  await expect(importer.getByRole("button", { name: "About Fixed URL" })).toHaveAccessibleDescription(/use Environment variable/);

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  // Generate's dry run and write, the last two calls: the outcome's dry run for Fixed URL may come first.
  const options = (await mockState(page, "openapiOptions")).slice(-2);
  expect(options.map((o) => [o.baseUrlMode, o.fixedBaseUrl])).toEqual([
    ["fixed", "https://petstore.example.com/v1"],
    ["fixed", "https://petstore.example.com/v1"],
  ]);
  const text = await fileText(page, PET_FILE);
  expect(text).not.toContain("@baseUrl");
  expect(text).not.toContain("{{baseUrl}}");
  expect(text).toContain("GET https://petstore.example.com/v1/pets");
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
  expect(await fileText(page, PET_FILE)).toContain("GET https://staging.internal:9000/api/pets");
});

test("with Auth configurations, Fixed URL writes the single default environment", async ({ page }) => {
  const importer = await loadSpec(page);
  await importer.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await importer.getByRole("switch", { name: "Generate Auth configurations" }).click();

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  const toast = page.locator(".toast", { hasText: "Generated" });
  await expect(toast).toContainText("added a default environment for your credentials");
  await expect(toast).not.toContainText("Base URL");
});
