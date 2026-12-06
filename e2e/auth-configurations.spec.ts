// The Environments modal's Auth configurations (#272): each environment of the folder
// being edited lists its `Security.Auth` entries, and a form creates, edits, renames,
// deletes and copies them without anyone writing JSON. The Client Secret typed there is
// saved as a Secret, with only a `{{variable}}` reference in the shared file. The mocked
// `local` environment has configuration `api`, whose secret is its Secret `token`;
// `?handWrittenAuth=1` adds `legacy` (a literal secret, keys the form has no field for)
// and `password` and `fixed` (a grant and a type the form doesn't edit: see
// auth-authorization-code-form.spec.ts); `?oddSwitches=1` adds `odd`, with `PKCE` written
// as an object and `Acquire Automatically` as text.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, LOCAL_SECURITY, mockState, openApp, openRequest, sentRequests } from "./helpers";

const modal = (page: Page) => page.getByRole("dialog", { name: "Environments" });
const names = (page: Page) => modal(page).getByRole("listbox", { name: "Auth configurations" }).getByRole("option");
/** The names in the list, without the grant each row says under its name. */
const nameTexts = (page: Page) => names(page).locator(".config-name");
const form = (page: Page, name: string) => modal(page).getByRole("group", { name: `Auth configuration ${name}`, exact: true });
const field = (page: Page, name: string, label: string) => form(page, name).getByRole("textbox", { name: label, exact: true });
const save = (page: Page) => modal(page).getByRole("button", { name: "Save", exact: true });

/** The Environments modal on `environment`'s Auth configurations, with the app opened with `query`. */
async function authConfigurations(page: Page, environment = "local", query = ""): Promise<void> {
  await openApp(page, query);
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, environment);
}

/** Shows `environment`'s Auth configurations in the open modal. */
async function showAuth(page: Page, environment: string): Promise<void> {
  await modal(page).locator("aside .env", { hasText: environment }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
}

/** Replaces what a variable-aware `box` holds by typing `text`. */
async function retype(page: Page, box: Locator, text: string): Promise<void> {
  await box.click();
  await page.keyboard.press("ControlOrMeta+A");
  if (text) await page.keyboard.type(text);
  else await page.keyboard.press("Backspace");
}

/** Answers the prompt titled `title` with `text`. */
async function answer(page: Page, title: string, text: string): Promise<void> {
  const ask = dialog(page, title);
  await ask.getByRole("textbox").fill(text);
  await ask.getByRole("button", { name: "OK" }).click();
}

/** Creates Auth configuration `name` with the New Auth configuration dialog (of the grant it offers first, unless `grant`). */
async function createConfiguration(page: Page, name: string, grant?: string): Promise<void> {
  await modal(page).getByRole("button", { name: "New Auth configuration" }).click();
  const ask = dialog(page, "New Auth configuration");
  await ask.getByRole("textbox", { name: "Name" }).fill(name);
  if (grant) {
    await ask.getByRole("combobox", { name: "Grant type" }).click();
    await page.getByRole("option", { name: grant, exact: true }).click();
  }
  await ask.getByRole("button", { name: "Create" }).click();
  await expect(ask).toBeHidden();
}

/** `Security.Auth` of `environment` in the shared file as last saved. */
async function savedAuth(page: Page, environment: string): Promise<Record<string, Record<string, unknown>> | undefined> {
  const files = await mockState(page, "envFiles");
  return (files.shared[environment]?.Security as { Auth?: Record<string, Record<string, unknown>> } | undefined)?.Auth;
}

const API = LOCAL_SECURITY.Security.Auth.api;

test("each environment of the folder lists its own Auth configurations, and the selected one's keys fill the form", async ({ page }) => {
  await authConfigurations(page);
  await expect(modal(page).getByRole("radio", { name: /^Auth configurations/ })).toHaveText(/1$/);
  await expect(nameTexts(page)).toHaveText(["api"]);
  await expect(field(page, "api", "Token URL")).toHaveText("http://127.0.0.1:8765/token");
  await expect(field(page, "api", "Client ID")).toHaveText("demo-client");
  await expect(field(page, "api", "Scope")).toHaveText("pets:read");
  await expect(form(page, "api").getByRole("combobox", { name: "Grant type" })).toHaveText("Client credentials");
  await expect(form(page, "api").getByRole("combobox", { name: "Send client credentials" })).toHaveText("As a Basic Authorization header");
  await expect(form(page, "api").getByRole("switch", { name: "Acquire automatically" })).toBeChecked();
  await expect(form(page, "api")).toContainText("Fetch a new token if missing or expired.");
  await expect(modal(page)).toContainText('Used in a request as {{$auth.token("api")}}');
  // Looking changes nothing.
  await expect(save(page)).toBeDisabled();

  // staging has none; the shared variables have no such section at all.
  await modal(page).locator("aside .env", { hasText: "staging" }).click();
  await expect(names(page)).toHaveCount(0);
  await expect(modal(page)).toContainText("staging has no Auth configurations.");
  await modal(page).locator("aside .env", { hasText: "Shared variables" }).click();
  await expect(modal(page).getByRole("radio", { name: /^Auth configurations/ })).toHaveCount(0);
  await expect(modal(page).getByRole("group", { name: "Variables" })).toBeVisible();
});

test("a configuration created in the form is saved with its client secret as a Secret, and a send then acquires its token", async ({ page }) => {
  await authConfigurations(page, "staging");
  await createConfiguration(page, "orders");
  await expect(nameTexts(page)).toHaveText(["orders"]);

  await retype(page, field(page, "orders", "Token URL"), "https://id.example.com/token");
  await retype(page, field(page, "orders", "Client ID"), "{{clientId}}");
  await retype(page, field(page, "orders", "Client Secret"), "s3cr3t-value");
  // Masked, and said to be kept out of the shared file.
  await page.keyboard.press("Tab");
  await expect(field(page, "orders", "Client Secret")).toHaveText("••••••••••••");
  await expect(form(page, "orders")).toContainText("Kept in the private env file; the shared file has {{clientSecret}}.");
  await form(page, "orders").getByRole("button", { name: "Show Client Secret" }).click();
  await expect(field(page, "orders", "Client Secret")).toHaveText("s3cr3t-value");

  // The Secret is one of the environment's variables, like any other.
  await modal(page).getByRole("radio", { name: /^Variables/ }).click();
  const variables = modal(page).getByRole("group", { name: "Variables" });
  await expect(variables.locator(".kv-row:not(.ghost)")).toHaveCount(2);
  await expect(variables.locator(".kv-row:not(.ghost)").nth(1).locator("input.c-name")).toHaveValue("clientSecret");
  await expect(variables.locator(".kv-row:not(.ghost)").nth(1).getByRole("button", { name: "Secret", exact: true })).toHaveAttribute("aria-pressed", "true");

  // Use selects staging for sending once the modal is saved.
  await modal(page).getByRole("button", { name: "Use", exact: true }).click();
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const files = await mockState(page, "envFiles");
  expect(await savedAuth(page, "staging")).toEqual({
    orders: { Type: "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://id.example.com/token", "Client ID": "{{clientId}}", "Client Secret": "{{clientSecret}}" },
  });
  expect(files.private.staging).toEqual({ clientSecret: "s3cr3t-value" });
  expect(JSON.stringify(files.shared)).not.toContain("s3cr3t-value");
  // local's is as it was.
  expect(await savedAuth(page, "local")).toEqual({ api: API });

  // Sent with staging selected, a request that uses it gets a token: the saved entry is read like any other.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await retype(page, page.locator(".kv-row").first().locator(".c-value"), '{{$auth.token("orders")}}');
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Resolved", exact: true }).click();
  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => sentRequests(page).then((s) => s.length)).toBe(1);
  const preview = page.getByRole("region", { name: "Resolved request" });
  await preview.getByRole("button", { name: "Reveal Secrets" }).click();
  await expect(preview.getByRole("group", { name: "Headers" }).locator(".line").nth(1)).toHaveText("Accept: mock-token-1");
});

test("an edit makes the modal unsaved like a variable edit does: Save writes it, closing asks before discarding it", async ({ page }) => {
  await authConfigurations(page);
  await expect(save(page)).toBeDisabled();
  await retype(page, field(page, "api", "Scope"), "pets:read pets:write");
  await expect(save(page)).toBeEnabled();

  // Closing with the edit unsaved asks first; staying keeps the edit.
  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Cancel" }).click();
  await expect(field(page, "api", "Scope")).toHaveText("pets:read pets:write");

  await form(page, "api").getByRole("combobox", { name: "Send client credentials" }).click();
  await page.getByRole("option", { name: "In the request body" }).click();
  await form(page, "api").getByRole("switch", { name: "Acquire automatically" }).click();
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect(await savedAuth(page, "local")).toEqual({ api: { ...API, Scope: "pets:read pets:write", "Client Credentials": "in body", "Acquire Automatically": false } });

  // Discarded edits aren't written.
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, "local");
  await retype(page, field(page, "api", "Scope"), "");
  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
  await expect(modal(page)).toBeHidden();
  expect((await savedAuth(page, "local"))!.api.Scope).toBe("pets:read pets:write");
});

test("the Client Secret of a configuration that refers to a variable edits that Secret, never the shared file", async ({ page }) => {
  await authConfigurations(page);
  await expect(form(page, "api")).toContainText("Kept in the private env file; the shared file has {{token}}.");
  await form(page, "api").getByRole("button", { name: "Show Client Secret" }).click();
  await expect(field(page, "api", "Client Secret")).toHaveText("dev-token-123");

  await retype(page, field(page, "api", "Client Secret"), "{{not-a-reference}} n3w");
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const files = await mockState(page, "envFiles");
  expect(await savedAuth(page, "local")).toEqual({ api: API });
  expect(files.private.local).toEqual({ token: "{{not-a-reference}} n3w" });
  expect(JSON.stringify(files.shared)).not.toContain("n3w");
});

test("a configuration can be renamed and deleted", async ({ page }) => {
  await authConfigurations(page);
  // Rename is a form of its own, saved at once (see rename-auth-configuration.spec.ts).
  await modal(page).getByRole("button", { name: "Rename Auth configuration" }).click();
  const rename = dialog(page, "Rename Auth configuration");
  await rename.getByLabel("New name").fill("pets");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(nameTexts(page)).toHaveText(["pets"]);
  expect(await savedAuth(page, "local")).toEqual({ pets: API });
  await expect(field(page, "pets", "Client ID")).toHaveText("demo-client");
  // A name taken is said under the field, and nothing typed is lost.
  await modal(page).getByRole("button", { name: "New Auth configuration" }).click();
  const ask = dialog(page, "New Auth configuration");
  await ask.getByRole("textbox", { name: "Name" }).fill("pets");
  await expect(ask.getByRole("alert")).toHaveText('This environment already has an Auth configuration named "pets".');
  await expect(ask.getByRole("button", { name: "Create" })).toBeDisabled();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await createConfiguration(page, "other");
  await expect(nameTexts(page)).toHaveText(["pets", "other"]);
  await expect(form(page, "other")).toBeVisible();

  await modal(page).getByRole("button", { name: "Delete Auth configuration" }).click();
  await dialog(page, "Delete Auth configuration").getByRole("button", { name: "Delete" }).click();
  await expect(nameTexts(page)).toHaveText(["pets"]);
  // Back to what the rename saved: nothing to save.
  await expect(save(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(modal(page)).toBeHidden();

  // Deleting the last one leaves no empty `Security` behind.
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, "local");
  await modal(page).getByRole("button", { name: "Delete Auth configuration" }).click();
  await dialog(page, "Delete Auth configuration").getByRole("button", { name: "Delete" }).click();
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect((await mockState(page, "envFiles")).shared.local).toEqual({ baseUrl: "http://127.0.0.1:8765" });
});

test("Copy to another environment duplicates a configuration there, with that environment's own secret to fill in", async ({ page }) => {
  await authConfigurations(page);
  await modal(page).getByRole("button", { name: "Copy to another environment" }).click();
  await page.getByRole("menu", { name: "Copy to another environment" }).getByRole("menuitem", { name: "staging" }).click();
  await expect(page.getByText('Copied "api" to staging. It uses that environment\'s variables.')).toBeVisible();

  await modal(page).locator("aside .env", { hasText: "staging" }).click();
  await expect(nameTexts(page)).toHaveText(["api"]);
  await expect(field(page, "api", "Token URL")).toHaveText("http://127.0.0.1:8765/token");
  // local's Secret didn't come along: staging has no `token` yet, and says so.
  await expect(field(page, "api", "Client Secret")).toHaveText("");
  await expect(form(page, "api")).toContainText("The shared file has {{token}}, not defined here; a value typed here becomes that Secret.");
  // The copy is its own: editing it leaves the original alone.
  await retype(page, field(page, "api", "Scope"), "staging:read");
  await retype(page, field(page, "api", "Client Secret"), "staging-secret");

  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const files = await mockState(page, "envFiles");
  expect(await savedAuth(page, "staging")).toEqual({ api: { ...API, Scope: "staging:read" } });
  expect(await savedAuth(page, "local")).toEqual({ api: API });
  expect(files.private).toEqual({ local: { token: "dev-token-123" }, staging: { token: "staging-secret" } });
});

test("a literal client secret in the shared file is warned about, and Move to private file replaces it with a reference", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  await expect(nameTexts(page)).toHaveText(["api", "legacy", "password", "fixed"]);
  await names(page).nth(1).click();
  const warning = form(page, "legacy").getByRole("status").filter({ hasText: "Written in the shared file, where it can be committed." });
  await expect(warning).toBeVisible();
  await expect(save(page)).toBeDisabled();
  // `api`, whose secret is a reference, has no such warning.
  await names(page).first().click();
  await expect(form(page, "api").getByRole("button", { name: "Move to private file" })).toHaveCount(0);

  await names(page).nth(1).click();
  await warning.getByRole("button", { name: "Move to private file" }).click();
  await expect(warning).toHaveCount(0);
  await expect(form(page, "legacy")).toContainText("Kept in the private env file; the shared file has {{clientSecret}}.");
  await save(page).click();
  await expect(modal(page)).toBeHidden();

  const files = await mockState(page, "envFiles");
  expect(JSON.stringify(files.shared)).not.toContain("hand-written-secret");
  expect((await savedAuth(page, "local"))!.legacy["Client Secret"]).toBe("{{clientSecret}}");
  expect(files.private.local).toEqual({ token: "dev-token-123", clientSecret: "hand-written-secret" });
});

test("saving keeps what the form has no field for: unknown keys, hand-written values and a grant it doesn't edit", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  const before = (await savedAuth(page, "local"))!;

  await names(page).nth(1).click();
  // Read as written: the grant whatever its case, the placement, the parameters as rows.
  await expect(form(page, "legacy").getByRole("combobox", { name: "Grant type" })).toHaveText("Client credentials");
  await expect(form(page, "legacy").getByRole("combobox", { name: "Send client credentials" })).toHaveText("In the request body");
  const parameters = form(page, "legacy").getByRole("group", { name: "Custom request parameters" });
  await expect(parameters.locator(".kv-row:not(.ghost)")).toHaveCount(2);
  await expect(form(page, "legacy")).toContainText("Also in the file, kept as written: Custom Request Headers");

  // A grant the form doesn't edit is said to be kept as written, and can still be renamed, copied or deleted.
  await names(page).nth(2).click();
  await expect(form(page, "password")).toContainText("It has Grant Type Password, which HttpDesk doesn't support");
  await expect(form(page, "password")).toContainText("It is kept as written: edit it in http-client.env.json.");
  await expect(form(page, "password").getByRole("textbox")).toHaveCount(0);
  await expect(modal(page).getByRole("button", { name: "Rename Auth configuration" })).toBeEnabled();

  // One field of `legacy` edited, and a parameter added: everything else is saved as it was.
  await names(page).nth(1).click();
  await retype(page, field(page, "legacy", "Client ID"), "new-client");
  await parameters.getByPlaceholder("Add parameter").click();
  await page.keyboard.type("tenant");
  await page.keyboard.press("Tab");
  await page.keyboard.type("acme");
  await save(page).click();
  await expect(modal(page)).toBeHidden();

  expect(await savedAuth(page, "local")).toEqual({
    ...before,
    legacy: {
      ...before.legacy,
      "Client ID": "new-client",
      "Custom Request Parameters": { audience: "https://api.example.com", resource: { Value: "pets", Use: "In Token Request" }, tenant: "acme" },
    },
  });
  expect(Object.keys((await savedAuth(page, "local"))!.legacy)).toEqual(Object.keys(before.legacy));
});

test("duplicating or renaming an environment takes its Auth configurations along", async ({ page }) => {
  await authConfigurations(page);
  await modal(page).getByRole("button", { name: "Duplicate", exact: true }).click();
  await expect(nameTexts(page)).toHaveText(["api"]);
  await modal(page).getByRole("button", { name: "Rename", exact: true }).click();
  await answer(page, "Rename environment", "qa");
  await expect(nameTexts(page)).toHaveText(["api"]);
  await modal(page).locator("aside .env", { hasText: "local" }).click();
  await modal(page).getByRole("button", { name: "Rename", exact: true }).click();
  await answer(page, "Rename environment", "dev");
  await save(page).click();
  await expect(modal(page)).toBeHidden();

  expect(await savedAuth(page, "qa")).toEqual({ api: API });
  expect(await savedAuth(page, "dev")).toEqual({ api: API });
  expect((await mockState(page, "envFiles")).shared.local).toBeUndefined();
});

test("a client-credentials configuration flags the keys it can't do without: Token URL, Client ID, and Client Secret unless client credentials aren't sent", async ({ page }) => {
  await authConfigurations(page, "staging");
  await createConfiguration(page, "orders");
  const flags = form(page, "orders").getByRole("status");
  // Nothing is flagged on a configuration just created: the user hasn't had a go yet.
  await expect(flags).toHaveCount(0);
  // Save is refused, and says why: every flag shows, and focus goes to the first field flagged.
  await save(page).click();
  await expect(flags).toHaveText(["Token URL is required.", "Client ID is required.", "Client Secret is required."]);
  await expect(modal(page).getByRole("alert")).toHaveText("3 problems in orders: Token URL, Client ID, Client Secret");
  await expect(field(page, "orders", "Token URL")).toBeFocused();
  expect(await savedAuth(page, "staging")).toBeUndefined();

  await retype(page, field(page, "orders", "Token URL"), "https://id.example.com/token");
  await retype(page, field(page, "orders", "Client ID"), "desk");
  await expect(flags).toHaveText(["Client Secret is required."]);

  // "Not at all" sends neither the ID nor the secret, so the secret can be left out.
  const placement = form(page, "orders").getByRole("combobox", { name: "Send client credentials" });
  await placement.click();
  await page.getByRole("option", { name: "Not at all", exact: true }).click();
  await expect(flags).toHaveCount(0);
  await placement.click();
  await page.getByRole("option", { name: "In the request body", exact: true }).click();
  await expect(flags).toHaveText(["Client Secret is required."]);

  await retype(page, field(page, "orders", "Client Secret"), "s3cr3t");
  await expect(flags).toHaveCount(0);
  await expect(modal(page).getByRole("alert")).toHaveCount(0);
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect((await savedAuth(page, "staging"))?.orders).toMatchObject({ "Token URL": "https://id.example.com/token", "Client ID": "desk" });
});

test("a field of a new configuration is flagged once the user leaves it, not before", async ({ page }) => {
  await authConfigurations(page, "staging");
  await createConfiguration(page, "orders");
  const flags = form(page, "orders").getByRole("status");
  await field(page, "orders", "Token URL").click();
  await expect(flags).toHaveCount(0);
  await field(page, "orders", "Client ID").click();
  await expect(flags).toHaveText(["Token URL is required."]);
  // The list marks it too once Save was tried, not before.
  await expect(names(page).first().getByRole("img")).toHaveCount(0);
  await save(page).click();
  await expect(names(page).first().getByRole("img", { name: /^3 problems: Token URL, Client ID, Client Secret/ })).toBeVisible();
});

test("a configuration saved with problems doesn't hold up saving other edits", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  await names(page).filter({ hasText: "legacy" }).click();
  await retype(page, field(page, "legacy", "Client Secret"), "");
  await save(page).click();
  // Edited: refused.
  await expect(modal(page).getByRole("alert")).toHaveText("1 problem in legacy: Client Secret");
  await retype(page, field(page, "legacy", "Client Secret"), "back");
  await modal(page).getByRole("radio", { name: /^Variables/ }).click();
  await save(page).click();
  await expect(modal(page)).toBeHidden();
});

/** Where every field label, switch and box of `name`'s form after the label `from` is, down from the form's top (the form scrolls): what must not move. */
async function boxesBelow(page: Page, name: string, from: string) {
  const boxes = await form(page, name).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    // What is shown: a collapsed section's fields aren't.
    return [...el.querySelectorAll(".field .label, [role=switch], [role=textbox], [role=combobox]")].filter((part) => part.getClientRects().length > 0).map((part) => {
      const box = part.getBoundingClientRect();
      return [part.textContent?.trim().slice(0, 30) ?? "", Math.round(box.top - top), Math.round(box.height)] as const;
    });
  });
  const start = boxes.findIndex(([text]) => text === from);
  expect(start, `no "${from}" in the form`).toBeGreaterThanOrEqual(0);
  // Not the field's own box, whose text is what changes.
  return boxes.slice(start + 2).map(([, top, height]) => [top, height]);
}

test("what the form says under the Client Secret comes and goes without moving the fields under it", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  await names(page).nth(1).click();
  // A literal secret: the warning with its Move to private file button.
  const before = await boxesBelow(page, "legacy", "Client Secret");
  await form(page, "legacy").getByRole("button", { name: "Move to private file" }).click();
  await expect(form(page, "legacy")).toContainText("Kept in the private env file; the shared file has {{clientSecret}}.");
  expect(await boxesBelow(page, "legacy", "Client Secret")).toEqual(before);

  // Emptied: the required flag; typed again: where the Secret is kept.
  await retype(page, field(page, "legacy", "Client Secret"), "");
  await expect(form(page, "legacy").getByRole("status").filter({ hasText: "Client Secret is required." })).toBeVisible();
  expect(await boxesBelow(page, "legacy", "Client Secret")).toEqual(before);
  await retype(page, field(page, "legacy", "Client Secret"), "another");
  await expect(form(page, "legacy").getByRole("status")).toHaveCount(0);
  expect(await boxesBelow(page, "legacy", "Client Secret")).toEqual(before);

  // A new configuration starts with nothing under the field but its hint, in the same room.
  await createConfiguration(page, "orders");
  const empty = await boxesBelow(page, "orders", "Client Secret");
  await retype(page, field(page, "orders", "Client Secret"), "s3cr3t");
  await expect(form(page, "orders")).toContainText("Kept in the private env file");
  expect(await boxesBelow(page, "orders", "Client Secret")).toEqual(empty);
});

test("what the form says beside a switch the file wrote its own way goes when the switch is used, without moving anything", async ({ page }) => {
  await authConfigurations(page, "local", "?oddSwitches=1");
  await names(page).filter({ hasText: "odd" }).click();
  const odd = form(page, "odd");
  await expect(odd).toContainText("The file gives PKCE settings of its own, kept as written while it stays on.");
  await expect(odd.getByRole("status")).toHaveText(['The file has "false" here, which is neither true nor false. Switch it to write one.']);
  const before = await boxesBelow(page, "odd", "Client ID");

  await odd.getByRole("switch", { name: "PKCE" }).click();
  await expect(odd).not.toContainText("settings of its own");
  expect(await boxesBelow(page, "odd", "Client ID")).toEqual(before);

  await odd.getByRole("switch", { name: "Acquire automatically" }).click();
  await expect(odd.getByRole("status")).toHaveCount(0);
  expect(await boxesBelow(page, "odd", "Client ID")).toEqual(before);
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect((await savedAuth(page, "local"))!.odd).toMatchObject({ PKCE: false, "Acquire Automatically": false });
});

test("the list of Auth configurations is a listbox, one Tab stop: the arrow keys select, and the form opens at its top", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  await expect(names(page).nth(1)).toContainText("legacy");
  await expect(names(page).nth(1)).toContainText("Client credentials");
  await expect(names(page).nth(2)).toContainText("Password (unsupported)");
  await expect(names(page).nth(2).getByRole("img", { name: "Read-only; requests can't use it" })).toBeVisible();
  await expect(names(page).nth(3).getByRole("img", { name: "Read-only" })).toBeVisible();

  await names(page).first().click();
  await expect(names(page).first()).toBeFocused();
  await expect(names(page).first()).toHaveAttribute("aria-selected", "true");
  const body = modal(page).locator(".detail-body");
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight));

  await page.keyboard.press("ArrowDown");
  await expect(names(page).nth(1)).toBeFocused();
  // Selection follows focus.
  await expect(form(page, "legacy")).toBeVisible();
  await expect(names(page).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(names(page).first()).toHaveAttribute("aria-selected", "false");
  // The new configuration's form opens at its top, wherever the last one was scrolled to.
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);

  await page.keyboard.press("End");
  await expect(names(page).nth(3)).toBeFocused();
  await expect(modal(page).getByText("Requests can't use it")).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(modal(page)).toContainText("Requests can't use it: HttpDesk doesn't support Grant Type Password");
  await page.keyboard.press("Home");
  await expect(names(page).first()).toBeFocused();
});

test("a new configuration is created with the grant chosen in the dialog, and opens with that grant's fields", async ({ page }) => {
  await authConfigurations(page, "staging");
  await modal(page).getByRole("button", { name: "New Auth configuration" }).click();
  const ask = dialog(page, "New Auth configuration");
  await expect(ask.getByRole("textbox", { name: "Name" })).toBeFocused();
  await expect(ask.getByRole("button", { name: "Enter a name" })).toBeDisabled();
  await ask.getByRole("textbox", { name: "Name" }).fill('bad"name');
  await expect(ask.getByRole("alert")).toContainText("A name can't contain quotes");
  // What was typed stays: fixed in place.
  await ask.getByRole("textbox", { name: "Name" }).press("Backspace");
  await ask.getByRole("textbox", { name: "Name" }).fill("login");
  await ask.getByRole("combobox", { name: "Grant type" }).click();
  await page.getByRole("option", { name: "Authorization code", exact: true }).click();
  await ask.getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(ask).toBeHidden();
  await expect(names(page).first()).toContainText("Authorization code");
  await expect(field(page, "login", "Redirect URL")).toBeVisible();
  await expect(form(page, "login").getByRole("combobox", { name: "Grant type" })).toHaveText("Authorization code");
});

/** The selected configuration's header line: the Session's token, Test and what it found. */
const head = (page: Page) => modal(page).getByRole("group", { name: "Acquired token" });
const testButton = (page: Page) => head(page).getByRole("button", { name: "Test", exact: true });

test("Test gets a token with the configuration as edited, saving nothing, and saving the edits puts it to use", async ({ page }) => {
  await authConfigurations(page);
  await expect(modal(page)).toContainText("In http-client.env.json · Used in a request as {{$auth.token(\"api\")}}");
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
  // One action: no Get token, no menu, no Save & get token.
  await expect(head(page).getByRole("button")).toHaveCount(2);
  await expect(head(page).getByRole("button").nth(0)).toHaveAccessibleName("Last token request");
  await expect(head(page).getByRole("button").nth(1)).toHaveAccessibleName("Test");

  await retype(page, field(page, "api", "Scope"), "openid pets:write");
  await testButton(page).click();
  await expect(head(page).getByRole("status")).toHaveText("Works · access and ID token · expires in 1 h · save to use it");
  expect(await mockState(page, "tokenRequests")).toEqual([{ name: "api", environment: "local", ok: true }]);
  expect((await savedAuth(page, "local"))?.api.Scope).toBe("pets:read");
  await expect(save(page)).toBeEnabled();
  await head(page).getByRole("button", { name: "Last token request" }).click();
  await expect(head(page).getByRole("group", { name: "Last token request" })).toContainText("scope=openid%20pets%3Awrite");

  // Saved: the token tested is the one requests use, without asking again.
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, "local");
  await expect(head(page).getByRole("status")).toHaveText(/^Acquired token held until /);
  expect(await mockState(page, "tokenRequests")).toHaveLength(1);
});

test("a token tested with edits is held only for them: changed back or discarded, none is held for the saved configuration", async ({ page }) => {
  await authConfigurations(page);
  await retype(page, field(page, "api", "Scope"), "pets:write");
  await testButton(page).click();
  await expect(head(page).getByRole("status")).toHaveText("Works · access token · expires in 1 h · save to use it");

  // Another edit: what was found belongs to the values tested.
  await retype(page, field(page, "api", "Scope"), "pets:read");
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
  await retype(page, field(page, "api", "Scope"), "pets:write");
  await expect(head(page).getByRole("status")).toHaveText("Works with these edits · save to use it");

  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page, "Discard changes?").getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, "local");
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
});

test("Test without edits gets the Session's token for the configuration; Testing… shows while it runs", async ({ page }) => {
  await authConfigurations(page, "local", "?tokenRequest=400");
  await testButton(page).click();
  await expect(head(page).getByRole("status")).toHaveText("Testing…");
  await expect(head(page).getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(head(page).getByRole("status")).toHaveText("Works · access token · expires in 1 h");
  // Nothing to save: the window closes at once, and the token is held.
  await modal(page).getByRole("button", { name: "Cancel" }).click();
  await expect(modal(page)).toBeHidden();
  await page.getByRole("button", { name: "Manage environments" }).click();
  await showAuth(page, "local");
  await expect(head(page).getByRole("status")).toHaveText(/^Acquired token held until /);
});

test("a refusal of Test is read out by its error code, the answer as it came behind Last token request", async ({ page }) => {
  await authConfigurations(page, "local", "?sendError=auth");
  await testButton(page).click();
  await expect(head(page).getByRole("alert")).toHaveText("Refused (401): Unknown client (invalid_client)");
  await head(page).getByRole("button", { name: "Last token request" }).click();
  await expect(head(page).getByRole("group", { name: "Last token request" }).locator("pre").nth(1)).toHaveText('{"error":"invalid_client","error_description":"Unknown client"}');
});

test("Test with problems in the form points at them as Save does, asking and saving nothing", async ({ page }) => {
  await authConfigurations(page);
  await retype(page, field(page, "api", "Token URL"), "");
  await testButton(page).click();
  await expect(head(page).getByRole("alert")).toHaveText("1 problem in api: Token URL");
  await expect(field(page, "api", "Token URL")).toBeFocused();
  await expect(form(page, "api")).toContainText("Token URL is required.");
  expect(await mockState(page, "tokenRequests")).toEqual([]);
  expect((await savedAuth(page, "local"))?.api["Token URL"]).toBe(API["Token URL"]);
});

test("Test of an authorization code configuration signs in through the browser, with Cancel", async ({ page }) => {
  await authConfigurations(page, "local", "?signIn=never");
  await names(page).filter({ hasText: "user" }).click();
  await testButton(page).click();
  await expect(head(page).getByRole("status")).toHaveText("Waiting for sign-in at idp.example.com in your browser…");
  await head(page).getByRole("button", { name: "Cancel" }).click();
  await expect(testButton(page)).toBeVisible();
  await expect(head(page).getByRole("status")).toHaveText("No Acquired token");
});

test("a configuration HttpDesk only shows offers no Get token", async ({ page }) => {
  await authConfigurations(page, "local", "?handWrittenAuth=1");
  await names(page).filter({ hasText: "password" }).click();
  await expect(modal(page).getByRole("group", { name: "Acquired token" })).toHaveCount(0);
});

test("the Custom request parameters row's hover fill is as deep above its line as below", async ({ page }) => {
  await authConfigurations(page);
  const row = form(page, "api").locator(".disclosure-row", { hasText: "Custom request parameters" });
  await row.hover();
  const { above, below } = await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const line = el.querySelector(".disclosure")!.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { above: line.top - r.top - parseFloat(s.borderTopWidth), below: r.bottom - parseFloat(s.borderBottomWidth) - line.bottom };
  });
  expect(above).toBeGreaterThan(0);
  expect(Math.abs(above - below)).toBeLessThan(0.5);
});
