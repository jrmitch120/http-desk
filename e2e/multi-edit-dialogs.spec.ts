// What the four forms that edit across files share (spec #300): Set authorization…, Set
// header…, Rename variable and Rename Auth configuration. Each names what it acts on in
// its title, is one width, takes focus at the first field needing an answer, applies with
// ⌘Enter (and Enter in a text field), shows no summary until there is one to show, lets
// each count of its summary open to the requests' names, mentions unsaved edits only
// when a file has some, and closes with a toast that can show the changed requests.
//
// `?billing=1`: api/billing/invoices.http (List invoices, Create invoice) sits below pets.http.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, dialogSettled, fileText, openApp, openRequest, showEnvironmentMatrix, tab, treeItem, treeMenu, urlBar, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";

const summary = (form: Locator) => form.getByRole("region", { name: "What will change" });
/** The Summary's rows (not the names a row opens). */
const rows = (form: Locator) => summary(form).getByRole("list", { name: "Requests" }).locator(":scope > li");
const apply = (form: Locator) => form.locator("footer .btn.primary");
const heading = (form: Locator) => form.getByRole("heading");

async function open(page: Page, row: string, item: string, title: string): Promise<Locator> {
  if (row === "pets.http" && !(await treeItem(page, "pets.http").isVisible())) await treeItem(page, "api").click();
  await treeMenu(page, row, item);
  const form = dialog(page, title);
  await expect(form).toBeVisible();
  return form;
}

async function choose(page: Page, box: Locator, option: string) {
  await box.click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(box).toHaveText(option);
}

/** Opens Rename everywhere… on the root's `baseUrl` from the Environments matrix. */
async function openRenameVariable(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showEnvironmentMatrix(page);
  const matrix = dialog(page, "Environments").getByRole("group", { name: "Environments matrix" });
  await matrix.locator(".kv-row").filter({ hasText: "baseUrl" }).getByRole("button", { name: "Actions for baseUrl" }).click();
  await page.getByRole("menuitem", { name: "Rename everywhere…", exact: true }).click();
  const form = dialog(page, "Rename variable");
  await expect(form).toBeVisible();
  return form;
}

test("the title names what the form acts on, and every form is one width", async ({ page }) => {
  await openApp(page, "?billing=1");
  const widths: number[] = [];

  let form = await open(page, "pets.http", "Set authorization…", "Set authorization");
  await expect(heading(form)).toHaveText("Set authorization · pets.http");
  // The target is the dialog's description; its name stays the action.
  await expect(form).toHaveAccessibleDescription("pets.http");
  await expect(form).not.toContainText("Applies to");
  await dialogSettled(form);
  widths.push((await form.boundingBox())!.width);
  await form.getByRole("button", { name: "Cancel" }).click();

  form = await open(page, "api", "Set header…", "Set header");
  await expect(heading(form)).toHaveText("Set header · api/ and below");
  await dialogSettled(form);
  widths.push((await form.boundingBox())!.width);
  await form.getByRole("button", { name: "Cancel" }).click();

  // A selection of two requests.
  await treeItem(page, "pets.http").click();
  await treeItem(page, "List pets").click();
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  form = await open(page, "Create pet", "Set header…", "Set header");
  await expect(heading(form)).toHaveText("Set header · 2 selected requests");
  await form.getByRole("button", { name: "Cancel" }).click();

  form = await openRenameVariable(page);
  await expect(heading(form)).toHaveText("Rename variable · baseUrl");
  await dialogSettled(form);
  widths.push((await form.boundingBox())!.width);

  expect(new Set(widths).size).toBe(1);
});

test("focus starts at the first field needing an answer; picking OAuth 2.0 with several configurations goes to the picker", async ({ page }) => {
  await openApp(page, "?billing=1");
  let form = await open(page, "api", "Set header…", "Set header");
  await expect(form.getByLabel("Header name", { exact: true })).toBeFocused();
  await page.keyboard.press("Escape");

  form = await open(page, "api", "Set authorization…", "Set authorization");
  const type = form.getByRole("combobox", { name: "Authorization type" });
  await expect(type).toBeFocused();
  await choose(page, type, "OAuth 2.0");
  await expect(form.getByRole("combobox", { name: "Auth configuration" })).toBeFocused();

  // OAuth 2.0's help is one short line; the rest, the note on where the reference works included, is the ⓘ's.
  expect(await form.evaluate((el) => (el as HTMLElement).innerText)).not.toContain("whose REST Client");
  const info = form.getByRole("button", { name: "About OAuth 2.0" });
  await expect(info).toHaveAccessibleDescription(/HttpDesk acquires it when the request is sent.*It works in Rider, and not in VS Code/s);
  await info.click();
  await expect(page.getByRole("tooltip")).toContainText("It works in Rider");
});

test("no summary until there is a plan: the primary button says what to do first", async ({ page }) => {
  await openApp(page, "?billing=1");
  let form = await open(page, "api", "Set header…", "Set header");
  await expect(summary(form)).toHaveCount(0);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Enter a header name");
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await expect(summary(form)).toBeVisible();
  await expect(apply(form)).toHaveAccessibleName("Set on 5 requests");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  form = await open(page, "api", "Set authorization…", "Set authorization");
  await choose(page, form.getByRole("combobox", { name: "Authorization type" }), "OAuth 2.0");
  await expect(summary(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Choose an Auth configuration");
  await expect(apply(form)).toBeDisabled();

  // A disabled primary reads as "not yet": the plain button's fill, at full opacity, not a dimmed accent.
  const cancel = await form.getByRole("button", { name: "Cancel" }).evaluate((el) => getComputedStyle(el).backgroundColor);
  const style = await apply(form).evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, opacity: getComputedStyle(el).opacity }));
  expect(style).toEqual({ bg: cancel, opacity: "1" });

  await page.keyboard.press("Escape");
  form = await openRenameVariable(page);
  await expect(form.getByRole("region", { name: "References to update" })).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Enter a new name");
  await dialogSettled(form);
  const before = (await apply(form).boundingBox())!.width;
  await form.getByLabel("New name").fill("host");
  await expect(form.getByRole("region", { name: "References to update" })).toBeVisible();
  await expect(apply(form)).toHaveAccessibleName("Rename");
  // The label is sized for both, so the buttons beside it don't move.
  expect((await apply(form).boundingBox())!.width).toBe(before);
});

test("one group that changes says it once; several are added up in a heading", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, "### A\nGET {{baseUrl}}/a\n\n### B\nGET {{baseUrl}}/b\nX-Tenant: acme\n");
  const form = await open(page, "pets.http", "Set header…", "Set header");
  await form.getByLabel("Header name", { exact: true }).fill("X-Trace");
  await expect(rows(form)).toHaveText(["2 requests have no X-Trace, and get it."]);
  await expect(summary(form).getByRole("status")).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Set on 2 requests");

  // Two groups that change (one gets it, one has another value, replaced): added up.
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await expect(rows(form)).toHaveCount(2);
  await expect(summary(form).getByRole("status")).toHaveText("2 requests in pets.http will change.");

  // One group that changes, and one left as it is: nothing to add up.
  await form.getByRole("radio", { name: "Remove" }).click();
  await expect(rows(form)).toHaveText(["1 request has X-Tenant, and loses every line of it, turned on or off.", "1 request has no X-Tenant, and is left as it is."]);
  await expect(summary(form).getByRole("status")).toHaveCount(0);
});

test("each count opens to the requests' names, by file when there are several", async ({ page }) => {
  await openApp(page, "?billing=1");
  const form = await open(page, "api", "Set header…", "Set header");
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  const count = rows(form).first().getByRole("button", { name: "5 requests" });
  await expect(count).toHaveAttribute("aria-expanded", "false");
  await count.click();
  await expect(count).toHaveAttribute("aria-expanded", "true");
  const names = form.getByRole("group", { name: "5 requests" });
  await expect(names).toHaveText(/api\/billing\/invoices\.http\s*List invoices\s*Create invoice\s*api\/pets\.http\s*List pets\s*Create pet\s*Get pet image/);
  await count.click();
  await expect(names).toHaveCount(0);
});

test("the rename's files open to what changes in each", async ({ page }) => {
  await openApp(page);
  const form = await openRenameVariable(page);
  await form.getByLabel("New name").fill("host");
  const file = form.getByRole("list", { name: "Files to update" }).getByRole("button", { name: /api\/pets\.http/ });
  await file.click();
  await expect(form.getByRole("group", { name: "In api/pets.http" })).toHaveText(/List pets\s*Create pet\s*Get pet image/);
});

test("the footer is one short line; unsaved edits are a row, only when a file to change has some", async ({ page }) => {
  await openApp(page);
  let form = await open(page, "pets.http", "Set header…", "Set header");
  await expect(form.locator("footer .note")).toHaveText("Saves immediately · no undo");
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await expect(summary(form)).not.toContainText("unsaved");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await openRequest(page, ["api", "pets.http"], "List pets");
  await tab(page, "List pets").dblclick();
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&x=1");
  await expect(tab(page, "List pets").locator(".dot")).toBeVisible();
  form = await open(page, "pets.http", "Set header…", "Set header");
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await expect(rows(form).last()).toHaveText("pets.http has unsaved edits: it gets the change and stays unsaved.");
});

test("⌘Enter applies, and Enter in a text field applies when it can", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, "### A\nGET {{baseUrl}}/a\nAuthorization: Bearer x\n\n### B\nGET {{baseUrl}}/b\n");
  // Set authorization… opens with no type chosen: ⌘Enter does nothing until one is.
  let form = await open(page, "pets.http", "Set authorization…", "Set authorization");
  await page.keyboard.press("Meta+Enter");
  await expect(form).toBeVisible();
  await choose(page, form.getByRole("combobox", { name: "Authorization type" }), "No Auth");
  await page.keyboard.press("Meta+Enter");
  await expect(form).toHaveCount(0);
  await expect(page.locator(".toast").last()).toContainText("Removed authorization from 1 request in pets.http.");

  // Enter in Set header…'s empty name does nothing; with a name and a value, Enter applies.
  form = await open(page, "pets.http", "Set header…", "Set header");
  await page.keyboard.press("Enter");
  await expect(form).toBeVisible();
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await form.getByRole("textbox", { name: "Header value" }).click();
  await page.keyboard.type("acme");
  await page.keyboard.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.locator(".toast").last()).toContainText("Set X-Tenant on 2 requests in pets.http.");
  expect(await fileText(page, PETS)).toContain("X-Tenant: acme");
});

test("the closing toast's Show files reveals the changed requests in the Explorer", async ({ page }) => {
  await openApp(page, "?billing=1");
  const form = await open(page, "api", "Set header…", "Set header");
  await form.getByLabel("Header name", { exact: true }).fill("X-Tenant");
  await apply(form).click();
  const toast = page.locator(".toast").last();
  await expect(toast).toContainText("Set X-Tenant on 5 requests in 2 files.");
  // Collapse what the edit opened, then ask to see it.
  await treeItem(page, "api").click();
  await expect(treeItem(page, "List pets")).toHaveCount(0);
  await toast.getByRole("button", { name: "Show files" }).click();
  for (const name of ["List pets", "Create pet", "Get pet image", "List invoices", "Create invoice"]) await expect(treeItem(page, name)).toHaveAttribute("aria-selected", "true");
});
