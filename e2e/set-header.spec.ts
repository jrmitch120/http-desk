// Set header… (#308, spec #300): a Multi-request edit of one header on every request of a
// Request file, of a folder and the folders below it, or of a selection (ADR 0015). Set
// adds the header after the last header where it is missing and changes it where present
// (in place, in its own casing, turned on, further occurrences dropped); Remove takes
// every occurrence from every request that has it, with no Replace to untick. Counts,
// Replace (for Set), refusal, save rules and the closing message are Set authorization…'s. Each changed request differs only in that header's lines.
//
// `?billing=1`: api/billing/invoices.http (List invoices, Create invoice) sits below pets.http.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  dialog,
  dialogSettled,
  fileText,
  openApp,
  openRequest,
  tab,
  treeItem,
  treeMenu,
  urlBar,
  writeFileText,
} from "./helpers";

const PETS = "/demo/api/pets.http";
const INVOICES = "/demo/api/billing/invoices.http";

/** pets.http with one request of each kind Set header… tells apart, each with spacing a full render would restyle. */
const MIXED = `@petId = 1

### Missing
GET   {{baseUrl}}/a
Accept:application/json

### Same
// tenant
GET {{baseUrl}}/b
X-Tenant: {{tenant}}

### Other
GET {{baseUrl}}/c
x-tenant: acme
Accept: */*

### Off
GET {{baseUrl}}/d
#~ X-Tenant: {{tenant}}

### Twice
GET {{baseUrl}}/e
X-TENANT: old
Accept: */*
X-Tenant: older
`;

/** The Summary's heading: how many requests will change, where several groups change. */
const total = (form: Locator) =>
  form.getByRole("status").filter({ hasText: /will change/ });
const name = (form: Locator) => form.getByLabel("Header name", { exact: true });
const value = (form: Locator) =>
  form.getByRole("textbox", { name: "Header value" });
/** The Summary's rows, one per group of requests that isn't empty. */
const rows = (form: Locator) =>
  form
    .getByRole("region", { name: "What will change" })
    .getByRole("list", { name: "Requests" })
    .locator(":scope > li");
/** The primary button, named for what it does ("Set on 3 requests"). */
const apply = (form: Locator) => form.locator("footer .btn.primary");
const files = (form: Locator) =>
  form
    .getByRole("list", { name: "Files that will change" })
    .getByRole("listitem");

async function openSetHeader(page: Page, row: string): Promise<Locator> {
  if (row === "pets.http" && !(await treeItem(page, "pets.http").isVisible()))
    await treeItem(page, "api").click();
  await treeMenu(page, row, "Set header…");
  const form = dialog(page, "Set header");
  await expect(form).toBeVisible();
  return form;
}

test("Set across a file: counts first, then only that header's lines change", async ({
  page,
}) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetHeader(page, "pets.http");
  // No Summary until there is a name: the button says what to do first.
  await expect(
    form.getByRole("region", { name: "What will change" }),
  ).toHaveCount(0);
  await expect(apply(form)).toBeDisabled();
  await expect(apply(form)).toHaveAccessibleName("Enter a header name");

  await name(form).fill("X-Tenant");
  // The value offers the variables in scope, and is written as typed.
  await value(form).click();
  await page.keyboard.type("{{base");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText(
    "baseUrl",
  );
  for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("{{tenant}}");
  await expect(value(form)).toHaveText("{{tenant}}");

  await expect(rows(form)).toHaveText([
    "1 request has no X-Tenant, and gets it.",
    /3 requests have another value, and are changed to this one\.\s*Replace$/,
    "1 request already has it, and is left as it is.",
  ]);
  await expect(
    rows(form).nth(1).getByRole("checkbox", { name: "Replace" }),
  ).toBeChecked();
  await expect(total(form)).toHaveText("4 requests in pets.http will change.");
  await expect(form.locator("footer")).toContainText(
    "Saves immediately · no undo",
  );
  await expect(apply(form)).toHaveAccessibleName("Set on 4 requests");
  expect(await fileText(page, PETS)).toBe(MIXED);

  await apply(form).click();
  await expect(form).toHaveCount(0);
  await expect(page.locator(".toast")).toContainText(
    "Set X-Tenant on 4 requests in pets.http.",
  );
  expect(await fileText(page, PETS)).toBe(
    MIXED.replace(
      "Accept:application/json\n",
      "Accept:application/json\nX-Tenant: {{tenant}}\n",
    )
      .replace("x-tenant: acme", "x-tenant: {{tenant}}")
      .replace("#~ X-Tenant: {{tenant}}", "X-Tenant: {{tenant}}")
      .replace("X-TENANT: old", "X-TENANT: {{tenant}}")
      .replace("X-Tenant: older\n", ""),
  );
});

test("unticking Replace skips requests with another value", async ({
  page,
}) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetHeader(page, "pets.http");
  await name(form).fill("x-tenant");
  await value(form).click();
  await page.keyboard.type("{{tenant}}");
  await form.getByRole("checkbox", { name: "Replace" }).click();
  await expect(rows(form).nth(1)).toContainText(
    "3 requests have another value, and are left as they are.",
  );
  await expect(total(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Set on 1 request");
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText(
    "Set x-tenant on 1 request in pets.http.",
  );
  expect(await fileText(page, PETS)).toBe(
    MIXED.replace(
      "Accept:application/json\n",
      "Accept:application/json\nx-tenant: {{tenant}}\n",
    ),
  );
});

test("Remove takes every occurrence, turned on or off, and leaves requests without it alone", async ({
  page,
}) => {
  await openApp(page);
  await writeFileText(page, PETS, MIXED);
  const form = await openSetHeader(page, "pets.http");
  await form.getByRole("radio", { name: "Remove" }).click();
  await expect(value(form)).toHaveCount(0);
  await name(form).fill("X-TENANT");
  // Remove has no Replace: every request with it loses it.
  await expect(rows(form)).toHaveText([
    "4 requests have X-TENANT, and lose every line of it, turned on or off.",
    "1 request has no X-TENANT, and is left as it is.",
  ]);
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await expect(total(form)).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Remove from 4 requests");
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText(
    "Removed X-TENANT from 4 requests in pets.http.",
  );
  expect(await fileText(page, PETS)).toBe(
    MIXED.replace("X-Tenant: {{tenant}}\n", "")
      .replace("x-tenant: acme\n", "")
      .replace("#~ X-Tenant: {{tenant}}\n", "")
      .replace("X-TENANT: old\n", "")
      .replace("X-Tenant: older\n", ""),
  );
});

test("offers the usual header-name suggestions", async ({ page }) => {
  await openApp(page);
  const form = await openSetHeader(page, "pets.http");
  await name(form).click();
  await page.keyboard.type("accept-l");
  await expect(
    page.getByRole("listbox", { name: "Header suggestions" }),
  ).toContainText("Accept-Language");
});

test("refuses the Authorization header and points to Set authorization…", async ({
  page,
}) => {
  await openApp(page);
  const form = await openSetHeader(page, "pets.http");
  await name(form).fill("authorization");
  await expect(form.getByRole("alert")).toContainText(
    "Every request ends with exactly one Authorization: change it with Set authorization…",
  );
  await expect(apply(form)).toBeDisabled();
  await form.getByRole("button", { name: "Set authorization…" }).click();
  await expect(form).toHaveCount(0);
  await expect(
    dialog(page, "Set authorization").getByRole("heading"),
  ).toHaveText("Set authorization · pets.http");
});

test("a folder: Set across files, one with unsaved edits left unsaved; then Remove", async ({
  page,
}) => {
  await openApp(page, "?billing=1");
  const invoices = await fileText(page, INVOICES);
  const pets = await fileText(page, PETS);
  // An unsaved edit in invoices.http, open in a tab.
  await openRequest(page, ["api", "billing", "invoices.http"], "List invoices");
  await tab(page, "List invoices").dblclick();
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?x=1");
  await expect(tab(page, "List invoices").locator(".dot")).toBeVisible();

  let form = await openSetHeader(page, "api");
  await expect(form.getByRole("heading")).toHaveText(
    "Set header · api/ and below",
  );
  await name(form).fill("X-Tenant");
  await value(form).click();
  await page.keyboard.type("{{tenant}}");
  // One group, its count naming the files, and a row for the file with unsaved edits.
  await expect(rows(form)).toHaveText([
    "5 requests in 2 files have no X-Tenant, and get it.",
    "invoices.http has unsaved edits: it gets the change and stays unsaved.",
  ]);
  // No list of files below: the row opens to its requests' names, by file.
  await expect(files(form)).toHaveCount(0);
  await rows(form).first().click();
  await expect(rows(form).first().getByRole("group", { name: "5 requests in 2 files" })).toHaveText(
    /api\/billing\/invoices\.http\s*List invoices\s*Create invoice\s*api\/pets\.http/,
  );
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText(
    "Set X-Tenant on 5 requests in 2 files. invoices.http had unsaved edits, so it was left unsaved.",
  );
  expect(await fileText(page, INVOICES)).toBe(invoices);
  const written = await fileText(page, PETS);
  expect(written.match(/^X-Tenant: \{\{tenant\}\}$/gm)).toHaveLength(3);
  expect(written.replace(/^X-Tenant: \{\{tenant\}\}\n/gm, "")).toBe(pets);
  // The open tab shows it at once.
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await expect
    .poll(() =>
      page
        .locator(".c-name")
        .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)),
    )
    .toContain("X-Tenant");

  form = await openSetHeader(page, "api");
  await form.getByRole("radio", { name: "Remove" }).click();
  await name(form).fill("x-tenant");
  await expect(apply(form)).toHaveAccessibleName("Remove from 5 requests");
  await apply(form).click();
  await expect(page.locator(".toast").last()).toContainText(
    "Removed x-tenant from 5 requests in 2 files.",
  );
  expect(await fileText(page, PETS)).toBe(pets);
});

test("is refused, with nothing changed, while the file's file view holds text that doesn't parse", async ({
  page,
}) => {
  await openApp(page);
  const before = await fileText(page, PETS);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "View file as text" }).click();
  await page.locator(".cm-line", { hasText: "POST {{baseUrl}}/pets" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.locator(".cm-underline-error")).toContainText(" and more");

  await treeMenu(page, "pets.http", "Set header…");
  await expect(page.locator(".toast")).toContainText(
    "The text in pets.http's file view doesn't parse, so pets.http can't be changed until it does.",
  );
  await expect(dialog(page, "Set header")).toHaveCount(0);
  expect(await fileText(page, PETS)).toBe(before);
});

test("a selection: exactly the selected requests", async ({ page }) => {
  await openApp(page);
  const pets = await fileText(page, PETS);
  await treeItem(page, "api").click();
  await treeItem(page, "pets.http").click();
  await treeItem(page, "Create pet").click();
  await treeItem(page, "List pets").click({ modifiers: ["Meta"] });
  await expect(page.getByRole("treeitem", { selected: true })).toHaveCount(2);
  await treeMenu(page, "List pets", "Set header…");
  const form = dialog(page, "Set header");
  await expect(form.getByRole("heading")).toHaveText(
    "Set header · 2 selected requests",
  );
  await name(form).fill("X-Trace");
  await value(form).click();
  await page.keyboard.type("on");
  await expect(rows(form)).toHaveText(["2 requests have no X-Trace, and get it."]);
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText(
    "Set X-Trace on 2 requests in pets.http.",
  );
  const written = await fileText(page, PETS);
  expect(written.match(/^X-Trace: on$/gm)).toHaveLength(2);
  expect(written.replace(/^X-Trace: on\n/gm, "")).toBe(pets);
});

test("Set turns a turned-off Headers section on, so the header is sent", async ({
  page,
}) => {
  await openApp(page);
  const text = `### Off
# @httpdesk-disabled headers
GET {{baseUrl}}/a
#~ X-Tenant: {{tenant}}
#~ Accept: */*
`;
  await writeFileText(page, PETS, text);
  const form = await openSetHeader(page, "pets.http");
  await name(form).fill("X-Tenant");
  await value(form).click();
  await page.keyboard.type("{{tenant}}");
  // Written but not sent: another value, under Replace.
  await expect(rows(form)).toHaveText([
    /1 request has another value, and is changed to this one\.\s*Replace$/,
  ]);
  await expect(form.getByRole("checkbox", { name: "Replace" })).toBeChecked();
  await apply(form).click();
  await expect(page.locator(".toast")).toContainText(
    "Set X-Tenant on 1 request in pets.http.",
  );
  expect(await fileText(page, PETS)).toBe(
    "### Off\nGET {{baseUrl}}/a\nX-Tenant: {{tenant}}\nAccept: */*\n",
  );
});

test("refuses a header some request's API Key auth is sent in, and points to Set authorization…", async ({
  page,
}) => {
  await openApp(page);
  await writeFileText(
    page,
    PETS,
    "### Keyed\n# @httpdesk-auth apikey header X-Api-Key\nGET {{baseUrl}}/a\nX-Api-Key: {{key}}\n\n### Plain\nGET {{baseUrl}}/b\n",
  );
  const form = await openSetHeader(page, "pets.http");
  await name(form).fill("x-api-key");
  await expect(form.getByRole("alert")).toHaveText(
    "x-api-key is the API key of 1 request: change it with Set authorization…",
  );
  await expect(apply(form)).toBeDisabled();
  await form.getByRole("radio", { name: "Remove" }).click();
  await expect(apply(form)).toBeDisabled();
});

test("the value completes the variables of every file of a folder, not only the first's", async ({
  page,
}) => {
  await openApp(page, "?billing=1");
  const form = await openSetHeader(page, "api");
  await name(form).fill("X-Tenant");
  await value(form).click();
  const list = page.locator(".cm-tooltip-autocomplete");
  // `account` is only in api/billing/'s env file (invoices.http), `token` only in the root's (pets.http).
  await page.keyboard.type("{{acc");
  await expect(list).toContainText("account");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("tok");
  await expect(list).toContainText("token");
});

test("a variable only some of the files define isn't marked undefined: its card names the files that don't", async ({
  page,
}) => {
  await openApp(page, "?billing=1");
  const form = await openSetHeader(page, "api");
  await name(form).fill("X-Tenant");
  await value(form).click();
  // `account` is only in api/billing/'s env file (invoices.http); `nope` is in none.
  await page.keyboard.type("{{account}} {{nope}}");
  await page.keyboard.press("Escape");
  await expect(value(form).locator(".cm-var-bad")).toHaveText("{{nope}}");
  const account = value(form).locator(".cm-var-partial");
  await expect(account).toHaveText("{{account}}");
  await expect(account).not.toHaveClass(/cm-var-bad/);
  await account.hover();
  await expect(page.locator(".var-card .var-card-partial")).toHaveText("Undefined in api/pets.http");
});

test("typing the name, or switching to Remove, moves nothing above or beside it: the error and the Summary grow the form downward", async ({
  page,
}) => {
  await openApp(page, "?billing=1");
  const form = await openSetHeader(page, "api");
  /** Where the window, the operation and the name field sit. */
  const above = async () => {
    const [window, op, field] = await Promise.all([
      form.boundingBox(),
      form.getByRole("radiogroup", { name: "Operation" }).boundingBox(),
      name(form).boundingBox(),
    ]);
    return { window: window!.y, op: op!.y, field: [field!.x, field!.y, field!.width] };
  };
  await dialogSettled(form);
  const empty = await above();
  const valueBox = await value(form).boundingBox();
  const height = (await form.boundingBox())!.height;
  await name(form).fill("X Tenant");
  await expect(form.getByRole("alert")).toHaveText(
    "Header names can't contain spaces",
  );
  expect(await above()).toEqual(empty);
  // Beside the name, the value stays put.
  expect(await value(form).boundingBox()).toEqual(valueBox);
  await name(form).fill("X-Tenant");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expect(apply(form)).toHaveAccessibleName("Set on 5 requests");
  expect(await above()).toEqual(empty);
  // The Summary appeared below every control: the form grew downward.
  expect((await form.boundingBox())!.height).toBeGreaterThan(height);
  await form.getByRole("radio", { name: "Remove" }).click();
  await expect(apply(form)).toHaveAccessibleName("Nothing to change");
  expect(await above()).toEqual(empty);
  await form.getByRole("radio", { name: "Set" }).click();
  await name(form).fill("authorization");
  await expect(form.getByRole("alert")).toContainText(
    "Every request ends with exactly one Authorization: change it with Set authorization…",
  );
  expect(await above()).toEqual(empty);
});
