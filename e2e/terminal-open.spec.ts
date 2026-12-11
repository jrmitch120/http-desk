// #333 (ADR-0016): `httpdesk open` shows the user a request, a file at a line or the
// Problems panel, and names a request as every later command does: `{ file, request }`
// (the CLI's `<file>#<request>`), the request by its `###` name or `# @name`. The
// sample replies the CLI's and the shell's suites also read are in
// crates/httpdesk-core/tests/fixtures/forwarded-commands.json (run by terminal-commands.spec.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeTab, openApp, openRequest, tab, terminalCommand, type ForwardedCommand } from "./helpers";

const tabs = (page: Page) => page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
const italic = (t: Locator) => t.locator(".name").evaluate((el) => getComputedStyle(el).fontStyle === "italic");
const fileView = (page: Page) => page.locator(".file-view .file-code");

let next = 100;
const open = (page: Page, args: Record<string, unknown>) =>
  terminalCommand(page, { id: next++, terminal: { id: 1 }, command: "open", args } satisfies ForwardedCommand);
const pets = "/demo/api/pets.http";

test("a request that isn't open opens as the Preview tab, and one that is open is focused, not opened again", async ({ page }) => {
  await openApp(page);

  expect(await open(page, { file: pets, request: "Create pet" })).toEqual({ result: { file: pets, request: "Create pet" } });
  await expect(activeTab(page)).toContainText("Create pet");
  expect(await italic(tab(page, "Create pet"))).toBe(true);

  // Another one takes the Preview tab's place, as a navigation does.
  await open(page, { file: pets, request: "Get pet image" });
  await expect(tabs(page)).toHaveCount(1);
  await expect(activeTab(page)).toContainText("Get pet image");

  // A kept tab is focused and stays kept.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await open(page, { file: pets, request: "Get pet image" });
  await expect(activeTab(page)).toContainText("Get pet image");
  expect(await open(page, { file: pets, request: "List pets" })).toEqual({ result: { file: pets, request: "List pets" } });
  await expect(tabs(page)).toHaveCount(2);
  await expect(activeTab(page)).toContainText("List pets");
  expect(await italic(tab(page, "List pets"))).toBe(false);
});

test("a request is found by its # @name, and a name two requests share is refused, listing them", async ({ page }) => {
  await openApp(page, "?chain=dup");

  // Create pet and Get pet image are both `# @name createPet`.
  expect(await open(page, { file: pets, request: "createPet" })).toEqual({
    error: {
      code: "ambiguous",
      message:
        "api/pets.http has 2 requests named createPet: request 2 (POST {{baseUrl}}/pets) and request 3 (GET {{baseUrl}}/png/{{createPet.response.body.$.id}}). Rename one of them to tell them apart.",
    },
  });
  await expect(tabs(page)).toHaveCount(0);
});

test("a request named by its # @name opens, answered by the name the window shows", async ({ page }) => {
  await openApp(page, "?chain=1");

  expect(await open(page, { file: pets, request: "createPet" })).toEqual({ result: { file: pets, request: "Create pet" } });
  await expect(activeTab(page)).toContainText("Create pet");
});

test("a missing file, a file outside the workspace and a file that isn't a Request file are refused, saying which", async ({ page }) => {
  await openApp(page);

  expect(await open(page, { file: "/demo/api/orders.http", request: "List orders" })).toEqual({
    error: { code: "not-found", message: "There's no file api/orders.http in the workspace." },
  });
  expect(await open(page, { file: "/elsewhere/pets.http", request: "List pets" })).toEqual({
    error: { code: "outside-workspace", message: "/elsewhere/pets.http isn't in the workspace." },
  });
  expect(await open(page, { file: "/demo/api/../../elsewhere/pets.http", line: 1 })).toMatchObject({ error: { code: "outside-workspace" } });
  expect(await open(page, { file: "/demo/api/check-status.js", line: 1 })).toEqual({
    error: { code: "bad-arguments", message: "api/check-status.js isn't a Request file (.http or .rest)." },
  });
  await expect(tabs(page)).toHaveCount(0);
});

test("a file at a line opens its file view there, as the Preview tab", async ({ page }) => {
  await openApp(page);

  expect(await open(page, { file: pets, line: 15 })).toEqual({ result: { file: pets, line: 15 } });

  await expect(fileView(page).locator(".cm-activeLine")).toHaveText("POST {{baseUrl}}/pets");
  expect(await italic(tabs(page).first())).toBe(true);
});

test("problems shows the Problems panel, and showing it again leaves it shown", async ({ page }) => {
  await openApp(page, "?problems=1");

  expect(await open(page, { panel: "problems" })).toEqual({ result: { panel: "problems" } });
  await expect(page.getByRole("region", { name: "Problems" })).toBeVisible();
  await open(page, { panel: "problems" });
  await expect(page.getByRole("region", { name: "Problems" })).toBeVisible();
});

test("open with nothing it can show is refused as a bad command", async ({ page }) => {
  await openApp(page);

  for (const args of [{}, { panel: "terminal" }, { file: pets, line: 0 }, { file: pets, request: "" }]) {
    expect(await open(page, args)).toMatchObject({ error: { code: "bad-arguments" } });
  }
});
