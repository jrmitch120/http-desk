// The Import wizard's first step, the specification's source: one line of intro, a window
// as tall as its content that grows once the specification loads, and a load error that
// goes with what caused it, in plain words.
import { expect, test, type Page } from "@playwright/test";
import { dialog, dialogSettled, importOpenApiButton, openApp } from "./helpers";

test.use({ viewport: { width: 1280, height: 720 } });

async function open(page: Page) {
  await openApp(page);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  await dialogSettled(importer);
  return importer;
}

test("the source step is compact, with one line of intro, and the window grows downward once the specification loads", async ({ page }) => {
  const importer = await open(page);
  const intro = importer.getByText("Turn an OpenAPI 3.0 or 3.1 specification into plain .http files you can edit anywhere.");
  await expect(intro).toBeVisible();
  expect((await intro.boundingBox())!.height).toBeLessThan(24);
  // The rest of the help is behind an ⓘ.
  await expect(importer.getByRole("button", { name: "About the generated requests" })).toBeVisible();

  const small = (await importer.boundingBox())!;
  expect(small.height).toBeLessThan(360);

  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByRole("region", { name: "Output" })).toBeVisible();
  await dialogSettled(importer);
  const big = (await importer.boundingBox())!;
  expect(big.height).toBeGreaterThan(600);
});

test("a load error grows the window downward, moving nothing above it", async ({ page }) => {
  const importer = await open(page);
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  const field = importer.getByPlaceholder("/path/to/openapi.yaml");
  const before = [await importer.boundingBox(), await field.boundingBox()];
  await field.fill("/demo/old/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(importer.getByRole("alert")).toBeVisible();
  const [box, f] = [(await importer.boundingBox())!, (await field.boundingBox())!];
  expect(box.y).toBe(before[0]!.y);
  expect(f).toEqual(before[1]);
});

test("a missing file's error is in plain words, and goes when the source changes", async ({ page }) => {
  const importer = await open(page);
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  const field = importer.getByPlaceholder("/path/to/openapi.yaml");
  await field.fill("/demo/old/openapi.yaml");
  await page.keyboard.press("Enter");
  const error = importer.getByRole("alert");
  await expect(error).toHaveText("Can't find /demo/old/openapi.yaml.");

  // Editing the path clears it.
  await field.press("End");
  await field.pressSequentially("x");
  await expect(error).toHaveCount(0);

  // So does switching to URL.
  await field.fill("/demo/old/openapi.yaml");
  await page.keyboard.press("Enter");
  await expect(error).toBeVisible();
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "URL" }).click();
  await expect(error).toHaveCount(0);
});
