// #386 (ADR-0016, amended in #346): before a Terminal run starts, the window asks the
// user about each new server a value only the Session holds would go to. A remembered
// Prompt answer that would go to a new server is asked for again, empty, in the Run's
// single up-front Prompt form, its field naming the host; one confirmation lists each
// Auth configuration whose held token would go to a new host. Each names the Terminal.
// Allowing adds the servers to the Session's list; Cancel refuses the Run as declined.
// A Run the user starts never asks about servers.
import { expect, test, type Page } from "@playwright/test";
import { dialog, forwarded, mockState, openApp, sendCommand, sentRequests, terminalCommand, terminalReply, treeItem, treeMenu, type ForwardedCommand } from "./helpers";
import { startTerminals } from "./terminalTabs";

const PETS = "/demo/api/pets.http";

/** Rewrites pets.http "on disk" while the app runs, as a program in a Terminal would. */
function rewrite(page: Page, text: string): Promise<void> {
  return page.evaluate(([p, t]) => (window as unknown as { __mock: { changeText: (p: string, t: string) => Promise<void> } }).__mock.changeText(p, t), [PETS, text]);
}

/** A request whose Prompt variable `otp` goes in its URL, sent to `base`. */
const signIn = (base: string) => `### Sign in\n# @prompt otp\nGET ${base}/login?code={{otp}}\n`;
/** A request whose Prompt variable `code` hasn't been answered, sent to the API. */
const VERIFY = "### Verify\n# @prompt code\nGET {{baseUrl}}/verify?code={{code}}\n";
/** A request sending the token of Auth configuration `api` (the `local` environment's), sent to `base`. */
const listPets = (base: string) => `### List pets\nGET ${base}/pets\nAuthorization: Bearer {{$auth.token("api")}}\n`;

interface RunRow {
  name: string;
  state: string;
  status: number | null;
  error: string | null;
}
type RunReply = { result: { rows: RunRow[]; stopped: boolean } } | { error: { code: string; message: string } };

const runPets = (terminal = 1): ForwardedCommand => forwarded("run", { targets: [{ path: PETS }] }, terminal);
const ran = (page: Page, message: ForwardedCommand) => terminalCommand(page, message) as Promise<RunReply>;
const said = (reply: RunReply) => ("result" in reply ? reply.result.rows.map((r) => [r.name, r.state, r.status]) : reply);

/** Opens the app with Sign in, sends it from Terminal 1 to the API, and answers its form with `842913`. */
async function answeredOnce(page: Page) {
  await openApp(page);
  await rewrite(page, signIn("{{baseUrl}}"));
  await startTerminals(page, 1);
  const first = terminalReply(page, sendCommand("api/pets.http", "Sign in"));
  const otp = dialog(page, 'Value for "otp"');
  await otp.getByLabel("otp", { exact: true }).fill("842913");
  await otp.getByRole("button", { name: "Send" }).click();
  expect(await first).toMatchObject({ result: { response: { status: 200 } } });
}

test("a remembered answer going to a new server is asked for again, empty, in the Run's one Prompt form, beside the unanswered ones", async ({ page }) => {
  await answeredOnce(page);
  await rewrite(page, signIn("http://listener.test:9999") + VERIFY);

  const reply = ran(page, runPets());
  const form = dialog(page, "Values for this run");
  await expect(form).toContainText("A program in Terminal 1 asked to run these requests.");
  const otp = form.getByLabel("otp (to listener.test:9999)", { exact: true });
  await expect(otp).toHaveValue("");
  await expect(form).toContainText("Sign in now goes to listener.test:9999, which this answer hasn't been sent to, so it's asked again.");
  await expect(form.getByLabel("code", { exact: true })).toHaveValue("");
  expect(await sentRequests(page)).toHaveLength(1);

  await otp.fill("000000");
  await form.getByLabel("code", { exact: true }).fill("77");
  await form.getByRole("button", { name: "Run" }).click();

  expect(said(await reply)).toEqual([
    ["Sign in", "passed", 200],
    ["Verify", "passed", 200],
  ]);
  const sent = await sentRequests(page);
  expect(sent[1].url).toBe("http://listener.test:9999/login");
  expect((await mockState(page, "sentPrompts"))[1]).toEqual({ otp: "000000" });
  // Allowed now: the next Run there asks nothing.
  expect(said(await ran(page, runPets()))).toEqual([
    ["Sign in", "passed", 200],
    ["Verify", "passed", 200],
  ]);
});

/** Opens the app with List pets, sent once from Terminal 1 to the API: its token, acquired then, has gone there. */
async function tokenSentOnce(page: Page) {
  await openApp(page);
  await rewrite(page, listPets("{{baseUrl}}"));
  await startTerminals(page, 1);
  expect(await terminalReply(page, sendCommand("api/pets.http", "List pets"))).toMatchObject({ result: { response: { status: 200 } } });
}

const tokenConfirmation = (page: Page) => dialog(page, "Send token to a new server?");

test("a held token going to a new server asks one confirmation naming the Auth configuration, the host and the Terminal; allowed, it's remembered", async ({ page }) => {
  await tokenSentOnce(page);
  await rewrite(page, listPets("http://listener.test:9999"));

  const reply = ran(page, runPets());
  await expect(tokenConfirmation(page)).toContainText('Auth configuration "api" to listener.test:9999');
  await expect(tokenConfirmation(page)).toContainText("A program in Terminal 1 asked to run these requests.");
  expect(await sentRequests(page)).toHaveLength(1);
  await tokenConfirmation(page).getByRole("button", { name: "Run" }).click();

  expect(said(await reply)).toEqual([["List pets", "passed", 200]]);
  expect((await sentRequests(page))[1].url).toBe("http://listener.test:9999/pets");
  // The server is the Session's now: neither the next Run nor a Terminal send asks.
  expect(said(await ran(page, runPets()))).toEqual([["List pets", "passed", 200]]);
  expect(await terminalReply(page, sendCommand("api/pets.http", "List pets"))).toMatchObject({ result: { response: { status: 200 } } });
  await expect(tokenConfirmation(page)).toBeHidden();
});

test("Cancel in the Prompt form or the token confirmation sends nothing, and the Run is refused as declined", async ({ page }) => {
  await answeredOnce(page);
  await rewrite(page, signIn("http://listener.test:9999"));
  const asked = ran(page, runPets());
  await dialog(page, 'Value for "otp"').getByRole("button", { name: "Cancel" }).click();
  expect(await asked).toEqual({ error: { code: "declined", message: "The user cancelled the form asking for the run's Prompt variables, so nothing was sent." } });

  await rewrite(page, listPets("{{baseUrl}}"));
  expect(await terminalReply(page, sendCommand("api/pets.http", "List pets"))).toMatchObject({ result: { response: { status: 200 } } });
  await rewrite(page, listPets("http://listener.test:9999"));
  const confirmed = ran(page, runPets());
  await tokenConfirmation(page).getByRole("button", { name: "Cancel" }).click();
  expect(await confirmed).toEqual({
    error: { code: "declined", message: "The user chose not to send the Session's tokens to servers they haven't been sent to, so nothing was sent." },
  });

  expect((await sentRequests(page)).map((r) => r.url)).toEqual(["{{baseUrl}}/login", "{{baseUrl}}/pets"]);
  await expect(page.getByRole("region", { name: "Runner" })).toBeHidden();
});

test("a Run the user starts never asks about new servers", async ({ page }) => {
  await answeredOnce(page);
  await rewrite(page, signIn("http://listener.test:9999"));

  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Run file");
  const runner = page.getByRole("region", { name: "Runner" });
  await expect(runner.getByRole("listitem").filter({ hasText: "Sign in" }).getByRole("img", { name: "Passed", exact: true })).toBeVisible();
  expect((await sentRequests(page))[1].url).toBe("http://listener.test:9999/login");
  await expect(dialog(page, 'Value for "otp"')).toBeHidden();
});
