// #389 (ADR-0016): `httpdesk runner` reads the current Run, whoever started it, and
// sends, opens and changes nothing. Its rows are `run`'s, each saying which Terminal
// started the Run (none for the user's own). A Run still going (asking its questions
// or sending) is answered at once with what it waits on; with `wait` the reply comes
// once the Run ends, and letting go of it cancels nothing. With no Run since the
// workspace opened it is refused as not sent yet. Like the other read commands it is
// answered while a Terminal send's dialog is open.
import { expect, test, type Page } from "@playwright/test";
import {
  dialog,
  forwarded,
  letGoOfTerminalCommand,
  menuClick,
  mockState,
  openApp,
  sendCommand,
  sentRequests,
  terminalCommand,
  terminalReply,
  treeItem,
  treeMenu,
  type ForwardedCommand,
} from "./helpers";
import { startTerminals } from "./terminalTabs";

const runner = (page: Page) => page.getByRole("region", { name: "Runner" });
const row = (page: Page, name: string) => runner(page).getByRole("listitem").filter({ hasText: name });
const state = (page: Page, name: string, label: string) => row(page, name).getByRole("img", { name: label, exact: true });

/** `httpdesk run <target>…` from Terminal 1, each target a file or `file#request` of the mock's /demo workspace. */
function runCommand(targets: string[]): ForwardedCommand {
  return forwarded("run", {
    targets: targets.map((t) => {
      const [path, request] = t.split("#");
      return request === undefined ? { path: `/demo/${path}` } : { file: `/demo/${path}`, request };
    }),
  });
}

/** `httpdesk runner [--wait <wait>]` from Terminal `terminal`. */
const runnerCommand = (more: { wait?: number; terminal?: number } = {}) => forwarded("runner", more.wait === undefined ? {} : { wait: more.wait }, more.terminal ?? 2);

/** Sets the workspace's delay between a Run's requests, in the Runner panel. */
async function delayBetweenRequests(page: Page, ms: number) {
  await menuClick(page, "toggle-runner");
  const delay = runner(page).getByRole("textbox", { name: "Delay between requests" });
  await delay.fill(String(ms));
  await delay.press("Enter");
  await expect.poll(async () => (await mockState(page, "settings")).runnerOptions).toEqual({ "/demo": { delayMs: ms, stopOnFailure: false } });
}

const environments = (page: Page) => dialog(page, "Environments");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await environments(page).getByRole("checkbox", { name: "Production" }).click();
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}

const passed = (name: string, status: number, terminal: string | null) => ({
  file: "/demo/api/pets.http",
  name,
  state: "passed",
  status,
  timeMs: expect.any(Number),
  tests: { passed: 0, failed: 0 },
  error: null,
  terminal,
});

test("with no Run since the workspace opened, runner is refused as not sent yet", async ({ page }) => {
  await openApp(page);

  expect(await terminalCommand(page, runnerCommand())).toEqual({
    error: { code: "not-sent-yet", message: "There has been no Run since HttpDesk opened this workspace: `httpdesk run` starts one." },
  });
});

test("after a Terminal run, runner answers with its rows, each naming the Terminal that started it, from any Terminal", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await terminalCommand(page, runCommand(["api/pets.http#List pets", "api/pets.http#Create pet"]));

  expect(await terminalCommand(page, runnerCommand())).toEqual({
    result: { rows: [passed("List pets", 200, "Terminal 1"), passed("Create pet", 201, "Terminal 1")], stopped: false },
  });
  // It only reads: nothing more was sent.
  expect(await sentRequests(page)).toHaveLength(2);
});

test("runner reports a Run the user started, saying no Terminal started it, and a stopped one as stopped", async ({ page }) => {
  await openApp(page, "?download=slow");
  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Run file");
  await expect(state(page, "List pets", "Sending…")).toBeVisible();
  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runner(page)).toContainText("Run stopped");

  const reply = (await terminalCommand(page, runnerCommand())) as { result: { rows: { state: string; terminal: string | null }[]; stopped: boolean } };
  expect(reply.result.stopped).toBe(true);
  expect(reply.result.rows.map((r) => [r.state, r.terminal])).toEqual([
    ["cancelled", null],
    ["not-run", null],
    ["not-run", null],
  ]);
});

test("while a Run is sending, runner answers at once with the rows so far; with wait it answers once the Run ends", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await delayBetweenRequests(page, 1000);
  const run = terminalCommand(page, runCommand(["api/pets.http"]));
  await expect(state(page, "List pets", "Passed")).toBeVisible();

  expect(await terminalCommand(page, runnerCommand())).toEqual({
    pending: {
      reason: "requests-to-send",
      message: "The Run has 2 of its 3 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.",
      result: { rows: [passed("List pets", 200, "Terminal 1")], stopped: false },
    },
  });

  const waited = await terminalCommand(page, runnerCommand({ wait: 30 }));
  expect(waited).toEqual({
    result: {
      rows: [passed("List pets", 200, "Terminal 1"), passed("Create pet", 201, "Terminal 1"), expect.objectContaining({ name: "Get pet image", state: "passed" })],
      stopped: false,
    },
  });
  expect(await run).toMatchObject({ result: { stopped: false } });
});

test("runner --wait let go of before the Run ends says what it waits on again, and the Run carries on", async ({ page }) => {
  await openApp(page);
  await delayBetweenRequests(page, 1500);
  const run = terminalCommand(page, runCommand(["api/pets.http"]));
  await expect(state(page, "List pets", "Passed")).toBeVisible();

  const command = runnerCommand({ wait: 30 });
  const waiting = terminalCommand(page, command);
  await letGoOfTerminalCommand(page, command.id);

  expect(await waiting).toMatchObject({ pending: { reason: "requests-to-send", result: { rows: [{ name: "List pets" }], stopped: false } } });
  await expect(runner(page)).toContainText("Run: 3 passed", { timeout: 10_000 });
  expect(await run).toMatchObject({ result: { stopped: false } });
  expect(await sentRequests(page)).toHaveLength(3);
});

test("runner answers while a Run's or a Terminal send's dialog is open, saying what the Run waits on", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 2);
  const production = dialog(page, "Run against production?");

  const run = terminalCommand(page, runCommand(["api/pets.http"]));
  await expect(production).toBeVisible();
  expect(await terminalCommand(page, runnerCommand())).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "production-confirmation",
      message:
        "HttpDesk is waiting for the user to answer the Production confirmation for the Run. The Run carries on in the window, where the user can let it start or cancel it.",
    },
  });
  await production.getByRole("button", { name: "Run" }).click();
  await run;

  // A Terminal send's Production confirmation is open: runner still reads the last Run.
  const send = terminalReply(page, sendCommand("api/pets.http", "Create pet", { terminal: 1 }));
  await expect(dialog(page, "Send to production?")).toBeVisible();
  expect(await terminalCommand(page, runnerCommand())).toMatchObject({ result: { rows: [{ name: "List pets" }, { name: "Create pet" }, { name: "Get pet image" }], stopped: false } });
  await dialog(page, "Send to production?").getByRole("button", { name: "Cancel" }).click();
  await send;
});

test("runner answers while the user's own Run asks its questions, saying which dialog it waits on", async ({ page }) => {
  await openApp(page);
  await localIsProduction(page);
  const production = dialog(page, "Run against production?");

  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Run file");
  await expect(production).toBeVisible();
  expect(await terminalCommand(page, runnerCommand())).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "production-confirmation",
      message:
        "HttpDesk is waiting for the user to answer the Production confirmation for the Run. The Run carries on in the window, where the user can let it start or cancel it.",
    },
  });
  await production.getByRole("button", { name: "Cancel" }).click();
});
