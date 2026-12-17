// #388 (ADR-0016): a Pending run. When the program that ran `httpdesk run --wait`
// stops waiting before the Run finished, the shell asks the page what the Run waits
// on (`terminal-command-let-go`), and the page's pending reply is the program's
// answer: the dialog the user hasn't answered, or the requests still to send, with
// the rows so far. Nothing is cancelled: an up-front dialog stays up with what the
// user typed, and the Run carries on in the Runner panel, the user's to let finish
// or stop, even after its Terminal has closed. (As for a Pending send:
// terminal-pending.spec.ts.)
import { expect, test, type Page } from "@playwright/test";
import { dialog, forwarded, letGoOfTerminalCommand, menuClick, mockState, openApp, sentRequests, terminalCommand, type ForwardedCommand } from "./helpers";
import { startTerminals, tabs } from "./terminalTabs";

const runner = (page: Page) => page.getByRole("region", { name: "Runner" });
const row = (page: Page, name: string) => runner(page).getByRole("listitem").filter({ hasText: name });
const state = (page: Page, name: string, label: string) => row(page, name).getByRole("img", { name: label, exact: true });

/** `httpdesk run --wait 30 <target>…` from Terminal 1, each target a file or `file#request` of the mock's /demo workspace. */
function runCommand(targets: string[]): ForwardedCommand {
  return forwarded("run", {
    targets: targets.map((t) => {
      const [path, request] = t.split("#");
      return request === undefined ? { path: `/demo/${path}` } : { file: `/demo/${path}`, request };
    }),
    wait: 30,
  });
}

/** Runs `message` and lets go of it once `ready` resolves, as the shell does when `--wait` runs out. Resolves with the reply. */
async function letGoOnce(page: Page, message: ForwardedCommand, ready: () => Promise<void>): Promise<unknown> {
  const reply = terminalCommand(page, message);
  await ready();
  await letGoOfTerminalCommand(page, message.id);
  return reply;
}

const environments = (page: Page) => dialog(page, "Environments");
/** Marks the selected environment (`local`) a Production environment. */
async function localIsProduction(page: Page) {
  await page.getByRole("button", { name: "Manage environments" }).click();
  await environments(page).getByRole("checkbox", { name: "Production" }).click();
  await environments(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(environments(page)).toBeHidden();
}
const production = (page: Page) => dialog(page, "Run against production?");

/** Sets the workspace's delay between a Run's requests, in the Runner panel. */
async function delayBetweenRequests(page: Page, ms: number) {
  await menuClick(page, "toggle-runner");
  const delay = runner(page).getByRole("textbox", {
    name: "Delay between requests",
  });
  await delay.fill(String(ms));
  await delay.press("Enter");
  await expect.poll(async () => (await mockState(page, "settings")).runnerOptions).toEqual({ "/demo": { delayMs: ms, stopOnFailure: false } });
}

test("let go of while its Production confirmation is open, a Terminal run says so and the confirmation stays; answering it runs the Run in the window", async ({
  page,
}) => {
  await openApp(page);
  await localIsProduction(page);
  await startTerminals(page, 1);

  const reply = await letGoOnce(page, runCommand(["api/pets.http"]), () => expect(production(page)).toBeVisible());

  expect(reply).toEqual({
    pending: {
      reason: "waiting-for-user",
      dialog: "production-confirmation",
      message:
        "HttpDesk is waiting for the user to answer the Production confirmation for the Run. The Run carries on in the window, where the user can let it start or cancel it.",
    },
  });
  await expect(production(page)).toContainText("A program in Terminal 1 asked to run these requests.");
  expect(await sentRequests(page)).toEqual([]);

  await production(page).getByRole("button", { name: "Run" }).click();
  await expect(runner(page)).toContainText("Run: 3 passed");
  expect(await sentRequests(page)).toHaveLength(3);
});

test("let go of while its Prompt form is open, a Terminal run says so and the form keeps what the user typed", async ({ page }) => {
  await openApp(page, "?prompts=otp");
  const form = dialog(page, 'Value for "otp"');

  const reply = await letGoOnce(page, runCommand(["api/pets.http#List pets"]), async () => {
    await form.getByLabel("otp", { exact: true }).fill("842913");
  });

  expect(reply).toMatchObject({
    pending: { reason: "waiting-for-user", dialog: "prompt-form" },
  });
  await expect(form.getByLabel("otp", { exact: true })).toHaveValue("842913");
  expect(await sentRequests(page)).toEqual([]);

  await form.getByRole("button", { name: "Run" }).click();
  await expect(state(page, "List pets", "Passed")).toBeVisible();
});

test("let go of mid-Run, a Terminal run answers with the rows so far and the requests still to send, and the Run finishes in the window", async ({ page }) => {
  await openApp(page);
  await delayBetweenRequests(page, 1500);

  const reply = await letGoOnce(page, runCommand(["api/pets.http"]), () => expect(state(page, "List pets", "Passed")).toBeVisible());

  expect(reply).toEqual({
    pending: {
      reason: "requests-to-send",
      message: "The Run has 2 of its 3 requests still to send. It carries on in the window's Runner panel, where the user can let it finish or stop it.",
      result: {
        rows: [
          {
            file: "/demo/api/pets.http",
            name: "List pets",
            state: "passed",
            status: 200,
            timeMs: expect.any(Number),
            tests: { passed: 0, failed: 0 },
            error: null,
          },
        ],
        stopped: false,
      },
    },
  });
  await expect(runner(page)).toContainText("Run: 3 passed", {
    timeout: 10_000,
  });
  expect(await sentRequests(page)).toHaveLength(3);
});

test("a Pending run outlives its Terminal, and Stop in the Runner panel stops it", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);
  await delayBetweenRequests(page, 1500);

  await letGoOnce(page, runCommand(["api/pets.http"]), () => expect(state(page, "List pets", "Passed")).toBeVisible());
  // The Terminal closes (its program exits and its shell with it): the Run carries on.
  await page.evaluate(() =>
    (
      window as unknown as {
        __mock: { terminalExit: (id: number, code: number | null) => void };
      }
    ).__mock.terminalExit(1, 0),
  );
  await expect(tabs(page)).toHaveCount(0);
  await expect(state(page, "Create pet", "Passed")).toBeVisible({
    timeout: 10_000,
  });

  await runner(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(runner(page)).toContainText("Run stopped");
  await expect(state(page, "Get pet image", "Didn't run")).toBeVisible();
  expect(await sentRequests(page)).toHaveLength(2);
});

test("a Terminal run that finishes within its wait answers with its rows, and letting go of it afterwards says nothing more", async ({ page }) => {
  await openApp(page);

  const message = runCommand(["api/pets.http"]);
  expect(await terminalCommand(page, message)).toMatchObject({
    result: {
      rows: [{ state: "passed" }, { state: "passed" }, { state: "passed" }],
      stopped: false,
    },
  });

  await letGoOfTerminalCommand(page, message.id);
  await page.waitForTimeout(200);
  await expect(runner(page)).toContainText("Run: 3 passed");
  expect(await sentRequests(page)).toHaveLength(3);
});
