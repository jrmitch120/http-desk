// #358 (ADR-0016): before a Terminal command looks a request up, the window catches up
// with the disk. An agent that edits a Request file and sends at once sends the request
// as it is on disk, and a file it has just created is found, both before the watcher has
// said anything (`writeFileText` writes "on disk" without telling the page). A tab with
// unsaved edits is left alone: `send` still refuses it, and `open` and `response` use the
// window's copy without raising the reload-or-keep question.
import { expect, test, type Page } from "@playwright/test";
import { activeTab, answered, deleteFile, fileText, forwarded, openApp, openRequest, refusal, requestCommand, sendCommand, sentRequests, tab, terminalCommand, urlBar, userSends, writeFileText } from "./helpers";

const PETS = "/demo/api/pets.http";
const ORDERS = "/demo/api/orders.http";

const open = (page: Page, args: Record<string, unknown>) => terminalCommand(page, forwarded("open", args));
/** The banner that asks whether to reload a file changed on disk or keep the window's edits. */
const reloadQuestion = (page: Page) => page.getByText("changed on disk while you have unsaved edits");

/** Types `text` at the end of the active tab's URL: an unsaved edit. */
async function editUrl(page: Page, text: string): Promise<void> {
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text);
}

test("a request changed on disk with no watcher event is sent as on disk, and its tab shows it", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await expect(urlBar(page)).toHaveText("{{baseUrl}}/pets?limit=20");

  await writeFileText(page, PETS, "### List pets\nGET {{baseUrl}}/pets/five\n");
  const result = await answered(page, sendCommand("api/pets.http", "List pets"));

  expect(result.response.status).toBe(200);
  expect((await sentRequests(page)).at(-1)?.url).toBe("{{baseUrl}}/pets/five");
  await expect(activeTab(page)).toContainText("List pets");
  await expect(urlBar(page)).toHaveText("{{baseUrl}}/pets/five");
});

test("a request changed on disk since a Terminal last looked it up is sent as on disk", async ({ page }) => {
  await openApp(page);
  await answered(page, sendCommand("api/pets.http", "List pets"));

  await writeFileText(page, PETS, "### List pets\nGET {{baseUrl}}/pets/seven\n");
  await answered(page, sendCommand("api/pets.http", "List pets"));

  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["{{baseUrl}}/pets", "{{baseUrl}}/pets/seven"]);
});

test("a new file with no watcher event is found by send and by open", async ({ page }) => {
  await openApp(page);

  await writeFileText(page, ORDERS, "### List orders\nGET {{baseUrl}}/orders\n");

  expect((await answered(page, sendCommand("api/orders.http", "List orders"))).response.status).toBe(200);
  expect((await sentRequests(page)).at(-1)?.url).toBe("{{baseUrl}}/orders");
  await expect(activeTab(page)).toContainText("List orders");
  expect(await open(page, { file: ORDERS, request: "List orders" })).toEqual({ result: { file: ORDERS, request: "List orders" } });
});

test("a new file with no watcher event opens at a line", async ({ page }) => {
  await openApp(page);

  await writeFileText(page, ORDERS, "### List orders\nGET {{baseUrl}}/orders\n");

  expect(await open(page, { file: ORDERS, line: 2 })).toEqual({ result: { file: ORDERS, line: 2 } });
  await expect(page.locator(".file-view .file-code")).toContainText("GET {{baseUrl}}/orders");
});

test("a request whose tab has unsaved edits is still refused, and the file on disk isn't applied to the tab", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await editUrl(page, "&mine=1");

  await writeFileText(page, PETS, "### List pets\nGET {{baseUrl}}/pets/five\n");
  const error = await refusal(page, sendCommand("api/pets.http", "List pets"));

  expect(error.code).toBe("unsaved-edits");
  expect(await sentRequests(page)).toEqual([]);
  await expect(urlBar(page)).toHaveText("{{baseUrl}}/pets?limit=20&mine=1");
  await expect(reloadQuestion(page)).toHaveCount(0);
});

test("open and response on a file with unsaved edits that changed on disk raise no reload question", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar").first()).toContainText("200");
  await editUrl(page, "&mine=1");

  await writeFileText(page, PETS, "### List pets\nGET {{baseUrl}}/pets/five\n");
  const held = await answered(page, requestCommand("response", "api/pets.http", "List pets"));
  expect(held.response.status).toBe(200);
  expect(await open(page, { file: PETS, request: "List pets" })).toEqual({ result: { file: PETS, request: "List pets" } });
  expect(await open(page, { file: PETS, line: 1 })).toEqual({ result: { file: PETS, line: 1 } });

  await expect(reloadQuestion(page)).toHaveCount(0);
  await tab(page, "List pets").click();
  await expect(urlBar(page)).toHaveText("{{baseUrl}}/pets?limit=20&mine=1");
});

test("a missing file or request is still not-found", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, ORDERS, "### List orders\nGET {{baseUrl}}/orders\n");

  expect((await refusal(page, sendCommand("api/orders.http", "Delete order"))).code).toBe("not-found");
  expect((await refusal(page, sendCommand("api/invoices.http", "List invoices"))).code).toBe("not-found");
  expect(await open(page, { file: "/demo/api/invoices.http", line: 1 })).toMatchObject({ error: { code: "not-found" } });
});

test("a file deleted on disk with no watcher event is not-found, though its tab is open and the Explorer still lists it", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");

  await deleteFile(page, PETS);

  expect((await refusal(page, sendCommand("api/pets.http", "List pets"))).code).toBe("not-found");
  expect(await open(page, { file: PETS, request: "List pets" })).toMatchObject({ error: { code: "not-found" } });
  expect(await sentRequests(page)).toEqual([]);
});

test("a change on disk that leaves every request as it was (a byte order mark added) is taken too, so a later save keeps it", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  const text = await fileText(page, PETS);

  await writeFileText(page, PETS, `\uFEFF${text}`);
  expect(await open(page, { file: PETS, request: "List pets" })).toEqual({ result: { file: PETS, request: "List pets" } });
  await editUrl(page, "&mine=1");
  await page.keyboard.press("Meta+s");

  await expect.poll(() => fileText(page, PETS)).toContain("&mine=1");
  expect((await fileText(page, PETS)).startsWith("\uFEFF")).toBe(true);
});
