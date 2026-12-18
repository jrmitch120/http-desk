// #398: the Import wizard's output panel. The Output folder comes first, as it decides
// between a new import and an update, with its Browse button inline, shown relative to
// the workspace; toggles don't repeat their headings; the default options fit without
// scrolling at the app's default window size; and a one-line outcome in the footer says
// what will be written, from the dry run, so it takes no room from the options.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialogSettled, importOpenApiButton, importSummary, importWizard, mockState, openApp } from "./helpers";

// The app window's default size (src-tauri/tauri.conf.json).
test.use({ viewport: { width: 1440, height: 900 } });

/** Opens the importer and loads the mock's specification, up to the output panel. */
async function loadSpec(page: Page, query = ""): Promise<{ importer: Locator; panel: Locator }> {
  await openApp(page, query);
  await importOpenApiButton(page).click();
  const importer = importWizard(page);
  // The source is a URL by default; these load the mock's spec file.
  await importer.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await importer.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");
  const panel = importer.getByRole("region", { name: "Output" });
  await expect(panel).toBeVisible();
  await dialogSettled(importer);
  return { importer, panel };
}

const folderOf = (panel: Locator) => panel.getByPlaceholder("Choose a folder");

/** The panel's controls, by what they are. */
const optionsOf = (panel: Locator) => [
  folderOf(panel),
  panel.getByRole("button", { name: "Browse…" }),
  panel.getByRole("radiogroup", { name: "Organize files by" }),
  panel.getByRole("radiogroup", { name: "Base URL" }),
  panel.getByRole("textbox", { name: "Base URL variable" }),
  panel.getByRole("switch", { name: "Included" }),
  panel.getByRole("switch", { name: "Generate Auth configurations" }),
];

test("the Output folder comes first, with its Browse button on the same line", async ({ page }) => {
  const { panel } = await loadSpec(page);

  const headings = await panel.locator(".field > span").allTextContents();
  expect(headings[0]).toBe("Output folder");

  const input = folderOf(panel);
  const browse = panel.getByRole("button", { name: "Browse…" });
  const [i, b] = [await input.boundingBox(), await browse.boundingBox()];
  // Side by side: the button starts after the input, and they share a line.
  expect(b!.x).toBeGreaterThanOrEqual(i!.x + i!.width);
  expect(Math.abs(b!.y + b!.height / 2 - (i!.y + i!.height / 2))).toBeLessThan(4);
});

test("the Output folder is shown relative to the workspace, and one outside it is refused there", async ({ page }) => {
  const { importer, panel } = await loadSpec(page);
  const folder = folderOf(panel);
  const generate = importer.getByRole("button", { name: /^Generate 5 requests$/ });
  await expect(folder).toHaveValue("swagger-petstore");
  await expect(generate).toBeEnabled();

  await folder.fill("/tmp/petstore");
  await expect(panel.getByText("Choose a folder inside this workspace")).toBeVisible();
  await expect(generate).toBeDisabled();

  // A whole path inside it is fine.
  await folder.fill("/demo/apis/petstore");
  await expect(panel.getByText("Choose a folder inside this workspace")).toHaveCount(0);
  await expect(generate).toBeEnabled();

  // No folder: the button says what to do.
  await folder.fill("");
  await expect(importer.getByRole("button", { name: "Choose an output folder" })).toBeDisabled();
});

// N6: the field's tooltip repeats its text, so it is only there while the text is cut off
// and the field isn't being typed in, and never covers the note under it.
test("the Output folder's tooltip shows only a path cut off, and not while it is typed in", async ({ page }) => {
  const { panel } = await loadSpec(page);
  const folder = folderOf(panel);
  await folder.fill("/tmp/petstore");
  await expect(panel.getByText("Choose a folder inside this workspace")).toBeVisible();
  await page.waitForTimeout(700);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await folder.hover();
  await page.waitForTimeout(700);
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  // A path too long for the field: its whole text on hover, once focus has left it.
  const long = "/demo/apis/a/folder/name/long/enough/to/be/cut/off/in/the/field/petstore";
  await folder.fill(long);
  await folder.hover();
  await page.waitForTimeout(700);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await panel.getByRole("heading", { name: "Output" }).click();
  await page.mouse.move(0, 0);
  await folder.hover();
  await expect(page.getByRole("tooltip")).toHaveText(long);
});

test("what the Output folder's note says moves nothing", async ({ page }) => {
  const { panel } = await loadSpec(page);
  const folder = folderOf(panel);
  const boxes = () => Promise.all(optionsOf(panel).map((l) => l.boundingBox()));
  const before = await boxes();
  await folder.fill("/tmp/petstore");
  await expect(panel.getByText("Choose a folder inside this workspace")).toBeVisible();
  expect(await boxes()).toEqual(before);
});

test("toggles are labelled by what they do, not by their headings", async ({ page }) => {
  const { panel } = await loadSpec(page);
  await expect(panel.getByRole("switch", { name: "Included" })).toBeVisible();
  await expect(panel.getByRole("switch", { name: "Generate Auth configurations" })).toBeVisible();
  for (const name of await panel.getByRole("switch").allTextContents()) {
    expect(name).not.toMatch(/parameter descriptions|oauth/i);
  }
});

for (const [mode, query] of [["a new import", ""], ["an update", "?openapiImport=1"]]) {
  test(`at the default window size the default options of ${mode} are all in view, without scrolling the panel`, async ({ page }) => {
    const { importer, panel } = await loadSpec(page, query);
    // Once the dry run has said what will be written.
    await expect(importSummary(importer)).toContainText("→");
    for (const option of [...optionsOf(panel), importSummary(importer)]) await expect(option).toBeInViewport({ ratio: 1 });
    const scrolled = await panel.evaluate((el) =>
      [el, ...el.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== "visible").length,
    );
    expect(scrolled).toBe(0);
  });
}

// The presenter's window: the outcome sits in the footer, on one line, so it covers no
// option, and recomputing it moves nothing.
for (const [mode, query] of [["a new import", ""], ["an update", "?openapiImport=1"], ["another specification's folder", "?openapiImport=other"]]) {
  test(`at 1280×720 the outcome of ${mode} is one line in the footer, over no option`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const { importer, panel } = await loadSpec(page, query);
    const outcome = importSummary(importer);
    await expect(outcome).toContainText("→");
    const o = (await outcome.boundingBox())!;
    expect(o.height).toBeLessThan(24);
    // Whole, not cut off with an ellipsis; nor is the Output folder's note.
    const cut = (l: Locator) => l.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(await cut(outcome)).toBe(false);
    expect(await cut(panel.locator(".folder-note"))).toBe(false);
    const p = (await panel.boundingBox())!;
    // Below the panel, not inside it.
    expect(o.y).toBeGreaterThanOrEqual(p.y + p.height);
    // Every option is whole and visible, none covered by anything.
    for (const option of optionsOf(panel)) {
      await option.scrollIntoViewIfNeeded();
      await expect(option).toBeInViewport({ ratio: 1 });
      const b = (await option.boundingBox())!;
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("section")?.getAttribute("aria-labelledby"), { x: b.x + 4, y: b.y + b.height / 2 });
      expect(hit).toBe("openapi-output-heading");
    }
  });
}

// N5: each option's help is one line (the rest in an InfoTip), so at the presenter's 1280×720
// no mode cuts it off at the column's bottom edge.
for (const fixed of [false, true]) {
  for (const oauth of [false, true]) {
    test(`at 1280×720 the options fit whole with ${fixed ? "a Fixed URL" : "an Environment variable"} and OAuth ${oauth ? "on" : "off"}`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      const { panel } = await loadSpec(page);
      if (fixed) await panel.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
      if (oauth) await panel.getByRole("switch", { name: "Generate Auth configurations" }).click();
      const fields = panel.locator(".fields");
      expect(await fields.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
      const last = panel.locator(".field").last().locator("small");
      await expect(last).toBeInViewport({ ratio: 1 });
      // One line each.
      for (const help of await panel.locator(".field small.muted").all()) expect((await help.boundingBox())!.height).toBeLessThan(24);
    });
  }
}

test("recomputing the outcome moves no option and no button", async ({ page }) => {
  const { importer, panel } = await loadSpec(page);
  const outcome = importSummary(importer);
  await expect(outcome).toHaveText("5 requests → 2 files · 3 environments");
  const watched = [...optionsOf(panel), importer.getByRole("button", { name: "Cancel" }), importer.getByRole("button", { name: /^Generate/ })];
  const boxes = () => Promise.all(watched.map((l) => l.boundingBox()));
  const before = await boxes();
  // A Fixed URL writes no environments: a shorter outcome.
  await panel.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await expect(outcome).toHaveText("5 requests → 2 files");
  await panel.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Environment variable" }).click();
  await expect(outcome).toHaveText("5 requests → 2 files · 3 environments");
  expect(await boxes()).toEqual(before);
});

test("the outcome says how many files are written, from the dry run", async ({ page }) => {
  const { importer, panel } = await loadSpec(page);
  // The petstore's operations are tagged pet and store: a file each.
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files · 3 environments");
  // It came from a dry run, which wrote nothing.
  expect(await mockState(page, "openapiCalls")).toEqual([{ mode: "generate", dryRun: true, overwrite: false }]);

  // The grouping decides the files.
  await panel.getByRole("radiogroup", { name: "Organize files by" }).getByRole("radio", { name: "Single file" }).click();
  await expect(importSummary(importer)).toHaveText("5 requests → 1 file · 3 environments");
});

// Not only on hover: the count is a button in the footer's Tab order, its names its description.
test("the outcome's environment names reach the keyboard and screen readers", async ({ page }) => {
  const { importer } = await loadSpec(page);
  const envs = importSummary(importer).getByRole("button", { name: "3 environments" });
  await expect(envs).toHaveAccessibleDescription("New environments: production, local-development, eu.petstore.example.com");
  // Between Back and Cancel in the footer.
  await importer.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(envs).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText("New environments: production, local-development, eu.petstore.example.com");
  // The line reads as before.
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files · 3 environments");
});

test("the outcome names the environments the import creates in its tooltip", async ({ page }) => {
  const { importer, panel } = await loadSpec(page);
  // The mock's petstore has three servers: two described, and one named after its host.
  const envs = importSummary(importer).getByText("3 environments");
  await envs.hover();
  await expect(page.getByRole("tooltip")).toHaveText("New environments: production, local-development, eu.petstore.example.com");

  // A Fixed URL writes no environment per server; with Auth configurations it creates `default`.
  await panel.getByRole("radiogroup", { name: "Base URL" }).getByRole("radio", { name: "Fixed URL" }).click();
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files");
  await panel.getByRole("switch", { name: "Generate Auth configurations" }).click();
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files · default environment");
});

test("the outcome says how many files replace existing ones, from the dry run", async ({ page }) => {
  const { importer } = await loadSpec(page, "?openapiConflicts=1");
  await expect(importSummary(importer)).toHaveText("5 requests → 2 files (1 replaced) · 3 environments");
});

test("in update mode the outcome counts the files the update changes, from the update's dry run", async ({ page }) => {
  const { importer, panel } = await loadSpec(page, "?openapiImport=1");
  // The mock's update adds getInventory to pet.http and removes findPetsByStatus from it.
  await expect(importSummary(importer)).toHaveText("Update import → 1 file updated · sandbox added");
  await expect(panel.getByText("Already imported · your changes are kept")).toBeVisible();
  expect((await mockState(page, "openapiCalls")).at(-1)).toEqual({ mode: "update", dryRun: true, overwrite: false });
});

test("in update mode with another grouping the outcome says what Replace writes, and the folder's note why", async ({ page }) => {
  const { importer, panel } = await loadSpec(page, "?openapiImport=1");
  // Once the folder's import is read, with its grouping.
  await expect(importSummary(importer)).toContainText("Update import →");
  await panel.getByRole("radiogroup", { name: "Organize files by" }).getByRole("radio", { name: "Path" }).click();
  await expect(importSummary(importer)).toHaveText("Replace → 2 files · sandbox added");
  await expect(panel.getByText("Grouped by Tag · to regroup, use Replace")).toBeVisible();
});

// N7: Update import merges only an import of the same specification, so a folder holding
// another's offers Replace, as the title, footer and buttons all say.
test("a folder holding another specification's import offers Replace, not Update import", async ({ page }) => {
  const { importer } = await loadSpec(page, "?openapiImport=other");
  await expect(importer.getByRole("status").filter({ hasText: "Holds “Other API”" })).toBeVisible();
  await expect(importer.getByRole("heading", { level: 2 })).toHaveText("Import OpenAPI specification");
  await expect(importSummary(importer)).toContainText(/^Replace → /);
  const primary = importer.getByRole("button", { name: "Choose another folder" });
  await expect(primary).toBeDisabled();
  await expect(importer.getByRole("button", { name: "Update import" })).toHaveCount(0);
  await expect(importer.getByRole("button", { name: "Replace", exact: true })).toBeEnabled();
  await expect(importer.getByText(/^As last time/)).toHaveCount(0);
  expect((await mockState(page, "openapiCalls")).every((c) => c.mode !== "update")).toBe(true);

  // ⌘Enter doesn't start a merge into another API.
  await importer.getByRole("textbox", { name: "Filter operations" }).focus();
  await page.keyboard.press("Meta+Enter");
  await expect(importer.getByRole("region", { name: "Review update" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: /^Replace/ })).toHaveCount(0);
});

test("another specification's import lends this one none of its options: its Fixed URL is another API's host", async ({ page }) => {
  const { importer } = await loadSpec(page, "?openapiImport=other");
  await expect(importer.getByRole("status").filter({ hasText: "Holds “Other API”" })).toBeVisible();
  await expect(importer.getByRole("radio", { name: "Environment variable" })).toBeChecked();
  await expect(importer.getByRole("textbox", { name: "Base URL variable" })).toHaveValue("baseUrl");
  await expect(importer.getByRole("textbox", { name: "Fixed URL" })).toHaveCount(0);
  await importer.getByRole("button", { name: "Replace", exact: true }).click();
  await page.getByRole("dialog", { name: /^Replace/ }).getByRole("button", { name: "Replace" }).click();
  const written = (await mockState(page, "openapiOptions")) as { baseUrlMode?: string }[];
  expect(written.at(-1)?.baseUrlMode ?? "variable").toBe("variable");
});

test("a folder holding another specification's import says so under the Output folder", async ({ page }) => {
  const { panel } = await loadSpec(page, "?openapiImport=other");
  const warning = panel.getByRole("status").filter({ hasText: "Holds “Other API”" });
  await expect(warning).toHaveText("Holds “Other API” · choose another folder");
  // Directly under the field it is about.
  const [f, w] = [(await folderOf(panel).boundingBox())!, (await warning.boundingBox())!];
  expect(w.y).toBeGreaterThanOrEqual(f.y + f.height);
  expect(w.y - (f.y + f.height)).toBeLessThan(12);
});
