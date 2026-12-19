// #360 (ADR-0016, amended): a Pending send. When the program that ran `httpdesk send
// --wait` stops waiting before the send finished, the shell asks the page what the
// send waits on (`terminal-command-let-go`) and the page's pending reply is the
// program's answer. Nothing is cancelled: the dialog stays up, and the send is the
// user's to finish, decline or cancel, marked with its Terminal as usual, even after
// that Terminal has closed.
import { expect, test, type Page } from "@playwright/test";
import { cancelTerminalCommand, dialog, forwarded, letGoOfTerminalCommand, mockState, openApp, requestCommand, sendCommand, sentRequests, terminalCommand, terminalReply, markProtected } from "./helpers";
import { rename, startTerminals, tabs } from "./terminalTabs";

const environments = (page: Page) => dialog(page, "Environments");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await markProtected(environments(page));
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}
const production = (page: Page) => page.getByRole("dialog", { name: /^Send \w+ to "local"\?$/ });
const trust = (page: Page) => dialog(page, "Run this workspace's scripts?");
const PROMPTS = `?asSent=1&prompts=${encodeURIComponent("baseUrl Where to send it;pass")}`;
const promptForm = (page: Page) => dialog(page, "Values for this request");
const statusbar = (page: Page) => page.locator(".statusbar").first();
const history = (page: Page) => mockState(page, "history") as Promise<{ origin?: unknown }[]>;

/** Sends `Create pet` from Terminal `terminal` to a Production environment and lets go of it while its confirmation is open. Resolves with the pending reply. */
async function pendingOnProduction(page: Page, terminal = 1) {
  const command = sendCommand("api/pets.http", "Create pet", { terminal });
  const waiting = terminalReply(page, command);
  await expect(production(page)).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);
  return waiting;
}

test("let go of while its protected-environment confirmation is open, a send says so and the confirmation stays; answering it sends, marked with the Terminal in History", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 1);

  expect(await pendingOnProduction(page)).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "production-confirmation",
      message: "HttpDesk is waiting for the user to answer the protected-environment confirmation for Create pet. The send carries on in the window, where the user can finish or cancel it.",
    },
  });
  // Nothing went out, and the question is still the user's to answer.
  await expect(production(page)).toContainText("A program in Terminal 1 asked to send this request.");
  expect(await sentRequests(page)).toEqual([]);

  await production(page).getByRole("button", { name: "Send POST" }).click();

  await expect(statusbar(page)).toContainText("201");
  await expect(statusbar(page).locator(".origin")).toHaveText("Terminal 1");
  expect(await sentRequests(page)).toHaveLength(1);
  await expect.poll(async () => (await history(page)).map((entry) => entry.origin)).toEqual([{ number: 1, name: null }]);
});

test("let go of while its Prompt form is open, a send says so and the form keeps what the user typed; answering it sends", async ({ page }) => {
  await openApp(page, PROMPTS);
  await startTerminals(page, 1);

  const command = sendCommand("api/pets.http", "List pets");
  const waiting = terminalReply(page, command);
  await promptForm(page).getByLabel("baseUrl", { exact: true }).fill("https://typed.example");
  await letGoOfTerminalCommand(page, command.id);

  expect(await waiting).toMatchObject({ pending: { reason: "waiting-for-user", dialog: "prompt-form" } });
  await expect(promptForm(page)).toContainText("A program in Terminal 1 asked to send this request.");
  await expect(promptForm(page).getByLabel("baseUrl", { exact: true })).toHaveValue("https://typed.example");
  expect(await sentRequests(page)).toEqual([]);

  await promptForm(page).getByLabel("pass", { exact: true }).fill("hunter2-typed");
  await promptForm(page).getByRole("button", { name: "Send" }).click();

  await expect(statusbar(page).locator(".origin")).toHaveText("Terminal 1");
  expect((await mockState(page, "sentPrompts"))[0]).toMatchObject({ baseUrl: "https://typed.example", pass: "hunter2-typed" });
  await expect.poll(async () => (await history(page)).map((entry) => entry.origin)).toEqual([{ number: 1, name: null }]);
});

test("let go of while the trust question is open, a send names that dialog", async ({ page }) => {
  await openApp(page);

  const command = sendCommand("samples/jetbrains.http", "Post with JSON body");
  const waiting = terminalReply(page, command);
  await expect(trust(page)).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);

  expect(await waiting).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "trust",
      message: "HttpDesk is waiting for the user to answer the trust question for Post with JSON body. The send carries on in the window, where the user can finish or cancel it.",
    },
  });
  await expect(trust(page)).toBeVisible();
});

test("the user can decline a Pending send: its dialog closes and nothing is sent", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  await pendingOnProduction(page);
  await production(page).getByRole("button", { name: "Cancel" }).click();

  await expect(production(page)).toBeHidden();
  expect(await sentRequests(page)).toEqual([]);
  expect(await history(page)).toEqual([]);
  // The request is free again: a Terminal can send it, and is asked about anew.
  expect(await pendingOnProduction(page)).toMatchObject({ pending: { dialog: "production-confirmation" } });
});

test("let go of before the server replied, a send says it waits on the server and carries on to its response", async ({ page }) => {
  await openApp(page, "?download=slow");
  await startTerminals(page, 1);

  const command = sendCommand("api/pets.http", "List pets");
  const waiting = terminalReply(page, command);
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);

  expect(await waiting).toEqual({
    pending: { reason: "waiting-for-server", message: "List pets was sent and the server hasn't replied yet. The send carries on in the window, where the user can cancel it." },
  });
  // Still going out; then its response shows, marked with the Terminal.
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await expect(statusbar(page).locator(".origin")).toHaveText("Terminal 1", { timeout: 10_000 });
  await expect(statusbar(page)).toContainText("200");
});

test("the user can cancel a Pending send that is going out", async ({ page }) => {
  await openApp(page, "?download=slow");

  const command = sendCommand("api/pets.http", "List pets");
  const waiting = terminalReply(page, command);
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);
  expect(await waiting).toMatchObject({ pending: { reason: "waiting-for-server" } });

  await page.locator("button.send.cancel").click();

  await expect(page.locator("button.send.cancel")).toBeHidden();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(statusbar(page)).not.toContainText("200");
});

test("a Pending send outlives its Terminal: its dialog still names the Terminal, and answering it sends, marked with that name", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 1);
  await rename(page, 0, "agent");

  await pendingOnProduction(page);
  // The Terminal closes under its dialog (its program exits and its shell with it).
  await page.evaluate(() => (window as unknown as { __mock: { terminalExit: (id: number, code: number | null) => void } }).__mock.terminalExit(1, 0));
  await expect(tabs(page)).toHaveCount(0);

  await expect(production(page)).toContainText('A program in the Terminal "agent" asked to send this request.');
  await production(page).getByRole("button", { name: "Send POST" }).click();

  await expect(statusbar(page).locator(".origin")).toHaveText("agent");
  await expect.poll(async () => (await history(page)).map((entry) => entry.origin)).toEqual([{ number: 1, name: "agent" }]);
});

test("while a Pending send's dialog is open, send and open from any Terminal aren't ready, and commands that only read are answered", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  await pendingOnProduction(page);

  expect(await terminalReply(page, sendCommand("api/pets.http", "Create pet", { terminal: 4 }))).toMatchObject({ error: { code: "not-ready" } });
  expect(await terminalCommand(page, forwarded("open", { file: "/demo/api/pets.http", request: "List pets" }, 4))).toEqual({
    error: { code: "not-ready", message: "HttpDesk isn't ready: its window is asking the user about a request a Terminal is sending. Try again once that is answered." },
  });
  expect(await terminalCommand(page, forwarded("status", {}, 4))).toMatchObject({ result: { workspace: "/demo" } });
  await expect(production(page)).toBeVisible();
});

test("a send that isn't let go of answers when it finishes, as before, and letting go of one that has finished says nothing more", async ({ page }) => {
  await openApp(page);

  const command = sendCommand("api/pets.http", "List pets");
  expect(await terminalReply(page, command)).toMatchObject({ result: { response: { status: 200 } } });

  // The shell's word comes late: the send is over, and the window is as it was.
  await letGoOfTerminalCommand(page, command.id);
  await page.waitForTimeout(200);
  await expect(statusbar(page)).toContainText("200");
  expect(await sentRequests(page)).toHaveLength(1);
});

// #363: `httpdesk response` of a request whose latest send is a Pending send says what
// it waits on, at once; `response --wait` collects its result once it finishes.

const response = (more: { wait?: number; terminal?: number } = {}) => requestCommand("response", "api/pets.http", "Create pet", more);

test("response of a Pending send answers at once with what it waits on, and the dialog stays", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);

  expect(await terminalReply(page, response({ terminal: 4 }))).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "production-confirmation",
      message: "HttpDesk is waiting for the user to answer the protected-environment confirmation for Create pet. The send carries on in the window, where the user can finish or cancel it.",
    },
  });
  await expect(production(page)).toBeVisible();
  expect(await sentRequests(page)).toEqual([]);
});

test("response --wait of a Pending send answers with its response once the user answers its dialog", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);

  let done = false;
  const waiting = terminalReply(page, response({ wait: 30 })).finally(() => (done = true));
  await page.waitForTimeout(300);
  expect(done).toBe(false);
  await production(page).getByRole("button", { name: "Send POST" }).click();

  expect(await waiting).toMatchObject({ result: { response: { status: 201 } } });
  expect(await sentRequests(page)).toHaveLength(1);
});

test("response --wait of a Pending send echoes the request as sent, masked, as the send would have", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);

  const waiting = terminalReply(page, response({ wait: 30 }));
  await production(page).getByRole("button", { name: "Send POST" }).click();

  const collected = await waiting;
  expect(collected).toMatchObject({ result: { request: { method: "POST" }, response: { status: 201 } } });
  // The same echo `response` gives afterwards.
  expect(await terminalReply(page, response())).toEqual(collected);
});

test("let go of between its dialogs, a send still says what it waits on", async ({ page }) => {
  // The send has started and asks nothing yet: the shell's check for a new server is held.
  await openApp(page, "?newServer=hold");

  const command = sendCommand("api/pets.http", "List pets");
  const waiting = terminalReply(page, command);
  await expect.poll(() => mockState(page, "newServerAsked")).toBe(1);
  await letGoOfTerminalCommand(page, command.id);

  expect(await Promise.race([waiting, page.waitForTimeout(1000).then(() => "no reply")])).toEqual({
    pending: {
      reason: "waiting-for-server",
      message: "List pets is about to go out to the server. The send carries on in the window, where the user can cancel it.",
    },
  });
  await page.evaluate(() => (window as unknown as { __mock: { releaseNewServer: () => void } }).__mock.releaseNewServer());
  await expect(statusbar(page)).toContainText("200");
});

test("response --wait of a Pending send the user declines answers declined", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);

  const waiting = terminalReply(page, response({ wait: 30 }));
  await production(page).getByRole("button", { name: "Cancel" }).click();

  expect(await waiting).toEqual({
    error: { code: "declined", message: "The user chose not to send this request to a protected environment, so nothing was sent." },
  });
});

test("response --wait whose wait runs out says again what the send waits on, and its program going away cancels nothing", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);

  const first = response({ wait: 30 });
  const waiting = terminalReply(page, first);
  await letGoOfTerminalCommand(page, first.id);
  expect(await waiting).toMatchObject({ pending: { reason: "waiting-for-user", dialog: "production-confirmation" } });

  // Another waits, and its program goes away (interrupted): the send isn't its to cancel.
  const second = response({ wait: 30 });
  void terminalReply(page, second);
  await page.waitForTimeout(100);
  await cancelTerminalCommand(page, second.id);
  await page.waitForTimeout(200);

  await expect(production(page)).toBeVisible();
  await production(page).getByRole("button", { name: "Send POST" }).click();
  await expect(statusbar(page)).toContainText("201");
  expect(await terminalReply(page, response())).toMatchObject({ result: { response: { status: 201 } } });
});

test("response --wait of a send going out to a slow server answers with its response when it arrives", async ({ page }) => {
  await openApp(page, "?download=slow");

  const command = sendCommand("api/pets.http", "List pets");
  const sending = terminalReply(page, command);
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);
  expect(await sending).toMatchObject({ pending: { reason: "waiting-for-server" } });

  const collected = terminalReply(page, requestCommand("response", "api/pets.http", "List pets", { wait: 30 }));
  expect(await collected).toMatchObject({ result: { response: { status: 200 } } });
});

test("response without --wait of a request whose latest send has finished answers as before", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await pendingOnProduction(page);
  await production(page).getByRole("button", { name: "Send POST" }).click();
  await expect(statusbar(page)).toContainText("201");

  // `--wait` changes nothing once the send is over.
  expect(await terminalReply(page, response({ wait: 30 }))).toMatchObject({ result: { response: { status: 201 } } });
  expect(await terminalReply(page, response())).toMatchObject({ result: { response: { status: 201 } } });
});

test("send of a request whose Pending send is going out is refused as already-sending, and the Pending send goes on", async ({ page }) => {
  await openApp(page, "?download=slow");

  const command = sendCommand("api/pets.http", "List pets");
  const sending = terminalReply(page, command);
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await letGoOfTerminalCommand(page, command.id);
  await sending;

  expect(await terminalReply(page, sendCommand("api/pets.http", "List pets", { terminal: 4 }))).toEqual({
    error: { code: "already-sending", message: "List pets is already being sent. Wait for that send to finish." },
  });
  await expect(statusbar(page)).toContainText("200", { timeout: 10_000 });
  expect(await sentRequests(page)).toHaveLength(1);
});
