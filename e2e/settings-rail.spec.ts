// #238: Settings is a fixed-size modal with a rail of six categories down its left
// side (a vertical tablist) and the selected category's page (its tabpanel) on the right.
import { expect, test, type Page } from "@playwright/test";
import { dialog, hasRing, openApp, openRequest } from "./helpers";

const CATEGORIES = ["General", "Requests", "TLS", "Portability", "History", "Trusted workspaces"];

const settings = (page: Page) => dialog(page, "Settings");
const rail = (page: Page) => settings(page).getByRole("tablist", { name: "Settings categories" });
const categoryTab = (page: Page, name: string) => rail(page).getByRole("tab", { name, exact: true });
const panel = (page: Page, name: string) => settings(page).getByRole("tabpanel", { name, exact: true });

test("the rail lists the six categories in order, each with an icon, General selected from the gear", async ({ page }) => {
  await openApp(page);
  await page.getByRole("banner").getByRole("button", { name: "Settings" }).click();
  await expect(rail(page)).toHaveAttribute("aria-orientation", "vertical");
  await expect(rail(page).getByRole("tab")).toHaveText(CATEGORIES);
  for (const name of CATEGORIES) await expect(categoryTab(page, name).locator("svg")).toBeVisible();
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("General");
  await expect(panel(page, "General")).toBeVisible();
});

test("Settings opened with ⌘, shows General", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("General");
  await expect(panel(page, "General")).toBeVisible();
});

test("clicking a tab shows only that category's page, with its heading", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "TLS").click();
  await expect(categoryTab(page, "TLS")).toHaveAttribute("aria-selected", "true");
  await expect(categoryTab(page, "General")).toHaveAttribute("aria-selected", "false");
  await expect(settings(page).getByRole("tabpanel")).toHaveCount(1);
  await expect(panel(page, "TLS").getByRole("heading", { name: "TLS" })).toBeVisible();
  await expect(panel(page, "TLS").getByRole("switch", { name: "Verify server certificates" })).toBeVisible();
  // General's settings are not shown.
  await expect(settings(page).getByRole("radiogroup", { name: "Theme" })).toHaveCount(0);
});

test("every setting sits under its new category", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  const expected: Record<string, string[]> = {
    General: ["Theme", "Response position", "Preview tabs", "Show all files", "Let programs in Terminals use HttpDesk", "Agent command", "Show parameter descriptions", "Check for updates on startup", "Check now"],
    Requests: ["Idle timeout", "Connection timeout", "Follow redirects", "Maximum redirects", "Maximum body size", "New requests take the file's shared authorization and headers"],
    TLS: ["Verify server certificates", "CA certificate", "Client certificate", "Client key"],
    Portability: ["VS Code", "Rider", "Show portability notes as warnings"],
    History: ["Record History", "Entries per request", "Keep for", "Total size", "Location", "Clear all history"],
  };
  for (const [category, labels] of Object.entries(expected)) {
    await categoryTab(page, category).click();
    await expect(panel(page, category).locator(".setting > .label > span:first-child")).toHaveText(labels);
  }
  await categoryTab(page, "General").click();
  await expect(panel(page, "General")).toContainText("Downloads come from the project's GitHub releases");
  await expect(panel(page, "General").getByRole("button", { name: "Check for updates" })).toBeVisible();
  await categoryTab(page, "Requests").click();
  await expect(panel(page, "Requests")).toContainText("Larger responses are truncated");
  await expect(panel(page, "Requests")).toContainText("directives override these defaults");
  await categoryTab(page, "Trusted workspaces").click();
  await expect(panel(page, "Trusted workspaces")).toContainText("No workspace is trusted yet.");
});

test("the bottom bar's items open Settings on their category, whichever was shown before", async ({ page }) => {
  await openApp(page);
  const bottomBar = page.getByRole("contentinfo", { name: "Bottom bar" });
  for (const [item, category] of [
    [/^Portability/, "Portability"],
    [/^History/, "History"],
    [/^Scripts/, "Trusted workspaces"],
  ] as const) {
    await page.keyboard.press("Meta+Comma");
    await categoryTab(page, "Requests").click();
    await settings(page).getByRole("button", { name: "Done" }).click();
    await bottomBar.getByRole("button", { name: item }).click();
    await expect(rail(page).getByRole("tab", { selected: true })).toHaveText(category);
    await expect(panel(page, category)).toBeVisible();
    await settings(page).getByRole("button", { name: "Done" }).click();
  }
});

test("the modal keeps its size across categories, and a long Trusted workspaces list scrolls inside the page", async ({ page }) => {
  // The smallest window HttpDesk allows.
  await page.setViewportSize({ width: 960, height: 600 });
  const many = Array.from({ length: 30 }, (_, i) => `/work/project-${i}`);
  await openApp(page, `?trusted=${many.join(",")}`);
  await page.keyboard.press("Meta+Comma");
  // Measured once it has finished popping in.
  await settings(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const first = (await settings(page).boundingBox())!;
  expect(first.y).toBeGreaterThanOrEqual(0);
  expect(first.y + first.height).toBeLessThanOrEqual(600);
  for (const name of CATEGORIES) {
    await categoryTab(page, name).click();
    expect(await settings(page).boundingBox()).toEqual(first);
  }
  const trust = panel(page, "Trusted workspaces");
  const rows = trust.getByTestId("trusted-workspace");
  await expect(rows).toHaveCount(30);
  const done = settings(page).getByRole("button", { name: "Done" });
  const [railBefore, doneBefore] = [await rail(page).boundingBox(), await done.boundingBox()];
  await expect(rows.last()).not.toBeInViewport();
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toBeInViewport();
  expect(await trust.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await rail(page).boundingBox()).toEqual(railBefore);
  expect(await done.boundingBox()).toEqual(doneBefore);
  await expect(done).toBeInViewport();
});

// #240: the rail is a vertical tablist from the keyboard.
test("Down and Up move selection and focus between the rail's tabs, and the page follows", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "General").focus();
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "Requests")).toBeFocused();
  await expect(categoryTab(page, "Requests")).toHaveAttribute("aria-selected", "true");
  await expect(panel(page, "Requests")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "TLS")).toBeFocused();
  await expect(panel(page, "TLS")).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(categoryTab(page, "Requests")).toBeFocused();
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("Requests");
  await expect(panel(page, "Requests")).toBeVisible();
  // Up stops at the first category.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(categoryTab(page, "General")).toBeFocused();
  await expect(panel(page, "General")).toBeVisible();
});

test("only the selected tab is in the Tab order, and Tab from it moves into the page", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "General").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "TLS")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page, "TLS").getByRole("switch", { name: "Verify server certificates" })).toBeFocused();
  // Back out of the page: the selected tab, then what comes before the rail (the modal's Close).
  await page.keyboard.press("Shift+Tab");
  await expect(categoryTab(page, "TLS")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(settings(page).getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(categoryTab(page, "TLS")).toBeFocused();
});

test("the focused tab draws the app's row focus ring", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "General").click();
  // A click draws no ring; the arrow keys do.
  expect(await hasRing(categoryTab(page, "General"))).toBe(false);
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "Requests")).toBeFocused();
  expect(await hasRing(categoryTab(page, "Requests"))).toBe(true);
  // The same ring as the app's other selected rows (the inset row ring).
  const shadow = await categoryTab(page, "Requests").evaluate((el) => getComputedStyle(el).boxShadow);
  const token = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.boxShadow = "var(--focus-ring-row-inside)";
    document.body.append(probe);
    const s = getComputedStyle(probe).boxShadow;
    probe.remove();
    return s;
  });
  expect(shadow).toBe(token);
});

test("End and Home select the last and first categories", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "Requests").click();
  await page.keyboard.press("End");
  await expect(categoryTab(page, "Trusted workspaces")).toBeFocused();
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("Trusted workspaces");
  await expect(panel(page, "Trusted workspaces")).toBeVisible();
  // Down stops at the last category.
  await page.keyboard.press("ArrowDown");
  await expect(categoryTab(page, "Trusted workspaces")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(categoryTab(page, "General")).toBeFocused();
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("General");
  await expect(panel(page, "General")).toBeVisible();
});

test("the rail's keys with Alt or Ctrl held are left to the app", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "Requests").click();
  for (const key of ["Alt+ArrowDown", "Control+ArrowDown", "Alt+End", "Control+Home"]) await page.keyboard.press(key);
  await expect(categoryTab(page, "Requests")).toBeFocused();
  await expect(rail(page).getByRole("tab", { selected: true })).toHaveText("Requests");
});

test("a click on the rail's empty space below the tabs doesn't focus the rail", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await categoryTab(page, "TLS").click();
  const box = (await rail(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8);
  await expect(rail(page)).not.toBeFocused();
});

// #239: Settings reopens on the category last selected during this run, General after
// a reload, and a deep link selects (and is then remembered as) its own category.
test.describe("Settings reopens on the last-visited category", () => {
  const gear = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Settings" });
  const done = (page: Page) => settings(page).getByRole("button", { name: "Done" });
  const selected = (page: Page) => rail(page).getByRole("tab", { selected: true });

  test("selecting Requests, closing and reopening from the gear shows Requests", async ({ page }) => {
    await openApp(page);
    await gear(page).click();
    await categoryTab(page, "Requests").click();
    await done(page).click();
    await gear(page).click();
    await expect(selected(page)).toHaveText("Requests");
    await expect(panel(page, "Requests")).toBeVisible();
    // ⌘, opens there too.
    await done(page).click();
    await page.keyboard.press("Meta+Comma");
    await expect(selected(page)).toHaveText("Requests");
  });

  test("after a reload, Settings opens on General again", async ({ page }) => {
    await openApp(page);
    await gear(page).click();
    await categoryTab(page, "TLS").click();
    await done(page).click();
    await openApp(page);
    await gear(page).click();
    await expect(selected(page)).toHaveText("General");
    await expect(panel(page, "General")).toBeVisible();
  });

  test("a deep link selects its own category, which the gear then reopens on", async ({ page }) => {
    await openApp(page);
    await gear(page).click();
    await categoryTab(page, "Requests").click();
    await done(page).click();
    await page.getByRole("contentinfo", { name: "Bottom bar" }).getByRole("button", { name: /^History/ }).click();
    await expect(selected(page)).toHaveText("History");
    await done(page).click();
    await gear(page).click();
    await expect(selected(page)).toHaveText("History");
    await expect(panel(page, "History")).toBeVisible();
  });

  // The bottom bar's items are covered above; these are #237's other deep links.
  test("a send's TLS error opens Settings on TLS, whichever category was last visited", async ({ page }) => {
    await openApp(page, "?sendError=tls");
    await gear(page).click();
    await categoryTab(page, "Requests").click();
    await done(page).click();
    await openRequest(page, ["api", "pets.http"], "List pets");
    await page.keyboard.press("Meta+Enter");
    await page.getByRole("alert").getByRole("button", { name: "Open Settings → TLS" }).click();
    await expect(selected(page)).toHaveText("TLS");
    await expect(panel(page, "TLS")).toBeVisible();
  });

  test("History is off's link opens Settings on History, whichever category was last visited", async ({ page }) => {
    await openApp(page);
    await gear(page).click();
    await categoryTab(page, "History").click();
    await panel(page, "History").getByRole("switch", { name: "Record History" }).click();
    await dialog(page, "Also delete existing history?").getByRole("button", { name: "Keep" }).click();
    await categoryTab(page, "Requests").click();
    await done(page).click();
    await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "History" }).click();
    const sidebar = page.getByRole("region", { name: "Workspace History" });
    await sidebar.getByRole("button", { name: "Turn it on in Settings" }).click();
    await expect(selected(page)).toHaveText("History");
    await expect(panel(page, "History")).toBeVisible();
  });
});

// #241: while Verify server certificates is off, the TLS tab carries a warning mark,
// described in words as well as colour. No other category shows a mark.
const warningMark = (page: Page, name: string) => categoryTab(page, name).getByTestId("warning-mark");

test("the TLS tab shows a warning mark while certificate verification is off, live", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  for (const name of CATEGORIES) await expect(warningMark(page, name)).toHaveCount(0);
  await expect(categoryTab(page, "TLS")).toHaveAccessibleDescription("");

  await categoryTab(page, "TLS").click();
  const verify = panel(page, "TLS").getByRole("switch", { name: "Verify server certificates" });
  await verify.click();
  await expect(warningMark(page, "TLS")).toBeVisible();
  await expect(categoryTab(page, "TLS")).toHaveAccessibleDescription(/certificate verification is off/i);
  // The mark doesn't change the tab's name.
  await expect(rail(page).getByRole("tab")).toHaveText(CATEGORIES);
  for (const name of CATEGORIES.filter((n) => n !== "TLS")) await expect(warningMark(page, name)).toHaveCount(0);
  // It stays while another category is shown.
  await categoryTab(page, "General").click();
  await expect(warningMark(page, "TLS")).toBeVisible();

  await categoryTab(page, "TLS").click();
  await verify.click();
  await expect(warningMark(page, "TLS")).toHaveCount(0);
  await expect(categoryTab(page, "TLS")).toHaveAccessibleDescription("");
});

/** WCAG relative luminance and contrast ratio of two sRGB colours. */
function contrast(a: number[], b: number[]): number {
  const lum = ([r, g, b]: number[]) =>
    [r, g, b].map((c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The mark as drawn: its centre pixel, its pixels, and the tab's background just left of it. */
async function renderedMark(page: Page) {
  const mark = (await warningMark(page, "TLS").boundingBox())!;
  const clip = { x: mark.x - 6, y: mark.y - 2, width: mark.width + 8, height: mark.height + 4 };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ png, w, h }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const scale = img.width / w;
      const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const px = (x: number, y: number) => [...ctx.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3)];
      const pixels: number[][] = [];
      for (let y = 2; y < h - 2; y += 0.5) for (let x = 6; x < w - 2; x += 0.5) pixels.push(px(x, y));
      return { centre: px(6 + (w - 8) / 2, h / 2), pixels, background: px(2, h / 2) };
    },
    { png, w: clip.width, h: clip.height },
  );
}

/** A theme token as sRGB bytes. */
function tokenRgb(page: Page, name: string): Promise<number[]> {
  return page.evaluate((name) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, name);
}

for (const theme of ["dark", "light"] as const) {
  test(`${theme} theme: the TLS warning mark is in the warning colour and stands out from its tab, selected or not`, async ({ page }) => {
    await openApp(page, `?theme=${theme}`);
    await page.keyboard.press("Meta+Comma");
    await categoryTab(page, "TLS").click();
    await panel(page, "TLS").getByRole("switch", { name: "Verify server certificates" }).click();
    const warning = await tokenRgb(page, "--warning");
    for (const shown of ["TLS", "General"]) {
      await categoryTab(page, shown).click();
      await page.mouse.move(0, 0);
      const { centre, pixels, background } = await renderedMark(page);
      centre.forEach((c, i) => expect(Math.abs(c - warning[i])).toBeLessThanOrEqual(2));
      // A non-text mark needs 3:1 against what's around it (WCAG 1.4.11).
      expect(Math.max(...pixels.map((p) => contrast(p, background)))).toBeGreaterThanOrEqual(3);
    }
  });
}

// A NumberField's unit sits inside its box, so every number field on a page is the same
// width and ends on the same right edge as the page's switches and buttons.
for (const name of ["Requests", "History"]) {
  test(`${name}: number fields are one width and line up with the page's other controls`, async ({ page }) => {
    await openApp(page);
    await page.getByRole("banner").getByRole("button", { name: "Settings" }).click();
    await categoryTab(page, name).click();
    const p = panel(page, name);
    const boxes = await p.locator(".number-field").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
      }),
    );
    expect(boxes.length).toBeGreaterThan(1);
    const rights = new Set(boxes.map((b) => b.right));
    expect([...new Set(boxes.map((b) => b.width))]).toHaveLength(1);
    expect([...rights]).toHaveLength(1);
    // Each unit is drawn inside its field's box.
    for (const unit of await p.locator(".number-field .unit").all()) {
      const u = (await unit.boundingBox())!;
      const box = (await unit.locator("xpath=..").boundingBox())!;
      expect(u.x).toBeGreaterThanOrEqual(box.x);
      expect(u.x + u.width).toBeLessThanOrEqual(box.x + box.width);
    }
    // The switch on the page ends on the same edge.
    const sw = (await p.getByRole("switch").first().boundingBox())!;
    expect(Math.round(sw.x + sw.width)).toBe([...rights][0]);
  });
}

// The number's end is placed by layout alone, never by a measurement taken after the
// field appears and written back as padding (which moves the number once it's taken,
// and again whenever the field is drawn before it can be measured, as in a hidden page).
test("a number field's number doesn't move after the field appears", async ({ page }) => {
  await page.addInitScript(() => {
    const probe = { ends: {} as Record<string, number[]>, restyled: [] as string[] };
    (window as unknown as { numberProbe: typeof probe }).numberProbe = probe;
    /** Where the field's text ends: its box's right edge, less its border and padding. */
    const end = (el: HTMLInputElement) => {
      const css = getComputedStyle(el);
      return el.getBoundingClientRect().right - parseFloat(css.paddingRight) - parseFloat(css.borderRightWidth);
    };
    new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target as Element;
        if (r.type === "attributes" && el.matches(".number-field input")) probe.restyled.push(el.getAttribute("aria-label")!);
      }
      // Each time the page changes, note where every number field's text ends, if that moved.
      for (const el of document.querySelectorAll<HTMLInputElement>(".number-field input")) {
        const seen = (probe.ends[el.getAttribute("aria-label")!] ??= []);
        const at = end(el);
        if (seen.at(-1) !== at) seen.push(at);
      }
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });
  });
  await openApp(page);
  await page.getByRole("banner").getByRole("button", { name: "Settings" }).click();
  await categoryTab(page, "Requests").click();
  await expect(panel(page, "Requests").getByRole("textbox", { name: "Maximum body size" })).toBeVisible();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // Touch the page once more, so a late change is noted too.
  await page.evaluate(() => document.body.setAttribute("class", document.body.className));
  const probe = await page.evaluate(() => (window as unknown as { numberProbe: { ends: Record<string, number[]>; restyled: string[] } }).numberProbe);
  expect(probe.restyled).toEqual([]);
  for (const name of ["Idle timeout", "Maximum body size"]) expect(probe.ends[name]).toHaveLength(1);
});

test("clicking a number field's unit focuses the field", async ({ page }) => {
  await openApp(page);
  await page.getByRole("banner").getByRole("button", { name: "Settings" }).click();
  await categoryTab(page, "Requests").click();
  await panel(page, "Requests").locator(".number-field .unit", { hasText: "MB" }).click();
  await expect(panel(page, "Requests").getByRole("textbox", { name: "Maximum body size" })).toBeFocused();
});

