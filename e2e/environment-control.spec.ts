// #212: the top bar's environment control shows only colour the user chose, and
// marks a Protected environment with a red shield (named "Protected"): in the
// globe's place for the selected one, and after its name in the picker. The mocked workspace (`/demo`) starts with
// `local` selected; `staging` is its other environment.
import { expect, test, type Page } from "@playwright/test";
import { dialog, markProtected, openApp, openRequest } from "./helpers";

const environments = (page: Page) => dialog(page, "Environments");
const control = (page: Page) => page.getByRole("combobox", { name: "Active environment" });
const picker = (page: Page) => page.getByRole("listbox", { name: "Active environment" });
/** The globe icon at the start of the control. */
const icon = (page: Page) => page.locator(".topbar .env > svg").first();
/** The red shield that takes the globe's place for a Protected environment. */
const shield = (page: Page) => page.locator(".topbar .env").getByRole("img", { name: "Protected" });

/** The theme's value of a colour token, as the browser computes it. */
const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, name);

/** Opens the Environments editor on `env`, applies `edit`, and saves. */
async function editEnvironment(page: Page, env: string, edit: () => Promise<void>) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await environments(page).getByRole("button", { name: new RegExp(`^${env}\\b`) }).click();
  await edit();
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}

const markProduction = (page: Page) => markProtected(environments(page));

async function pickColour(page: Page, colour: string) {
  await environments(page).getByRole("radio", { name: "Settings", exact: true }).click();
  await environments(page).getByRole("radio", { name: colour, exact: true }).click();
}

async function choose(page: Page, env: string) {
  await control(page).click();
  await picker(page).getByRole("option", { name: env }).click();
  await expect(picker(page)).toHaveCount(0);
}

test("a selected environment without a colour has a neutral icon, not the success colour", async ({ page }) => {
  await openApp(page);
  await expect(control(page)).toHaveText("local");
  const colour = await icon(page).evaluate((el) => getComputedStyle(el).color);
  expect(colour).not.toBe(await token(page, "--success"));
  expect(colour).toBe(await token(page, "--text"));
});

test("a selected environment with a colour shows that colour", async ({ page }) => {
  await openApp(page);
  await editEnvironment(page, "local", () => pickColour(page, "Blue"));
  await expect(icon(page)).toHaveCSS("color", "rgb(91, 157, 255)");
});

test("a selected Protected environment shows a red shield in the globe's place, even when coloured green", async ({ page }) => {
  await openApp(page);
  await editEnvironment(page, "local", async () => {
    await markProduction(page);
    await pickColour(page, "Green");
  });
  await expect(shield(page)).toBeVisible();
  await expect(shield(page)).toHaveCSS("color", await token(page, "--danger"));
  await expect(icon(page)).toHaveCount(0);
  // Not a second time after the name.
  await expect(control(page).getByRole("img", { name: "Protected" })).toHaveCount(0);

  await choose(page, "staging");
  await expect(control(page)).toHaveText("staging");
  await expect(shield(page)).toHaveCount(0);
  await expect(icon(page)).toBeVisible();
});

test("No environment keeps the control's width and looks muted", async ({ page }) => {
  await openApp(page);
  await editEnvironment(page, "local", () => markProduction(page)); // its shield takes no extra width either
  const box = page.locator(".topbar .env");
  const width = async () => (await box.boundingBox())!.width;
  const selected = await width();

  await choose(page, "No environment");
  await expect(control(page)).toHaveText("No environment");
  expect(await width()).toBe(selected);
  await expect(icon(page)).toHaveCSS("color", await token(page, "--muted"));
});

test("Protected options in the picker show the shield; the not-defined note still shows", async ({ page }) => {
  // `?folderEnvs=1`: api/ has env files of its own with `qa`, which samples/ doesn't define.
  await openApp(page, "?folderEnvs=1");
  await editEnvironment(page, "staging", () => markProduction(page));
  await openRequest(page, ["samples", "jetbrains.http"], "Get request with a header");

  await control(page).click();
  const options = picker(page).getByRole("option");
  await expect(options).toHaveText(["No environment", "local", "staging", "qanot defined for samples/"]);
  await expect(options.getByRole("img", { name: "Protected" })).toHaveCount(1);
  await expect(options.filter({ hasText: /^staging/ }).getByRole("img", { name: "Protected" })).toHaveCSS("color", await token(page, "--danger"));
});
