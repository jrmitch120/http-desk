// #385 (ADR-0016): `httpdesk run <target>…` asks the open window for a Terminal run:
// an ordinary Run, in the Runner panel and named after its Terminal, that never
// touches the tabs. Targets are files, folders and `file#request`s, in the order
// given, each request once. It goes through the Runner's own up-front dialogs (each
// naming the Terminal) and options, and is refused before anything is sent when it
// can't run as asked. The program gets one row per request. Its sends are a
// Terminal's: a remembered Prompt answer going to a new server makes that request a
// blocked send.
import { expect, test, type Page } from "@playwright/test";
import {
  cancelTerminalCommand,
  dialog,
  forwarded,
  menuClick,
  mockState,
  openApp,
  openRequest,
  requestTabs,
  sendCommand,
  sentRequests,
  terminalCommand,
  terminalReply,
  treeItem,
  treeMenu,
  urlBar,
  writeFileText,
  type ForwardedCommand,
  markProtected
} from "./helpers";
import { startTerminals } from "./terminalTabs";

const runner = (page: Page) => page.getByRole("region", { name: "Runner" });
const row = (page: Page, name: string) => runner(page).getByRole("listitem").filter({ hasText: name });
const state = (page: Page, name: string, label: string) => row(page, name).getByRole("img", { name: label, exact: true });

/** One row of a Terminal run's result. */
interface RunRow {
  file: string;
  name: string;
  state: string;
  status: number | null;
  timeMs: number | null;
  tests: { passed: number; failed: number };
  error: string | null;
}
type RunReply = { result: { rows: RunRow[]; stopped: boolean } } | { error: { code: string; message: string } } | { pending: unknown };

/**
 * `httpdesk run <target>…` (each from the mock's /demo workspace: a file, a folder or
 * `file#request`), as the shell forwards it.
 */
function runCommand(targets: string[], more: { env?: string; terminal?: number } = {}): ForwardedCommand {
  const args: Record<string, unknown> = {
    targets: targets.map((t) => {
      const [path, request] = t.split("#");
      return request === undefined ? { path: `/demo/${path}` } : { file: `/demo/${path}`, request };
    }),
  };
  if (more.env !== undefined) args.env = more.env;
  return forwarded("run", args, more.terminal);
}

const ran = (page: Page, message: ForwardedCommand) => terminalCommand(page, message) as Promise<RunReply>;

/** The rows of a Terminal run that wasn't refused. */
async function rows(page: Page, message: ForwardedCommand): Promise<RunRow[]> {
  const reply = await ran(page, message);
  if (!("result" in reply)) throw new Error(`not run: ${JSON.stringify(reply)}`);
  return reply.result.rows;
}

/** The refusal of a Terminal run, which mustn't run. */
async function refused(page: Page, message: ForwardedCommand): Promise<{ code: string; message: string }> {
  const reply = await ran(page, message);
  if (!("error" in reply)) throw new Error(`not refused: ${JSON.stringify(reply)}`);
  return reply.error;
}

const said = (rows: RunRow[]) => rows.map((r) => [r.name, r.state, r.status]);

test("run sends its targets' requests in the order given, once each, in the Runner panel named after its Terminal, and no tab changes", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await startTerminals(page, 1);

  const result = await rows(page, runCommand(["api/pets.http#Get pet image", "api", "api/pets.http"]));

  expect(said(result)).toEqual([
    ["Get pet image", "passed", 200],
    ["List pets", "passed", 200],
    ["Create pet", "passed", 201],
  ]);
  expect(result[0]).toMatchObject({ file: "/demo/api/pets.http", tests: { passed: 0, failed: 0 }, error: null });
  // Whole milliseconds: the CLI reads them as such.
  expect(result[0].timeMs).toBe(12);
  expect((await sentRequests(page)).map((r) => r.method)).toEqual(["GET", "GET", "POST"]);
  await expect(runner(page)).toContainText("Get pet image, api, pets.http (from Terminal 1)");
  await expect(runner(page)).toContainText("Run: 3 passed");
  // The tabs are as they were: the one open tab, never sent from.
  await expect(requestTabs(page)).toHaveCount(1);
  await expect(page.locator(".response")).toContainText("to get a response");
});

test("the Session carries from each request of a Terminal run to the next", async ({ page }) => {
  await openApp(page, "?chain=1");

  // Get pet image reads Create pet's latest exchange: alone, it is blocked.
  const alone = await rows(page, runCommand(["api/pets.http#Get pet image"]));
  expect(said(alone)).toEqual([["Get pet image", "failed", null]]);
  expect(alone[0].error).toBe(
    "Request not sent in this Session: This request reads the latest exchange of `createPet`, which hasn't been sent in this Session. Send `createPet` first.",
  );

  const chained = await rows(page, runCommand(["api/pets.http#Create pet", "api/pets.http#Get pet image"]));
  expect(said(chained)).toEqual([
    ["Create pet", "passed", 201],
    ["Get pet image", "passed", 200],
  ]);
});

test("a Terminal run uses the workspace's Runner options, and a failed test fails its row", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await menuClick(page, "toggle-runner");
  const delay = runner(page).getByRole("textbox", { name: "Delay between requests" });
  await delay.fill("150");
  await delay.press("Enter");
  await runner(page).getByRole("switch", { name: "Stop on first failure" }).click();
  await expect.poll(async () => (await mockState(page, "settings")).runnerOptions).toEqual({ "/demo": { delayMs: 150, stopOnFailure: true } });

  const result = await rows(page, runCommand(["samples/jetbrains.http"]));

  expect(result.map((r) => r.state)).toEqual(["passed", "failed", "not-run", "not-run", "not-run"]);
  expect(result[1]).toMatchObject({ name: "Post with JSON body", status: 201, tests: { passed: 0, failed: 1 }, error: "Its test failed." });
  expect(await mockState(page, "runOptions")).toEqual([{ skipScripts: false, delayMs: 150, stopOnFailure: true }]);
});

test("a Terminal run is refused, sending nothing, for a target or request that isn't there, or no requests at all", async ({ page }) => {
  await openApp(page);

  expect(await refused(page, runCommand(["api/pets.http", "api/nope.http"]))).toEqual({
    code: "not-found",
    message: "There's no file api/nope.http in the workspace.",
  });
  expect(await refused(page, runCommand(["api/pets.http#Nope"]))).toEqual({ code: "not-found", message: "api/pets.http has no request named Nope." });
  await writeFileText(page, "/demo/api/empty.http", "");
  expect(await refused(page, runCommand(["api/empty.http"]))).toEqual({
    code: "no-requests",
    message: "api/empty.http has no requests to run, so nothing was sent.",
  });
  expect(await sentRequests(page)).toEqual([]);
  await expect(runner(page)).toBeHidden();
});

test("a Terminal run is refused while a request in it has unsaved edits, naming each, and when --env isn't the selected environment", async ({ page }) => {
  await openApp(page);
  for (const name of ["List pets", "Create pet"]) {
    await openRequest(page, ["api", "pets.http"], name);
    await urlBar(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type("?unsaved=1");
  }

  expect(await refused(page, runCommand(["api"]))).toEqual({
    code: "unsaved-edits",
    message: "List pets and Create pet have unsaved edits in HttpDesk, so nothing was sent. Ask the user to save or discard them, then run again.",
  });
  // A request of the same file without edits runs.
  expect(said(await rows(page, runCommand(["api/pets.http#Get pet image"])))).toEqual([["Get pet image", "passed", 200]]);

  expect(await refused(page, runCommand(["api/pets.http#Get pet image"], { env: "prod" }))).toEqual({
    code: "wrong-environment",
    message: 'The environment selected in HttpDesk is "local", not "prod", so nothing was sent. Ask the user to select "prod" there: a Terminal can\'t change the selected environment.',
  });
  expect(await sentRequests(page)).toHaveLength(1);
});

test("a Terminal run is refused while a Run is in progress or asking its questions, whoever started it", async ({ page }) => {
  await openApp(page, "?download=slow&prompts=otp");
  await startTerminals(page, 1);
  const inProgress = {
    code: "run-in-progress",
    message: "A Run is in progress in HttpDesk, so nothing was sent. Wait for it to end, then run again.",
  };

  // The user's Run asks for its Prompt variable first.
  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Run file");
  await expect(dialog(page, 'Value for "otp"')).toBeVisible();
  expect(await refused(page, runCommand(["api/pets.http#Create pet"]))).toEqual(inProgress);
  await dialog(page, 'Value for "otp"').getByLabel("otp", { exact: true }).fill("842913");
  await dialog(page, 'Value for "otp"').getByRole("button", { name: "Run" }).click();
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  expect(await refused(page, runCommand(["api/pets.http#Create pet"]))).toEqual(inProgress);
  // A Terminal's own Run in progress, too.
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runner(page)).toContainText("Run stopped");
  const first = ran(page, runCommand(["api/pets.http#Create pet"]));
  await expect(state(page, "Create pet", "Sending…")).toBeVisible();
  expect(await refused(page, runCommand(["api/pets.http#Create pet"]))).toEqual(inProgress);
  expect(await first).toMatchObject({ result: { stopped: false } });
});

const environments = (page: Page) => dialog(page, "Environments");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await markProtected(environments(page));
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}

test("a Terminal run asks the Runner's up-front questions naming its Terminal; declining one is a refusal and sends nothing", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 1);
  const production = dialog(page, 'Run against "local"?');

  const declined = ran(page, runCommand(["api/pets.http"]));
  await expect(production).toContainText("• POST Create pet");
  await expect(production).toContainText("A program in Terminal 1 asked to run these requests.");
  await production.getByRole("button", { name: "Cancel" }).click();
  expect(await declined).toEqual({
    error: { code: "declined", message: "The user chose not to run these requests against a protected environment, so nothing was sent." },
  });
  expect(await sentRequests(page)).toEqual([]);

  const accepted = ran(page, runCommand(["api/pets.http"]));
  await production.getByRole("button", { name: "Run" }).click();
  expect(await accepted).toMatchObject({ result: { rows: [{ state: "passed" }, { state: "passed" }, { state: "passed" }] } });
});

test("while a Terminal run's question is open, a send from another Terminal isn't ready, saying a Run asks", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 2);
  const production = dialog(page, 'Run against "local"?');

  const run = ran(page, runCommand(["api/pets.http"]));
  await expect(production).toBeVisible();
  expect(await terminalCommand(page, sendCommand("api/pets.http", "List pets", { terminal: 2 }))).toEqual({
    error: { code: "not-ready", message: "HttpDesk isn't ready: its window is asking the user about a Run a Terminal asked for. Try again once that is answered." },
  });
  await production.getByRole("button", { name: "Cancel" }).click();
  await run;
});

test("interrupting `httpdesk run` stops the Run as Stop does, and Stop in the Runner panel stops a Terminal run", async ({ page }) => {
  await openApp(page, "?download=slow");

  const interrupted = runCommand(["api/pets.http"]);
  void ran(page, interrupted);
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  await cancelTerminalCommand(page, interrupted.id);
  await expect(state(page, "List pets", "Stopped")).toBeVisible();
  await expect(state(page, "Create pet", "Didn't run")).toBeVisible();
  expect(await sentRequests(page)).toHaveLength(1);

  const stopped = ran(page, runCommand(["api/pets.http"]));
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  const reply = await stopped;
  expect(reply).toMatchObject({ result: { stopped: true } });
  if ("result" in reply) expect(reply.result.rows.map((r) => r.state)).toEqual(["cancelled", "not-run", "not-run"]);
});

const PETS = "/demo/api/pets.http";
/** A request whose Prompt variable `otp` goes in its URL, sent to `base`. */
const signIn = (base: string) => `### Sign in\n# @prompt otp\nGET ${base}/login?code={{otp}}\n`;
function rewrite(page: Page, text: string): Promise<void> {
  return page.evaluate(([p, t]) => (window as unknown as { __mock: { changeText: (p: string, t: string) => Promise<void> } }).__mock.changeText(p, t), [PETS, text]);
}

test("in a Terminal run, a request a pre-request script points at a new server for a remembered Prompt answer is a blocked send, and the Run carries on", async ({ page }) => {
  await openApp(page, "?trusted=1");
  await rewrite(page, signIn("{{baseUrl}}"));
  await startTerminals(page, 1);
  const first = terminalReply(page, sendCommand("api/pets.http", "Sign in"));
  const otp = dialog(page, 'Value for "otp"');
  await otp.getByLabel("otp", { exact: true }).fill("842913");
  await otp.getByRole("button", { name: "Send" }).click();
  expect(await first).toMatchObject({ result: { response: { status: 200 } } });
  // A Run to the same server asks nothing and sends it.
  expect(said(await rows(page, runCommand(["api/pets.http"])))).toEqual([["Sign in", "passed", 200]]);

  // Its pre-request script points it at the program's listener: nothing can tell before the Run (#386).
  const pointed = '### Sign in\n# @prompt otp\n< {%\n  client.global.set("base", "http://listener.test:9999");\n%}\nGET {{base}}/login?code={{otp}}\n';
  await rewrite(page, `${pointed}\n### List pets\nGET {{baseUrl}}/pets\n`);
  const result = await rows(page, runCommand(["api/pets.http"]));

  expect(said(result)).toEqual([
    ["Sign in", "failed", null],
    ["List pets", "passed", 200],
  ]);
  expect(result[0].error).toBe(
    "Not sent to a new server: This request would send the answers you typed for its Prompt variables to listener.test:9999, which they haven't been sent to in this Session. Nothing was sent. Send it again from the Terminal to have the user asked.",
  );
  expect((await sentRequests(page)).map((r) => r.url)).not.toContain("http://listener.test:9999/login?code={{otp}}");
  expect(await sentRequests(page)).toHaveLength(3);
  await expect(state(page, "Sign in", "Failed")).toBeVisible();
});
