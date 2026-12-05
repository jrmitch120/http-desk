// A new request starts with its file's Shared authorization (#309, spec #300): the
// authorization the file's other authorized requests all have, turned on, written into
// the new request as an ordinary line (ADR 0015). Its Authorization section says so until
// the request is first edited or saved. Settings → Requests turns it off.
//
// The mocked pets.http: List pets has `Authorization: Bearer {{token}}`; Create pet and
// Get pet image have none, which doesn't count against it.
import { expect, test, type Page } from "@playwright/test";
import { activeTab, dialog, fileText, mockState, openApp, openRequest, showSettingsPage, tab, treeItem, urlBar, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";
const TAKEN = "Taken from the other requests in this file";

/** Adds a blank request to pets.http with its + in the Explorer, and shows its Authorization section. */
async function addRequest(page: Page): Promise<void> {
  const file = treeItem(page, "pets.http");
  await file.hover();
  await file.getByRole("button", { name: "New request in this file" }).click();
  await expect(activeTab(page)).toContainText("New request");
  await page.locator(".subtab", { hasText: "Authorization" }).click();
}

const authType = (page: Page) => page.getByRole("combobox", { name: "Authorization type" });
const taken = (page: Page) => page.locator(".panel").getByText(TAKEN);
/** The new request's text in pets.http: from its `###` line to the end. */
const newRequestText = async (page: Page) => (await fileText(page, PETS)).split("### New request")[1];

test("a new request starts with the authorization the file's authorized requests share, written as a line of its own", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await addRequest(page);

  await expect(authType(page)).toHaveText("Bearer Token");
  await expect(page.getByRole("textbox", { name: "Token" })).toHaveText("{{token}}");
  await expect(taken(page)).toBeVisible();
  // pets.http was clean, so the new request is saved at once, with the line in it.
  await expect.poll(() => newRequestText(page)).toContain("Authorization: Bearer {{token}}");
});

test("the explanation goes once the request is edited, and doesn't come back", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await addRequest(page);
  await expect(taken(page)).toBeVisible();

  await urlBar(page).click();
  await page.keyboard.type("https://example.com");
  await expect(taken(page)).toHaveCount(0);
  await page.keyboard.press("Meta+z");
  await page.locator(".subtab", { hasText: "Headers" }).click();
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(taken(page)).toHaveCount(0);
  await expect(authType(page)).toHaveText("Bearer Token");
});

test("the explanation goes once the request is saved", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  // An unsaved edit elsewhere in the file: the new request isn't saved with it.
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&x=1");
  await addRequest(page);
  await expect(taken(page)).toBeVisible();
  expect(await fileText(page, PETS)).not.toContain("### New request");

  await page.keyboard.press("Meta+s");
  await expect.poll(() => newRequestText(page)).toContain("Authorization: Bearer {{token}}");
  await expect(taken(page)).toHaveCount(0);
});

for (const [why, from, to] of [
  ["the authorized requests disagree", "Content-Type: application/json\n", "Content-Type: application/json\nAuthorization: Bearer {{other}}\n"],
  ["the only authorization is turned off", "Authorization: Bearer {{token}}", "#~ Authorization: Bearer {{token}}"],
  ["a request has an Authorization header the editor doesn't model", "Content-Type: application/json\n", "Content-Type: application/json\nAuthorization: Digest x\n"],
]) {
  test(`a new request starts with No Auth when ${why}`, async ({ page }) => {
    await openApp(page);
    await writeFileText(page, PETS, (await fileText(page, PETS)).replace(from, to));
    await openRequest(page, ["api", "pets.http"], "List pets");
    await addRequest(page);

    await expect(authType(page)).toHaveText("No Auth");
    await expect(taken(page)).toHaveCount(0);
    await expect.poll(() => newRequestText(page)).not.toContain("Authorization");
  });
}

test("a request added to an empty file starts with No Auth", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, PETS, "");
  await treeItem(page, "api").click();
  await addRequest(page);

  await expect(authType(page)).toHaveText("No Auth");
  await expect(taken(page)).toHaveCount(0);
});

test("the New request command and the tab bar's + take it too", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "New request", exact: true }).click();
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(authType(page)).toHaveText("Bearer Token");
  await expect(taken(page)).toBeVisible();

  await activeTab(page).focus();
  await page.keyboard.press("Meta+T");
  await expect(page.getByRole("tablist", { name: "Open requests" }).getByRole("tab")).toHaveCount(3);
  await page.locator(".subtab", { hasText: "Authorization" }).click();
  await expect(authType(page)).toHaveText("Bearer Token");
});

test("Duplicate copies its source exactly", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await tab(page, "Create pet").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate request" }).click();
  await expect(activeTab(page)).toContainText("Create pet copy");
  await page.locator(".subtab", { hasText: "Authorization" }).click();

  await expect(authType(page)).toHaveText("No Auth");
  await expect(taken(page)).toHaveCount(0);
});

test("with the switch in Settings → Requests off, a new request starts blank; it is an app setting", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  const requests = await showSettingsPage(page, "Requests");
  const toggle = requests.locator(".setting", { hasText: "New requests take the file's shared authorization and headers" }).getByRole("switch");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect.poll(async () => (await mockState(page, "settings")).newRequestsTakeShared).toBe(false);
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();

  await openRequest(page, ["api", "pets.http"], "List pets");
  await addRequest(page);
  await expect(authType(page)).toHaveText("No Auth");
  await expect(taken(page)).toHaveCount(0);
});
