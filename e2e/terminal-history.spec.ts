// #338 (ADR-0016): a Terminal send is recorded in History like the user's own, marked
// with the Terminal it came from: its Terminal name at the time of the send, else its
// number. The mark shows in the History lists, in an opened entry, and in the
// response view of the live send. The mock stands in for the shell: it records the
// origin the page sends with the entry (`send_request`'s `origin`), and keeps History
// across a reload, as the shell's store does across a restart.
import { expect, test, type Page } from "@playwright/test";
import { mockState, openApp, terminalCommand, treeItem, writeFileText, type ForwardedCommand } from "./helpers";
import { expectTooltip, rename, startTerminals } from "./terminalTabs";

let ids = 300;
/** `httpdesk send api/pets.http#<request>` run in Terminal `terminal`, as the shell forwards it. */
const sendFrom = async (page: Page, terminal: number, request: string) => {
  const message: ForwardedCommand = { id: ++ids, terminal: { id: terminal }, command: "send", args: { file: "/demo/api/pets.http", request, full: false } };
  const reply = (await terminalCommand(page, message)) as { result?: unknown; error?: { code: string; message: string } };
  expect(reply.error).toBeUndefined();
};

const statusbar = (page: Page) => page.locator(".statusbar").first();
const historyButton = (page: Page) => page.getByRole("radiogroup", { name: "Response pane" }).getByRole("radio", { name: "History" });
const entries = (page: Page) => page.getByRole("list", { name: "History entries" }).getByRole("listitem");
/** The mark of a Terminal send: the Terminal's name or number. */
const mark = (within: ReturnType<Page["locator"]>) => within.locator(".origin");

test("a Terminal send is marked with its Terminal's name in the response view, the History list and an opened entry; the user's own send isn't", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 2);
  await rename(page, 1, "agent");

  await sendFrom(page, 2, "List pets");

  await expect(mark(statusbar(page))).toHaveText("agent");
  expect((await mockState(page, "history")).map((e: { origin?: unknown }) => e.origin)).toEqual([{ number: 2, name: "agent" }]);

  // The user sends it again from the same tab: that response and its entry carry no mark.
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await mockState(page, "history")).length).toBe(2);
  await expect(mark(statusbar(page))).toHaveCount(0);

  await historyButton(page).click();
  await expect(entries(page)).toHaveCount(2);
  await expect(mark(entries(page).nth(0))).toHaveCount(0);
  await expect(mark(entries(page).nth(1))).toHaveText("agent");

  await entries(page).nth(1).click();
  const opened = page.getByRole("region", { name: "History entry" });
  await expect(mark(opened)).toHaveText("agent");
});

test("a Terminal with no name marks its sends with its number, kept when it's named later and across a restart", async ({ page }) => {
  await openApp(page);
  await startTerminals(page, 1);

  await sendFrom(page, 1, "List pets");
  await expect(mark(statusbar(page))).toHaveText("Terminal 1");
  // The name it gets afterwards isn't the one it had at the time of the send.
  await rename(page, 0, "later");

  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  // The sidebar's History view lists the workspace's entries, marked too.
  await page.getByRole("radiogroup", { name: "Sidebar" }).getByRole("radio", { name: "History" }).click();
  const workspaceEntries = page.getByRole("region", { name: "Workspace History" }).getByRole("list", { name: "History entries" }).getByRole("listitem");
  await expect(workspaceEntries).toHaveCount(1);
  await expect(mark(workspaceEntries.nth(0))).toHaveText("Terminal 1");
});

test("the number a Terminal's sends are marked with is the one its tab shows, not the shell's id for it", async ({ page }) => {
  // Another window has started Terminals: the shell's ids for this window's start at 41.
  await openApp(page, "?otherWindowTerminals=40");
  await startTerminals(page, 2);
  await expectTooltip(page, 1, "zsh (Terminal 2)");

  await sendFrom(page, 42, "List pets");

  await expect(mark(statusbar(page))).toHaveText("Terminal 2");
  expect((await mockState(page, "history")).map((e: { origin?: unknown }) => e.origin)).toEqual([{ number: 2, name: null }]);
});

test("a Terminal send of a request marked # @no-log isn't recorded", async ({ page }) => {
  await openApp(page);
  await writeFileText(page, "/demo/api/pets.http", "### Quiet\n# @no-log\nGET {{baseUrl}}/pets\n");
  await startTerminals(page, 1);

  await sendFrom(page, 1, "Quiet");

  await expect(mark(statusbar(page))).toHaveText("Terminal 1");
  expect(await mockState(page, "history")).toEqual([]);
});
