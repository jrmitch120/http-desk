// Auth configuration problems (#268). A `{{$auth.…}}` reference naming an Auth
// configuration the selected environment doesn't have is reported as exactly that, not
// as an Undefined variable: in the request's check strip, in the Problems panel and as
// the send's error, each offering the Environments modal on that environment's Auth
// configurations. With no environment selected it is reported too. Nothing is sent.
// Looking never acquires: the reference's hover card says what it reads, a held token
// masked. The Environments modal says when a `Security.Auth` sits where it isn't read.
//
// The mocked workspace's `local` environment has Auth configuration `api`; `staging`
// has none. `?unreadAuth=1` puts a `Security.Auth` in the root's `$shared`.
// A reference that only a variable's value holds is reported where the request uses
// that variable.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeTab, fileText, menuClick, mockState, openApp, openRequest, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";
const NOPE = '{{$auth.token("nope")}}';

const strip = (page: Page) => page.getByRole("region", { name: "Pre-send checks" });
const modal = (page: Page) => page.getByRole("dialog", { name: "Environments" });
const problems = (page: Page) => page.getByRole("region", { name: "Problems" });
const card = (page: Page) => page.locator(".popup-layer .var-card");

/** List pets, with its Bearer token a reference to Auth configuration `name`, in the app opened with `query`. */
async function listPetsUsing(page: Page, name: string, query = ""): Promise<void> {
  await openApp(page, query);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", `Bearer {{$auth.token("${name}")}}`));
  await openRequest(page, ["api", "pets.http"], "List pets");
}

/** Picks `name` in the Select `select`. */
async function pick(page: Page, select: Locator, name: string): Promise<void> {
  await select.click();
  await page.getByRole("option", { name, exact: true }).click();
}

/** Expects the Environments modal open on `environment`'s Auth configurations. */
async function expectAuthConfigurationsOf(page: Page, environment: string): Promise<void> {
  await expect(modal(page).locator("aside .env.selected")).toContainText(environment);
  await expect(modal(page).getByRole("radio", { name: /^Auth configurations/ })).toBeChecked();
  await expect(modal(page).getByRole("listbox", { name: "Auth configurations" })).toBeVisible();
}

test("a reference to an Auth configuration the environment lacks is its own problem in the strip, with a way to the editor", async ({ page }) => {
  await listPetsUsing(page, "nope");

  const check = strip(page).getByRole("listitem").filter({ hasText: "No Auth configuration" });
  await expect(check).toContainText("No Auth configuration nope in environment local, used in Authorization: the request can't be sent");
  await expect(strip(page)).not.toContainText("is undefined");

  await check.getByRole("button", { name: "Open Environments" }).click();
  await expectAuthConfigurationsOf(page, "local");
  // The environment's own configuration is there; the missing one is for the user to add.
  await expect(modal(page).getByRole("listbox", { name: "Auth configurations" }).getByRole("option").filter({ hasText: "api" })).toBeVisible();
});

test("sending it sends nothing and says which configuration and environment, with the same way to the editor", async ({ page }) => {
  await listPetsUsing(page, "nope");
  await page.keyboard.press("Meta+Enter");

  const panel = page.getByRole("alert").filter({ hasText: "Auth configuration not found" });
  await expect(panel).toContainText("There is no Auth configuration `nope` in environment `local`.");
  await expect(panel).toContainText("Nothing was sent.");
  // Nobody was asked for a token.
  expect(await mockState(page, "tokenRequests")).toEqual([]);

  await panel.getByRole("button", { name: "Open Environments" }).click();
  await expectAuthConfigurationsOf(page, "local");
});

test("the Problems panel lists it at its line, as an error, and goes there", async ({ page }) => {
  await listPetsUsing(page, "nope");
  await menuClick(page, "toggle-problems");

  const entry = problems(page).getByRole("group", { name: "api/pets.http" }).getByRole("listitem").filter({ hasText: "No Auth configuration `nope` in environment `local`" });
  await expect(entry).toBeVisible();
  await expect(problems(page)).not.toContainText("is undefined");

  await entry.click();
  await expect(activeTab(page)).toContainText("pets.http");
  await expect(page.locator(".file-view .file-code .cm-activeLine")).toHaveText(`Authorization: Bearer ${NOPE}`);
});

test("with another environment or none selected, a reference that was fine is reported, and blocks the send", async ({ page }) => {
  await listPetsUsing(page, "api");
  await expect(strip(page)).toHaveCount(0);

  const environment = page.getByRole("combobox", { name: "Active environment" });
  await pick(page, environment, "staging");
  await expect(strip(page)).toContainText("No Auth configuration api in environment staging");

  await pick(page, environment, "No environment");
  const check = strip(page).getByRole("listitem").filter({ hasText: "Auth configuration api" });
  await expect(check).toContainText("Auth configuration api needs an environment, and none is selected");
  await expect(check.getByRole("button", { name: "Choose environment" })).toBeVisible();

  await page.keyboard.press("Meta+Enter");
  const panel = page.getByRole("alert").filter({ hasText: "No environment for the Auth configuration" });
  await expect(panel).toContainText("This request uses Auth configuration `api`, and no environment is selected.");
  expect(await mockState(page, "tokenRequests")).toEqual([]);
});

/** Shows the request's Authorization as Bearer Token, which keeps a reference as the token's text. */
async function bearerToken(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: "Authorization type" }).click();
  await page.getByRole("option", { name: "Bearer Token", exact: true }).click();
}

test("the reference's hover card says what it reads, a held token masked, and looking never acquires", async ({ page }) => {
  await listPetsUsing(page, "api");
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  // The OAuth 2.0 pane has no token field: Bearer Token shows the reference as the token's text.
  await bearerToken(page);
  const reference = page.getByRole("textbox", { name: "Token" }).locator(".cm-var");

  await reference.hover();
  await expect(card(page)).toContainText("No Acquired token for `api` yet: sending the request acquires one");
  expect(await mockState(page, "tokenRequests")).toEqual([]);

  await page.mouse.move(0, 0);
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => mockState(page, "tokenRequests").then((r) => r.length)).toBe(1);
  await reference.hover();
  await expect(card(page)).toContainText("•••••••• Acquired token of `api`, held until");
  await expect(card(page)).not.toContainText("mock-token");
  expect((await mockState(page, "tokenRequests")).length).toBe(1);
});

test("a reference to a configuration there isn't says so on its hover card", async ({ page }) => {
  await listPetsUsing(page, "nope");
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  // The OAuth 2.0 pane has no token field: Bearer Token shows the reference as the token's text.
  await bearerToken(page);

  await page.getByRole("textbox", { name: "Token" }).locator(".cm-var").hover();
  await expect(card(page)).toContainText('Environment "local" has no Auth configuration `nope`.');
});

test("the Environments modal says when a Security.Auth is where HttpDesk doesn't read it", async ({ page }) => {
  await openApp(page, "?unreadAuth=1");
  await page.getByRole("button", { name: "Manage environments" }).click();

  await expect(modal(page).getByRole("alert").or(modal(page).getByRole("status")).filter({ hasText: "has no effect" })).toContainText(
    "Auth configuration `everywhere` of $shared in http-client.env.json has no effect: HttpDesk reads Auth configurations only from a named environment.",
  );
});

test("a reference that only a variable's value holds is underlined where the request uses the variable, and listed in the Problems panel", async ({ page }) => {
  await openApp(page);
  const text = await fileText(page, PETS);
  await writeFileText(page, PETS, `@tok = ${NOPE}\n${text.replace("Bearer {{token}}", "Bearer {{tok}}")}`);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await expect(strip(page)).toContainText("No Auth configuration nope in environment local");

  // In the request's source, where it writes `{{tok}}`.
  await page.getByRole("button", { name: ".http", exact: true }).click();
  const underlined = page.locator(".cm-underline-error", { hasText: "{{tok}}" });
  await expect(underlined).toHaveAttribute("data-message", "No Auth configuration `nope` in environment `local`, which {{tok}} refers to");

  await menuClick(page, "toggle-problems");
  const entry = problems(page).getByRole("group", { name: "api/pets.http" }).getByRole("listitem").filter({ hasText: "No Auth configuration `nope` in environment `local`, which {{tok}} refers to" });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page.locator(".file-view .file-code .cm-activeLine")).toHaveText("Authorization: Bearer {{tok}}");

  // It blocks the send, as the reference written out would.
  await page.keyboard.press("Meta+Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Auth configuration not found" })).toContainText("There is no Auth configuration `nope` in environment `local`.");
});
