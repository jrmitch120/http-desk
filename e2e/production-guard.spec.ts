// #79: an environment can be marked production (sending anything but GET, HEAD
// or OPTIONS asks first) and given a colour that tints the top bar's indicator.
// Both live in the app settings, keyed by workspace + environment name, never in
// the env files. The mocked workspace (`/demo`) starts with `local` selected.
import { expect, test, type Page } from "@playwright/test";
import { dialog, environmentAction, markProtected, mockState, openApp, openRequest, sentRequests } from "./helpers";

const environments = (page: Page) => dialog(page, "Environments");
const envSettings = async (page: Page) => (await mockState(page, "settings")).environmentSettings["/demo"];
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();
/** The top bar's environment indicator. */
const indicator = (page: Page) => page.locator(".topbar .env");

/** Opens the Environments list on `local`, applies `edit`, and saves. */
async function editLocal(page: Page, edit: () => Promise<void>) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await edit();
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}

const markProduction = (page: Page) => markProtected(environments(page));

async function pickColour(page: Page, colour: string) {
  await environments(page).getByRole("radio", { name: "Settings", exact: true }).click();
  await environments(page).getByRole("radio", { name: colour, exact: true }).click();
}

test("a POST with a Protected environment asks first; Cancel doesn't send", async ({ page }) => {
  await openApp(page);
  await editLocal(page, () => markProduction(page));
  await openRequest(page, ["api", "pets.http"], "Create pet");

  await send(page);
  const confirm = page.getByRole("dialog", { name: /^Send \w+ to "local"\?$/ });
  await expect(confirm).toHaveAccessibleName('Send POST to "local"?');
  await expect(confirm).toContainText('"local" is protected, so HttpDesk asks before sending anything but GET, HEAD or OPTIONS.');
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  expect(await sentRequests(page)).toEqual([]);

  await send(page);
  await confirm.getByRole("button", { name: "Send POST" }).click();
  await expect.poll(async () => (await sentRequests(page)).map((r) => r.method)).toEqual(["POST"]);
});

test("a GET with a Protected environment sends without asking", async ({ page }) => {
  await openApp(page);
  await editLocal(page, () => markProduction(page));
  await openRequest(page, ["api", "pets.http"], "List pets");

  await send(page);
  await expect.poll(async () => (await sentRequests(page)).map((r) => r.method)).toEqual(["GET"]);
  await expect(page.getByRole("dialog", { name: /^Send \w+ to "local"\?$/ })).toHaveCount(0);
});

test("production and colour survive a restart and stay out of the env files", async ({ page }) => {
  await openApp(page);
  const filesBefore = await mockState(page, "envFiles");
  await editLocal(page, async () => {
    await markProduction(page);
    await pickColour(page, "Blue");
  });

  expect(await envSettings(page)).toEqual({ local: { production: true, color: "blue" } });
  expect(await mockState(page, "envFiles")).toEqual(filesBefore);
  await expect(indicator(page)).toHaveCSS("border-top-color", "rgb(91, 157, 255)");

  await page.reload();
  await expect(indicator(page)).toHaveCSS("border-top-color", "rgb(91, 157, 255)");
  await page.getByRole("button", { name: "Manage environments" }).click();
  await environments(page).getByRole("radio", { name: "Settings", exact: true }).click();
  await expect(environments(page).getByRole("radio", { name: "Protected", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(environments(page).getByRole("radio", { name: "Blue", exact: true })).toHaveAttribute("aria-checked", "true");
});

test("the colour has a darker shade in the light theme, and none without a colour", async ({ page }) => {
  await openApp(page, "?theme=light");
  const plain = await indicator(page).evaluate((el) => getComputedStyle(el).borderTopColor);
  await editLocal(page, () => pickColour(page, "Blue"));
  await expect(indicator(page)).toHaveCSS("border-top-color", "rgb(31, 111, 209)");

  await editLocal(page, () => pickColour(page, "No color"));
  await expect(indicator(page)).toHaveCSS("border-top-color", plain);
});

test("renaming an environment keeps its settings; deleting it drops them", async ({ page }) => {
  await openApp(page);
  await editLocal(page, async () => {
    await markProduction(page);
    await pickColour(page, "Red");
    await environmentAction(environments(page), "Rename…");
    await page.getByRole("dialog", { name: "Rename environment" }).getByRole("textbox").fill("prod");
    await page.keyboard.press("Enter");
  });
  expect(await envSettings(page)).toEqual({ prod: { production: true, color: "red" } });

  await editLocal(page, async () => {
    await environmentAction(environments(page), "Delete environment…");
    await dialog(page, "Delete environment").getByRole("button", { name: "Delete" }).click();
  });
  expect(await envSettings(page)).toBeUndefined();
});
