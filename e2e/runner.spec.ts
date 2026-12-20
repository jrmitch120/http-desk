// #143: Run file sends every request of a file in order (GLOSSARY "Run") and the
// Runner panel follows it: each request's state, status, time and tests, Stop, and
// any result opened in the response viewer, without touching what the tabs show.
// The mock's pets.http is List pets (GET), Create pet (POST) and Get pet image (GET);
// samples/jetbrains.http's "Post with JSON body" tests for a 200 (the mock answers a
// POST with 201). `?trusted=1` trusts the workspace, `?download=slow` makes each
// send take 2 s, and `?prompts=` declares Prompt variables on List pets.
// #145: the Runner's options (a delay, stop on first failure) and Re-run failed.
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, mockState, openApp, openRequest, sentRequests, treeItem, treeMenu, urlBar, markProtected } from "./helpers";

const runner = (page: Page) => page.getByRole("region", { name: "Runner" });
const row = (page: Page, name: string) => runner(page).getByRole("listitem").filter({ hasText: name });
const state = (page: Page, name: string, label: string) => row(page, name).getByRole("img", { name: label, exact: true });

/** Expands the folders of `path` (from the workspace root), then picks Run file on its file. */
async function runFile(page: Page, ...path: string[]) {
  for (const folder of path.slice(0, -1)) {
    const row = treeItem(page, folder);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
  await treeMenu(page, path.at(-1)!, "Run file");
}

test("Run file sends every request in order and the panel shows each result, which opens in the response viewer", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");

  await runFile(page, "api", "pets.http");

  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  expect((await sentRequests(page)).map((r) => r.method)).toEqual(["GET", "POST", "GET"]);
  await expect(runner(page)).toContainText("Run: 3 passed");
  await expect(row(page, "Create pet")).toContainText("201");

  await row(page, "Create pet").click();
  const viewer = runner(page).locator(".result");
  await expect(viewer.locator(".statusbar")).toContainText("201 Created");
  await expect(viewer.locator(".cm-content")).toContainText('"method": "POST"');

  // The open tab still shows what it showed: it was never sent from the tab.
  await expect(page.locator(".response")).toContainText("to get a response");
});

test("a failing client.test fails its request, and an error status alone doesn't", async ({ page }) => {
  await openApp(page, "?trusted=1&status=404");

  await runFile(page, "samples", "jetbrains.http");

  await expect(state(page, "Send a form with the text and file fields", "Passed")).toBeVisible();
  await expect(state(page, "Post with JSON body", "Failed")).toBeVisible();
  await expect(row(page, "Post with JSON body")).toContainText("0 passed · 1 failed");
  await expect(state(page, "Get request with a header", "Passed")).toBeVisible();
  await expect(row(page, "Get request with a header")).toContainText("404");
  await expect(runner(page)).toContainText("Run: 4 passed · 1 failed");
});

test("an open tab's unsaved edits are sent and marked; other requests come from the file", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("https://example.com/edited");

  await runFile(page, "api", "pets.http");

  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["https://example.com/edited", "{{baseUrl}}/pets", "{{baseUrl}}/png/{{petId}}"]);
  await expect(row(page, "List pets")).toContainText("unsaved");
  await expect(row(page, "Create pet")).not.toContainText("unsaved");
});

test("with a Production environment, one confirmation lists the unsafe requests, and Cancel sends nothing", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Manage environments" }).click();
  const environments = dialog(page, "Environments");
  await markProtected(environments);
  await environments.getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments).toBeHidden();

  await runFile(page, "api", "pets.http");
  const confirm = dialog(page, 'Run against "local"?');
  await expect(confirm).toContainText('"local" is protected. This run sends:\n• POST Create pet');
  await expect(confirm).not.toContainText("List pets");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();

  await expect(confirm).toBeHidden();
  expect(await sentRequests(page)).toEqual([]);
  await expect(runner(page)).toHaveCount(0);
});

test("unanswered prompts are asked once before the first send, and not again", async ({ page }) => {
  await openApp(page, `?prompts=${encodeURIComponent("otp One-time code;pass")}`);

  await runFile(page, "api", "pets.http");
  const form = dialog(page, "Values for this run");
  await expect(form).toContainText("One-time code");
  expect(await sentRequests(page)).toEqual([]);
  await form.getByLabel("otp", { exact: true }).fill("123456");
  await form.getByLabel("pass", { exact: true }).fill("s3cret");
  await form.getByRole("button", { name: "Run" }).click();
  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  expect((await mockState(page, "sentPrompts"))[0]).toEqual({ otp: "123456", pass: "s3cret" });

  await runFile(page, "api", "pets.http");
  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(await sentRequests(page)).toHaveLength(6);
});

test("Stop cancels the request in flight, and the panel shows which requests didn't run", async ({ page }) => {
  await openApp(page, "?download=slow");

  await runFile(page, "api", "pets.http");
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();

  await expect(state(page, "List pets", "Stopped")).toBeVisible();
  await expect(state(page, "Create pet", "Didn't run")).toBeVisible();
  await expect(state(page, "Get pet image", "Didn't run")).toBeVisible();
  await expect(runner(page)).toContainText("Run stopped: 0/3");
  await expect(runner(page).getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  expect(await sentRequests(page)).toHaveLength(1);
});

test("with Stop on first failure, a run ends at the first failing request and the rest don't run; the options are remembered", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await menuClick(page, "toggle-runner");
  const delay = runner(page).getByRole("textbox", { name: "Delay between requests" });
  await delay.fill("150");
  await delay.press("Enter");
  await runner(page).getByRole("switch", { name: "Stop on first failure" }).click();
  await expect.poll(async () => (await mockState(page, "settings")).runnerOptions).toEqual({ "/demo": { delayMs: 150, stopOnFailure: true } });

  await runFile(page, "samples", "jetbrains.http");

  await expect(state(page, "Post with JSON body", "Failed")).toBeVisible();
  for (const name of ["Multi-line query", "Basic auth", "Send a form with the text and file fields"]) {
    await expect(state(page, name, "Didn't run")).toBeVisible();
  }
  await expect(runner(page)).toContainText("Run stopped: 2/5 · 1 failed");
  expect(await sentRequests(page)).toHaveLength(2);
  expect(await mockState(page, "runOptions")).toEqual([{ skipScripts: false, delayMs: 150, stopOnFailure: true }]);

  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  await menuClick(page, "toggle-runner");
  await expect(runner(page).getByRole("textbox", { name: "Delay between requests" })).toHaveValue("150");
  await expect(runner(page).getByRole("switch", { name: "Stop on first failure" })).toHaveAttribute("aria-checked", "true");
});

test("after fixing a failing request, Re-run failed runs only the failed ones, as the tab now shows them, and they pass", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await runFile(page, "samples", "jetbrains.http");
  await expect(runner(page)).toContainText("Run: 4 passed · 1 failed");
  const rerun = runner(page).getByRole("button", { name: "Re-run failed" });

  // The fix: its test expects the 201 the mock answers a POST with. Left unsaved.
  await openRequest(page, ["samples", "jetbrains.http"], "Post with JSON body");
  await page.locator(".subtab", { hasText: "Settings" }).click();
  const handler = page.getByRole("group", { name: "Scripts" }).getByRole("group", { name: "Response handler" }).locator(".cm-content");
  await handler.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText('client.test("Created", function() { client.assert(response.status === 201, "Not 201"); });');
  await expect(handler).toContainText("response.status === 201");
  await rerun.click();

  await expect(state(page, "Post with JSON body", "Passed")).toBeVisible();
  await expect(runner(page).getByRole("listitem")).toHaveCount(1);
  await expect(row(page, "Post with JSON body")).toContainText("unsaved");
  await expect(runner(page)).toContainText("Run: 1 passed");
  const sent = await sentRequests(page);
  expect(sent).toHaveLength(6);
  expect(sent[5].method).toBe("POST");
  await expect(rerun).toHaveCount(0);
});

// #144: Run folder and Run selection. `?subfolder=1` adds api/v2/orders.http (List
// orders, Create order), which the explorer shows above api/pets.http.

/** Expands each folder or file of `path` that isn't expanded yet. */
async function expand(page: Page, ...path: string[]) {
  for (const label of path) {
    const row = treeItem(page, label);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
}

const group = (page: Page, file: string) => runner(page).getByRole("group", { name: file, exact: true });
const selectedRows = (page: Page) => page.getByRole("treeitem", { selected: true });

test("Run folder runs every file under it, subfolders first as the tree shows them, and the panel groups results by file", async ({ page }) => {
  await openApp(page, "?subfolder=1");

  await treeMenu(page, "api", "Run folder");

  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  expect((await sentRequests(page)).map((r) => r.url)).toEqual([
    "{{baseUrl}}/orders",
    "{{baseUrl}}/orders",
    "{{baseUrl}}/pets",
    "{{baseUrl}}/pets",
    "{{baseUrl}}/png/{{petId}}",
  ]);
  await expect(runner(page)).toContainText("Run: 5 passed");
  await expect(group(page, "api/v2/orders.http").getByRole("listitem")).toHaveText([/List orders/, /Create order/]);
  await expect(group(page, "api/pets.http").getByRole("listitem")).toHaveText([/List pets/, /Create pet/, /Get pet image/]);
});

test("⌘-click picks requests across files, and Run selection runs exactly those in tree order", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await expand(page, "samples", "jetbrains.http", "api", "pets.http");

  await treeItem(page, "Post with JSON body").click();
  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await treeItem(page, "Get pet image").click({ modifiers: ["Meta"] });
  await treeItem(page, "Get pet image").click({ modifiers: ["Meta"] }); // and back out
  await expect(selectedRows(page)).toHaveCount(2);
  await treeMenu(page, "Create pet", "Run selection");

  await expect(state(page, "Post with JSON body", "Failed")).toBeVisible(); // its test wants a 200
  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["{{baseUrl}}/pets", "{{host}}/post"]);
  await expect(runner(page).getByRole("listitem")).toHaveCount(2);
  await expect(group(page, "api/pets.http")).toContainText("Create pet");
  await expect(group(page, "samples/jetbrains.http")).toContainText("Post with JSON body");
});

test("Run selection from a selected folder's menu runs every request under it and the requests picked with it (#412)", async ({ page }) => {
  await openApp(page, "?subfolder=1&trusted=1");
  await expand(page, "api", "pets.http");

  await treeItem(page, "Create pet").click({ modifiers: ["Meta"] });
  await treeItem(page, "v2").click({ modifiers: ["Meta"] });
  await expect(selectedRows(page)).toHaveCount(2);
  await treeMenu(page, "v2", "Run selection");

  await expect(state(page, "Create pet", "Passed")).toBeVisible();
  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["{{baseUrl}}/orders", "{{baseUrl}}/orders", "{{baseUrl}}/pets"]);
  await expect(group(page, "api/v2/orders.http").getByRole("listitem")).toHaveText([/List orders/, /Create order/]);
  await expect(group(page, "api/pets.http").getByRole("listitem")).toHaveText([/Create pet/]);
});

test("Shift-click selects a range without opening it, and a plain click goes back to just the request it opens", async ({ page }) => {
  await openApp(page);
  await expand(page, "api", "pets.http");

  await treeItem(page, "List pets").click();
  await treeItem(page, "Get pet image").click({ modifiers: ["Shift"] });
  await expect(selectedRows(page)).toHaveText([/List pets/, /Create pet/, /Get pet image/]);
  await expect(page.getByRole("tab")).toHaveCount(1);

  await treeItem(page, "Create pet").click();
  await expect(selectedRows(page)).toHaveText([/Create pet/]);
  await expect(page.getByRole("tab", { selected: true })).toContainText("Create pet");
});

test("from the keyboard: Space toggles a request, Shift+arrows extend, Escape clears, and Shift+F10 runs the selection", async ({ page }) => {
  await openApp(page);
  await expand(page, "api", "pets.http");
  await expect(page.getByRole("tree", { name: "Explorer" })).toHaveAttribute("aria-multiselectable", "true");

  await treeItem(page, "List pets").focus();
  await page.keyboard.press(" ");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(selectedRows(page)).toHaveText([/List pets/, /Create pet/]);
  await page.keyboard.press("Escape");
  await expect(selectedRows(page)).toHaveCount(0);

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press(" ");
  await expect(selectedRows(page)).toHaveText([/Get pet image/]);
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Run selection", exact: true }).click();

  await expect(state(page, "Get pet image", "Passed")).toBeVisible();
  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["{{baseUrl}}/png/{{petId}}"]);
});

test("in a workspace that isn't trusted, a run with scripts asks once up front", async ({ page }) => {
  await openApp(page);

  await runFile(page, "samples", "jetbrains.http");
  const ask = dialog(page, "Run this workspace's scripts?");
  await expect(ask).toContainText("Requests in this run have scripts");
  expect(await sentRequests(page)).toEqual([]);
  await ask.getByRole("button", { name: "Run without scripts" }).click();

  await expect(state(page, "Send a form with the text and file fields", "Passed")).toBeVisible();
  expect(await mockState(page, "sentSkipScripts")).toEqual([true, true, true, true, true]);
});

// #146: Export writes the run's results (as the shell reports them) to the file picked
// in the save dialog, which the mock answers with `/demo/<default name>`.
test("a finished run exports as JUnit XML or JSON to the file picked", async ({ page }) => {
  await openApp(page, "?trusted=1&status=404");

  await runFile(page, "samples", "jetbrains.http");
  await expect(runner(page)).toContainText("Run: 4 passed · 1 failed");
  await runner(page).getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: "JUnit XML…" }).click();

  await expect(page.getByText("Run results exported to /demo/jetbrains.http results.xml")).toBeVisible();
  const exports = await mockState(page, "runExports");
  expect(exports.map((e) => [e.format, e.path])).toEqual([["junit", "/demo/jetbrains.http results.xml"]]);
  expect(exports[0].requests).toHaveLength(5);
  const failed = exports[0].requests.find((r) => r.name === "Post with JSON body");
  expect(failed).toMatchObject({ file: "samples/jetbrains.http", method: "POST", status: 404, outcome: "failed", failure: { reason: "test" } });

  await runner(page).getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: "JSON…" }).click();
  await expect.poll(async () => (await mockState(page, "runExports")).map((e) => e.format)).toEqual(["junit", "json"]);
});

test("Export is offered once the run ends, and a stopped run exports every request", async ({ page }) => {
  await openApp(page, "?download=slow");

  await runFile(page, "api", "pets.http");
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  await expect(runner(page).getByRole("button", { name: "Export" })).toHaveCount(0);
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  await runner(page).getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: "JSON…" }).click();

  await expect
    .poll(async () => (await mockState(page, "runExports")).flatMap((e) => e.requests.map((r) => r.outcome)))
    .toEqual(["cancelled", "notRun", "notRun"]);
});

test("the options' labels sit clear of their controls", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await runFile(page, "api", "pets.http");
  await expect(runner(page)).toContainText("Run: 3 passed");

  const options = runner(page).getByRole("group", { name: "Runner options" });
  const label = await options.getByText("Delay", { exact: true }).boundingBox();
  // The field's bordered box, which holds the input and its unit.
  const field = await options.getByRole("textbox", { name: "Delay between requests" }).locator("xpath=..").boundingBox();
  const unit = await options.getByText("ms", { exact: true }).boundingBox();
  const toggle = await options.getByText("Stop on first failure").boundingBox();
  expect(label!.x + label!.width).toBeLessThanOrEqual(field!.x);
  // The unit sits inside the field's box, which ends before the toggle.
  expect(unit!.x).toBeGreaterThanOrEqual(field!.x);
  expect(unit!.x + unit!.width).toBeLessThanOrEqual(field!.x + field!.width);
  expect(field!.x + field!.width).toBeLessThanOrEqual(toggle!.x);
});

test("each result's status and time line up with the other rows', whatever the time", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await runFile(page, "api", "pets.http");
  await expect(runner(page)).toContainText("Run: 3 passed");

  // The mock answers every request in 38 ms: give the rows times of different widths.
  const rows = runner(page).getByRole("listitem");
  await rows.locator(".time").evaluateAll((els) => els.forEach((el, i) => (el.textContent = ["179 ms", "45 ms", "12.34 s"][i])));
  const left = async (selector: string) =>
    Promise.all((await rows.locator(selector).all()).map(async (el) => Math.round((await el.boundingBox())!.x)));
  expect(new Set(await left(".badge:not(.method)")).size).toBe(1);
  expect(new Set(await left(".time")).size).toBe(1);
});

// #192: the results are one list: one Tab stop, the arrow keys move, rows still
// waiting are skipped, and Enter shows a result as a click does.
test("the results are one Tab stop that the arrow keys move through, skipping rows still waiting; Enter shows the response", async ({ page }) => {
  await openApp(page, "?download=slow");
  await runFile(page, "api", "pets.http");
  const stopOnFailure = runner(page).getByRole("switch", { name: "Stop on first failure" });
  await expect(state(page, "List pets", "Passed")).toBeVisible();

  // Create pet is sending and Get pet image waiting: there's nowhere else to go.
  await stopOnFailure.focus();
  await page.keyboard.press("Tab");
  await expect(row(page, "List pets")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "List pets")).toBeFocused();
  await page.keyboard.press("End");
  await expect(row(page, "List pets")).toBeFocused();

  // Once a row has its response, focus can reach it.
  await expect(state(page, "Create pet", "Passed")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "Create pet")).toBeFocused();
  await expect(row(page, "Create pet"), "shows the focus ring").toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  const viewer = runner(page).locator(".result");
  await expect(viewer.locator(".statusbar")).toContainText("201 Created");

  await page.keyboard.press("Home");
  await expect(row(page, "List pets")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(row(page, "List pets")).toBeFocused();
  // Moving isn't opening: the response shown is still Create pet's.
  await expect(viewer.locator(".statusbar")).toContainText("201 Created");

  // One stop: Tab leaves the list, and coming back lands on the row last focused.
  await page.keyboard.press("Tab");
  await expect(runner(page).getByRole("listitem").and(page.locator(":focus"))).toHaveCount(0);
  await stopOnFailure.focus();
  await page.keyboard.press("Tab");
  await expect(row(page, "List pets")).toBeFocused();
});
