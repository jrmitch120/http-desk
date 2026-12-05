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

const total = (form: Locator) => form.getByRole("status").filter({ hasText: /change|Choose/ });
const authType = (form: Locator) => form.getByRole("combobox", { name: "Authorization type" });
const configuration = (form: Locator) => form.getByRole("combobox", { name: "Auth configuration" });
const files = (form: Locator) => form.getByRole("list", { name: "Files that will change" }).getByRole("listitem");
const warning = (form: Locator) => form.getByRole("group", { name: "Without the Auth configuration" });
const apply = (form: Locator) => form.getByRole("button", { name: "Set authorization", exact: true });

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
  await expect(form).toContainText("Written into every request in api/ and the folders below it");

  // OAuth 2.0 offers both env files' configurations (in Explorer order of their files); with
  // two, none is picked, and nothing can be applied yet.
  await choose(page, authType(form), "OAuth 2.0");
  await configuration(form).click();
  await expect(page.getByRole("option")).toHaveText(["billing", "api"]);
  await page.keyboard.press("Escape");
  await expect(total(form)).toHaveText("Choose an Auth configuration.");
  await expect(apply(form)).toBeDisabled();

  // `api`: pets.http's requests get it (the root's `local` has it, though `staging` doesn't: no
  // warning); invoices.http's env file has no `api` in any environment, so they are warned about.
  await choose(page, configuration(form), "api");
  await expect(form.getByText("2 requests without authorization get it.")).toBeVisible();
  await expect(form.getByRole("checkbox", { name: "Replace another authorization on 1 request" })).toBeChecked();
  await expect(warning(form)).toContainText("2 requests in api/billing/ have no Auth configuration named api: List invoices, Create invoice");
  const anyway = warning(form).getByRole("checkbox", { name: "Set it on those 2 requests in api/billing/ too" });
  await expect(anyway).not.toBeChecked();
  await expect(total(form)).toHaveText("3 requests in pets.http will change.");
  await expect(files(form)).toHaveText([/api\/pets\.http\s*3 requests/]);

  // `billing` turns it round: pets.http is warned about, under the root's env file.
  await choose(page, configuration(form), "billing");
  await expect(warning(form)).toContainText("3 requests in the workspace root have no Auth configuration named billing: List pets, Create pet, Get pet image");
  await expect(total(form)).toHaveText("2 requests in invoices.http will change.");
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
  await warning(form).getByRole("checkbox", { name: "Set it on those 2 requests in api/billing/ too" }).click();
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
  await expect(form).toContainText("Written into each of the 2 requests selected");

  await choose(page, authType(form), "Basic Auth");
  await form.getByRole("textbox", { name: "Username" }).click();
  await page.keyboard.type("{{user}}");
  await form.getByRole("textbox", { name: "Password" }).click();
  await page.keyboard.type("{{password}}");
  await expect(form.getByText("2 requests without authorization get it.")).toBeVisible();
  await expect(total(form)).toHaveText("2 requests in 2 files will change.");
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

test("picking a configuration moves nothing around the warning: each env file's group keeps its room", async ({ page }) => {
  await openApp(page, "?billing=1");
  const form = await setOnApiFolder(page);
  await dialogSettled(form);
  await choose(page, authType(form), "OAuth 2.0");
  const replace = form.getByRole("checkbox", { name: /Replace/ });
  /** Where what is around the warning sits, from the Replace checkbox above it, and the window's height. */
  const around = async () => {
    const [top, status, list, window] = await Promise.all([replace.boundingBox(), total(form).boundingBox(), form.getByRole("list", { name: "Files that will change" }).boundingBox(), form.boundingBox()]);
    return { status: status!.y - top!.y, list: [list!.y - top!.y, list!.height], window: window!.height };
  };
  await choose(page, configuration(form), "api");
  await expect(warning(form)).toContainText("api/billing/");
  const api = await around();
  await choose(page, configuration(form), "billing");
  await expect(warning(form)).toContainText("the workspace root");
  expect(await around()).toEqual(api);
  await warning(form).getByRole("checkbox", { name: /Set it on those 3 requests/ }).click();
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  expect(await around()).toEqual(api);
});
