// Set authorization… on a folder and on a selection of requests (#307, spec #300): the
// Multi-request edit of #306 aimed at every request in a folder and the folders below it
// (files that aren't open included), or at exactly the requests selected in the
// Explorer, across files. The dialog lists the files that will change with how many
// requests in each. Where the target spans several env files, OAuth 2.0 offers the union
// of their Auth configurations, and the requests whose env file has no configuration of
// the chosen name in any environment are warned about, by env file, and each group is
// left out unless ticked.
//
// `?billing=1`: api/billing/ has env files of its own and invoices.http (List invoices,
// Create invoice). The root's `local` has Auth configuration `api` (its `staging` none);
// api/billing/'s `local` has none and its `qa` has `billing`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, dialogSettled, fileText, openApp, openRequest, tab, treeItem, treeMenu, urlBar } from "./helpers";

const PETS = "/demo/api/pets.http";
const INVOICES = "/demo/api/billing/invoices.http";
const JETBRAINS = "/demo/samples/jetbrains.http";
const REFERENCE = (name: string) => `Authorization: Bearer {{$auth.token("${name}")}}`;

const total = (form: Locator) => form.getByRole("status").filter({ hasText: /will change/ });
const authType = (form: Locator) => form.getByRole("combobox", { name: "Authorization type" });
const configuration = (form: Locator) => form.getByRole("combobox", { name: "Auth configuration" });
const files = (form: Locator) => form.getByRole("list", { name: "Files that will change" }).getByRole("listitem");
/** The Summary's rows, one per group of requests that isn't empty. */
const rows = (form: Locator) => form.getByRole("region", { name: "What will change" }).getByRole("list", { name: "Requests" }).locator(":scope > li");
/** The Summary's warning row for the requests of env folder `folder` (as labelled: "api/billing/"). */
const warning = (form: Locator, folder: string) => rows(form).filter({ hasText: `in ${folder} ` });
const apply = (form: Locator) => form.locator("footer .btn.primary");

async function choose(page: Page, box: Locator, option: string) {
  await box.click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(box).toHaveText(option);
}

/** Opens Set authorization… from the `api` folder's menu in the Explorer. */
async function setOnApiFolder(page: Page): Promise<Locator> {
  await treeMenu(page, "api", "Set authorization…");
  const form = dialog(page, "Set authorization");
  await expect(form).toBeVisible();
  return form;
}

test("a folder: every request in it and below, a nested env file's requests warned about and left out", async ({ page }) => {
  await openApp(page, "?billing=1");
  const [pets, invoices] = [await fileText(page, PETS), await fileText(page, INVOICES)];
  const form = await setOnApiFolder(page);
  await expect(form.getByRole("heading")).toHaveText("Set authorization · api/ and below");

  // OAuth 2.0 offers both env files' configurations (in Explorer order of their files); with
  // two, none is picked, and nothing can be applied yet.
  await choose(page, authType(form), "OAuth 2.0");
  await configuration(form).click();
  await expect(page.getByRole("option")).toHaveText(["billing", "api"]);
  await page.keyboard.press("Escape");
  await expect(form.getByRole("region", { name: "What will change" })).toHaveCount(0);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Choose an Auth configuration");

  // `api`: pets.http's requests get it (the root's `local` has it, though `staging` doesn't: no
  // warning); invoices.http's env file has no `api` in any environment, so they are warned about.
  await choose(page, configuration(form), "api");
  await expect(rows(form)).toHaveText([
    "2 requests have no authorization, and get it.",
    /1 request has another authorization, and is replaced with this one\.\s*Replace$/,
    /2 requests in api\/billing\/ have no Auth configuration named api\.\s*Set anyway$/,
  ]);
  await expect(rows(form).nth(1).getByRole("checkbox", { name: "Replace" })).toBeChecked();
  const anyway = warning(form, "api/billing/").getByRole("checkbox", { name: "Set anyway" });
  await expect(anyway).not.toBeChecked();
  await expect(total(form)).toHaveText("3 requests in pets.http will change.");
  // Only one file will change: the total names it, with no list of files.
  await expect(files(form)).toHaveCount(0);

  // `billing` turns it round: pets.http is warned about, under the root's env file.
  await choose(page, configuration(form), "billing");
  await expect(warning(form, "the workspace root")).toContainText("3 requests in the workspace root have no Auth configuration named billing.");
  // Its count opens to the requests warned about.
  await warning(form, "the workspace root").getByRole("button", { name: "3 requests" }).click();
  await expect(form.getByRole("group", { name: "3 requests" })).toHaveText(/List pets\s*Create pet\s*Get pet image/);
  await expect(warning(form, "api/billing/")).toHaveCount(0);
  await expect(rows(form).first()).toHaveText("2 requests have no authorization, and get it.");
  await expect(total(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Set on 2 requests");
  await choose(page, configuration(form), "api");

  await apply(form).click();
  await expect(form).toHaveCount(0);
  await expect(page.locator(".toast")).toContainText("Set authorization on 3 requests in pets.http.");
  expect(await fileText(page, INVOICES)).toBe(invoices);
  expect(await fileText(page, PETS)).toBe(
    pets.replace("Authorization: Bearer {{token}}", REFERENCE("api")).replace("POST {{baseUrl}}/pets\n", `POST {{baseUrl}}/pets\n${REFERENCE("api")}\n`).replace("GET {{baseUrl}}/png/{{petId}}", `GET {{baseUrl}}/png/{{petId}}\n${REFERENCE("api")}`),
  );
});

test("a folder: ticking the warned requests writes the reference to them too, a file that wasn't open included", async ({ page }) => {
  await openApp(page, "?billing=1");
  const invoices = await fileText(page, INVOICES);
  const form = await setOnApiFolder(page);
  await choose(page, authType(form), "OAuth 2.0");
  await choose(page, configuration(form), "api");
  await warning(form, "api/billing/").getByRole("checkbox", { name: "Set anyway" }).click();
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  await expect(files(form)).toHaveText([/api\/billing\/invoices\.http\s*2 requests/, /api\/pets\.http\s*3 requests/]);

  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 5 requests in 2 files.");
  expect(await fileText(page, INVOICES)).toBe(
    invoices.replace("GET {{baseUrl}}/invoices\n", `GET {{baseUrl}}/invoices\n${REFERENCE("api")}\n`).replace("POST {{baseUrl}}/invoices\n", `POST {{baseUrl}}/invoices\n${REFERENCE("api")}\n`),
  );
  expect(await fileText(page, PETS)).toContain(`POST {{baseUrl}}/pets\n${REFERENCE("api")}\n`);
});

test("a folder is refused, with no file changed, while a view of one of its files holds text that doesn't parse", async ({ page }) => {
  await openApp(page, "?billing=1");
  const [pets, invoices] = [await fileText(page, PETS), await fileText(page, INVOICES)];
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "View file as text" }).click();
  await page.locator(".cm-line", { hasText: "POST {{baseUrl}}/pets" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".cm-underline-error")).toContainText(" and more");

  await treeMenu(page, "api", "Set authorization…");
  await expect(page.locator(".toast")).toContainText("The text in pets.http's file view doesn't parse, so pets.http can't be changed until it does.");
  await expect(dialog(page, "Set authorization")).toHaveCount(0);
  expect([await fileText(page, PETS), await fileText(page, INVOICES)]).toEqual([pets, invoices]);
});

test("a selection: exactly the selected requests, across files; a clean file saved, one with unsaved edits left unsaved", async ({ page }) => {
  await openApp(page);
  const [pets, jetbrains] = [await fileText(page, PETS), await fileText(page, JETBRAINS)];
  // An unsaved edit in pets.http.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&x=1");
  await expect(tab(page, "List pets").locator(".dot")).toBeVisible();
  for (const row of ["samples", "jetbrains.http"]) await treeItem(page, row).click();

  await treeItem(page, "Create pet").click();
  await treeItem(page, "Get request with a header").click({ modifiers: ["Meta"] });
  await expect(page.getByRole("treeitem", { selected: true })).toHaveCount(2);
  await treeMenu(page, "Get request with a header", "Set authorization…");
  const form = dialog(page, "Set authorization");
  await expect(form.getByRole("heading")).toHaveText("Set authorization · 2 selected requests");

  await choose(page, authType(form), "Basic Auth");
  await form.getByRole("textbox", { name: "Username" }).click();
  await page.keyboard.type("{{user}}");
  await form.getByRole("textbox", { name: "Password" }).click();
  await page.keyboard.type("{{password}}");
  // One group, and a row for the file with unsaved edits; the files below.
  await expect(rows(form)).toHaveText(["2 requests have no authorization, and get it.", "pets.http has unsaved edits: it gets the change and stays unsaved."]);
  await expect(total(form)).toHaveCount(0);
  await expect(files(form)).toHaveText([/api\/pets\.http\s*1 request$/, /samples\/jetbrains\.http\s*1 request$/]);

  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 2 requests in 2 files. pets.http had unsaved edits, so it was left unsaved.");
  // jetbrains.http is saved, with only the selected request changed; pets.http is not written.
  expect(await fileText(page, JETBRAINS)).toBe(jetbrains.replace("GET {{host}}/get?show_env=1\n", "GET {{host}}/get?show_env=1\nAuthorization: Basic {{user}} {{password}}\n"));
  expect(await fileText(page, PETS)).toBe(pets);
  // ...and pets.http's open tab has it, its other requests not.
  await tab(page, "Create pet").click();
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(page.getByRole("combobox", { name: "Authorization type" })).toHaveText("Basic Auth");
  await tab(page, "List pets").click();
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(page.getByRole("combobox", { name: "Authorization type" })).toHaveText("Bearer Token");
});

test("picking a configuration moves nothing above or beside it: the window keeps its top, the Summary grows downward", async ({ page }) => {
  await openApp(page, "?billing=1");
  const form = await setOnApiFolder(page);
  await dialogSettled(form);
  await choose(page, authType(form), "OAuth 2.0");
  const summary = form.getByRole("region", { name: "What will change" });
  /** Where the window, the type and configuration pickers and the Summary's top sit. */
  const boxes = async () => {
    const [window, type, picker, plan] = await Promise.all([form.boundingBox(), authType(form).boundingBox(), configuration(form).boundingBox(), summary.boundingBox()]);
    return { window: window!.y, type: [type!.x, type!.y], picker: [picker!.x, picker!.y], plan: plan!.y };
  };
  await choose(page, configuration(form), "api");
  await expect(warning(form, "api/billing/")).toBeVisible();
  const api = await boxes();
  await choose(page, configuration(form), "billing");
  await expect(warning(form, "the workspace root")).toBeVisible();
  expect(await boxes()).toEqual(api);
  const before = (await summary.boundingBox())!.height;
  // A list of files appears below the rows: the Summary, and the window, grow downward.
  await warning(form, "the workspace root").getByRole("checkbox", { name: "Set anyway" }).click();
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  await expect(files(form)).toHaveCount(2);
  expect(await boxes()).toEqual(api);
  expect((await summary.boundingBox())!.height).toBeGreaterThan(before);
});
