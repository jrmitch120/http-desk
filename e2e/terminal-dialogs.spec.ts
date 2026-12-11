// #337 (ADR-0016): when a Terminal send needs the user, the window shows its usual
// dialog (the Production environment confirmation, the trust question, the Prompt
// variables form) with a line saying which Terminal asked, and the program waits for
// the answer. Declining is a refusal; the program going away (the shell says so:
// `terminal-command-cancelled`) closes the dialog and cancels the send.
import { expect, test, type Page } from "@playwright/test";
import { cancelTerminalCommand, dialog, mockState, openApp, openRequest, sentRequests, terminalCommand, type ForwardedCommand } from "./helpers";
import { rename, startTerminals, tabs } from "./terminalTabs";

interface Sent {
  request: { method: string; url: string; headers: [string, string][]; body: string | null } | null;
  response: { status: number };
  warnings: string[];
}
type Reply = { result: Sent } | { error: { code: string; message: string } };

let ids = 300;
/** `httpdesk send <file>#<request>` run in Terminal `terminal`, as the shell forwards it. */
const sendCommand = (file: string, request: string, terminal = 1): ForwardedCommand => ({
  id: ++ids,
  terminal: { id: terminal },
  command: "send",
  args: { file: `/demo/${file}`, request, full: false },
});
const reply = (page: Page, message: ForwardedCommand) => terminalCommand(page, message) as Promise<Reply>;
/** Whether `waiting` has been answered yet. */
const answered = (waiting: Promise<unknown>) => Promise.race([waiting.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 300))]);

const environments = (page: Page) => dialog(page, "Environments");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await environments(page).getByRole("checkbox", { name: "Production" }).click();
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}
const production = (page: Page) => dialog(page, "Send to production?");
const trust = (page: Page) => dialog(page, "Run this workspace's scripts?");
const userSends = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();

test("with a Production environment selected, a Terminal send asks first, naming the Terminal; accepting sends", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 1);

  const waiting = reply(page, sendCommand("api/pets.http", "Create pet"));

  await expect(production(page)).toContainText('"local" is a production environment. Send this POST request anyway?');
  await expect(production(page)).toContainText("A program in Terminal 1 asked to send this request.");
  // The program waits, and nothing goes out, until the user answers.
  expect(await answered(waiting)).toBe(false);
  expect(await sentRequests(page)).toEqual([]);

  await production(page).getByRole("button", { name: "Send POST" }).click();
  expect(await waiting).toMatchObject({ result: { response: { status: 201 } } });
  expect(await sentRequests(page)).toHaveLength(1);
});

test("declining the production confirmation is a refusal, and nothing is sent", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  const waiting = reply(page, sendCommand("api/pets.http", "Create pet"));
  await production(page).getByRole("button", { name: "Cancel" }).click();

  expect(await waiting).toEqual({ error: { code: "declined", message: "The user chose not to send this request to a production environment, so nothing was sent." } });
  expect(await sentRequests(page)).toEqual([]);
});

test("a GET to a Production environment doesn't ask, and the user's own send has no line about a Terminal", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  expect(await reply(page, sendCommand("api/pets.http", "List pets"))).toMatchObject({ result: { response: { status: 200 } } });

  await openRequest(page, ["api", "pets.http"], "Create pet");
  await userSends(page);
  await expect(production(page)).toContainText("Send this POST request anyway?");
  await expect(production(page)).not.toContainText("Terminal");
});

test("the line says the Terminal name when the Terminal has one, else the number on its tab", async ({ page }) => {
  // Another window has started Terminals: the shell's ids for this window's are 41 and 42.
  await openApp(page, "?otherWindowTerminals=40");
  await localIsProduction(page);
  await startTerminals(page, 2);
  await rename(page, 1, "agent");

  const named = reply(page, sendCommand("api/pets.http", "Create pet", 42));
  await expect(production(page)).toContainText('A program in the Terminal "agent" asked to send this request.');
  await production(page).getByRole("button", { name: "Cancel" }).click();
  await named;

  // The other one has no Terminal name: it is said by the number its tab shows.
  await expect(tabs(page).nth(0).locator(".number")).toHaveAttribute("data-number", "1");
  const numbered = reply(page, sendCommand("api/pets.http", "Create pet", 41));
  await expect(production(page)).toContainText("A program in Terminal 1 asked to send this request.");
  await production(page).getByRole("button", { name: "Cancel" }).click();
  await numbered;
});

test("in a workspace that isn't trusted, a Terminal send of a request with scripts asks, naming the Terminal, and nothing runs until the answer", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  const waiting = reply(page, sendCommand("samples/jetbrains.http", "Post with JSON body"));

  await expect(trust(page)).toContainText("This request has a script.");
  await expect(trust(page)).toContainText("A program in Terminal 1 asked to send this request.");
  expect(await answered(waiting)).toBe(false);
  expect(await sentRequests(page)).toEqual([]);

  await trust(page).getByRole("button", { name: "Trust and run" }).click();
  const answer = await waiting;
  expect(answer).toMatchObject({ result: { warnings: [] } });
  expect(await mockState(page, "sentSkipScripts")).toEqual([false]);
});

test('"Send without scripts" sends, and the reply says the scripts were skipped', async ({ page }) => {
  await openApp(page);

  const waiting = reply(page, sendCommand("samples/jetbrains.http", "Post with JSON body"));
  await trust(page).getByRole("button", { name: "Send without scripts" }).click();

  expect(await waiting).toMatchObject({ result: { warnings: ["Sent without scripts: the response handler didn't run."] } });
  expect(await mockState(page, "sentSkipScripts")).toEqual([true]);
  // The user's choice holds for the Terminal's next send: it isn't asked again, and is told again.
  expect(await reply(page, sendCommand("samples/jetbrains.http", "Post with JSON body"))).toMatchObject({
    result: { warnings: ["Sent without scripts: the response handler didn't run."] },
  });
});

test("cancelling the trust question is a refusal, and nothing is sent", async ({ page }) => {
  await openApp(page);

  const waiting = reply(page, sendCommand("samples/jetbrains.http", "Post with JSON body"));
  await trust(page).getByRole("button", { name: "Cancel" }).click();

  expect(await waiting).toEqual({ error: { code: "declined", message: "The user cancelled the question about running this workspace's scripts, so nothing was sent." } });
  expect(await sentRequests(page)).toEqual([]);
});

const PROMPTS = `?asSent=1&prompts=${encodeURIComponent("baseUrl Where to send it;pass")}`;
const promptForm = (page: Page) => dialog(page, "Values for this request");

test("a request with Prompt variables shows the form, naming the Terminal; the answers come back masked", async ({ page }) => {
  await openApp(page, PROMPTS);
  await startTerminals(page, 1);

  const waiting = reply(page, sendCommand("api/pets.http", "List pets"));

  await expect(promptForm(page)).toContainText("A program in Terminal 1 asked to send this request.");
  expect(await answered(waiting)).toBe(false);
  await promptForm(page).getByLabel("baseUrl", { exact: true }).fill("https://typed.example");
  await promptForm(page).getByLabel("pass", { exact: true }).fill("hunter2-typed");
  await promptForm(page).getByRole("button", { name: "Send" }).click();

  const answer = await waiting;
  expect(answer).toMatchObject({ result: { response: { status: 200 } } });
  // What the user typed went out, and isn't in what the program gets back.
  expect((await mockState(page, "sentPrompts"))[0]).toMatchObject({ baseUrl: "https://typed.example", pass: "hunter2-typed" });
  expect(JSON.stringify(answer)).not.toContain("typed.example");
  expect(JSON.stringify(answer)).not.toContain("hunter2-typed");
});

test("cancelling the Prompt variables form is a refusal, and nothing is sent", async ({ page }) => {
  await openApp(page, PROMPTS);

  const waiting = reply(page, sendCommand("api/pets.http", "List pets"));
  await promptForm(page).getByRole("button", { name: "Cancel" }).click();

  expect(await waiting).toEqual({ error: { code: "declined", message: "The user cancelled the form asking for the request's Prompt variables, so nothing was sent." } });
  expect(await sentRequests(page)).toEqual([]);
});

test("when the Terminal's program goes away, its dialog closes and nothing is sent", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  const command = sendCommand("api/pets.http", "Create pet");
  const waiting = reply(page, command);
  await expect(production(page)).toBeVisible();
  await cancelTerminalCommand(page, command.id);

  await expect(production(page)).toBeHidden();
  await waiting;
  expect(await sentRequests(page)).toEqual([]);
  // The window is the user's again: the same request sends when they press Send, after their own confirmation.
  await userSends(page);
  await expect(production(page)).not.toContainText("Terminal");
  await production(page).getByRole("button", { name: "Send POST" }).click();
  await expect.poll(() => sentRequests(page)).toHaveLength(1);
});

test("another command's cancellation, and one that comes late, leave a dialog alone", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  const command = sendCommand("api/pets.http", "Create pet");
  const waiting = reply(page, command);
  await expect(production(page)).toBeVisible();
  await cancelTerminalCommand(page, command.id + 1000);
  expect(await answered(waiting)).toBe(false);
  await expect(production(page)).toBeVisible();
  await production(page).getByRole("button", { name: "Cancel" }).click();
  await waiting;

  // Cancelled after it ended: the user's own dialog, opened since, stays.
  await userSends(page);
  await expect(production(page)).toBeVisible();
  await cancelTerminalCommand(page, command.id);
  await page.waitForTimeout(200);
  await expect(production(page)).toBeVisible();
});

test("when the Terminal's program goes away while its send is going out, the send is cancelled", async ({ page }) => {
  await openApp(page, "?download=slow");

  const command = sendCommand("api/pets.http", "List pets");
  const waiting = reply(page, command);
  await expect(page.locator("button.send.cancel")).toBeVisible();
  await cancelTerminalCommand(page, command.id);

  expect(await waiting).toMatchObject({ error: { code: "cancelled" } });
  await expect(page.locator("button.send.cancel")).toBeHidden();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
});

test("while a Terminal send waits on the user, commands that only read are answered and others are told to try again", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);

  const waiting = reply(page, sendCommand("api/pets.http", "Create pet"));
  await expect(production(page)).toBeVisible();

  expect(await terminalCommand(page, { id: ++ids, terminal: { id: 4 }, command: "status", args: {} })).toMatchObject({ result: { workspace: "/demo", environment: "local", production: true } });
  expect(await terminalCommand(page, { id: ++ids, terminal: { id: 4 }, command: "response", args: { file: "/demo/api/pets.http", request: "Create pet", full: false } })).toMatchObject({
    error: { code: "not-sent-yet" },
  });
  // Nothing that sends or changes what the window shows, while the user is being asked.
  expect(await reply(page, sendCommand("api/pets.http", "Create pet", 4))).toMatchObject({ error: { code: "not-ready" } });
  expect(await terminalCommand(page, { id: ++ids, terminal: { id: 4 }, command: "open", args: { file: "/demo/api/pets.http", request: "List pets" } })).toEqual({
    error: { code: "not-ready", message: "HttpDesk isn't ready: its window is asking the user about a request a Terminal is sending. Try again once that is answered." },
  });
  await expect(production(page)).toBeVisible();

  await production(page).getByRole("button", { name: "Send POST" }).click();
  expect(await waiting).toMatchObject({ result: { response: { status: 201 } } });
});

test("a dialog of the window's own still refuses every command", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await openRequest(page, ["api", "pets.http"], "Create pet");
  await userSends(page);
  await expect(production(page)).toBeVisible();

  expect(await terminalCommand(page, { id: ++ids, terminal: { id: 4 }, command: "status", args: {} })).toEqual({
    error: { code: "not-ready", message: "HttpDesk isn't ready: its window is showing a dialog. Try again once it's closed." },
  });
});
