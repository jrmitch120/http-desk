// #335 (ADR-0016): a Terminal send. `httpdesk send <file>#<request>` reaches the page
// as the forwarded `send` command (see terminal-commands.spec.ts); the page sends the
// request as if the user had pressed Send, in the window, and replies with what
// happened. The mock stands in for the shell: it masks the request as sent like
// History does, and `__mock.sentOrigins` is who it was told each send was for.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeTab, dialog, mockState, openApp, openRequest, sentRequests, tab, terminalCommand, treeItem, writeFileText, type ForwardedCommand } from "./helpers";

interface Sent {
  request: { method: string; url: string; headers: [string, string][]; body: string | null } | null;
  response: { status: number; statusText: string; headers: [string, string][]; body: { text: string | null; size: number; more: number } };
  tests: { name: string; passed: boolean; message: string | null }[];
  logs: string[];
  warnings: string[];
  failed: string | null;
}
type Reply = { result: Sent } | { error: { code: string; message: string } };

let ids = 100;
/** `httpdesk send <file>#<request>` run in Terminal `terminal`, as the shell forwards it. */
const sendCommand = (file: string, request: string, more: { full?: boolean; terminal?: number } = {}): ForwardedCommand => ({
  id: ++ids,
  terminal: { id: more.terminal ?? 1 },
  command: "send",
  args: { file: `/demo/${file}`, request, full: more.full ?? false },
});
const reply = (page: Page, message: ForwardedCommand) => terminalCommand(page, message) as Promise<Reply>;
/** The result of a Terminal send that got a response. */
async function sent(page: Page, file: string, request: string, more: { full?: boolean; terminal?: number } = {}): Promise<Sent> {
  const answer = await reply(page, sendCommand(file, request, more));
  if ("error" in answer) throw new Error(`refused: ${answer.error.code}: ${answer.error.message}`);
  return answer.result;
}
/** The refusal of a Terminal send that got none. */
async function refused(page: Page, file: string, request: string): Promise<{ code: string; message: string }> {
  const answer = await reply(page, sendCommand(file, request));
  if ("result" in answer) throw new Error("sent");
  return answer.error;
}

const tabs = (page: Page) => page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
const italic = (t: Locator) => t.locator(".name").evaluate((el) => getComputedStyle(el).fontStyle === "italic");
const status = (page: Page) => page.locator(".statusbar").first();
/** The Send button while a send is going out: it cancels it. */
const cancelButton = (page: Page) => page.locator("button.send.cancel");
const userSends = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();

test("a Terminal send shows in the window like the user's own, in the Preview tab, which stays one", async ({ page }) => {
  await openApp(page);

  const waiting = sent(page, "api/pets.http", "List pets", { terminal: 3 });

  // While it goes out the window shows the request's tab, sending.
  await expect(activeTab(page)).toContainText("List pets");
  await expect(cancelButton(page)).toBeVisible();
  const result = await waiting;
  expect(result.response.status).toBe(200);
  await expect(status(page)).toContainText("200");
  expect(await sentRequests(page)).toMatchObject([{ method: "GET", url: "{{baseUrl}}/pets" }]);
  // The shell was told which Terminal it was for.
  expect(await mockState(page, "sentOrigins")).toEqual([{ id: 3 }]);

  // Unlike the user's own send, it leaves the Preview tab a Preview tab: the next one replaces it.
  expect(await italic(tab(page, "List pets"))).toBe(true);
  await sent(page, "api/pets.http", "Create pet");
  await expect(tabs(page)).toHaveCount(1);
  await expect(activeTab(page)).toContainText("Create pet");
  expect(await italic(tab(page, "Create pet"))).toBe(true);
});

test("a request open in a kept tab is sent from that tab, which stays kept", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await openRequest(page, ["api", "pets.http"], "Create pet");

  await sent(page, "api/pets.http", "List pets");

  await expect(tabs(page)).toHaveCount(2);
  await expect(activeTab(page)).toContainText("List pets");
  expect(await italic(tab(page, "List pets"))).toBe(false);
  await expect(status(page)).toContainText("200");
});

test("the reply has the status, the headers, and the body as received", async ({ page }) => {
  await openApp(page);

  const result = await sent(page, "api/pets.http", "Create pet");

  const body = '{"items":[{"id":1,"name":"Rex","tags":["good","dog"],"active":true},{"id":2,"name":"Tom","tags":[],"active":false,"owner":null}],"method":"POST"}';
  expect(result.response).toEqual({
    status: 201,
    statusText: "Created",
    headers: [
      ["content-type", "application/json"],
      ["content-length", String(body.length)],
      ["x-powered-by", "echo"],
      ["date", "Wed, 04 Nov 2026 07:00:00 GMT"],
    ],
    body: { text: body, size: body.length, more: 0 },
  });
  expect(result).toMatchObject({ tests: [], logs: [], warnings: [], failed: null });
});

test("a long body is cut at 4 KB, saying how much more there is, and --full returns all of it", async ({ page }) => {
  await openApp(page, "?response=bigJson");

  const cut = await sent(page, "api/pets.http", "List pets");
  const size = cut.response.body.size;
  expect(size).toBeGreaterThan(1_000_000);
  expect(cut.response.body.text).toHaveLength(4096);
  expect(cut.response.body.text!.startsWith('{"items":[{"id":0,"name":"Pet 0"')).toBe(true);
  expect(cut.response.body.more).toBe(size - 4096);

  const whole = await sent(page, "api/pets.http", "List pets", { full: true });
  expect(whole.response.body).toMatchObject({ size, more: 0 });
  expect(whole.response.body.text).toHaveLength(size);
  expect(whole.response.body.text!.endsWith('"method":"GET"}')).toBe(true);
});

test("a body that isn't text comes back as its size alone", async ({ page }) => {
  await openApp(page);

  const result = await sent(page, "api/pets.http", "Get pet image");

  expect(result.response.body).toEqual({ text: null, size: 2749, more: 2749 });
});

test("the reply has the test results and what the scripts logged", async ({ page }) => {
  await openApp(page, "?trusted=1&handlerLogs=1&status=200");

  const result = await sent(page, "samples/jetbrains.http", "Post with JSON body");

  expect(result.logs).toEqual(["Checking the status", "Done"]);
  expect(result.tests).toEqual([{ name: "Request executed successfully", passed: true, message: null }]);
  expect(result.failed).toBeNull();
});

test("a failed test fails the send with the reason; an error status alone doesn't", async ({ page }) => {
  await openApp(page, "?trusted=1&scriptFiles=1&status=500");

  // List pets runs a handler file that tests for 200.
  const tested = await sent(page, "api/pets.http", "List pets");
  expect(tested.response.status).toBe(500);
  expect(tested.tests).toEqual([{ name: "Status is 200", passed: false, message: "Response status is not 200" }]);
  expect(tested.failed).toBe("Its test failed.");

  const untested = await sent(page, "api/pets.http", "Get pet image");
  expect(untested.response.status).toBe(200);
  const plain = await sent(page, "samples/jetbrains.http", "Get request with a header");
  expect(plain.response.status).toBe(500);
  expect(plain.failed).toBeNull();
});

test("a pre-request script that fails fails the send as a script error", async ({ page }) => {
  await openApp(page, "?trusted=1&scriptFiles=1");
  // Create pet's pre-request script file doesn't exist: nothing goes out.
  const error = await refused(page, "api/pets.http", "Create pet");
  expect(error.code).toBe("send-failed");
  expect(error.message).toContain("Pre-request script failed:");
  // The window shows the same failure.
  await expect(page.getByText("Pre-request script failed")).toBeVisible();
});

test("a send that got no response is refused as failed, with what the window says about it", async ({ page }) => {
  await openApp(page, "?sendError=refused");

  const error = await refused(page, "api/pets.http", "List pets");

  expect(error.code).toBe("send-failed");
  expect(error.message).toMatch(/^Connection refused: .*Is the server running\?$/);
  await expect(page.getByText("Connection refused", { exact: true })).toBeVisible();
});

test("the echoed request has the Secret, the prompt answer and the credential header masked; the window shows them", async ({ page }) => {
  await openApp(page, "?asSent=1");
  await writeFileText(
    page,
    "/demo/api/pets.http",
    "### Sign in\n# @prompt otp\nPOST {{baseUrl}}/login?key={{token}}&code={{otp}}\nAuthorization: Bearer abc\nX-Plain: visible\n\ncode={{otp}}&key={{token}}\n",
  );

  const waiting = sent(page, "api/pets.http", "Sign in");
  const form = dialog(page, 'Value for "otp"');
  await form.getByLabel("otp", { exact: true }).fill("842913");
  await form.getByLabel("otp", { exact: true }).press("Enter");
  const result = await waiting;

  expect(result.request).toMatchObject({ method: "POST", url: "http://127.0.0.1:8765/login?key=••••••••&code=••••••••", body: "code=••••••••&key=••••••••" });
  expect(result.request!.headers.slice(0, 2)).toEqual([
    ["Authorization", "••••••••"],
    ["X-Plain", "visible"],
  ]);
  expect(JSON.stringify(result)).not.toContain("dev-token-123");
  expect(JSON.stringify(result)).not.toContain("842913");
  // The user's window shows the request as it went out.
  await page.getByRole("radio", { name: "Request" }).click();
  await expect(page.locator(".sent-line")).toContainText("key=dev-token-123&code=842913");
});

test("a Terminal send uses the selected environment and the Session the user's sends made", async ({ page }) => {
  await openApp(page, "?trusted=1&globals=1&asSent=1&response=cookies");
  // The user's send stores a Global variable (its handler) and cookies (its response).
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(status(page)).toContainText("200");

  const result = await sent(page, "samples/jetbrains.http", "Get request with a header");

  // `{{host}}` is the selected environment's, `{{loginToken}}` the Global variable.
  expect(result.request!.url).toBe("https://httpbin.org/get/abc123?show_env=1");
  expect((await mockState(page, "sentCookies")).at(-1)).toContain("session=abc123");
});

test("what a Terminal send stores in the Session is there for the user's next send", async ({ page }) => {
  await openApp(page, "?trusted=1&globals=1&asSent=1&response=cookies");

  await sent(page, "api/pets.http", "List pets");

  await openRequest(page, ["samples", "jetbrains.http"], "Get request with a header");
  await userSends(page);
  await expect(status(page)).toContainText("200");
  expect(await mockState(page, "sentOrigins")).toEqual([{ id: 1 }, null]);
  expect((await mockState(page, "sentCookies")).at(-1)).toContain("session=abc123");
  await page.getByRole("radio", { name: "Request" }).click();
  await expect(page.locator(".sent-line")).toContainText("/get/abc123");
});

test("cancelling a Terminal send from the window ends it as cancelled", async ({ page }) => {
  await openApp(page, "?download=slow");

  const waiting = refused(page, "api/pets.http", "List pets");
  await cancelButton(page).click();

  expect(await waiting).toEqual({ code: "cancelled", message: "The send was cancelled in HttpDesk." });
});

test("a request is named by its ### name or its # @name, and a name two requests share is refused, listing them", async ({ page }) => {
  await openApp(page, "?chain=dup");

  expect((await sent(page, "api/pets.http", "List pets")).response.status).toBe(200);
  const error = await refused(page, "api/pets.http", "createPet");
  expect(error).toEqual({
    code: "ambiguous",
    message:
      "api/pets.http has 2 requests named createPet: Create pet (POST {{baseUrl}}/pets), Get pet image (GET {{baseUrl}}/png/{{createPet.response.body.$.id}}). Give one a name of its own.",
  });
  expect(await sentRequests(page)).toHaveLength(1);
});

test("a request addressed by its # @name alone is sent", async ({ page }) => {
  await openApp(page, "?chain=1");

  const result = await sent(page, "api/pets.http", "createPet");

  expect(result.response.status).toBe(201);
  await expect(activeTab(page)).toContainText("Create pet");
});

test("a request or file that isn't there, and a file outside the workspace, are refused and nothing opens", async ({ page }) => {
  await openApp(page);

  expect(await refused(page, "api/pets.http", "Delete pet")).toEqual({
    code: "not-found",
    message: "api/pets.http has no request named Delete pet. It has: List pets, Create pet, Get pet image.",
  });
  expect(await refused(page, "README.md", "List pets")).toEqual({ code: "not-found", message: "README.md isn't a Request file (.http or .rest)." });
  expect((await refused(page, "api/nothing.http", "List pets")).code).toBe("not-found");
  const outside = (await reply(page, { ...sendCommand("x", "List pets"), args: { file: "/elsewhere/pets.http", request: "List pets", full: false } })) as { error: { code: string; message: string } };
  expect(outside.error).toEqual({ code: "outside-workspace", message: "/elsewhere/pets.http isn't in the workspace HttpDesk has open (/demo)." });
  expect(((await reply(page, { ...sendCommand("x", "y"), args: {} })) as { error: { code: string } }).error.code).toBe("bad-arguments");

  await expect(tabs(page)).toHaveCount(0);
  expect(await sentRequests(page)).toEqual([]);
  await expect(treeItem(page, "api")).toBeVisible();
});
