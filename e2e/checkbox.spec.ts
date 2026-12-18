// The owned Checkbox (ADR 0002): key/value rows, "enable all", the file body's
// "substitute variables" option and the OpenAPI importer's selections.
import { expect, test, type Page } from "@playwright/test";
import { importOpenApiButton, openApp, openRequest, sentRequests } from "./helpers";

// List pets has two headers: Accept (on) and X-Debug (off).
async function openHeaders(page: Page): Promise<void> {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.locator(".subtab", { hasText: "Headers" }).click();
}

async function sentHeaders(page: Page): Promise<{ name: string; enabled: boolean }[]> {
  const sent = (await sentRequests(page)) as unknown as { headers: { items: { name: string; enabled: boolean }[] } }[];
  return sent.at(-1)!.headers.items.map(({ name, enabled }) => ({ name, enabled }));
}

test("a header's checkbox enables and disables it", async ({ page }) => {
  await openHeaders(page);
  const accept = page.getByRole("checkbox", { name: "Enable Accept" });
  const debug = page.getByRole("checkbox", { name: "Enable X-Debug" });
  await expect(accept).toHaveAttribute("aria-checked", "true");
  await expect(debug).toHaveAttribute("aria-checked", "false");

  await accept.click();
  await debug.click();
  await expect(accept).toHaveAttribute("aria-checked", "false");
  await expect(debug).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("200 OK")).toBeVisible();
  expect(await sentHeaders(page)).toEqual([
    { name: "Accept", enabled: false },
    { name: "X-Debug", enabled: true },
  ]);
});

test('"enable all" shows the mixed state when some rows are off, and clicking it enables all', async ({ page }) => {
  await openHeaders(page);
  const all = page.getByRole("checkbox", { name: "Enable all" });
  await expect(all).toHaveAttribute("aria-checked", "mixed");

  await all.click();
  await expect(all).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("checkbox", { name: "Enable X-Debug" })).toHaveAttribute("aria-checked", "true");

  await all.click();
  await expect(all).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("checkbox", { name: "Enable Accept" })).toHaveAttribute("aria-checked", "false");

  await page.getByRole("checkbox", { name: "Enable Accept" }).click();
  await expect(all).toHaveAttribute("aria-checked", "mixed");
});

test("Space toggles a focused checkbox and Enter leaves it alone", async ({ page }) => {
  await openHeaders(page);
  const debug = page.getByRole("checkbox", { name: "Enable X-Debug" });
  await debug.focus();

  await page.keyboard.press("Space");
  await expect(debug).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Enter");
  await expect(debug).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Space");
  await expect(debug).toHaveAttribute("aria-checked", "false");
  await expect(debug).toBeFocused();
});

test("the file body's checkbox turns variable substitution on and off", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "Body" }).click();
  await page.getByRole("radio", { name: "File" }).click();
  await page.getByPlaceholder("./payload.json").fill("./pet.json");

  const substitute = page.getByRole("checkbox", { name: "Substitute {{variables}} inside the file" });
  await expect(substitute).toHaveAttribute("aria-checked", "false");
  await page.getByText("inside the file").click(); // the label is part of the target
  await expect(substitute).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await sentRequests(page)).length).toBe(1);
  const sent = (await sentRequests(page)) as unknown as { body: { text: string } }[];
  expect(sent.at(-1)!.body.text).toBe("<@ ./pet.json");

  await substitute.click();
  await expect(substitute).toHaveAttribute("aria-checked", "false");
  await expect(page.getByPlaceholder("./payload.json")).toHaveValue("./pet.json");
});

test("the OpenAPI importer's group checkbox shows the mixed state when part of the group is selected", async ({ page }) => {
  await openApp(page);
  await importOpenApiButton(page).click();
  // The source is a URL by default; these load the mock's spec file.
  await page.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await page.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");

  // Everything starts selected; the "pet" tag has four operations.
  const group = page.getByRole("checkbox", { name: "Select all in pet" });
  const create = page.getByRole("checkbox", { name: "POST /pets Create a pet" });
  await expect(group).toHaveAttribute("aria-checked", "true");
  await expect(create).toHaveAttribute("aria-checked", "true");

  await page.getByText("Create a pet").click(); // the whole row is the target
  await expect(create).toHaveAttribute("aria-checked", "false");
  await expect(group).toHaveAttribute("aria-checked", "mixed");
  await expect(page.getByText("4 of 5 selected")).toBeVisible();

  await group.click();
  await expect(group).toHaveAttribute("aria-checked", "true");
  await expect(create).toHaveAttribute("aria-checked", "true");

  await group.click();
  await expect(group).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("1 of 5 selected")).toBeVisible();
});

test("a focused checkbox shows the focus ring", async ({ page }) => {
  await openHeaders(page);
  // The row's checkbox comes just before its name cell in tab order.
  await page.locator(".kv-row input.c-name").first().focus();
  await page.keyboard.press("Shift+Tab");
  const accept = page.getByRole("checkbox", { name: "Enable Accept" });
  await expect(accept).toBeFocused();
  const box = accept.locator(".box");
  await expect(box).toHaveCSS("outline-style", "solid");
  await expect(box).toHaveCSS("outline-width", "2px");
});
