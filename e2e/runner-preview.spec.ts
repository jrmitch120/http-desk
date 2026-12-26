// #432 (#429): the Runner's preview runs things. Run again repeats the last Run's own
// requests, Re-run failed its failures, Stop ends a Run, and with no Run yet the active
// tab's file is offered by name, all with the Runner panel closed and the preview open.
// The card itself is in panel-preview.spec.ts, its rows in panel-preview-contents.spec.ts.
// samples/jetbrains.http's "Post with JSON body" fails its test (the mock answers a POST
// with 201); `?trusted=1` trusts the workspace, `?download=slow` makes each send take 2 s.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, forwarded, hasRing, markProtected, menuClick, openApp, openRequest, sentRequests, tabTo, terminalCommand, treeItem, treeMenu, urlBar } from "./helpers";
import { away, card, cards, fullSize, openPanel, panelRegion, preview, slot } from "./panelPreviews";
import { startTerminals } from "./terminalTabs";

const button = (page: Page, name: string): Locator => card(page, "Runner").getByRole("button", { name, exact: true });
/** The names of the buttons, in order. */
const buttons = (page: Page): Promise<string[]> => card(page, "Runner").getByRole("button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") ?? b.textContent!.trim()));
const rows = (page: Page): Locator => card(page, "Runner").getByRole("list", { name: "Requests" }).getByRole("listitem");
const panel = (page: Page): Locator => panelRegion(page, "Runner");
const urls = async (page: Page, from = 0): Promise<string[]> => (await sentRequests(page)).slice(from).map((r) => r.url);

async function expand(page: Page, ...path: string[]) {
  for (const label of path) if ((await treeItem(page, label).getAttribute("aria-expanded")) !== "true") await treeItem(page, label).click();
}
/** Waits for the Run started from the Explorer to end, then hides the Runner panel it shows. */
async function endedAndHidden(page: Page, compact: string) {
  await expect(slot(page, "Runner")).toContainText(compact);
  await slot(page, "Runner").click();
  await expect(panel(page)).toHaveCount(0);
  await away(page);
}
/** Types `url` over the open request's, unsaved. */
async function editUrl(page: Page, url: string) {
  await urlBar(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(url);
}
/** The preview is still there, over a closed Runner panel. */
async function inPlace(page: Page) {
  await expect(card(page, "Runner")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
}
const PETS = ["{{baseUrl}}/pets", "{{baseUrl}}/pets", "{{baseUrl}}/png/{{petId}}"];
const ORDERS = ["{{baseUrl}}/orders", "{{baseUrl}}/orders"];

async function localIsProtected(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  const environments = dialog(page, "Environments");
  await markProtected(environments);
  await environments.getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments).toBeHidden();
}

test("after a file's Run, Run again sends it again, unsaved edits included, with the panel closed and the preview open", async ({ page }) => {
  await openApp(page);
  await expand(page, "api");
  await treeMenu(page, "pets.http", "Run file");
  await endedAndHidden(page, "✓ 3");
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await editUrl(page, "https://example.com/edited");

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 3)).toEqual([PETS[0], "https://example.com/edited", PETS[2]]);
  await expect(slot(page, "Runner")).toContainText("✓ 3");
  await expect(button(page, "Run again")).toBeVisible();
  await inPlace(page);
});

test("Run again sends a file changed on disk as it is now", async ({ page }) => {
  await openApp(page);
  await expand(page, "api");
  await treeMenu(page, "pets.http", "Run file");
  await endedAndHidden(page, "✓ 3");
  await page.evaluate(async () => {
    const m = (window as unknown as { __mock: { files: Record<string, unknown>; writeText(p: string, t: string): void; changeFile(p: string, f: unknown): Promise<void>; } }).__mock;
    m.writeText("/demo/api/pets.http", "### List pets\nGET https://disk.test/pets\n\n### Create pet\nPOST https://disk.test/new\n");
    await m.changeFile("/demo/api/pets.http", m.files["/demo/api/pets.http"]);
  });
  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 3)).toEqual(["https://disk.test/pets", "https://disk.test/new"]);
});

test("after a folder's Run, Run again sends the folder's requests in order, whatever tab is active", async ({ page }) => {
  await openApp(page, "?subfolder=1&trusted=1");
  await treeMenu(page, "api", "Run folder");
  await endedAndHidden(page, "✓ 5");
  await openRequest(page, ["samples", "jetbrains.http"], "Post with JSON body");

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 5)).toEqual([...ORDERS, ...PETS]);
  await expect(button(page, "Run again")).toBeVisible();
  await inPlace(page);
});

test("after a selection's Run, Run again sends the same requests, though the selection has changed", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await expand(page, "samples", "jetbrains.http", "api", "pets.http");
  await treeItem(page, "Post with JSON body").click();
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await treeMenu(page, "Create pet", "Run selection");
  await endedAndHidden(page, "✓ 1 ✕ 1");
  await treeItem(page, "List pets").click();

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 2)).toEqual(["{{baseUrl}}/pets", "{{host}}/post"]);
  await inPlace(page);
});

/** Renames the Explorer's `from` to `to`. */
async function renameTo(page: Page, from: string, to: string) {
  await treeMenu(page, from, "Rename…");
  await dialog(page, "Rename").getByRole("textbox").fill(to);
  await page.keyboard.press("Enter");
  await expect(treeItem(page, to)).toBeVisible();
}

test("after its file is renamed, Run again sends the same requests, and the Run goes by the file's new name", async ({ page }) => {
  await openApp(page);
  await expand(page, "api");
  await treeMenu(page, "pets.http", "Run file");
  await endedAndHidden(page, "✓ 3");
  await renameTo(page, "pets.http", "animals.http");

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 3)).toEqual(PETS);
  await expect(button(page, "Run again")).toBeVisible();
  await inPlace(page);
  await openPanel(page, "Runner").click();
  await expect(panel(page).getByText("animals.http", { exact: true })).toBeVisible();
});

test("after a folder's Run and a Terminal run, a renamed folder's requests are still the ones Run again sends", async ({ page }) => {
  await openApp(page, "?subfolder=1&trusted=1");
  await startTerminals(page, 1);
  await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api" }, { path: "/demo/api/pets.http" }] }));
  await expect(panel(page)).toContainText("api, pets.http (from Terminal 1)");
  await renameTo(page, "api", "service");
  // The results stay, by the folder's new name.
  await expect(panel(page)).toContainText("service, pets.http (from Terminal 1)");
  await endedAndHidden(page, "✓ 5");

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 5)).toEqual([...ORDERS, ...PETS]);
  await openPanel(page, "Runner").click();
  await expect(panel(page).getByText("service, pets.http", { exact: true })).toBeVisible();
});

test("after a folder holding them is moved, Re-run failed sends the failures again", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await expand(page, "samples");
  await treeMenu(page, "jetbrains.http", "Run file");
  await endedAndHidden(page, "✓ 4 ✕ 1");
  await treeItem(page, "samples").dragTo(treeItem(page, "api"));
  await expand(page, "api");
  await expect(treeItem(page, "samples")).toHaveAttribute("aria-level", "2");

  await preview(page, "Runner");
  await button(page, "Re-run failed").click();
  await expect.poll(() => urls(page, 5)).toEqual(["{{host}}/post"]);
  await openPanel(page, "Runner").click();
  await expect(panel(page).getByText("jetbrains.http (failed)", { exact: true })).toBeVisible();
});

test("Re-run failed sends the failures only, and Run again after it the same ones", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await expand(page, "samples");
  await treeMenu(page, "jetbrains.http", "Run file");
  await endedAndHidden(page, "✓ 4 ✕ 1");

  await preview(page, "Runner");
  await button(page, "Re-run failed").click();
  await expect(rows(page)).toHaveText(["POST Post with JSON body ✕"]);
  await inPlace(page);
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 5)).toEqual(["{{host}}/post", "{{host}}/post"]);
  await expect(rows(page)).toHaveCount(1);
  await inPlace(page);
});

test("Re-run failed is there only with failures to re-run", async ({ page }) => {
  await openApp(page);
  await expand(page, "api");
  await treeMenu(page, "pets.http", "Run file");
  await endedAndHidden(page, "✓ 3");
  await preview(page, "Runner");
  await expect(button(page, "Run again")).toBeVisible();
  await expect(button(page, "Re-run failed")).toHaveCount(0);
});

test("after a Terminal run, Run again starts the user's own Run, and the next Terminal run shows the panel", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api/pets.http" }] }));
  await expect(panel(page)).toContainText("pets.http (from Terminal 1)");
  await endedAndHidden(page, "✓ 3");

  await preview(page, "Runner");
  await button(page, "Run again").click();
  await expect.poll(() => urls(page, 3)).toEqual(PETS);
  await expect(button(page, "Run again")).toBeVisible();
  await inPlace(page);
  // No Terminal started it, as its title and `httpdesk runner` say.
  expect(await terminalCommand(page, forwarded("runner"))).toMatchObject({ result: { rows: [{ terminal: null }, { terminal: null }, { terminal: null }] } });
  await openPanel(page, "Runner").click();
  await expect(panel(page)).toContainText("pets.http");
  await expect(panel(page)).not.toContainText("from Terminal");
  await slot(page, "Runner").click();
  await expect(panel(page)).toHaveCount(0);

  await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api/pets.http" }] }));
  await expect(panel(page)).toBeVisible();
});

test("Re-run failed after a Terminal run is the user's own Run too", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await startTerminals(page, 1);
  await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/samples/jetbrains.http" }] }));
  await endedAndHidden(page, "✓ 4 ✕ 1");
  await preview(page, "Runner");
  await button(page, "Re-run failed").click();
  await expect(rows(page)).toHaveCount(1);
  await openPanel(page, "Runner").click();
  await expect(panel(page)).toContainText("jetbrains.http (failed)");
  await expect(panel(page)).not.toContainText("from Terminal");
});

test("a Run started any other way still shows the panel, after one started from the preview", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await preview(page, "Runner");
  await button(page, "Run pets.http").click();
  await expect(slot(page, "Runner")).toContainText("✓ 3");
  await inPlace(page);
  await menuClick(page, "run-file");
  await expect(panel(page)).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
});

test("with no Run yet, the button names the active tab's file; with no file there is none", async ({ page }) => {
  await openApp(page);
  await preview(page, "Runner");
  await expect.poll(() => buttons(page)).toEqual(["Open panel", "Open panel at full size"]);
  await away(page);

  await openRequest(page, ["api", "pets.http"], "Create pet");
  await preview(page, "Runner");
  await button(page, "Run pets.http").click();
  await expect(rows(page)).toHaveCount(3);
  await expect.poll(() => urls(page)).toEqual(PETS);
  await inPlace(page);
});

test("a long file name is cut off, inside the preview", async ({ page }) => {
  await openApp(page);
  const file = "a-request-file-with-a-name-that-goes-on-for-much-longer-than-the-preview-is-wide.http";
  await expand(page, "api");
  await treeMenu(page, "pets.http", "Rename…");
  const rename = dialog(page, "Rename");
  await rename.getByRole("textbox").fill(file);
  await page.keyboard.press("Enter");
  await expect(rename).toBeHidden();
  await openRequest(page, ["api", file], "List pets");
  await preview(page, "Runner");
  const run = button(page, `Run ${file}`);
  await expect(run).toBeVisible();
  const [inner, open, last, outer] = await Promise.all([run, openPanel(page, "Runner"), fullSize(page, "Runner"), card(page, "Runner")].map(async (el) => (await el.boundingBox())!));
  expect(inner.x + inner.width).toBeLessThanOrEqual(open.x);
  expect(last.x + last.width).toBeLessThanOrEqual(outer.x + outer.width - 15);
});

test("while a Run goes, Stop takes the run buttons' place, and the rows and the slot follow it", async ({ page }) => {
  await openApp(page, "?download=slow");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await preview(page, "Runner");
  await button(page, "Run pets.http").click();
  await expect.poll(() => buttons(page)).toEqual(["Stop", "Open panel", "Open panel at full size"]);
  await expect(rows(page).first().getByRole("img", { name: "Sending…" })).toBeVisible();
  await expect(slot(page, "Runner")).toContainText("▶ 0/3");
  await expect(slot(page, "Runner")).toContainText("▶ 1/3");
  await expect(rows(page).first().getByRole("img", { name: "Passed" })).toBeVisible();

  await button(page, "Stop").click();
  await expect(rows(page).nth(1).getByRole("img", { name: "Stopped" })).toBeVisible();
  await expect(slot(page, "Runner")).toContainText("■ 1/3");
  await expect.poll(() => buttons(page)).toEqual(["Run again", "Open panel", "Open panel at full size"]);
  await inPlace(page);
});

test("from the keyboard, focus goes to the button that takes the pressed one's place", async ({ page }) => {
  await openApp(page, "?trusted=1&download=slow");
  await openRequest(page, ["samples", "jetbrains.http"], "Post with JSON body");
  await tabTo(page, slot(page, "Runner"), 100);
  await expect(card(page, "Runner")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button(page, "Run jetbrains.http")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(page, "Stop")).toBeFocused();
  expect(await hasRing(button(page, "Stop"))).toBe(true);
  await expect(slot(page, "Runner")).toContainText("▶ 2/5", { timeout: 10_000 });
  await page.keyboard.press("Enter");
  await expect(button(page, "Run again")).toBeFocused();
  await expect(slot(page, "Runner")).toContainText("■ 2/5 ✕ 1");

  await page.keyboard.press("Shift+Tab");
  await expect(button(page, "Re-run failed")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(page, "Stop")).toBeFocused();
  // It ends by itself.
  await expect(button(page, "Run again")).toBeFocused({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(slot(page, "Runner")).toBeFocused();
});

test("focus elsewhere in the preview stays there as a Run starts and ends", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await tabTo(page, slot(page, "Runner"), 100);
  await expect(card(page, "Runner")).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(openPanel(page, "Runner")).toBeFocused();
  await button(page, "Run pets.http").dispatchEvent("click");
  await expect(slot(page, "Runner")).toContainText("✓ 3");
  await expect(openPanel(page, "Runner")).toBeFocused();
});

test.describe("a Run's up-front dialogs", () => {
  test("show over the preview, usable in a small window; answered, the preview is back and the Run goes on in it", async ({ page }) => {
    await openApp(page);
    await localIsProtected(page);
    await openRequest(page, ["api", "pets.http"], "List pets");
    await page.setViewportSize({ width: 640, height: 480 });
    await preview(page, "Runner");
    await button(page, "Run pets.http").click();
    const confirm = dialog(page, 'Run against "local"?');
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(cards(page)).toHaveCount(0);
    expect(await sentRequests(page)).toEqual([]);

    // Escape is the dialog's.
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(button(page, "Run pets.http")).toBeVisible();
    expect(await sentRequests(page)).toEqual([]);

    await button(page, "Run pets.http").click();
    await confirm.getByRole("button", { name: "Run", exact: true }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect.poll(() => urls(page)).toEqual(PETS);
    // The pointer, on the dialog's button, never left it: it stays to be watched.
    await page.waitForTimeout(500);
    await inPlace(page);
    await page.mouse.click(600, 20);
    await expect(cards(page)).toHaveCount(0);
  });

  test("from the keyboard, one after another: focus comes back to the preview", async ({ page }) => {
    await openApp(page, "?download=slow&prompts=otp");
    await localIsProtected(page);
    await openRequest(page, ["api", "pets.http"], "Create pet");
    await tabTo(page, slot(page, "Runner"), 100);
    await expect(card(page, "Runner")).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const form = dialog(page, 'Value for "otp"');
    await expect(form.getByLabel("otp", { exact: true })).toBeFocused();
    await page.keyboard.type("123456");
    await page.keyboard.press("Enter");
    const confirm = dialog(page, 'Run against "local"?');
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(cards(page)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(button(page, "Run pets.http")).toBeFocused();
    expect(await sentRequests(page)).toEqual([]);

    // The answer is remembered; this time, go ahead.
    await page.keyboard.press("Enter");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Run", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(button(page, "Stop")).toBeFocused();
    await inPlace(page);
  });
});

test("another dialog or window closes the preview for good", async ({ page }) => {
  await openApp(page);
  await preview(page, "Runner");
  await menuClick(page, "settings");
  await expect(dialog(page, "Settings")).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Settings")).toBeHidden();
  await expect(cards(page)).toHaveCount(0);
});
