// Set header… (#308, spec #300): a Multi-request edit of one header on every request of a
// Request file, of a folder and the folders below it, or of a selection (ADR 0015). Set
// adds the header after the last header where it is missing and changes it where present
// (in place, in its own casing, turned on, further occurrences dropped); Remove takes
// every occurrence. Counts, Replace, refusal, save rules and the closing message are Set
// authorization…'s. Each changed request differs only in that header's lines.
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

const total = (form: Locator) =>
  form.getByRole("status").filter({ hasText: /change|Enter/ });
const name = (form: Locator) => form.getByLabel("Header name", { exact: true });
const value = (form: Locator) =>
  form.getByRole("textbox", { name: "Header value" });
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
  await expect(total(form)).toHaveText("Enter a header name.");
  await expect(
    form.getByRole("button", { name: "Set header", exact: true }),
  ).toBeDisabled();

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

  await expect(
    form.getByText("1 request without X-Tenant gets it."),
  ).toBeVisible();
  await expect(
    form.getByText("1 request already has it, and is left as it is."),
  ).toBeVisible();
  const replace = form.getByRole("checkbox", { name: /Replace/ });
  await expect(replace).toBeChecked();
  await expect(replace).toHaveAccessibleName(
    "Replace another value on 3 requests",
  );
  await expect(total(form)).toHaveText("4 requests in pets.http will change.");
  await expect(form).toContainText(
    "There is no undo; use version control to go back.",
  );
  expect(await fileText(page, PETS)).toBe(MIXED);

  await form.getByRole("button", { name: "Set header", exact: true }).click();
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
  await form.getByRole("checkbox", { name: /Replace/ }).click();
  await expect(total(form)).toHaveText("1 request in pets.http will change.");
  await form.getByRole("button", { name: "Set header", exact: true }).click();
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
  await expect(
    form.getByText("1 request without X-TENANT is left as it is."),
  ).toBeVisible();
  // Remove has the Replace checkbox too: unticked, nothing changes.
  const replace = form.getByRole("checkbox", {
    name: "Replace: remove it from 4 requests with it",
  });
  await expect(replace).toBeChecked();
  await replace.click();
  await expect(total(form)).toHaveText("Nothing in pets.http will change.");
  await expect(
    form.getByRole("button", { name: "Remove header", exact: true }),
  ).toBeDisabled();
  await replace.click();
  await expect(total(form)).toHaveText("4 requests in pets.http will change.");
  await form
    .getByRole("button", { name: "Remove header", exact: true })
    .click();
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
  await expect(
    form.getByRole("button", { name: "Set header", exact: true }),
  ).toBeDisabled();
  await form.getByRole("button", { name: "Set authorization…" }).click();
  await expect(form).toHaveCount(0);
  await expect(dialog(page, "Set authorization")).toContainText(
    "Written into every request of pets.http",
  );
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
  await expect(form).toContainText(
    "Written into every request in api/ and the folders below it",
  );
  await name(form).fill("X-Tenant");
  await value(form).click();
  await page.keyboard.type("{{tenant}}");
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  await expect(files(form)).toHaveText([
    /api\/billing\/invoices\.http\s*2 requests/,
    /api\/pets\.http\s*3 requests/,
  ]);
  await form.getByRole("button", { name: "Set header", exact: true }).click();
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
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  await form
    .getByRole("button", { name: "Remove header", exact: true })
    .click();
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
  await expect(form).toContainText(
    "Written into each of the 2 requests selected",
  );
  await name(form).fill("X-Trace");
  await value(form).click();
  await page.keyboard.type("on");
  await expect(total(form)).toHaveText("2 requests in pets.http will change.");
  await form.getByRole("button", { name: "Set header", exact: true }).click();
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
  await expect(
    form.getByRole("checkbox", { name: "Replace another value on 1 request" }),
  ).toBeChecked();
  await form.getByRole("button", { name: "Set header", exact: true }).click();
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
  await expect(
    form.getByRole("button", { name: "Set header", exact: true }),
  ).toBeDisabled();
  await form.getByRole("radio", { name: "Remove" }).click();
  await expect(
    form.getByRole("button", { name: "Remove header", exact: true }),
  ).toBeDisabled();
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

test("typing the name moves nothing below it: the error and the plan keep their room", async ({
  page,
}) => {
  await openApp(page, "?billing=1");
  const form = await openSetHeader(page, "api");
  const apply = form.getByRole("button", { name: "Set header", exact: true });
  /** Where what follows the name field sits, relative to it, down to the footer. */
  const around = async () => {
    const [field, status, list, button] = await Promise.all([
      name(form).boundingBox(),
      total(form).boundingBox(),
      form
        .getByRole("list", { name: "Files that will change" })
        .boundingBox(),
      apply.boundingBox(),
    ]);
    return {
      status: status!.y - field!.y,
      list: [list!.y - field!.y, list!.height],
      button: button!.y - field!.y,
    };
  };
  await dialogSettled(form);
  const empty = await around();
  await name(form).fill("X Tenant");
  await expect(form.getByRole("alert")).toHaveText(
    "Header names can't contain spaces",
  );
  expect(await around()).toEqual(empty);
  await name(form).fill("X-Tenant");
  await expect(total(form)).toHaveText("5 requests in 2 files will change.");
  expect(await around()).toEqual(empty);
  await form.getByRole("checkbox", { name: /Replace/ }).click();
  expect(await around()).toEqual(empty);
  await name(form).fill("authorization");
  await expect(form.getByRole("alert")).toContainText(
    "Every request ends with exactly one Authorization: change it with Set authorization…",
  );
  expect(await around()).toEqual(empty);
});
