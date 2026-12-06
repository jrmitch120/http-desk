// The Environments modal's Auth configuration form edits both grants (#275): a grant
// picker shows the fields of the chosen grant, so a browser sign-in can be set up
// without writing JSON. The form flags a missing or non-loopback `Redirect URL` before
// anything is sent, and shows a configuration it doesn't edit (a grant HttpDesk doesn't
// support, or a `"Type": "Mock"`) read-only with the reason. With `?signIn=<ms>` the mock's user
// finishes a sign-in after that long; `?handWrittenAuth=1` adds `password` (an
// unsupported grant) and `fixed` (a `Mock`) to `local`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, LOCAL_SECURITY, mockState, openApp, openRequest } from "./helpers";

const modal = (page: Page) => page.getByRole("dialog", { name: "Environments" });
const names = (page: Page) => modal(page).getByRole("listbox", { name: "Auth configurations" }).getByRole("option");
/** The switch of the file's "Use ID Token", labelled for what it does. */
const USE_ID_TOKEN = "$auth.token returns the ID token";
const form = (page: Page, name: string) => modal(page).getByRole("group", { name: `Auth configuration ${name}`, exact: true });
const field = (page: Page, name: string, label: string) => form(page, name).getByRole("textbox", { name: label, exact: true });
const toggle = (page: Page, name: string, label: string) => form(page, name).getByRole("switch", { name: label, exact: true });
const save = (page: Page) => modal(page).getByRole("button", { name: "Save", exact: true });

/** Replaces what a variable-aware `box` holds by typing `text`. */
async function retype(page: Page, box: Locator, text: string): Promise<void> {
  await box.click();
  await page.keyboard.press("ControlOrMeta+A");
  if (text) await page.keyboard.type(text);
  else await page.keyboard.press("Backspace");
}

/** Picks `grant` in the form of configuration `name`. */
async function pickGrant(page: Page, name: string, grant: string): Promise<void> {
  await form(page, name).getByRole("combobox", { name: "Grant type" }).click();
  await page.getByRole("option", { name: grant, exact: true }).click();
}

/** The Environments modal on `local`'s Auth configurations with a new one, `name`, selected; the app opened with `query`. */
async function newConfiguration(page: Page, name: string, query = ""): Promise<void> {
  await openApp(page, query);
  await page.getByRole("button", { name: "Manage environments" }).click();
  await modal(page).locator("aside .env", { hasText: "local" }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
  await modal(page).getByRole("button", { name: "New Auth configuration" }).click();
  const ask = dialog(page, "New Auth configuration");
  await ask.getByRole("textbox", { name: "Name" }).fill(name);
  await ask.getByRole("button", { name: "Create" }).click();
  await expect(form(page, name)).toBeVisible();
}

/** Leaves the field being edited in configuration `name`'s form: its flag shows then (a new configuration's flags wait for that). */
async function leave(page: Page, name: string): Promise<void> {
  await form(page, name).getByRole("heading", { name: "Endpoints" }).click();
}

/** `Security.Auth` of `local` in the shared file as last saved. */
async function savedAuth(page: Page): Promise<Record<string, Record<string, unknown>>> {
  const files = await mockState(page, "envFiles");
  return (files.shared.local.Security as { Auth: Record<string, Record<string, unknown>> }).Auth;
}

const API = LOCAL_SECURITY.Security.Auth.api;

test("the grant picker shows only the fields of the chosen grant", async ({ page }) => {
  await newConfiguration(page, "login");
  await expect(form(page, "login").getByRole("combobox", { name: "Grant type" })).toHaveText("Client credentials");
  for (const label of ["Auth URL", "Redirect URL"]) await expect(field(page, "login", label)).toHaveCount(0);
  for (const label of ["PKCE", USE_ID_TOKEN]) await expect(toggle(page, "login", label)).toHaveCount(0);

  await pickGrant(page, "login", "Authorization code");
  for (const label of ["Auth URL", "Token URL", "Redirect URL", "Client ID", "Client Secret", "Scope"]) await expect(field(page, "login", label)).toBeVisible();
  // PKCE is on unless the file turns it off; the ID token is used only when asked for.
  await expect(toggle(page, "login", "PKCE")).toBeChecked();
  await expect(toggle(page, "login", USE_ID_TOKEN)).not.toBeChecked();
  await expect(form(page, "login")).toContainText("Optional: leave it empty for a public client.");

  await pickGrant(page, "login", "Client credentials");
  await expect(field(page, "login", "Auth URL")).toHaveCount(0);
  await expect(toggle(page, "login", "PKCE")).toHaveCount(0);
  await expect(field(page, "login", "Token URL")).toBeVisible();
});

test("a public client set up in the form is saved without a Client Secret, signs the user in and is sent with the token", async ({ page }) => {
  await newConfiguration(page, "login", "?signIn=400");
  await pickGrant(page, "login", "Authorization code");
  await retype(page, field(page, "login", "Auth URL"), "https://login.example.com/authorize");
  await retype(page, field(page, "login", "Token URL"), "https://login.example.com/token");
  await retype(page, field(page, "login", "Redirect URL"), "http://localhost:8765/callback");
  await retype(page, field(page, "login", "Client ID"), "desk-app");
  // A secret typed and taken back leaves nothing behind.
  await retype(page, field(page, "login", "Client Secret"), "oops");
  await retype(page, field(page, "login", "Client Secret"), "");
  await retype(page, field(page, "login", "Scope"), "openid pets:read");
  await toggle(page, "login", "PKCE").click();
  await toggle(page, "login", USE_ID_TOKEN).click();
  await expect(form(page, "login").getByRole("status")).toHaveCount(0);

  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const files = await mockState(page, "envFiles");
  expect((await savedAuth(page)).login).toEqual({
    Type: "OAuth2",
    "Grant Type": "Authorization Code",
    "Auth URL": "https://login.example.com/authorize",
    "Token URL": "https://login.example.com/token",
    "Redirect URL": "http://localhost:8765/callback",
    "Client ID": "desk-app",
    Scope: "openid pets:read",
    PKCE: false,
    "Use ID Token": true,
  });
  // No Secret was made for the secret it doesn't have.
  expect(files.private.local).toEqual({ token: "dev-token-123" });

  // Turned back on, PKCE is written as on; the saved entry is read back into the form.
  await page.getByRole("button", { name: "Manage environments" }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
  await names(page).filter({ hasText: "login" }).click();
  await expect(form(page, "login").getByRole("combobox", { name: "Grant type" })).toHaveText("Authorization code");
  await expect(toggle(page, "login", "PKCE")).not.toBeChecked();
  await expect(toggle(page, "login", USE_ID_TOKEN)).toBeChecked();
  await toggle(page, "login", "PKCE").click();
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect((await savedAuth(page)).login.PKCE).toBe(true);

  // A request that uses it waits for the sign-in at the host the form was given, then is sent.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await retype(page, page.locator(".kv-row").first().locator(".c-value"), '{{$auth.token("login")}}');
  await page.keyboard.press("Tab");
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByRole("status").filter({ hasText: "Waiting for sign-in" })).toHaveText("Waiting for sign-in at login.example.com in your browser…");
  await expect.poll(() => mockState(page, "history").then((entries) => entries.length)).toBe(1);
  await expect(page.locator(".statusbar")).toContainText("200");
  expect(await mockState(page, "tokenRequests")).toEqual([{ name: "login", environment: "local", ok: true }]);
});

test("a confidential client's Client Secret is kept as a Secret, like a client-credentials one", async ({ page }) => {
  await newConfiguration(page, "login");
  await pickGrant(page, "login", "Authorization code");
  await retype(page, field(page, "login", "Auth URL"), "https://login.example.com/authorize");
  await retype(page, field(page, "login", "Token URL"), "https://login.example.com/token");
  await retype(page, field(page, "login", "Redirect URL"), "http://127.0.0.1:8765/cb");
  await retype(page, field(page, "login", "Client ID"), "web");
  await retype(page, field(page, "login", "Client Secret"), "s3cr3t-value");
  await page.keyboard.press("Tab");
  await expect(form(page, "login")).toContainText("Kept as Secret clientSecret in http-client.private.env.json; the shared file has only {{clientSecret}}.");
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const files = await mockState(page, "envFiles");
  expect((await savedAuth(page)).login["Client Secret"]).toBe("{{clientSecret}}");
  expect(files.private.local).toEqual({ token: "dev-token-123", clientSecret: "s3cr3t-value" });
  expect(JSON.stringify(files.shared)).not.toContain("s3cr3t-value");
});

test("a missing Redirect URL is flagged as required, and one that isn't a loopback address with the reason", async ({ page }) => {
  await newConfiguration(page, "login");
  await pickGrant(page, "login", "Authorization code");
  const flags = form(page, "login").getByRole("status");
  // A new configuration's field is flagged once the user has left it.
  await expect(flags).toHaveCount(0);
  await field(page, "login", "Redirect URL").click();
  await leave(page, "login");
  await expect(flags.filter({ hasText: "Redirect URL is required." })).toBeVisible();

  await retype(page, field(page, "login", "Redirect URL"), "https://app.example.com/callback");
  await expect(flags.filter({ hasText: "Redirect URL is required." })).toHaveCount(0);
  await expect(flags.filter({ hasText: "HttpDesk listens for the sign-in over plain http, not https" })).toBeVisible();

  await retype(page, field(page, "login", "Redirect URL"), "http://app.example.com:8765/callback");
  await expect(flags.filter({ hasText: "app.example.com is not a loopback address. HttpDesk listens on this computer: use http://localhost or http://127.0.0.1." })).toBeVisible();

  await retype(page, field(page, "login", "Redirect URL"), "http://localhost/callback");
  await expect(flags.filter({ hasText: "Add the port to listen on" })).toBeVisible();

  // One the environment's variables resolve is judged by what it resolves to.
  await retype(page, field(page, "login", "Redirect URL"), "{{baseUrl}}/callback");
  await expect(flags.filter({ hasText: /Redirect URL|loopback|port|plain http/ })).toHaveCount(0);
  await expect(form(page, "login")).toContainText("Where the browser comes back to.");

  // Save is refused while the others are flagged.
  await save(page).click();
  await expect(modal(page).getByRole("alert")).toHaveText("3 problems in login: Auth URL, Token URL, Client ID");
});

test("flagging a field doesn't move the fields under it", async ({ page }) => {
  await newConfiguration(page, "login");
  await pickGrant(page, "login", "Authorization code");
  await retype(page, field(page, "login", "Redirect URL"), "http://localhost:8765/callback");
  await leave(page, "login");
  const below = field(page, "login", "Client ID");
  const before = await below.boundingBox();
  await retype(page, field(page, "login", "Redirect URL"), "");
  await expect(form(page, "login").getByRole("status").filter({ hasText: "Redirect URL is required." })).toBeVisible();
  expect(await below.boundingBox()).toEqual(before);
  await retype(page, field(page, "login", "Redirect URL"), "http://app.example.com:8765/callback");
  await leave(page, "login");
  await expect(form(page, "login").getByRole("status").filter({ hasText: "is not a loopback address" })).toBeVisible();
  expect(await below.boundingBox()).toEqual(before);
});

test("switching grant keeps the values both grants have, and the other grant's keys until the configuration is saved", async ({ page }) => {
  await newConfiguration(page, "login");
  await retype(page, field(page, "login", "Token URL"), "https://login.example.com/token");
  await retype(page, field(page, "login", "Client ID"), "desk-app");
  await retype(page, field(page, "login", "Scope"), "pets:read");

  await pickGrant(page, "login", "Authorization code");
  await expect(field(page, "login", "Token URL")).toHaveText("https://login.example.com/token");
  await expect(field(page, "login", "Client ID")).toHaveText("desk-app");
  await expect(field(page, "login", "Scope")).toHaveText("pets:read");
  await retype(page, field(page, "login", "Auth URL"), "https://login.example.com/authorize");
  await retype(page, field(page, "login", "Redirect URL"), "http://127.0.0.1:8765/cb");
  await toggle(page, "login", "PKCE").click();

  // Away and back: the authorization-code values are still there.
  await pickGrant(page, "login", "Client credentials");
  await expect(field(page, "login", "Client ID")).toHaveText("desk-app");
  await pickGrant(page, "login", "Authorization code");
  await expect(field(page, "login", "Auth URL")).toHaveText("https://login.example.com/authorize");
  await expect(field(page, "login", "Redirect URL")).toHaveText("http://127.0.0.1:8765/cb");
  await expect(toggle(page, "login", "PKCE")).not.toBeChecked();

  // Saved as client credentials, the entry has that grant's keys only.
  await pickGrant(page, "login", "Client credentials");
  await retype(page, field(page, "login", "Client Secret"), "s3cr3t");
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  expect(await savedAuth(page)).toEqual({
    api: API,
    login: {
      Type: "OAuth2",
      "Grant Type": "Client Credentials",
      "Token URL": "https://login.example.com/token",
      "Client ID": "desk-app",
      Scope: "pets:read",
      "Client Secret": "{{clientSecret}}",
    },
  });
});

test("a configuration with an unsupported grant, and a Mock one, are shown read-only with the reason and kept on save", async ({ page }) => {
  await openApp(page, "?handWrittenAuth=1");
  await page.getByRole("button", { name: "Manage environments" }).click();
  await modal(page).getByRole("radio", { name: /^Auth configurations/ }).click();
  const before = await savedAuth(page);

  await names(page).filter({ hasText: "fixed" }).click();
  await expect(form(page, "fixed")).toContainText("It has Type Mock: requests get the Token written in it, in place of one from an identity provider.");
  // Requests do use a Mock (#268): only a configuration HttpDesk can't read says they can't.
  await expect(form(page, "fixed")).toContainText("This Auth configuration can't be edited here. It has Type Mock");
  await expect(form(page, "fixed")).not.toContainText("requests can't use it");
  await expect(form(page, "fixed")).toContainText("It is kept as written: edit it in http-client.env.json.");
  // Shown as written, nothing to edit; a token written out in the shared file isn't spelled out.
  const written = form(page, "fixed").getByLabel("As written");
  await expect(written.locator("dt")).toHaveText(["Type", "Token", "ID Token"]);
  await expect(written.locator("dd")).toHaveText(["Mock", "••••••••", "{{idToken}}"]);
  await expect(form(page, "fixed").getByRole("textbox")).toHaveCount(0);
  await expect(form(page, "fixed").getByRole("combobox")).toHaveCount(0);
  await expect(form(page, "fixed").getByRole("switch")).toHaveCount(0);

  await names(page).filter({ hasText: "password" }).click();
  await expect(form(page, "password")).toContainText("This Auth configuration can't be edited here, and requests can't use it.");
  await expect(form(page, "password")).toContainText("It has Grant Type Password, which HttpDesk doesn't support: it acquires tokens with client credentials and authorization code.");
  await expect(form(page, "password").getByLabel("As written").locator("dt")).toHaveText(["Type", "Grant Type", "Token URL", "Username"]);
  await expect(form(page, "password").getByRole("textbox")).toHaveCount(0);
  await expect(save(page)).toBeDisabled();

  // Another configuration edited and saved: these two are written back exactly.
  await names(page).filter({ hasText: "api" }).click();
  await retype(page, field(page, "api", "Scope"), "pets:write");
  await save(page).click();
  await expect(modal(page)).toBeHidden();
  const after = await savedAuth(page);
  expect(after.fixed).toEqual({ Type: "Mock", Token: "fixed-token-value", "ID Token": "{{idToken}}" });
  expect(after.password).toEqual(before.password);
  expect(Object.keys(after)).toEqual(Object.keys(before));
});
