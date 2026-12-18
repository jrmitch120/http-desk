// #398: the Import wizard's output panel. The Output directory comes first, as it decides
// between a new import and an update, with its Browse button inline; toggles don't repeat
// their headings; the default options fit without scrolling at the app's default window
// size; and a summary above the button says what will be written, from the dry run.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, dialogSettled, importOpenApiButton, mockState, openApp } from "./helpers";

// The app window's default size (src-tauri/tauri.conf.json).
test.use({ viewport: { width: 1440, height: 900 } });

/** Opens the importer and loads the mock's specification, up to the output panel. */
async function loadSpec(page: Page, query = ""): Promise<Locator> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = dialog(page, "Import OpenAPI specification");
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  const panel = importer.getByRole("region", { name: "Output" });
  await expect(panel).toBeVisible();
  await dialogSettled(importer);
  return panel;
}

const summaryOf = (panel: Locator) => panel.getByRole("status");

test("the Output directory comes first, with its Browse button on the same line", async ({ page }) => {
  const panel = await loadSpec(page);

  const headings = await panel.locator(".field > span").allTextContents();
  expect(headings[0]).toBe("Output directory");

  const input = panel.getByPlaceholder("Choose a folder");
  const browse = panel.getByRole("button", { name: "Browse…" });
  const [i, b] = [await input.boundingBox(), await browse.boundingBox()];
  // Side by side: the button starts after the input, and they share a line.
  expect(b!.x).toBeGreaterThanOrEqual(i!.x + i!.width);
  expect(Math.abs(b!.y + b!.height / 2 - (i!.y + i!.height / 2))).toBeLessThan(4);
});

test("toggles are labelled by what they do, not by their headings", async ({ page }) => {
  const panel = await loadSpec(page);
  await expect(panel.getByRole("switch", { name: "Included" })).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Generate Auth configurations" })).toBeVisible();
  for (const name of await panel.getByRole("switch").allTextContents()) {
    expect(name).not.toMatch(/parameter descriptions|oauth/i);
  }
});

for (const [mode, query] of [["a new import", ""], ["an update", "?openapiImport=1"]]) {
  test(`at the default window size the default options of ${mode} are all in view, without scrolling the panel`, async ({ page }) => {
    const panel = await loadSpec(page, query);
    // Once the dry run has said what will be written.
    await expect(summaryOf(panel)).toContainText("→");
    const key = [
      panel.getByPlaceholder("Choose a folder"),
      panel.getByRole("button", { name: "Browse…" }),
      panel.getByRole("radiogroup", { name: "Organize files by" }),
      panel.getByRole("radiogroup", { name: "Base URL" }),
      panel.getByRole("textbox", { name: "Base URL variable" }),
      panel.getByRole("switch", { name: "Included" }),
      panel.getByRole("switch", { name: "Generate Auth configurations" }),
      summaryOf(panel),
    ];
    // Whole, and not clipped by the panel: nothing needs scrolling into view.
    for (const option of key) await expect(option).toBeInViewport({ ratio: 1 });
  });
}

for (const [mode, query] of [["a new import", ""], ["an update", "?openapiImport=1"]]) {
  test(`at the default window size nothing in the panel of ${mode} scrolls, its summary naming new environments included`, async ({ page }) => {
    const panel = await loadSpec(page, query);
    // Once the dry run has said what will be written.
    await expect(summaryOf(panel)).toContainText("new environment");
    const scrolled = await panel.evaluate((el) =>
      [el, ...el.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== "visible").length,
    );
    expect(scrolled).toBe(0);
  });
}

test("the summary says how many files are new, from the dry run", async ({ page }) => {
  const panel = await loadSpec(page);
  // The petstore's operations are tagged pet and store: a file each.
  await expect(summaryOf(panel)).toHaveText("5 requests → 2 new files, 3 new environments (production, local-development, eu.petstore.example.com)");
  // It came from a dry run, which wrote nothing.
  expect(await mockState(page, "openapiCalls")).toEqual([{ mode: "generate", dryRun: true, overwrite: false }]);

  // The grouping decides the files.
  await panel.getByRole("radiogroup", { name: "Organize files by" }).getByRole("radio", { name: "Single file" }).click();
  await expect(summaryOf(panel)).toHaveText("5 requests → 1 new file, 3 new environments (production, local-development, eu.petstore.example.com)");
});

test("the summary names the environments the import creates, from the dry run", async ({ page }) => {
  const panel = await loadSpec(page);
  // The mock's petstore has three servers: two described, and one named after its host.
  await expect(summaryOf(panel)).toContainText("3 new environments (production, local-development, eu.petstore.example.com)");

  // A Fixed URL writes no environment per server; with Auth configurations it creates `default`.
  await panel.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await expect(summaryOf(panel)).toHaveText("5 requests → 2 new files");
  await panel.getByRole("switch", { name: "Generate Auth configurations" }).click();
  await expect(summaryOf(panel)).toHaveText("5 requests → 2 new files, 1 new environment (default)");
});

test("the summary says how many files replace existing ones, from the dry run", async ({ page }) => {
  const panel = await loadSpec(page, "?openapiConflicts=1");
  await expect(summaryOf(panel)).toHaveText("5 requests → 1 new file, 1 file replacing an existing one, 3 new environments (production, local-development, eu.petstore.example.com)");
});

test("in update mode the summary counts the files the update changes, from the update's dry run", async ({ page }) => {
  const panel = await loadSpec(page, "?openapiImport=1");
  // The mock's update adds getInventory to pet.http and removes findPetsByStatus from it.
  await expect(summaryOf(panel)).toHaveText(
    "This folder holds an OpenAPI import. Update import → 1 updated file, 1 new environment (staging), keeping your changes and the import's grouping; Replace writes over them.",
  );
  expect((await mockState(page, "openapiCalls")).at(-1)).toEqual({ mode: "update", dryRun: true, overwrite: false });
});

test("in update mode with another grouping the summary says what Replace writes", async ({ page }) => {
  const panel = await loadSpec(page, "?openapiImport=1");
  // Once the folder's import is read, with its grouping.
  await expect(summaryOf(panel)).toContainText("Update import →");
  await panel.getByRole("radiogroup", { name: "Organize files by" }).getByRole("radio", { name: "Path" }).click();
  await expect(summaryOf(panel)).toHaveText("This folder holds an OpenAPI import. Update import keeps the import's grouping; Replace applies this one → 2 new files, 3 new environments (production, local-development, eu.petstore.example.com).");
});
