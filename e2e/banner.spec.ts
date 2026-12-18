// Banners (warning, error, info) share one component: errors are announced as
// alerts, everything else as a status, and a severity looks the same wherever
// the banner appears.
import { expect, test, type Locator } from "@playwright/test";
import { importOpenApiButton, openApp, openRequest, showSettingsPage } from "./helpers";

/** The colours a banner's severity is read from. */
function tone(banner: Locator): Promise<{ color: string; background: string }> {
  return banner.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, background: s.backgroundColor };
  });
}

test("a warning banner in Settings is exposed as a status", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await showSettingsPage(page, "TLS");
  await page.locator(".setting", { hasText: "Verify server certificates" }).getByRole("switch").click();

  await expect(page.getByRole("status").filter({ hasText: "Certificate verification is off" })).toBeVisible();
});

test("an error banner in the response viewer is exposed as an alert", async ({ page }) => {
  await openApp(page, "?sendError=refused");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.keyboard.press("Meta+Enter");

  const alert = page.getByRole("alert").filter({ hasText: "Connection refused" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Nothing is listening on 127.0.0.1:8765. Is the server running?");
});

test("the OpenAPI importer's warnings banner is exposed as a status", async ({ page }) => {
  await openApp(page);
  await importOpenApiButton(page).click();
  // The source is a URL by default; these load the mock's spec file.
  await page.getByRole("radiogroup", { name: "Specification source" }).getByRole("radio", { name: "File" }).click();
  await page.getByPlaceholder("/path/to/openapi.yaml").fill("/demo/openapi.yaml");
  await page.keyboard.press("Enter");

  const banner = page.getByRole("status").filter({ hasText: "1 warning while reading the specification" });
  await banner.getByRole("button").click();
  await expect(banner).toContainText("Unresolved external $ref");
});

test("warning banners look the same in the request editor, the Environments editor and Settings", async ({ page }) => {
  await openApp(page, "?privateFileIgnored=false");
  const status = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("switch", { name: "Enabled" }).click();
  const sectionOff = await tone(status("Query parameters disabled."));

  await page.locator(".subtab", { hasText: "Body" }).click();
  await page.locator(".code .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("### Heading");
  const body = await tone(status("starts with ###"));

  await page.keyboard.press("Meta+E");
  const envs = await tone(status(/http-client\.private\.env\.json is not ignored by git/));
  await page.keyboard.press("Escape");

  await page.keyboard.press("Meta+Comma");
  await showSettingsPage(page, "TLS");
  await page.locator(".setting", { hasText: "Verify server certificates" }).getByRole("switch").click();
  const settings = await tone(status("Certificate verification is off"));

  expect(envs).toEqual(settings);
  expect(body).toEqual(settings);
  expect(sectionOff).toEqual(settings);
});

test("a one-line banner's text and icon are centred on its buttons", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Control+`");
  const hint = page.getByRole("region", { name: "Terminal" }).getByRole("status").filter({ hasText: "know about httpdesk" });
  await expect(hint).toBeVisible();

  const middle = (el: Locator) => el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return r.top + r.height / 2;
  });
  // The text's own line, not the box around it: a Range is as tall as the glyphs' line.
  const text = await hint.locator(".message").evaluate((e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    const rects = [...range.getClientRects()];
    return (Math.min(...rects.map((r) => r.top)) + Math.max(...rects.map((r) => r.bottom))) / 2;
  });
  const button = await middle(hint.getByRole("button", { name: "Dismiss" }));
  const icon = await middle(hint.locator(".icon svg"));
  expect(Math.abs(text - button)).toBeLessThanOrEqual(1);
  expect(Math.abs(icon - button)).toBeLessThanOrEqual(1);
});
