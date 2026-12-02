// A request whose Auth configuration uses the authorization code grant signs the user
// in before it is sent (#273, ADR-0013): while the send waits, the response pane says
// which identity provider's host it is waiting on, and Cancel ends the send. With
// `?signIn=<ms>` the mocked workspace's `local` environment has such a configuration,
// `user`, whose sign-in the mock's user finishes after that long (`never`: not at all).
import { expect, test, type Page } from "@playwright/test";
import { mockState, openApp, openRequest } from "./helpers";

/** List pets, with its first header's value replaced by configuration `user`'s token, in the app opened with `query`. */
async function requestUsingSignIn(page: Page, query: string): Promise<void> {
  await openApp(page, query);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await page.locator(".kv-row").first().locator(".c-value").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type('{{$auth.token("user")}}');
  await page.keyboard.press("Tab");
}

const status = (page: Page) => page.locator(".statusbar");
const waiting = (page: Page) => page.getByRole("status").filter({ hasText: "Waiting for sign-in" });
/** How many sends History has recorded: one for each that put something on the wire. */
const recorded = (page: Page) => mockState(page, "history").then((entries) => entries.length);

test("a send that needs a sign-in says which host it is waiting on, then is sent with the token", async ({ page }) => {
  await requestUsingSignIn(page, "?signIn=1500");
  await page.keyboard.press("Meta+Enter");

  await expect(waiting(page)).toHaveText("Waiting for sign-in at idp.example.com in your browser…");
  await expect(status(page).getByRole("button", { name: "Cancel" })).toBeVisible();
  // Nothing goes to the API until the user has signed in.
  expect(await recorded(page)).toBe(0);

  await expect(waiting(page)).toBeHidden();
  await expect.poll(() => recorded(page)).toBe(1);
  await expect(status(page)).toContainText("200");

  // The Acquired token is reused: the next send doesn't wait on anyone.
  await page.keyboard.press("Meta+Enter");
  await expect.poll(() => recorded(page)).toBe(2);
  await expect(waiting(page)).toBeHidden();
});

test("cancelling a send that waits on a sign-in ends it, with nothing sent or recorded", async ({ page }) => {
  await requestUsingSignIn(page, "?signIn=never");
  await page.keyboard.press("Meta+Enter");
  await expect(waiting(page)).toBeVisible();

  await status(page).getByRole("button", { name: "Cancel" }).click();

  await expect(status(page).getByText("Cancelled")).toBeVisible();
  await expect(waiting(page)).toBeHidden();
  expect(await recorded(page)).toBe(0);
});
