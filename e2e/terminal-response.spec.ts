// #339 (ADR-0016): `httpdesk response <file>#<request>` reaches the page as the
// forwarded `response` command and reads the latest response the window holds for
// that request, in the shape `send` answers with (terminal-send.spec.ts), without
// sending anything or touching a tab. A request with no response from this run of the
// window is refused as "not sent yet".
import { expect, test, type Page } from "@playwright/test";
import { activeTab, mockState, openApp, openRequest, sentRequests, terminalCommand, treeItem, urlBar, type ForwardedCommand } from "./helpers";

interface Held {
  request: { method: string; url: string; headers: [string, string][]; body: string | null } | null;
  response: { status: number; statusText: string; headers: [string, string][]; body: { text: string | null; size: number; more: number } };
  tests: { name: string; passed: boolean; message: string | null }[];
  logs: string[];
  warnings: string[];
  failed: string | null;
}
type Reply = { result: Held } | { error: { code: string; message: string } };

let ids = 200;
const command = (name: "response" | "send", file: string, request: string, full = false): ForwardedCommand => ({
  id: ++ids,
  terminal: { id: 1 },
  command: name,
  args: { file: `/demo/${file}`, request, full },
});
const reply = (page: Page, message: ForwardedCommand) => terminalCommand(page, message) as Promise<Reply>;
/** What `httpdesk response` gets for a request with a response. */
async function held(page: Page, file: string, request: string, full = false): Promise<Held> {
  const answer = await reply(page, command("response", file, request, full));
  if ("error" in answer) throw new Error(`refused: ${answer.error.code}: ${answer.error.message}`);
  return answer.result;
}
/** What `httpdesk response` gets for a request without one. */
async function refused(page: Page, file: string, request: string): Promise<{ code: string; message: string }> {
  const answer = await reply(page, command("response", file, request));
  if ("result" in answer) throw new Error("answered with a response");
  return answer.error;
}
/** A Terminal send, as `httpdesk send` makes it. */
async function terminalSend(page: Page, file: string, request: string): Promise<Held> {
  const answer = await reply(page, command("send", file, request));
  if ("error" in answer) throw new Error(`refused: ${answer.error.code}: ${answer.error.message}`);
  return answer.result;
}

const tabs = (page: Page) => page.getByRole("tablist", { name: "Open requests" }).getByRole("tab");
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
  const outside = (await reply(page, { ...command("response", "x", "List pets"), args: { file: "/elsewhere/pets.http", request: "List pets", full: false } })) as { error: { code: string } };
  expect(outside.error.code).toBe("outside-workspace");
  expect(((await reply(page, { ...command("response", "x", "y"), args: {} })) as { error: { code: string } }).error.code).toBe("bad-arguments");
  await expect(tabs(page)).toHaveCount(1);
});

test("while its send is going out, the response isn't in yet: refused, and the send goes on", async ({ page }) => {
  await openApp(page, "?download=slow");
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("button.send.cancel")).toBeVisible();

  const error = await refused(page, "api/pets.http", "List pets");

  expect(error).toEqual({ code: "not-sent-yet", message: "List pets is being sent now, and its response isn't in yet. Ask again once it is." });
  await expect(page.locator("button.send.cancel")).toBeVisible();
});
