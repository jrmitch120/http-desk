// The Auth editor and an Auth configuration (#270, #301, #302). A Bearer token that is
// exactly `{{$auth.token("name")}}` or `{{$auth.idToken("name")}}` has the type OAuth
// 2.0, however it was written, its Send choice Access token or ID token by the member,
// though the file still says Bearer: its pane picks the configuration, says where the
// reference works, shows whether an Acquired token is held for the selected environment
// and when it expires, offers Get token (and Get a new token in its menu), shows the last
// token request on demand, and links to the Environments modal. The Bearer Token pane is
// only the token. Autocomplete offers the names in scope after `$auth.token(`.
//
// The mocked workspace's `local` environment has Auth configuration `api`; `staging`
// has none. The mock makes its tokens up (they last an hour), lists the token requests
// its identity provider got in `__mock.tokenRequests`, and refuses them all with
// `?sendError=auth`. `?signIn=<ms|never>` adds `user`, which takes a sign-in (#273);
// `?tokenRequest=<ms>` makes an Acquire action take that long before any sign-in;
// `?acquireAutomatically=false` gives `api` `"Acquire Automatically": false`.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { completionReady, dialog, fileText, mockState, openApp, openRequest, sentRequests, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";
const REFERENCE = '{{$auth.token("api")}}';

/** List pets on its Authorization section, in the app opened with `query`. */
async function authorization(page: Page, query = ""): Promise<void> {
  await openApp(page, query);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();
}

/** The same, with List pets' Bearer token already the reference to `api` in the file. */
async function authorizationUsingApi(page: Page, query = ""): Promise<void> {
  await openApp(page, query);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", `Bearer ${REFERENCE}`));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();
}

const configuration = (page: Page) => page.getByRole("combobox", { name: "Auth configuration" });
const token = (page: Page) => page.getByRole("group", { name: "Acquired token" });
const status = (page: Page) => token(page).getByRole("status");
const acquire = (page: Page) => token(page).getByRole("button", { name: "Get token" });
/** The token action's menu button, whose Get a new token always gets one. */
const more = (page: Page) => token(page).getByRole("button", { name: "More token actions" });
/** Get a new token: a new one, whatever is held. */
async function forceAcquire(page: Page): Promise<void> {
  await more(page).click();
  await page.getByRole("menuitem", { name: "Get a new token" }).click();
}
const lastRequest = (page: Page) => token(page).getByRole("group", { name: "Last token request" });
const tokenRequests = (page: Page) => mockState(page, "tokenRequests");

/** Picks `name` in the Select `select`. */
async function pick(page: Page, select: Locator, name: string): Promise<void> {
  await select.click();
  await page.getByRole("option", { name, exact: true }).click();
}

const type = (page: Page) => page.getByRole("combobox", { name: "Authorization type" });
const tokenField = (page: Page) => page.getByRole("textbox", { name: "Token" });
const inFile = (page: Page) => page.locator(".auth .preview code");

/** Chooses OAuth 2.0 in the Type list. */
async function chooseOAuth(page: Page): Promise<void> {
  await pick(page, type(page), "OAuth 2.0");
}

/** Replaces the Bearer Token field's text with `text`. */
async function retypeToken(page: Page, text: string): Promise<void> {
  await tokenField(page).click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(text);
}

test("the Type list is No Auth, Basic Auth, Bearer Token, OAuth 2.0, API Key", async ({ page }) => {
  await authorization(page);
  await type(page).click();
  await expect(page.getByRole("option")).toHaveText(["No Auth", "Basic Auth", "Bearer Token", "OAuth 2.0", "API Key"]);
});

test("a Bearer token that is a reference shows as OAuth 2.0 with its Auth configuration picked, and the file is as it was", async ({ page }) => {
  await authorizationUsingApi(page);

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(page.locator(".subtab", { hasText: "Authorization" })).toContainText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
  await expect(page.locator(".auth .help")).toContainText("The token is the Acquired token of Auth configuration api");
  await expect(token(page)).toBeVisible();
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${REFERENCE}`);
  // The pane has no token field: the configuration is the token.
  await expect(tokenField(page)).toHaveCount(0);
  expect(await fileText(page, PETS)).toContain(`Authorization: Bearer ${REFERENCE}\n`);
});

test("a reference written by hand in any form the core reads shows as OAuth 2.0", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", "Bearer {{ $auth.token('api') }}"));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
});

test("a reference with other text around it shows as a Bearer token, with no configuration picker", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", `Bearer x${REFERENCE}`));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await expect(type(page)).toHaveText("Bearer Token");
  await page.locator(".auth").getByRole("button", { name: "Show" }).click();
  await expect(tokenField(page)).toHaveText(`x${REFERENCE}`);
  await expect(configuration(page)).toHaveCount(0);
  await expect(token(page)).toHaveCount(0);
  await expect(page.locator(".auth").getByRole("button", { name: "Open Environments" })).toHaveCount(0);
});

test("choosing OAuth 2.0 with one Auth configuration picks it and writes its reference, and says it works in Rider and not in VS Code", async ({ page }) => {
  await authorization(page);
  await expect(type(page)).toHaveText("Bearer Token");

  await chooseOAuth(page);

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${REFERENCE}`);
  await expect(token(page)).toBeVisible();
  await expect(page.locator(".auth .note")).toContainText(`Written as ${REFERENCE} as the Bearer token. It works in Rider, and not in VS Code`);
  await page.keyboard.press("Meta+s");
  await expect.poll(() => fileText(page, PETS)).toContain(`Authorization: Bearer ${REFERENCE}\n`);
});

test("choosing OAuth 2.0 from No Auth with one Auth configuration writes a Bearer token that is its reference", async ({ page }) => {
  await authorization(page);
  await pick(page, type(page), "No Auth");
  await expect(inFile(page)).toHaveCount(0);

  await chooseOAuth(page);

  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${REFERENCE}`);
});

test("choosing OAuth 2.0 with several Auth configurations writes nothing until one is picked", async ({ page }) => {
  // `?signIn=` adds configuration `user` to `local`, beside `api`.
  await authorization(page, "?signIn=never");

  await chooseOAuth(page);

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("Choose…");
  await expect(inFile(page)).toHaveText("Authorization: Bearer {{token}}");
  await expect(token(page)).toHaveCount(0);
  await configuration(page).click();
  await expect(page.getByRole("option")).toHaveText(["api", "user"]);
  await page.getByRole("option", { name: "user", exact: true }).click();

  await expect(inFile(page)).toHaveText('Authorization: Bearer {{$auth.token("user")}}');
  await expect(token(page)).toBeVisible();
});

test("choosing OAuth 2.0 where the environment has no Auth configuration shows how to create one and writes nothing", async ({ page }) => {
  await authorization(page);
  await pick(page, page.getByRole("combobox", { name: "Active environment" }), "staging");

  await chooseOAuth(page);

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(page.locator(".auth")).toContainText('Environment "staging" has no Auth configurations.');
  await expect(configuration(page)).toHaveCount(0);
  await expect(inFile(page)).toHaveText("Authorization: Bearer {{token}}");

  // The tab says what the Type list says, though nothing is written yet; the preview says the file is unchanged.
  await expect(page.locator(".subtab", { hasText: "Authorization" })).toContainText("OAuth 2.0");
  await expect(page.locator(".auth .preview")).toContainText("Unchanged until an Auth configuration is chosen");
});

test("Create Auth configuration… creates one for the request's environment and picks it there", async ({ page }) => {
  await authorization(page);
  await pick(page, page.getByRole("combobox", { name: "Active environment" }), "staging");
  await chooseOAuth(page);

  await page.locator(".auth").getByRole("button", { name: "Create Auth configuration…" }).click();
  // The New Auth configuration dialog at once, over the Environments window on staging's Auth configurations.
  const ask = dialog(page, "New Auth configuration");
  await expect(ask).toBeVisible();
  await expect(ask).toHaveAccessibleDescription("staging");
  await ask.getByRole("textbox", { name: "Name" }).fill("orders");
  await ask.getByRole("button", { name: "Create" }).click();
  const environments = dialog(page, "Environments");
  await expect(environments.getByRole("group", { name: "Auth configuration orders", exact: true })).toBeVisible();
  await expect(environments.locator("aside .env.selected")).toContainText("staging");

  // The request picked it: its reference is written, and the tab says OAuth 2.0 as the Type list does.
  await expect(inFile(page)).toHaveText('Authorization: Bearer {{$auth.token("orders")}}');
  await expect(page.locator(".subtab", { hasText: "Authorization" })).toContainText("OAuth 2.0");

  // Escape closes the dialog over the window, not the window.
  await environments.getByRole("button", { name: "New Auth configuration" }).click();
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(environments).toBeVisible();
});

test("typing a whole reference into the Bearer Token field makes the request OAuth 2.0", async ({ page }) => {
  await authorization(page);

  await retypeToken(page, REFERENCE);

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
});

test("switching from OAuth 2.0 to Bearer Token keeps the reference as the token text", async ({ page }) => {
  await authorizationUsingApi(page);

  await pick(page, type(page), "Bearer Token");

  await expect(type(page)).toHaveText("Bearer Token");
  await expect(tokenField(page)).toHaveText(REFERENCE);
  await expect(configuration(page)).toHaveCount(0);
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${REFERENCE}`);

  // The type follows the text again once it changes.
  await retypeToken(page, '{{$auth.token("other")}}');
  await expect(type(page)).toHaveText("OAuth 2.0");
});

test("a reference to an Auth configuration the selected environment lacks shows as OAuth 2.0 with its name and the problem", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", 'Bearer {{$auth.token("gone")}}'));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("gone");
  await expect(status(page)).toHaveText('Environment "local" has no Auth configuration `gone`.');
});

const ID_REFERENCE = '{{$auth.idToken("api")}}';
const send = (page: Page) => page.getByRole("radiogroup", { name: "Send" });

test("the OAuth 2.0 pane's Send choice is Access token by default; ID token rewrites the reference to the configuration's ID token, and back", async ({ page }) => {
  await authorizationUsingApi(page);

  await expect(send(page).getByRole("radio")).toHaveText(["Access token", "ID token"]);
  await expect(send(page).getByRole("radio", { name: "Access token" })).toBeChecked();

  await send(page).getByRole("radio", { name: "ID token" }).click();
  await expect(send(page).getByRole("radio", { name: "ID token" })).toBeChecked();
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${ID_REFERENCE}`);
  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
  await expect(page.locator(".auth .help")).toContainText("The token is the ID token of Auth configuration api");
  await expect(token(page)).toBeVisible();
  await page.keyboard.press("Meta+s");
  await expect.poll(() => fileText(page, PETS)).toContain(`Authorization: Bearer ${ID_REFERENCE}\n`);

  await send(page).getByRole("radio", { name: "Access token" }).click();
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${REFERENCE}`);
});

test("a Bearer token that is exactly one $auth.idToken reference opens as OAuth 2.0 with ID token chosen", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", "Bearer {{ $auth.idToken('api') }}"));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await expect(type(page)).toHaveText("OAuth 2.0");
  await expect(page.locator(".subtab", { hasText: "Authorization" })).toContainText("OAuth 2.0");
  await expect(configuration(page)).toHaveText("api");
  await expect(send(page).getByRole("radio", { name: "ID token" })).toBeChecked();
  await expect(token(page)).toBeVisible();
});

test("picking another Auth configuration keeps the Send choice; ID token chosen before one is picked writes its ID token", async ({ page }) => {
  // `?signIn=` adds configuration `user` to `local`, beside `api`.
  await authorization(page, "?signIn=never");
  await chooseOAuth(page);
  await expect(send(page).getByRole("radio", { name: "Access token" })).toBeChecked();

  await send(page).getByRole("radio", { name: "ID token" }).click();
  await expect(inFile(page)).toHaveText("Authorization: Bearer {{token}}");
  await pick(page, configuration(page), "user");
  await expect(inFile(page)).toHaveText('Authorization: Bearer {{$auth.idToken("user")}}');

  await pick(page, configuration(page), "api");
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${ID_REFERENCE}`);
  await expect(send(page).getByRole("radio", { name: "ID token" })).toBeChecked();
});

test("switching from OAuth 2.0 with ID token to Bearer Token keeps the $auth.idToken reference as the token text", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, (await fileText(page, PETS)).replace("Bearer {{token}}", `Bearer ${ID_REFERENCE}`));
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await pick(page, type(page), "Bearer Token");

  await expect(type(page)).toHaveText("Bearer Token");
  await expect(tokenField(page)).toHaveText(ID_REFERENCE);
  await expect(send(page)).toHaveCount(0);
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${ID_REFERENCE}`);

  // And back: OAuth 2.0 shows the reference as written, ID token still chosen.
  await chooseOAuth(page);
  await expect(send(page).getByRole("radio", { name: "ID token" })).toBeChecked();
  await expect(inFile(page)).toHaveText(`Authorization: Bearer ${ID_REFERENCE}`);
});

test("the editor shows whether an Acquired token is held and when it expires; Get token obtains one only when none is valid, Get a new token always", async ({ page }) => {
  await authorizationUsingApi(page);
  await expect(status(page)).toHaveText("No Acquired token. Sending the request acquires one.");
  const before = await acquire(page).boundingBox();

  await acquire(page).click();
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at \d.*\.$/);
  expect(await tokenRequests(page)).toEqual([{ name: "api", environment: "local", ok: true }]);
  // The status line was there all along: getting a token moved nothing.
  expect(await acquire(page).boundingBox()).toEqual(before);

  // One is held and valid: nothing more is asked of the identity provider.
  await acquire(page).click();
  await expect(status(page)).toHaveText(/^Acquired token held/);
  expect(await tokenRequests(page)).toHaveLength(1);

  await forceAcquire(page);
  await expect.poll(() => tokenRequests(page)).toHaveLength(2);
  await expect(status(page)).toHaveText(/^Acquired token held/);

  // The send uses the token the action acquired.
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => sentRequests(page).then((s) => s.length)).toBe(1);
  expect(await tokenRequests(page)).toHaveLength(2);
  await page.getByRole("button", { name: "Resolved", exact: true }).click();
  const preview = page.getByRole("region", { name: "Resolved request" });
  await preview.getByRole("button", { name: "Reveal Secrets" }).click();
  await expect(preview).toContainText("Bearer mock-token-2");
});

test("a token a send acquired is shown as held, and Clear session discards it", async ({ page }) => {
  await authorizationUsingApi(page);
  await expect(status(page)).toHaveText(/^No Acquired token/);

  await page.keyboard.press("Meta+Enter");
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at /);

  await page.keyboard.press("Meta+j");
  await page.getByRole("region", { name: "Session" }).getByRole("button", { name: "Clear session" }).click();
  await dialog(page, "Clear the session?").getByRole("button", { name: "Clear session" }).click();
  await expect(status(page)).toHaveText("No Acquired token. Sending the request acquires one.");
});

test("the token is the selected environment's: one without the configuration says so and offers no action", async ({ page }) => {
  await authorizationUsingApi(page);
  await acquire(page).click();
  await expect(status(page)).toHaveText(/^Acquired token held/);

  const environment = page.getByRole("combobox", { name: "Active environment" });
  await pick(page, environment, "staging");
  await expect(status(page)).toHaveText('Environment "staging" has no Auth configuration `api`.');
  await expect(acquire(page)).toBeDisabled();
  await expect(more(page)).toBeDisabled();
  // The token still names it; the list says the environment lacks it.
  await expect(configuration(page)).toHaveText("api");

  await pick(page, environment, "No environment");
  await expect(status(page)).toHaveText("No environment is selected. Auth configurations belong to one.");
  await expect(acquire(page)).toBeDisabled();

  await pick(page, environment, "local");
  await expect(status(page)).toHaveText(/^Acquired token held/);
  await expect(acquire(page)).toBeEnabled();
});

test("the last token request can be inspected: its status, the request with secrets masked, and the identity provider's error body", async ({ page }) => {
  await authorizationUsingApi(page, "?sendError=auth");
  await token(page).getByRole("button", { name: "Last token request" }).click();
  await expect(lastRequest(page)).toHaveText("No token request for this Auth configuration in this Session.");

  await acquire(page).click();

  // The refusal is the action's error, as it would be a send's.
  // Read out by its error code, in the status line's place; the answer as it came is the last token request's.
  await expect(token(page).getByRole("alert")).toHaveText("The identity provider refused the token request (401): Unknown client (invalid_client)");
  await expect(lastRequest(page)).toContainText("Status 401");
  const [request, answer] = [lastRequest(page).locator("pre").first(), lastRequest(page).locator("pre").nth(1)];
  await expect(request).toContainText("POST http://127.0.0.1:8765/token");
  await expect(request).toContainText("Authorization: ••••••••");
  await expect(request).toContainText("grant_type=client_credentials&scope=pets%3Aread");
  await expect(answer).toHaveText('{"error":"invalid_client","error_description":"Unknown client"}');
  // The client secret (the Secret `token`) is nowhere in it.
  await expect(token(page)).not.toContainText("dev-token-123");
});

test("the last token request of a token that was given says so, and never shows the token", async ({ page }) => {
  await authorizationUsingApi(page);
  await acquire(page).click();
  await token(page).getByRole("button", { name: "Last token request" }).click();

  await expect(lastRequest(page)).toContainText("Status 200");
  await expect(lastRequest(page)).toContainText("The identity provider gave a token, which is held in the Session and not shown here.");
  await expect(token(page)).not.toContainText("mock-token");
});

test("a link in the OAuth 2.0 pane opens the Environments modal", async ({ page }) => {
  await authorizationUsingApi(page);
  await page.locator(".auth").getByRole("button", { name: "Open Environments" }).click();
  await expect(page.getByRole("dialog", { name: "Environments" })).toBeVisible();
});

test("autocomplete after $auth.token( offers the Auth configurations in scope for the request, and says when there are none", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  const cell = page.locator(".kv-row").first().locator(".c-value");
  const list = page.locator(".popup-layer .cm-tooltip-autocomplete");
  const retype = async (text: string) => {
    await cell.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(text);
  };

  await retype('{{$auth.token("');
  await completionReady(list);
  const option = list.getByRole("option");
  await expect(option).toHaveCount(1);
  await expect(option.locator(".cm-completionLabel")).toHaveText("api");
  await expect(option).toContainText("Auth configuration");
  await page.keyboard.press("Enter");
  await expect(cell).toHaveText(REFERENCE);
  await expect(list).toBeHidden();

  // `staging` has no Auth configurations: the list says so, and picking the row changes nothing.
  await page.keyboard.press("Tab");
  await pick(page, page.getByRole("combobox", { name: "Active environment" }), "staging");
  await retype("{{$auth.token(");
  await completionReady(list);
  await expect(list.getByRole("option")).toHaveText('Environment "staging" has no Auth configurations');
});

test("an Acquire action that needs a sign-in says which host it waits on, and cancelling it acquires nothing", async ({ page }) => {
  // `?signIn=` adds configuration `user`, of the authorization code grant, to `local`.
  await authorization(page, "?signIn=never");
  await chooseOAuth(page);
  await pick(page, configuration(page), "user");
  await expect(status(page)).toHaveText(/^No Acquired token/);

  await forceAcquire(page);
  await expect(status(page)).toHaveText("Waiting for sign-in at idp.example.com in your browser…");
  // Cancel takes Get token's place, at its width: nothing moves.
  await expect(acquire(page)).toHaveCount(0);
  await expect(more(page)).toBeDisabled();
  await token(page).getByRole("button", { name: "Cancel" }).click();

  // Cancelling is no failure to explain, and nothing was acquired.
  await expect(status(page)).toHaveText(/^No Acquired token/);
  await expect(token(page).getByRole("alert")).toHaveCount(0);
  await expect(acquire(page)).toBeEnabled();
  expect(await tokenRequests(page)).toEqual([]);
});

test("an Acquire action holds the token once the user has signed in", async ({ page }) => {
  await authorization(page, "?signIn=400");
  await chooseOAuth(page);
  await pick(page, configuration(page), "user");

  await acquire(page).click();
  await expect(status(page)).toHaveText("Waiting for sign-in at idp.example.com in your browser…");
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at /);
  expect(await tokenRequests(page)).toEqual([{ name: "user", environment: "local", ok: true }]);
});

test("leaving the Auth editor while an Acquire action waits on a sign-in cancels it", async ({ page }) => {
  // Its Cancel goes with the editor, so the wait must too (ADR-0013: a sign-in can always be cancelled).
  await authorization(page, "?signIn=600");
  await chooseOAuth(page);
  await pick(page, configuration(page), "user");

  await forceAcquire(page);
  await expect(status(page)).toHaveText("Waiting for sign-in at idp.example.com in your browser…");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await expect(token(page)).toHaveCount(0);
  await page.waitForTimeout(900);

  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(status(page)).toHaveText(/^No Acquired token/);
  await expect(more(page)).toBeEnabled();
  expect(await tokenRequests(page)).toEqual([]);
});

test("leaving the Auth editor while an Acquire action asks the identity provider, with no sign-in to wait on, lets it finish", async ({ page }) => {
  // Nothing waits on the user, so there is nothing whose Cancel went away with the editor.
  await authorizationUsingApi(page, "?tokenRequest=600");

  await acquire(page).click();
  await expect(status(page)).toHaveText("Getting a token…");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await expect(token(page)).toHaveCount(0);

  await expect.poll(() => tokenRequests(page)).toEqual([{ name: "api", environment: "local", ok: true }]);
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at /);
  await expect(acquire(page)).toBeEnabled();
});

test("an Acquire action that comes to need a sign-in after the Auth editor was left is cancelled then", async ({ page }) => {
  // What was left to finish (a refresh, say) turns into a wait on the user that nothing shows or can cancel.
  await authorization(page, "?signIn=600&tokenRequest=400");
  await chooseOAuth(page);
  await pick(page, configuration(page), "user");

  await forceAcquire(page);
  await expect(status(page)).toHaveText("Getting a token…");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await page.waitForTimeout(1400);

  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(status(page)).toHaveText(/^No Acquired token/);
  await expect(more(page)).toBeEnabled();
  expect(await tokenRequests(page)).toEqual([]);
});

test("a send whose token request the identity provider refuses shows as the Auth editor's last token request", async ({ page }) => {
  await authorizationUsingApi(page, "?sendError=auth");
  await token(page).getByRole("button", { name: "Last token request" }).click();
  await expect(lastRequest(page)).toHaveText("No token request for this Auth configuration in this Session.");

  await page.keyboard.press("Meta+Enter");

  await expect(page.getByRole("alert").filter({ hasText: "The identity provider refused the token request" })).toBeVisible();
  // The failed send changed the Session too: the editor reads it again.
  await expect(lastRequest(page)).toContainText("Status 401");
  await expect(lastRequest(page).locator("pre").nth(1)).toHaveText('{"error":"invalid_client","error_description":"Unknown client"}');
  await expect(status(page)).toHaveText(/^No Acquired token/);
});

test("a token acquired by a send that then fails to reach the API is shown as held", async ({ page }) => {
  await authorizationUsingApi(page, "?sendError=refused");
  await expect(status(page)).toHaveText(/^No Acquired token/);

  await page.keyboard.press("Meta+Enter");

  await expect(page.getByRole("alert").filter({ hasText: "Connection refused" })).toBeVisible();
  expect(await tokenRequests(page)).toEqual([{ name: "api", environment: "local", ok: true }]);
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at /);
});

test("with Acquire Automatically off, the status says a send acquires none, the blocked send offers to acquire, and the next send goes out", async ({ page }) => {
  await authorizationUsingApi(page, "?acquireAutomatically=false");
  await expect(status(page)).toHaveText('No Acquired token. A send doesn\'t acquire one ("Acquire Automatically": false): use Get token.');

  await page.keyboard.press("Meta+Enter");

  const panel = page.getByRole("alert").filter({ hasText: "No token acquired" });
  await expect(panel).toContainText('Auth configuration `api` has "Acquire Automatically": false, and there is no valid Acquired token for it.');
  await expect(panel).toContainText("Nothing was sent.");
  expect(await tokenRequests(page)).toEqual([]);
  expect(await mockState(page, "history")).toEqual([]);

  await panel.getByRole("button", { name: "Get token" }).click();

  // The token is held, the blocked send's error is gone, and the action itself sent nothing to the API.
  await expect(status(page)).toHaveText(/^Acquired token held\. It expires at /);
  await expect(panel).toHaveCount(0);
  expect(await tokenRequests(page)).toEqual([{ name: "api", environment: "local", ok: true }]);
  expect(await mockState(page, "history")).toEqual([]);

  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => mockState(page, "history").then((h) => h.length)).toBe(1);
  expect(await tokenRequests(page)).toHaveLength(1);
});

test("a Get token the identity provider refuses is explained in the blocked send's place", async ({ page }) => {
  await authorizationUsingApi(page, "?acquireAutomatically=false&sendError=auth");
  await page.keyboard.press("Meta+Enter");
  await page.getByRole("alert").filter({ hasText: "No token acquired" }).getByRole("button", { name: "Get token" }).click();

  const refused = page.getByRole("alert").filter({ hasText: "The identity provider refused the token request" });
  await expect(refused).toContainText("Auth configuration `api` (401)");
  await expect(page.getByRole("alert").filter({ hasText: "No token acquired" })).toHaveCount(0);
});
