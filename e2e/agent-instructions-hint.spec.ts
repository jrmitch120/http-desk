// The Terminal panel's one-time hint (#364): the first time a Terminal starts in a
// workspace whose AGENTS.md doesn't hold the Agent instructions block, the panel says
// agents there don't know about `httpdesk` yet, with a button that opens the Add Agent
// Instructions dialog (#362) and one that dismisses it for good in that workspace.
// The mock's plan (`agentInstructionsPlan`) stands for the workspace folder's files:
// by default it has no AGENTS.md, so the block isn't there.
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, mockState, openApp, treeItem } from "./helpers";

const panel = (page: Page) => page.getByRole("region", { name: "Terminal" });
const hint = (page: Page) => panel(page).getByRole("status").filter({ hasText: "know about httpdesk" });
const terminalCount = (page: Page) => page.evaluate(() => (window as unknown as { __mock: { terminals: unknown[] } }).__mock.terminals.length);

async function setPlan(page: Page, plan: unknown) {
  await page.evaluate((p) => ((window as unknown as { __mock: { agentInstructionsPlan: unknown } }).__mock.agentInstructionsPlan = p), plan);
}

/** Shows the Terminal panel, which starts the workspace's first Terminal. */
async function startTerminal(page: Page) {
  await page.keyboard.press("Control+`");
  await expect.poll(() => terminalCount(page)).toBe(1);
}

test("the first Terminal in a workspace without the block shows the hint, and its button opens the Add Agent Instructions dialog", async ({ page }) => {
  await openApp(page);
  await startTerminal(page);

  await expect(hint(page)).toContainText("Agents in this workspace don't know about httpdesk yet");
  await hint(page).getByRole("button", { name: "Add Agent Instructions…" }).click();

  const form = dialog(page, "Add Agent Instructions");
  await expect(form.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveCount(2);
});

test("dismissed, the hint doesn't show again in that workspace, after a restart too, and still shows in another", async ({ page }) => {
  await openApp(page, "?roots=/work/shop&recent=/work/shop");
  await startTerminal(page);
  await hint(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(hint(page)).toBeHidden();
  await expect.poll(async () => (await mockState(page, "settings")).agentHintDismissed).toEqual(["/demo"]);

  await menuClick(page, "new-terminal");
  await expect(panel(page)).toBeVisible();
  await expect(hint(page)).toBeHidden();

  await page.reload();
  await expect(treeItem(page, "api")).toBeVisible();
  await startTerminal(page);
  await expect(panel(page)).toBeVisible();
  // Dismissed: the workspace's files aren't even asked about.
  expect(await mockState(page, "agentInstructionsPlanned")).toBe(0);
  await expect(hint(page)).toBeHidden();

  await menuClick(page, "open-recent:/work/shop");
  await expect.poll(() => mockState(page, "settings").then((s) => s.recentWorkspaces[0])).toBe("/work/shop");
  await startTerminal(page);
  await expect(hint(page)).toBeVisible();
});

test("the hint doesn't show when the workspace's AGENTS.md holds the block", async ({ page }) => {
  await openApp(page);
  // Only the CLAUDE.md import is missing: AGENTS.md has the block.
  await setPlan(page, { files: [{ path: "/demo/CLAUDE.md", change: "create", text: "@AGENTS.md\n" }] });
  await startTerminal(page);

  await expect.poll(() => mockState(page, "agentInstructionsPlanned")).toBe(1);
  await expect(panel(page)).toBeVisible();
  await expect(hint(page)).toBeHidden();
});

test("the hint doesn't show when AGENTS.md holds an older block", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [{ path: "/demo/AGENTS.md", change: "replace", text: "<!-- httpdesk -->\nnew\n<!-- /httpdesk -->\n" }] });
  await startTerminal(page);

  await expect.poll(() => mockState(page, "agentInstructionsPlanned")).toBe(1);
  await expect(panel(page)).toBeVisible();
  await expect(hint(page)).toBeHidden();
});

test("once the user has added the instructions, the hint goes and doesn't come back", async ({ page }) => {
  await openApp(page);
  await startTerminal(page);
  await hint(page).getByRole("button", { name: "Add Agent Instructions…" }).click();
  const form = dialog(page, "Add Agent Instructions");
  await form.getByRole("button", { name: /^Write \d+ files?$/ }).click();
  await expect(form).toBeHidden();

  await expect(hint(page)).toBeHidden();
  await menuClick(page, "new-terminal");
  await expect(hint(page)).toBeHidden();
});

test("the hint isn't dismissed by closing the dialog its button opened", async ({ page }) => {
  await openApp(page);
  await startTerminal(page);
  await hint(page).getByRole("button", { name: "Add Agent Instructions…" }).click();
  await dialog(page, "Add Agent Instructions").getByRole("button", { name: "Cancel" }).click();

  await expect(hint(page)).toBeVisible();
  expect((await mockState(page, "settings")).agentHintDismissed ?? []).toEqual([]);
});

test("the hint floats over the Terminal: coming and going, it moves nothing", async ({ page }) => {
  await openApp(page);
  await startTerminal(page);
  const terminal = panel(page).locator(".terminal-emulator");
  await expect(hint(page)).toBeVisible();
  const shown = await terminal.boundingBox();

  await hint(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(hint(page)).toBeHidden();

  expect(await terminal.boundingBox()).toEqual(shown);
});
