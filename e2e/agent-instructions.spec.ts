// File → Add Agent Instructions… (#362, ADR-0017): a dialog lists every file the
// shell's plan creates or changes in the workspace folder, with the text it adds,
// before anything is written. Add writes that plan; Cancel writes nothing. The
// mock answers with a plan (`agentInstructionsPlan`) and records what was written.
import { expect, test, type Page } from "@playwright/test";
import { dialog, menuClick, menuItem, mockState, openApp } from "./helpers";

const BLOCK =
  "<!-- httpdesk -->\nThis folder is an HttpDesk collection. Before editing `.http`, `.rest` or `http-client*.env.json` files, run `httpdesk guide` and follow it; run `httpdesk check` before you finish. `httpdesk` is on PATH in HttpDesk's Terminals; elsewhere, ask the user where HttpDesk's `httpdesk` program is.\n<!-- /httpdesk -->\n";

const PLAN = {
  files: [
    { path: "/demo/AGENTS.md", change: "add", text: BLOCK },
    { path: "/demo/CLAUDE.md", change: "create", text: "@AGENTS.md\n" },
  ],
};

async function setPlan(page: Page, plan: unknown) {
  await page.evaluate((p) => ((window as unknown as { __mock: { agentInstructionsPlan: unknown } }).__mock.agentInstructionsPlan = p), plan);
}

test("the dialog lists each file of the plan with the text it adds, and says Gemini needs configuring", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");

  const form = dialog(page, "Add Agent Instructions");
  const files = form.getByRole("list", { name: "Files" }).getByRole("listitem");
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toContainText("AGENTS.md Added at the end:");
  await expect(files.nth(0).locator("pre")).toHaveText(BLOCK.trimEnd());
  await expect(files.nth(1)).toContainText("CLAUDE.md Created, holding:");
  await expect(files.nth(1).locator("pre")).toHaveText("@AGENTS.md");
  await expect(form).toContainText("Gemini CLI reads AGENTS.md only when context.fileName is set");
});

test("Cancel writes nothing", async ({ page }) => {
  await openApp(page);
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");
  await expect(form.getByRole("listitem")).toHaveCount(2);

  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  expect(await mockState(page, "agentInstructionsAdded")).toEqual([]);
});

test("Add writes the plan the dialog showed", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");
  await expect(form.getByRole("listitem")).toHaveCount(2);

  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form).toBeHidden();
  expect(await mockState(page, "agentInstructionsAdded")).toEqual([PLAN]);
  await expect(page.locator(".toast")).toContainText("Agent instructions added");
});

test("a write that fails is said in the dialog, which stays open", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => ((window as unknown as { __mock: { agentInstructionsFail: string } }).__mock.agentInstructionsFail = "Could not write /demo/CLAUDE.md: it is read-only"));
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");

  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("Could not write /demo/CLAUDE.md: it is read-only");
});

test("with the instructions already there, there is nothing to add", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [] });
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");

  await expect(form).toContainText("already has the Agent instructions");
  await expect(form.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
});

test("the menu command is in File, and disabled with no workspace open", async ({ page }) => {
  await openApp(page);
  expect(await menuItem(page, "add-agent-instructions")).toMatchObject({ label: "Add Agent Instructions…", enabled: true });

  await page.goto("/?platform=mac&gone=/demo");
  await expect(page.getByRole("button", { name: "Open Folder" }).first()).toBeVisible();
  await expect.poll(() => menuItem(page, "add-agent-instructions")).toMatchObject({ enabled: false });
});
