// #276: the OpenAPI import dialog's "Generate Auth configurations" choice. It is off unless
// the user turns it on, because the reference it makes the importer write
// ({{$auth.token("scheme")}}) is read by Rider and not by VS Code; what the core generates
// with it is covered by crates/httpdesk-core/tests/openapi.rs.
import { expect, test, type Page } from "@playwright/test";
import { dialog, importOpenApiButton, importSummaryShown, mockState, openApp } from "./helpers";

/** Opens the importer and loads the mock's specification, up to the options. */
async function loadSpec(page: Page) {
  await openApp(page);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByRole("switch", { name: "Generate Auth configurations" })).toBeVisible();
  // Its dry run for the summary is done; what a test checks is asked for after it.
  await importSummaryShown(page, importer);
  return importer;
}

test("the choice is off by default, and an import then asks for no Auth configurations", async ({ page }) => {
  const importer = await loadSpec(page);
  const choice = importer.getByRole("switch", { name: "Generate Auth configurations" });
  await expect(choice).toHaveAttribute("aria-checked", "false");
  // The line says what requests use; its ⓘ, the rest (N5: one line at 1280×720).
  await expect(importer.getByText("Requests use")).toBeVisible();
  await expect(importer.getByRole("button", { name: "About OAuth 2.0" })).toHaveAccessibleDescription(/a token you supply/);

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  // The dry run and the write.
  expect((await mockState(page, "openapiOptions")).map((o) => o.authConfigurations)).toEqual([false, false]);
  await expect(page.getByText("register it with the identity provider")).toHaveCount(0);
});

test("turned on, it says the reference is not for VS Code, asks for Auth configurations, and shows the redirect URL to register", async ({ page }) => {
  const importer = await loadSpec(page);
  const choice = importer.getByRole("switch", { name: "Generate Auth configurations" });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await expect(importer.getByText("gets its own token")).toBeVisible();
  const about = importer.getByRole("button", { name: "About OAuth 2.0" });
  await expect(about).toHaveAccessibleDescription(/Rider reads that; VS Code does not\./);
  await expect(about).toHaveAccessibleDescription(/\{\{\$auth\.token\("scheme"\)\}\}/);

  await importer.getByRole("button", { name: /^Generate \d+ requests?$/ }).click();
  await expect(importer).toBeHidden();

  // Generate's dry run and write, the last two calls: the outcome's dry run for the switch may come first.
  expect((await mockState(page, "openapiOptions")).slice(-2).map((o) => o.authConfigurations)).toEqual([true, true]);
  await expect(page.getByText(/1 warning: Auth configuration "petstore_auth" signs in through the redirect URL http:\/\/localhost:8765\/callback/)).toBeVisible();
});
