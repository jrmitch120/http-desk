// #339 (ADR-0016): `httpdesk response <file>#<request>` reaches the page as the
// forwarded `response` command and reads the latest response the window holds for
// that request, in the shape `send` answers with (terminal-send.spec.ts), without
// sending anything or touching a tab. A request with no response from this run of the
// window is refused as "not sent yet".
import { expect, test, type Page } from "@playwright/test";
import {
  activeTab,
  answered,
  mockState,
  openApp,
  openRequest,
  refusal,
  requestCommand,
  requestTabs as tabs,
  sendCommand,
  sentRequests,
  dialog,
  writeFileText,
  terminalReply as reply,
  treeItem,
  urlBar,
} from "./helpers";

/** What `httpdesk response` gets for a request with a response. */
const held = (page: Page, file: string, request: string, full = false) => answered(page, requestCommand("response", file, request, { full }));
/** What `httpdesk response` gets for a request without one. */
const refused = (page: Page, file: string, request: string) => refusal(page, requestCommand("response", file, request));
/** A Terminal send, as `httpdesk send` makes it. */
const terminalSend = (page: Page, file: string, request: string) => answered(page, sendCommand(file, request));

const status = (page: Page) => page.locator(".statusbar .badge").first();
const userSends = async (page: Page) => {
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(status(page)).toBeVisible();
};

test("after the user's send, response answers with that response in send's shape, sending nothing and leaving the tabs", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");

  const result = await held(page, "api/pets.http", "List pets");

  const body = '{"items":[{"id":1,"name":"Rex","tags":["good","dog"],"active":true},{"id":2,"name":"Tom","tags":[],"active":false,"owner":null}],"method":"GET"}';
  expect(result).toEqual({
    // The user's own send leaves no masked request as sent to echo.
    request: null,
    response: {
      status: 200,
      statusText: "OK",
      headers: [
        ["content-type", "application/json"],
        ["content-length", String(body.length)],
        ["x-powered-by", "echo"],
        ["date", "Wed, 04 Nov 2026 07:00:00 GMT"],
      ],
      body: { text: body, size: body.length, more: 0 },
    },
    tests: [],
    logs: [],
    warnings: [],
    failed: null,
  });
  expect(await sentRequests(page)).toHaveLength(1);
  await expect(tabs(page)).toHaveCount(2);
  await expect(activeTab(page)).toContainText("Create pet");
});

test("after a Terminal send, response answers with what the send answered, the masked request included", async ({ page }) => {
  await openApp(page, "?asSent=1");

  const answered = await terminalSend(page, "api/pets.http", "List pets");
  const result = await held(page, "api/pets.http", "List pets");

  expect(answered.request).not.toBeNull();
  expect(result).toEqual(answered);
  expect(result.request!.headers).toContainEqual(["Authorization", "••••••••"]);
  expect(await sentRequests(page)).toHaveLength(1);
});

test("the body is cut at 4 KB, saying how much more there is, and full returns all of it", async ({ page }) => {
  await openApp(page, "?response=bigJson");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);

  const cut = await held(page, "api/pets.http", "List pets");
  const size = cut.response.body.size;
  expect(size).toBeGreaterThan(1_000_000);
  expect(cut.response.body.text).toHaveLength(4096);
  expect(cut.response.body.more).toBe(size - 4096);

  const whole = await held(page, "api/pets.http", "List pets", true);
  expect(whole.response.body).toMatchObject({ size, more: 0 });
  expect(whole.response.body.text).toHaveLength(size);
});

test("a response whose test failed says so, as its send did", async ({ page }) => {
  await openApp(page, "?trusted=1&scriptFiles=1&status=500");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);

  const result = await held(page, "api/pets.http", "List pets");

  expect(result.tests).toEqual([{ name: "Status is 200", passed: false, message: "Response status is not 200" }]);
  expect(result.failed).toBe("Its test failed.");
});

test("a request that isn't open, or is open and not sent, is not sent yet, and nothing opens or is sent", async ({ page }) => {
  await openApp(page);

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({
    code: "not-sent-yet",
    message: "List pets hasn't been sent since HttpDesk opened this workspace: `httpdesk send` sends it.",
  });
  await expect(tabs(page)).toHaveCount(0);

  await openRequest(page, ["api", "pets.http"], "Create pet");
  expect((await refused(page, "api/pets.http", "Create pet")).code).toBe("not-sent-yet");
  await expect(tabs(page)).toHaveCount(1);
  expect(await sentRequests(page)).toEqual([]);
});

test("once its tab closes, the window no longer holds the response: not sent yet", async ({ page }) => {
  await openApp(page, "?platform=linux");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);

  await urlBar(page).click();
  await page.keyboard.press("Control+W");
  await expect(tabs(page)).toHaveCount(0);

  expect((await refused(page, "api/pets.http", "List pets")).code).toBe("not-sent-yet");
});

test("a response from History shown after a restart isn't from this run of the window: not sent yet", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect.poll(async () => (await mockState(page, "history")).length).toBe(1);
  await expect
    .poll(async () => ((await mockState(page, "layouts"))["/demo"] as { tabs: { name: string }[] } | undefined)?.tabs.map((t) => t.name))
    .toEqual(["List pets"]);
  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  await expect(page.locator(".statusbar").getByText(/^from History, /)).toBeVisible();

  const error = await refused(page, "api/pets.http", "List pets");

  expect(error.code).toBe("not-sent-yet");
  expect(error.message).toContain("from History");
});

test("a last send that got no response is answered with why, as send answered it", async ({ page }) => {
  await openApp(page, "?sendError=refused");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Connection refused", { exact: true })).toBeVisible();

  const error = await refused(page, "api/pets.http", "List pets");

  expect(error.code).toBe("send-failed");
  expect(error.message).toMatch(/^Connection refused: .*Is the server running\?$/);
});

test("a last send that got no response is answered with why, its Secret and prompt answer masked, whether the user or a Terminal sent it", async ({ page }) => {
  // The mock's error quotes the URL as resolved, as the core's does.
  await openApp(page, "?asSent=1&sendError=refused");
  await writeFileText(page, "/demo/api/pets.http", "### Sign in\n# @prompt otp\nPOST {{baseUrl}}/login?key={{token}}&code={{otp}}\n");
  const answer = async () => {
    const form = dialog(page, 'Value for "otp"');
    await form.getByLabel("otp", { exact: true }).fill("842913");
    await form.getByLabel("otp", { exact: true }).press("Enter");
  };
  const expectMasked = (error: { code: string; message: string }) => {
    expect(error.code).toBe("send-failed");
    expect(error.message).toContain("/login?key=••••••••&code=••••••••");
    expect(error.message).not.toContain("dev-token-123");
    expect(error.message).not.toContain("842913");
  };

  // The user's own send.
  await openRequest(page, ["api", "pets.http"], "Sign in");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await answer();
  await expect(page.locator(".err-msg")).toContainText("key=dev-token-123&code=842913");
  expectMasked(await refused(page, "api/pets.http", "Sign in"));

  // A Terminal's, which the remembered answer goes with.
  await refusal(page, sendCommand("api/pets.http", "Sign in"));
  expectMasked(await refused(page, "api/pets.http", "Sign in"));
  await expect(page.locator(".err-msg")).toContainText("key=dev-token-123&code=842913");
});

test("a request is addressed as for open and send, with the same refusals", async ({ page }) => {
  await openApp(page, "?chain=dup");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);

  expect((await held(page, "api/pets.http", "List pets")).response.status).toBe(200);
  const ambiguous = await refused(page, "api/pets.http", "createPet");
  expect(ambiguous.code).toBe("ambiguous");
  expect(ambiguous.message).toContain("2 requests named createPet");
  expect((await refused(page, "api/pets.http", "Delete pet")).code).toBe("not-found");
  expect((await refused(page, "api/nothing.http", "List pets")).code).toBe("not-found");
  const outside = (await reply(page, { ...requestCommand("response", "x", "List pets"), args: { file: "/elsewhere/pets.http", request: "List pets", full: false } })) as { error: { code: string } };
  expect(outside.error.code).toBe("outside-workspace");
  expect(((await reply(page, { ...requestCommand("response", "x", "y"), args: {} })) as { error: { code: string } }).error.code).toBe("bad-arguments");
  await expect(tabs(page)).toHaveCount(1);
});

test("while its send is going out, response answers at once that it waits on the server, and the send goes on", async ({ page }) => {
  await openApp(page, "?download=slow");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("button.send.cancel")).toBeVisible();

  expect(await reply(page, requestCommand("response", "api/pets.http", "List pets"))).toEqual({
    pending: { reason: "waiting-for-server", message: "List pets was sent and the server hasn't replied yet. The send carries on in the window, where the user can cancel it." },
  });
  await expect(page.locator("button.send.cancel")).toBeVisible();
});

// #361: `response` reports the request's latest send, whoever made it, never an older response.

const production = (page: Page) => dialog(page, "Send to production?");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await dialog(page, "Environments").getByRole("checkbox", { name: "Production" }).click();
  await dialog(page, "Environments").getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page, "Environments")).toBeHidden();
}

test("after a Terminal send the user declines, response says declined, though the tab still shows an earlier response", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await production(page).getByRole("button", { name: "Send POST" }).click();
  await expect(status(page)).toContainText("201");

  const waiting = terminalSend(page, "api/pets.http", "Create pet").catch((e: Error) => e);
  await production(page).getByRole("button", { name: "Cancel" }).click();
  await waiting;

  expect(await refused(page, "api/pets.http", "Create pet")).toEqual({
    code: "declined",
    message: "The user chose not to send this request to a production environment, so nothing was sent.",
  });
  // The window still shows the response before it.
  await expect(status(page)).toContainText("201");
});

test("after a Terminal send the user cancels in the window, response says cancelled, not the response before it", async ({ page }) => {
  await openApp(page, "?download=slow");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The slow download takes a few seconds.
  await expect(status(page)).toContainText("200", { timeout: 15_000 });

  const waiting = refusal(page, sendCommand("api/pets.http", "List pets"));
  await page.locator("button.send.cancel").click();
  expect((await waiting).code).toBe("cancelled");

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({ code: "cancelled", message: "The send was cancelled in HttpDesk." });
  // The window still shows the response before it, marked as such.
  await expect(page.locator(".statusbar").first()).toContainText("Cancelled");
  await expect(page.locator(".statusbar").first()).toContainText("200");
});

test("the user's own send after a declined one is the latest: response answers with its response", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  const waiting = refusal(page, sendCommand("api/pets.http", "Create pet"));
  await production(page).getByRole("button", { name: "Cancel" }).click();
  expect((await waiting).code).toBe("declined");

  await page.getByRole("button", { name: "Send", exact: true }).click();
  await production(page).getByRole("button", { name: "Send POST" }).click();
  await expect(status(page)).toContainText("201");

  expect((await held(page, "api/pets.http", "Create pet")).response.status).toBe(201);
});

test("the user's own declined send is the latest too", async ({ page }) => {
  await openApp(page, "?prompts=otp");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await dialog(page, 'Value for "otp"').getByRole("button", { name: "Cancel" }).click();

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({
    code: "declined",
    message: "The user cancelled the form asking for the request's Prompt variables, so nothing was sent.",
  });
});

test("a send blocked before anything went out is reported with why", async ({ page }) => {
  await openApp(page, "?chain=1");
  await refusal(page, sendCommand("api/pets.http", "Get pet image"));

  const error = await refused(page, "api/pets.http", "Get pet image");

  expect(error.code).toBe("blocked");
  expect(error.message).toContain("Send `createPet` first.");
});

test("Clear session forgets each request's latest send, as its question says: response then says not sent yet", async ({ page }) => {
  await openApp(page);
  await terminalSend(page, "api/pets.http", "List pets");

  await page.keyboard.press("Meta+j");
  await page.getByRole("region", { name: "Session" }).getByRole("button", { name: "Clear session" }).click();
  const question = dialog(page, "Clear the session?");
  await expect(question).toContainText("how each request's latest send went");
  await question.getByRole("button", { name: "Clear session" }).click();
  await expect(question).toBeHidden();

  expect((await refused(page, "api/pets.http", "List pets")).code).toBe("not-sent-yet");
});
