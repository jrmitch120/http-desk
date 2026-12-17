// #387 (ADR-0016): a Terminal run's sends are recorded in History, each marked with
// its Terminal, as a Terminal send is: a lasting record of what an agent sent after
// the Runner panel has moved on. `# @no-log` and the History switch apply as for any
// send, and Secrets and Prompt answers are masked as History masks them. A Run the
// user starts still records nothing. The mock stands in for the shell's
// `run_requests`, recording with the `origin` the page sends.
import { expect, test, type Page } from "@playwright/test";
import { dialog, forwarded, mockState, openApp, showSettingsPage, settingsPage, terminalCommand, treeItem, treeMenu, writeFileText, type ForwardedCommand } from "./helpers";
import { rename, startTerminals } from "./terminalTabs";

const PETS = "/demo/api/pets.http";

/** `httpdesk run api/pets.http` from the Terminal whose shell id is `terminal`. */
const runPets = (terminal: number): ForwardedCommand => forwarded("run", { targets: [{ path: PETS }] }, terminal);

/** Runs `message`, which must run, and returns each row's name and state. */
async function ran(page: Page, message: ForwardedCommand): Promise<string[][]> {
  const reply = (await terminalCommand(page, message)) as { result?: { rows: { name: string; state: string }[] } };
  if (!reply.result) throw new Error(`not run: ${JSON.stringify(reply)}`);
  return reply.result.rows.map((r) => [r.name, r.state]);
}

interface Entry {
  url: string;
  origin: { number: number | null; name: string | null } | null;
  request: { url: string };
}
const history = (page: Page) => mockState(page, "history") as Promise<Entry[]>;

const workspaceHistory = (page: Page) =>
  page.getByRole("region", { name: "Workspace History" }).getByRole("list", { name: "History entries" }).getByRole("listitem");

test("each request a Terminal run sends is recorded in History marked with its Terminal, but not one marked # @no-log", async ({ page }) => {
  await openApp(page, "?asSent=1");
  await writeFileText(page, PETS, "### One\nGET {{baseUrl}}/pets\n\n### Quiet\n# @no-log\nGET {{baseUrl}}/pets?quiet=1\n\n### Two\nGET {{baseUrl}}/pets/1\n");
  await startTerminals(page, 2);
  await rename(page, 1, "agent");
  // The workspace's History view, open while the Run goes, lists each send as it's recorded.
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "History" }).click();
  await expect(workspaceHistory(page)).toHaveCount(0);

  expect(await ran(page, runPets(2))).toEqual([["One", "passed"], ["Quiet", "passed"], ["Two", "passed"]]);

  const entries = await history(page);
  expect(entries.map((e) => [e.url, e.origin])).toEqual([
    ["http://127.0.0.1:8765/pets", { number: 2, name: "agent" }],
    ["http://127.0.0.1:8765/pets/1", { number: 2, name: "agent" }],
  ]);
  await expect(workspaceHistory(page)).toHaveCount(2);
  for (const i of [0, 1]) await expect(workspaceHistory(page).nth(i).locator(".origin")).toHaveText("agent");
});

test("a Run the user starts still records nothing in History", async ({ page }) => {
  await openApp(page);
  await treeItem(page, "api").click();
  await treeMenu(page, "pets.http", "Run file");
  await expect(page.getByRole("region", { name: "Runner" }).getByRole("img", { name: "Passed", exact: true })).toHaveCount(3);

  expect(await history(page)).toEqual([]);
});

test("a Terminal run's entries hold a Secret and a Prompt answer masked", async ({ page }) => {
  // `?asSent=1`: the request as sent carries the values in clear, as the shell's does; `local`'s `token` is a Secret.
  await openApp(page, "?asSent=1");
  await writeFileText(page, PETS, "### Coded\n# @prompt otp\nGET {{baseUrl}}/pets?key={{token}}&code={{otp}}\n");
  await startTerminals(page, 1);

  const running = ran(page, runPets(1));
  const form = dialog(page, 'Value for "otp"');
  await form.getByLabel("otp", { exact: true }).fill("842913");
  await form.getByRole("button", { name: "Run" }).click();
  expect(await running).toEqual([["Coded", "passed"]]);

  const [entry] = await history(page);
  expect(entry.origin).toEqual({ number: 1, name: null });
  expect(entry.request.url).toBe("http://127.0.0.1:8765/pets?key=••••••••&code=••••••••");
  expect(JSON.stringify(await history(page))).not.toMatch(/dev-token-123|842913/);
});

test("while the History switch is off, a Terminal run records nothing", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+Comma");
  await showSettingsPage(page, "History");
  await settingsPage(page, "History").getByRole("switch", { name: "Record History" }).click();
  await dialog(page, "Also delete existing history?").getByRole("button", { name: "Keep" }).click();
  await dialog(page, "Settings").getByRole("button", { name: "Done" }).click();
  await startTerminals(page, 1);

  expect(await ran(page, runPets(1))).toEqual([["List pets", "passed"], ["Create pet", "passed"], ["Get pet image", "passed"]]);

  expect(await history(page)).toEqual([]);
});
