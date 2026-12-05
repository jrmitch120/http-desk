// A request uses an Auth configuration as `{{$auth.token("name")}}` (#267): the
// reference is a dynamic variable like the others in autocomplete and hover cards, a
// send acquires its token, which the resolved preview then shows masked, and a token
// request the identity provider refuses is the send's error. The mocked workspace's
// `local` environment has Auth configuration `api`; the mock makes its tokens up
// (`mock-token-1`, …), and fails every send with `?sendError=auth`. `?authInVariable=1`
// gives `local` a variable `apiToken` whose value is the reference to `api`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { completionReady, openApp, openRequest, sentRequests } from "./helpers";

/** List pets open on its Headers, with the app opened with `query`: the first header's value cell. */
async function firstHeaderValue(page: Page, query = ""): Promise<Locator> {
  await openApp(page, query);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  return page.locator(".kv-row").first().locator(".c-value");
}

/** Replaces what `cell` holds by typing `text`. */
async function retype(page: Page, cell: Locator, text: string): Promise<void> {
  await cell.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

const preview = (page: Page) => page.getByRole("region", { name: "Resolved request" });
const headerLines = (page: Page) => preview(page).getByRole("group", { name: "Headers" }).locator(".line");

test("autocomplete offers $auth.token and leaves the caret between the quotes for the configuration's name", async ({ page }) => {
  const cell = await firstHeaderValue(page);
  await retype(page, cell, "{{$auth");

  const list = page.locator(".popup-layer .cm-tooltip-autocomplete");
  await completionReady(list);
  const option = list.getByRole("option").filter({ has: page.locator(".cm-completionLabel", { hasText: /^\$auth\.token$/ }) });
  await expect(option).toContainText("dynamic");
  await expect(option).toContainText('("name")');
  await expect(option).toContainText("The OAuth token of Auth configuration name");
  await option.click();
  // The caret is between the quotes, where the list opens again with the names in scope (#270).
  await expect(cell).toHaveText('{{$auth.token("")}}');
  await expect(list.getByRole("option").locator(".cm-completionLabel")).toHaveText(["api"]);
  await page.keyboard.type("api");
  await expect(cell).toHaveText('{{$auth.token("api")}}');
});

test("the reference's hover card says it reads a value that's already there, and how it's written", async ({ page }) => {
  const cell = await firstHeaderValue(page);
  await retype(page, cell, '{{$auth.token("api")}}');
  await page.keyboard.press("Tab");

  await cell.locator(".cm-var").hover();
  const card = page.locator(".popup-layer .var-card");
  await expect(card.locator(".var-card-value")).toHaveText("The OAuth token of Auth configuration name, acquired when the request is sent");
  await expect(card.locator(".var-card-kind")).toHaveText("Dynamic variable: reads a value that's already there");
  await expect(card.locator(".var-card-args")).toHaveText('$auth.token("name")');
});

test("the resolved preview shows the reference as written until a send acquires the token, then the token masked", async ({ page }) => {
  const cell = await firstHeaderValue(page);
  await retype(page, cell, '{{$auth.token("api")}}');
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Resolved", exact: true }).click();

  // Looking never acquires: nothing is held yet, so the reference is shown as written.
  await expect(headerLines(page).nth(1)).toHaveText('Accept: {{$auth.token("api")}}');
  expect(await sentRequests(page)).toEqual([]);

  await page.keyboard.press("Meta+Enter");
  await expect(headerLines(page).nth(1)).toHaveText("Accept: ••••••••");
  await expect(preview(page)).not.toContainText("mock-token");
  await preview(page).getByRole("button", { name: "Reveal Secrets" }).click();
  await expect(headerLines(page).nth(1)).toHaveText("Accept: mock-token-1");

  // A second send reuses the Acquired token.
  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => sentRequests(page).then((s) => s.length)).toBe(2);
  await expect(headerLines(page).nth(1)).toHaveText("Accept: mock-token-1");
});

test("a token request the identity provider refuses is the send's error, with the provider's answer", async ({ page }) => {
  await openApp(page, "?sendError=auth");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.keyboard.press("Meta+Enter");

  const panel = page.getByRole("alert").filter({ hasText: "The identity provider refused the token request" });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Auth configuration `api` (401)");
  await expect(panel).toContainText('"error":"invalid_client"');
  await expect(panel).toContainText("Nothing was sent to the API. Check the Client ID, Client Secret and Scope of Auth configuration `api`.");
  await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a token a send acquired for a reference that an environment variable's value holds shows in the resolved preview at once", async ({ page }) => {
  const cell = await firstHeaderValue(page, "?authInVariable=1");
  await retype(page, cell, "{{apiToken}}");
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Resolved", exact: true }).click();
  await expect(headerLines(page).nth(1)).toHaveText('Accept: {{$auth.token("api")}}');

  await page.keyboard.press("Meta+Enter");

  // The request never writes `$auth.token` itself, and still the Session changed for it.
  await expect(headerLines(page).nth(1)).toHaveText("Accept: ••••••••");
  await preview(page).getByRole("button", { name: "Reveal Secrets" }).click();
  await expect(headerLines(page).nth(1)).toHaveText("Accept: mock-token-1");
});
