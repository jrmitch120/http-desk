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
  forwarded,
  terminalCommand,
  writeFileText,
  terminalReply as reply,
  treeItem,
  treeMenu,
  urlBar, markProtected } from "./helpers";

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
  await openApp(page, "?asSent=1");
  await openRequest(page, ["api", "pets.http"], "List pets");
  const before = new Date().toISOString();
  await userSends(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");

  const result = await held(page, "api/pets.http", "List pets");

  const body = '{"items":[{"id":1,"name":"Rex","tags":["good","dog"],"active":true},{"id":2,"name":"Tom","tags":[],"active":false,"owner":null}],"method":"GET"}';
  expect(result).toEqual({
    // The user's own send, its credential header masked, as a Terminal's is.
    request: expect.objectContaining({ method: "GET", url: "http://127.0.0.1:8765/pets?limit=20", headers: expect.arrayContaining([["Authorization", "••••••••"]]) }),
    sentAt: expect.any(String),
    environment: "local",
    timeMs: 38,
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
  const { sentAt } = result as unknown as { sentAt: string };
  expect(sentAt >= before && sentAt <= new Date().toISOString()).toBe(true);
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
  const expectMasked = (error: { code: string; message: string; sent?: unknown }) => {
    expect(error.code).toBe("send-failed");
    // What went out goes with it.
    expect(error.sent).toEqual({
      request: expect.objectContaining({ method: "POST", url: expect.stringContaining("/login?key=••••••••&code=••••••••") }),
      sentAt: expect.any(String),
      environment: "local",
    });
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

const production = (page: Page) => page.getByRole("dialog", { name: /^Send \w+ to "local"\?$/ });
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await markProtected(dialog(page, "Environments"));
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
    message: "The user chose not to send this request to a protected environment, so nothing was sent.",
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

// #384: every request a Run sends becomes its latest send, so `response` reports what
// the Run got for it, until the next Run replaces the Run's responses.

const runner = (page: Page) => page.getByRole("region", { name: "Runner" });
const runRow = (page: Page, name: string) => runner(page).getByRole("listitem").filter({ hasText: name });
const runState = (page: Page, name: string, label: string) => runRow(page, name).getByRole("img", { name: label, exact: true });

/** Expands the folders of `path` (from the workspace root), then picks Run file on its file, as the user does. */
async function runFile(page: Page, ...path: string[]) {
  for (const folder of path.slice(0, -1)) {
    const row = treeItem(page, folder);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  }
  await treeMenu(page, path.at(-1)!, "Run file");
}

test("after the user's Run, response reports what the Run got for each request, not an earlier send, and touches no tab", async ({ page }) => {
  await openApp(page, "?asSent=1");
  expect((await terminalSend(page, "api/pets.http", "List pets")).request).not.toBeNull();

  await runFile(page, "api", "pets.http");
  await expect(runner(page)).toContainText("Run: 3 passed");

  const listed = await held(page, "api/pets.http", "List pets");
  // As sent by the user's own Run, masked as a Terminal's is.
  expect(listed.request!.headers).toContainEqual(["Authorization", "••••••••"]);
  expect(listed).toMatchObject({ environment: "local", timeMs: 38, sentAt: expect.any(String) });
  expect(listed.response.status).toBe(200);
  // Requests never open in a tab are reported too.
  const created = await held(page, "api/pets.http", "Create pet");
  expect(created.response.status).toBe(201);
  expect(created.response.body.text).toContain('"method":"POST"');
  expect(await sentRequests(page)).toHaveLength(4);
  await expect(tabs(page)).toHaveCount(1);
});

test("while a Run is sending a request, response says it is still going, and with wait returns the Run's result", async ({ page }) => {
  await openApp(page, "?download=slow");
  await runFile(page, "api", "pets.http");
  await expect(runState(page, "List pets", "Sending…")).toBeVisible();

  expect(await reply(page, requestCommand("response", "api/pets.http", "List pets"))).toEqual({
    pending: { reason: "waiting-for-server", message: "A Run is sending List pets and the server hasn't replied yet. The Run carries on in the window, where the user can stop it." },
  });

  const waited = await answered(page, requestCommand("response", "api/pets.http", "List pets", { wait: 30 }));
  expect(waited.response.status).toBe(200);
  await expect(runState(page, "List pets", "Passed")).toBeVisible();
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
});

test("a request a Run failed is reported with the reason and send's code", async ({ page }) => {
  await openApp(page, "?sendError=refused");
  await runFile(page, "api", "pets.http");
  await expect(runner(page)).toContainText("3 failed");

  const error = await refused(page, "api/pets.http", "Create pet");

  expect(error.code).toBe("send-failed");
  expect(error.sent).toEqual({ request: expect.objectContaining({ method: "POST" }), sentAt: expect.any(String), environment: "local" });
  expect(error.message).toMatch(/^Connection refused: .*Is the server running\?$/);
});

test("a request a Run failed is reported with why, its Secret and prompt answer masked, whoever started the Run", async ({ page }) => {
  // The mock's error quotes the URL as resolved, as the core's does.
  await openApp(page, "?asSent=1&sendError=refused");
  await writeFileText(page, "/demo/api/pets.http", "### Sign in\n# @prompt otp\nPOST {{baseUrl}}/login?key={{token}}&code={{otp}}\n");
  const expectMasked = (error: { code: string; message: string } | string) => {
    const message = typeof error === "string" ? error : error.message;
    if (typeof error !== "string") expect(error.code).toBe("send-failed");
    expect(message).toContain("/login?key=••••••••&code=••••••••");
    expect(message).not.toContain("dev-token-123");
    expect(message).not.toContain("842913");
  };

  // The user's Run, which asks for the Prompt variable up front.
  await runFile(page, "api", "pets.http");
  const form = dialog(page, 'Value for "otp"');
  await form.getByLabel("otp", { exact: true }).fill("842913");
  await form.getByRole("button", { name: "Run" }).click();
  await expect(runner(page)).toContainText("1 failed");
  expectMasked(await refused(page, "api/pets.http", "Sign in"));

  // A Terminal run, which the remembered answer goes with: its row says why too.
  const reply = (await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api/pets.http" }] }))) as { result: { rows: { error: string }[] } };
  expectMasked(reply.result.rows[0].error);
  expectMasked(await refused(page, "api/pets.http", "Sign in"));
});

test("a request the Run never reached keeps its earlier latest send; the one stopped in flight is cancelled", async ({ page }) => {
  await openApp(page, "?download=slow&asSent=1");
  await openRequest(page, ["api", "pets.http"], "Get pet image");
  await userSends(page);

  await runFile(page, "api", "pets.http");
  await expect(runState(page, "List pets", "Sending…")).toBeVisible();
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runState(page, "Get pet image", "Didn't run")).toBeVisible();

  expect((await refused(page, "api/pets.http", "List pets")).code).toBe("cancelled");
  expect((await held(page, "api/pets.http", "Get pet image")).response.status).toBe(200);
});

test("once the next Run replaces a Run, its responses are gone: response no longer reports them", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await runFile(page, "api", "pets.http");
  await expect(runner(page)).toContainText("Run: 3 passed");
  expect((await held(page, "api/pets.http", "List pets")).response.status).toBe(200);

  await runFile(page, "samples", "jetbrains.http");
  await expect(runner(page)).toContainText("Run:");
  await expect(runner(page)).not.toContainText("List pets");

  expect((await refused(page, "api/pets.http", "List pets")).code).toBe("not-sent-yet");
});

test("after a Terminal run, response reports what the Run got for each request, with its request as sent, and touches no tab", async ({ page }) => {
  await openApp(page, "?asSent=1");
  expect(await terminalCommand(page, forwarded("run", { targets: [{ path: "/demo/api/pets.http" }] }))).toMatchObject({ result: { stopped: false } });

  const created = await held(page, "api/pets.http", "Create pet");
  expect(created.response.status).toBe(201);
  // As a Terminal send echoes it: masked, as History masks it.
  expect(created.request).toMatchObject({ method: "POST" });
  await expect(tabs(page)).toHaveCount(0);
});
