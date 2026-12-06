// Set authorization… on a Request file (#306, spec #300): a Multi-request edit that
// writes one authorization into every request of the file (ADR 0015). The dialog is
// the request's own Authorization editor, every type, on a scratch authorization, with
// what will happen: requests to set, requests that already have it (left untouched),
// and requests with another one under Replace. Applying follows Rename variable's
// contract: a clean file is saved at once, one with unsaved edits stays unsaved.
//
// The mocked environment `local` has one Auth configuration, `api`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, fileText, openApp, openRequest, tab, treeItem, treeMenu, urlBar, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";

/** pets.http with one request of each kind Set authorization… tells apart, each with a comment and spacing a full render would restyle. */
const MIXED = `@petId = 1

### Same
// already right
GET {{baseUrl}}/a
Authorization: Bearer {{$auth.token("api")}}

### None
GET   {{baseUrl}}/b
Accept:application/json

### Digest
GET {{baseUrl}}/c
# hand-written
Authorization: Digest username="u"
Accept: */*

### Off
GET {{baseUrl}}/d
#~ Authorization: Bearer {{$auth.token("api")}}
`;

/** The Summary's heading: how many requests will change, where several groups change. */
const total = (form: Locator) => form.getByRole("status").filter({ hasText: /will change/ });
/** The Summary's rows, one per group of requests that isn't empty (not the names a row's count opens). */
const rows = (form: Locator) => form.getByRole("region", { name: "What will change" }).getByRole("list", { name: "Requests" }).locator(":scope > li");
/** The primary button, named for what it does ("Set on 3 requests"). */
const apply = (form: Locator) => form.locator("footer .btn.primary");
const authType = (form: Locator) => form.getByRole("combobox", { name: "Authorization type" });

/** Opens Set authorization… from pets.http's menu in the Explorer. */
async function openSetAuthorization(page: Page): Promise<Locator> {
  if (!(await treeItem(page, "pets.http").isVisible())) await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Set authorization…");
  const form = dialog(page, "Set authorization");
  await expect(form).toBeVisible();
  return form;
}

/** Picks `type` in the dialog's Type list. */
async function chooseType(page: Page, form: Locator, type: string) {
  await authType(form).click();
  await page.getByRole("option", { name: type, exact: true }).click();
  await expect(authType(form)).toHaveText(type);
}

test("sets OAuth 2.0 across a file: counts first, then only the authorization lines change", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetAuthorization(page);

  // Every type, starting with No Auth; none is chosen yet.
  await authType(form).click();
  await expect(page.getByRole("option")).toHaveText(["No Auth", "Basic Auth", "Bearer Token", "OAuth 2.0", "API Key"]);
  await page.keyboard.press("Escape");

  // OAuth 2.0 offers the file's Auth configurations; `api` is the only one, so it's chosen.
  await chooseType(page, form, "OAuth 2.0");
  await expect(form.getByRole("combobox", { name: "Auth configuration" })).toHaveText("api");

  // What will happen, before anything is written: one row per group, Replace on the row it decides.
  await expect(rows(form)).toHaveText([
    "1 request has no authorization, and gets it.",
    /2 requests have another authorization, and are replaced with this one\.\s*Replace$/,
    "1 request already has it, and is left as it is.",
  ]);
  await expect(rows(form).nth(1).getByRole("checkbox", { name: "Replace" })).toBeChecked();
  await expect(total(form)).toHaveText("3 requests in pets.http will change.");
  await expect(form.locator("footer")).toContainText("Saves immediately · no undo");
  await expect(apply(form)).toHaveAccessibleName("Set on 3 requests");
  expect(await fileText(page, PETS)).toBe(MIXED);

  await apply(form).click();
  await expect(form).toHaveCount(0);
  await expect(page.locator(".toast")).toContainText("Set authorization on 3 requests in pets.http.");

  // Saved at once (it had no unsaved edits). Same is untouched, bytes included; the others
  // change only in their authorization lines, and none is left with a second one.
  const reference = 'Authorization: Bearer {{$auth.token("api")}}';
  expect(await fileText(page, PETS)).toBe(
    MIXED.replace("GET   {{baseUrl}}/b\n", `GET   {{baseUrl}}/b\n${reference}\n`)
      .replace("GET {{baseUrl}}/c\n", `GET {{baseUrl}}/c\n${reference}\n`)
      .replace('Authorization: Digest username="u"\n', "")
      .replace(`#~ ${reference}`, reference),
  );
});

test("unticking Replace skips requests that have another authorization", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetAuthorization(page);
  await chooseType(page, form, "OAuth 2.0");
  await form.getByRole("checkbox", { name: "Replace" }).click();
  // The row says what unticking it does.
  await expect(rows(form).nth(1)).toContainText("2 requests have another authorization, and are left as they are.");
  // One group changes now: its row says it, with no total to add up.
  await expect(total(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Set on 1 request");
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 1 request in pets.http.");

  expect(await fileText(page, PETS)).toBe(MIXED.replace("GET   {{baseUrl}}/b\n", 'GET   {{baseUrl}}/b\nAuthorization: Bearer {{$auth.token("api")}}\n'));
});

test("opens with no type chosen: nothing is planned or applied until one is, and the Type list has focus", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetAuthorization(page);
  await expect(authType(form)).toBeFocused();
  await expect(authType(form)).toHaveText("Choose…");
  await expect(form.getByRole("region", { name: "What will change" })).toHaveCount(0);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Choose a type");

  // ⌘/Ctrl+Enter does nothing yet: no authorization is removed.
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(form).toBeVisible();
  expect(await fileText(page, PETS)).toBe(MIXED);
});

test("No Auth removes every authorization and leaves requests without one alone", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetAuthorization(page);
  await chooseType(page, form, "No Auth");
  // No Remove checkbox: like Set header…'s Remove, every request with authorization loses it,
  // turned off and hand-written ones included.
  await expect(rows(form)).toHaveText(["3 requests have authorization, and lose it.", "1 request has none, and is left as it is."]);
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await expect(total(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Remove from 3 requests");
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Removed authorization from 3 requests in pets.http.");

  expect(await fileText(page, PETS)).toBe(
    MIXED.replace('Authorization: Bearer {{$auth.token("api")}}\n', "")
      .replace('Authorization: Digest username="u"\n', "")
      .replace('#~ Authorization: Bearer {{$auth.token("api")}}\n', ""),
  );
});

test("Replace is ticked whenever the dialog opens, and No Auth removes even after Replace was unticked", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  let form = await openSetAuthorization(page);
  await chooseType(page, form, "OAuth 2.0");
  const replace = form.getByRole("checkbox", { name: "Replace" });
  await expect(replace).toBeChecked();
  await replace.click();
  await expect(replace).not.toBeChecked();

  // Switching to No Auth: Replace's choice doesn't carry over, every authorization goes.
  await chooseType(page, form, "No Auth");
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Remove from 3 requests");

  // A new opening starts afresh: no type chosen, and Replace ticked again for the other types.
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toHaveCount(0);
  form = await openSetAuthorization(page);
  await expect(authType(form)).toHaveText("Choose…");
  await expect(apply(form)).toHaveAccessibleName("Choose a type");
  await chooseType(page, form, "OAuth 2.0");
  await expect(form.getByRole("checkbox", { name: "Replace" })).toBeChecked();
});

test("Basic Auth with variables; a file with unsaved edits is changed and left unsaved, and open tabs show it at once", async ({ page }) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  // An unsaved edit in List pets, and Create pet open in the Preview tab.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await tab(page, "List pets").dblclick();
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&x=1");
  await expect(tab(page, "List pets").locator(".dot")).toBeVisible();
  await treeItem(page, "Create pet").click();
  await expect(tab(page, "Create pet")).toHaveClass(/preview/);
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  const form = await openSetAuthorization(page);
  await chooseType(page, form, "Basic Auth");
  await form.getByRole("textbox", { name: "Username" }).click();
  await page.keyboard.type("{{user}}");
  await form.getByRole("textbox", { name: "Password" }).click();
  await page.keyboard.type("{{password}}");
  await expect(total(form)).toHaveText("3 requests in pets.http will change.");
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 3 requests in pets.http. pets.http had unsaved edits, so it was left unsaved.");

  // Nothing written; the open Preview tab shows it at once, and is still a Preview tab.
  expect(await fileText(page, PETS)).toBe(before);
  await expect(tab(page, "Create pet")).toHaveClass(/preview/);
  await expect(page.getByRole("combobox", { name: "Authorization type" })).toHaveText("Basic Auth");
  await expect(page.getByRole("textbox", { name: "Username" })).toHaveText("{{user}}");
});

test("is refused, with nothing changed, while the file's file view holds text that doesn't parse", async ({ page }) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "View file as text" }).click();
  await page.locator(".cm-line", { hasText: "POST {{baseUrl}}/pets" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".cm-underline-error")).toContainText(" and more");

  await treeMenu(page, "pets.http", "Set authorization…");
  await expect(page.locator(".toast")).toContainText("The text in pets.http's file view doesn't parse, so pets.http can't be changed until it does.");
  await expect(dialog(page, "Set authorization")).toHaveCount(0);
  expect(await fileText(page, PETS)).toBe(before);
});

test("is refused, with nothing changed, while a request's Source view holds text that doesn't parse", async ({ page }) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: ".http", exact: true }).click();
  await page.locator(".source-code .cm-line", { hasText: "POST {{baseUrl}}/pets" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".source-code .cm-underline-error")).toContainText(" and more");

  await treeMenu(page, "pets.http", "Set authorization…");
  await expect(page.locator(".toast")).toContainText(`The source of "Create pet" doesn't parse, so it can't be changed until it does.`);
  await expect(dialog(page, "Set authorization")).toHaveCount(0);
  expect(await fileText(page, PETS)).toBe(before);
});

test("an Orphaned tab is left alone: its request is in no file", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  // Another editor removes List pets: its tab is left Orphaned, with its Bearer token.
  await page.evaluate((path) => {
    type Mock = { files: Record<string, { requests: { name: string }[] }>; changeFile(path: string, file: unknown): Promise<void> };
    const mock = (window as unknown as { __mock: Mock }).__mock;
    const file = mock.files[path];
    return mock.changeFile(path, { ...file, requests: file.requests.filter((r) => r.name !== "List pets") });
  }, PETS);
  await expect(tab(page, "List pets")).toHaveClass(/\borphaned\b/);

  const form = await openSetAuthorization(page);
  await chooseType(page, form, "OAuth 2.0");
  // Only the group that isn't empty: no Replace, as no request has another authorization.
  await expect(rows(form)).toHaveText(["2 requests have no authorization, and get it."]);
  await expect(form.getByRole("checkbox", { name: "Replace" })).toHaveCount(0);
  await expect(total(form)).toHaveCount(0);
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 2 requests in pets.http.");

  await tab(page, "List pets").click();
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(page.getByRole("combobox", { name: "Authorization type" })).toHaveText("Bearer Token");
  await expect(page.getByRole("textbox", { name: "Token" })).toHaveText("{{token}}");
});

test("can't be applied while OAuth 2.0 is chosen with no Auth configuration picked", async ({ page }) => {
  // `?signIn=never` gives `local` a second configuration, `user`, so choosing OAuth 2.0 picks none.
  await openApp(page, "?signIn=never");
  const form = await openSetAuthorization(page);
  await chooseType(page, form, "OAuth 2.0");
  // No Summary until there is a plan to show: the button says what to do first.
  await expect(form.getByRole("region", { name: "What will change" })).toHaveCount(0);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Choose an Auth configuration");
  await form.getByRole("combobox", { name: "Auth configuration" }).click();
  await page.getByRole("option", { name: "api", exact: true }).click();
  await expect(total(form)).toHaveText("3 requests in pets.http will change.");
  await expect(apply(form)).toBeEnabled();
  await expect(apply(form)).toHaveAccessibleName("Set on 3 requests");
});

test("a file whose save fails is named in the closing message, which is an error, and is left unsaved", async ({ page }) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  const form = await openSetAuthorization(page);
  await page.evaluate((path) => ((window as unknown as { __mock: { httpSaveFails: string[] } }).__mock.httpSaveFails = [path]), PETS);
  await chooseType(page, form, "OAuth 2.0");
  await apply(form).click();
  const closing = page.locator(".toast", { hasText: "Set authorization on" });
  await expect(closing.locator(".selectable")).toHaveText("Set authorization on 3 requests in pets.http. pets.http couldn't be saved, so it was left unsaved.");
  await expect(closing).toHaveClass(/error/);
  expect(await fileText(page, PETS)).toBe(before);
  await expect(treeItem(page, "pets.http").locator(".dot")).toBeVisible();
});

test("a single request: its menu offers Set authorization… for it alone", async ({ page }) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeMenu(page, "Create pet", "Set authorization…");
  const form = dialog(page, "Set authorization");
  await expect(form.getByRole("heading")).toHaveText("Set authorization · Create pet");
  // It has none: No Auth has nothing to change, said on the button rather than left unexplained.
  await chooseType(page, form, "No Auth");
  await expect(rows(form)).toHaveText(["1 request has none, and is left as it is."]);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Nothing to change");
  // One file: no list of files.
  await expect(form.getByRole("list", { name: "Files that will change" })).toHaveCount(0);
  await chooseType(page, form, "OAuth 2.0");
  await expect(rows(form)).toHaveText(["1 request has no authorization, and gets it."]);
  await expect(total(form)).toHaveCount(0);
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText("Set authorization on 1 request in pets.http.");
  expect(await fileText(page, PETS)).toBe(before.replace("POST {{baseUrl}}/pets\n", 'POST {{baseUrl}}/pets\nAuthorization: Bearer {{$auth.token("api")}}\n'));
});

test("Open Environments leaves the dialog for the Environments window rather than opening under it", async ({ page }) => {
  await openApp(page);
  const form = await openSetAuthorization(page);
  await chooseType(page, form, "OAuth 2.0");
  await form.getByRole("button", { name: "Open Environments" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page, "Environments")).toBeVisible();
});
