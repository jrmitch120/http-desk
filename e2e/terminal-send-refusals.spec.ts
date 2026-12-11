// #336 (ADR-0016): a Terminal send that would send something neither side expects is
// refused with a reason, and nothing goes out: the request has unsaved edits,
// `--env` names an environment that isn't the selected one, the request is already
// sending, or the app blocks the send. The page gets `httpdesk send` as the forwarded
// `send` command (see terminal-send.spec.ts) and answers each with a stable error code.
import { expect, test, type Page } from "@playwright/test";
import { activeTab, menuClick, openApp, openRequest, sentRequests, terminalCommand, urlBar, type ForwardedCommand } from "./helpers";

type Reply = { result: { response: { status: number } } } | { error: { code: string; message: string } };

let ids = 300;
/** `httpdesk send [--env <env>] <file>#<request>`, as the shell forwards it. */
const sendCommand = (file: string, request: string, env?: string): ForwardedCommand => ({
  id: ++ids,
  terminal: { id: 1 },
  command: "send",
  args: { file: `/demo/${file}`, request, full: false, ...(env === undefined ? {} : { env }) },
});
const reply = (page: Page, file: string, request: string, env?: string) => terminalCommand(page, sendCommand(file, request, env)) as Promise<Reply>;
/** The status of a Terminal send that got a response. */
async function sent(page: Page, file: string, request: string, env?: string): Promise<number> {
  const answer = await reply(page, file, request, env);
  if ("error" in answer) throw new Error(`refused: ${answer.error.code}: ${answer.error.message}`);
  return answer.result.response.status;
}
/** The refusal of a Terminal send that got none. */
async function refused(page: Page, file: string, request: string, env?: string): Promise<{ code: string; message: string }> {
  const answer = await reply(page, file, request, env);
  if ("result" in answer) throw new Error("sent");
  return answer.error;
}

const environment = (page: Page) => page.getByRole("combobox", { name: "Active environment" });
async function selectEnvironment(page: Page, env: string): Promise<void> {
  await environment(page).click();
  await page.getByRole("listbox", { name: "Active environment" }).getByRole("option").filter({ hasText: new RegExp(`^${env}`) }).click();
}

test("a request with unsaved edits in its tab isn't sent: neither the tab's text nor the file's", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await urlBar(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("&unsaved=1");

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({
    code: "unsaved-edits",
    message: "List pets has unsaved edits in HttpDesk, so nothing was sent. Ask the user to save or discard them, then send again.",
  });
  expect(await sentRequests(page)).toEqual([]);

  // Another request of the file has none: it is sent.
  expect(await sent(page, "api/pets.http", "Create pet")).toBe(201);

  // Once the user has saved, so is this one, as edited.
  await openRequest(page, ["api", "pets.http"], "List pets");
  await menuClick(page, "save");
  await expect(async () => expect(await sent(page, "api/pets.http", "List pets")).toBe(200)).toPass();
  const last = (await sentRequests(page)).at(-1) as unknown as { query: { items: { name: string }[] } };
  expect(last.query.items.map((item) => item.name)).toContain("unsaved");
});

test("a request whose text in its tab doesn't parse isn't sent: the send is blocked, saying why", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await page.getByRole("button", { name: ".http", exact: true }).click();
  await page.locator(".source-code .cm-line", { hasText: "GET {{baseUrl}}/pets" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and more");
  await expect(page.getByRole("region", { name: "Pre-send checks" }).getByRole("listitem")).toHaveText([/Can't read this request line/]);

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({
    code: "blocked",
    message: "The text of List pets in its tab doesn't parse, so nothing was sent. Ask the user to fix or discard it, then send again.",
  });
  expect(await sentRequests(page)).toEqual([]);
});

test("--env sends when it names the selected environment, and is refused, naming the selected one, when it doesn't", async ({ page }) => {
  await openApp(page);
  await expect(environment(page)).toContainText("local");

  expect(await sent(page, "api/pets.http", "List pets", "local")).toBe(200);

  expect(await refused(page, "api/pets.http", "List pets", "staging")).toEqual({
    code: "wrong-environment",
    message:
      'The environment selected in HttpDesk is "local", not "staging", so nothing was sent. Ask the user to select "staging" there: a Terminal can\'t change the selected environment.',
  });
  // Nothing more went out, and the selection is the user's still.
  expect(await sentRequests(page)).toHaveLength(1);
  await expect(environment(page)).toContainText("local");

  // The user switches: now it is the other way round.
  await selectEnvironment(page, "staging");
  expect(await sent(page, "api/pets.http", "List pets", "staging")).toBe(200);
  expect((await refused(page, "api/pets.http", "List pets", "local")).message).toContain('is "staging", not "local"');
  await expect(environment(page)).toContainText("staging");
});

test("--env is refused when no environment is selected", async ({ page }) => {
  await openApp(page);
  await selectEnvironment(page, "No environment");

  const error = await refused(page, "api/pets.http", "List pets", "local");

  expect(error.code).toBe("wrong-environment");
  expect(error.message).toContain('No environment is selected in HttpDesk, not "local", so nothing was sent.');
  expect(await sentRequests(page)).toEqual([]);
});

test("a second send of a request that is already sending is refused, and the first carries on", async ({ page }) => {
  await openApp(page, "?download=slow");

  const first = sent(page, "api/pets.http", "List pets");
  await expect(page.locator("button.send.cancel")).toBeVisible();

  expect(await refused(page, "api/pets.http", "List pets")).toEqual({
    code: "already-sending",
    message: "List pets is already being sent. Wait for that send to finish.",
  });

  expect(await first).toBe(200);
  expect(await sentRequests(page)).toHaveLength(1);
});

test("a send behind a Request variable whose request hasn't been sent is refused, naming the request to send first", async ({ page }) => {
  await openApp(page, "?chain=1");

  const error = await refused(page, "api/pets.http", "Get pet image");

  expect(error).toEqual({
    code: "blocked",
    message:
      "Request not sent in this Session: This request reads the latest exchange of `createPet`, which hasn't been sent in this Session. Send `createPet` first.",
  });
  expect(await sentRequests(page)).toEqual([]);
  // The window says the same in the request's tab.
  await expect(activeTab(page)).toContainText("Get pet image");
  await expect(page.getByText("Request not sent in this Session")).toBeVisible();

  // Sent first, as the reason says, it unblocks the send.
  expect(await sent(page, "api/pets.http", "createPet")).toBe(201);
  expect(await sent(page, "api/pets.http", "Get pet image")).toBe(200);
});

test("a body file that isn't there blocks the send, with the reason", async ({ page }) => {
  await openApp(page, "?sendError=file");

  expect(await refused(page, "api/pets.http", "Create pet")).toEqual({
    code: "blocked",
    message: "Couldn't read a file: Could not read file /demo/api/missing.json: No such file or directory (os error 2)",
  });
});

test("a pre-request script that fails blocks the send, with the reason", async ({ page }) => {
  await openApp(page, "?trusted=1&scriptFiles=1");

  // Create pet's pre-request script file doesn't exist: nothing goes out.
  const error = await refused(page, "api/pets.http", "Create pet");

  expect(error.code).toBe("blocked");
  expect(error.message).toMatch(/^Pre-request script failed: .*Nothing was sent\./);
  // The window shows the same failure.
  await expect(page.getByText("Pre-request script failed")).toBeVisible();
});

test("a send that went out and got no response is a failed send, not a blocked one", async ({ page }) => {
  await openApp(page, "?sendError=refused");

  expect((await refused(page, "api/pets.http", "List pets")).code).toBe("send-failed");
});
