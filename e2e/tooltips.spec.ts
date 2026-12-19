// Styled tooltips (use:tooltip) replace native title= tooltips (#43, ADR 0002).
import { expect, test, type Locator } from "@playwright/test";
import { openApp, openRequest, treeItem, urlBar } from "./helpers";

test("hovering an icon-only button shows its tooltip after a short delay, and leaving hides it", async ({ page }) => {
  await openApp(page);
  const manage = page.getByRole("button", { name: "Manage environments", exact: true });
  const tip = page.getByRole("tooltip");

  await manage.hover();
  await expect(tip).toHaveText(/^Manage environments \(.+\)$/);
  await expect(manage).toHaveAccessibleDescription(/^Manage environments \(.+\)$/);

  await page.mouse.move(400, 400);
  await expect(tip).toBeHidden();
});

test("keyboard focus shows the tooltip and Escape hides it", async ({ page }) => {
  await openApp(page);
  const manage = page.getByRole("button", { name: "Manage environments", exact: true });
  const tip = page.getByRole("tooltip");

  for (let i = 0; i < 40 && !(await manage.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(manage).toBeFocused();
  await expect(tip).toHaveText(/^Manage environments \(.+\)$/);

  await page.keyboard.press("Escape");
  await expect(tip).toBeHidden();
  await expect(manage).toBeFocused();
});

test("a tooltip stays inside the window", async ({ page }) => {
  await openApp(page);
  // The rightmost top-bar button: a tooltip centred under it would overflow the right edge.
  await page.getByRole("button", { name: "Manage environments", exact: true }).hover();
  const box = (await page.getByRole("tooltip").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("the context menu, tooltips and CodeMirror tooltips share one surface in the popup layer", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const surface = (l: Locator) =>
    l.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        inLayer: !!el.closest(".popup-layer"),
        background: s.backgroundColor,
        border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
        radius: s.borderTopLeftRadius,
        shadow: s.boxShadow,
      };
    });

  await page.getByRole("banner").getByRole("button", { name: "Manage environments", exact: true }).hover();
  const tooltip = await surface(page.getByRole("tooltip"));
  expect(tooltip.inLayer).toBe(true);

  await treeItem(page, "List pets").click({ button: "right" });
  expect(await surface(page.getByRole("menu"))).toEqual(tooltip);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("?q={{");
  expect(await surface(page.locator(".cm-tooltip-autocomplete"))).toEqual(tooltip);
});

test("Escape closes an open context menu without closing anything under it", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(treeItem(page, "api")).toBeFocused();
});

test("clicking a button hides its tooltip until the pointer leaves", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const move = page.getByRole("button", { name: "Move response below" });
  await move.hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^Response on the right\. Move it below/);
  await move.click();
  // The click moves the response, and the button with it, out from under the
  // pointer, so whatever lands there may show its own tooltip, but not this one.
  await expect(page.getByRole("tooltip").filter({ hasText: /^Response (on the right|below)\./ })).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(page.getByRole("tooltip").filter({ hasText: /^Response (on the right|below)\./ })).toHaveCount(0);
});

test("a focused button whose tooltip is coming can be removed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Sending asks for a prompt value first; answering it with Enter closes the
  // form and gives focus back to Send, from the keyboard, so its tooltip is on
  // its way when the send swaps Send for Cancel.
  await openApp(page, `?prompts=${encodeURIComponent("baseUrl")}`);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const form = page.getByRole("dialog", { name: `Value for "baseUrl"` });
  await form.getByRole("textbox").fill("http://typed.example");
  await form.getByRole("textbox").press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.locator(".statusbar .metric").first()).toBeVisible();
  expect(errors).toEqual([]);
});
