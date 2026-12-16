// File → Add Agent Instructions… (#362, ADR-0017): a dialog lists every file the
// shell's plan creates or changes in the workspace folder, with the text it adds,
// before anything is written. Write N files writes that plan; Cancel writes nothing. The
// mock answers with a plan (`agentInstructionsPlan`) and records what was written.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dialog, dialogSettled, menuClick, menuItem, mockState, openApp } from "./helpers";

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

test("the dialog says what the instructions are for, lists each file of the plan with the text it adds, and then says Gemini needs configuring", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");

  const form = dialog(page, "Add Agent Instructions");
  const files = form.getByRole("list", { name: "Files" }).getByRole("listitem");
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toHaveText(/^AGENTS\.md · Added at the end/);
  await expect(files.nth(0).locator("pre")).toHaveText(BLOCK.trimEnd());
  await expect(files.nth(1)).toHaveText(/^CLAUDE\.md · New file/);
  await expect(files.nth(1).locator("pre")).toHaveText("@AGENTS.md");
  await expect(form).toContainText("Teaches AI coding agents (Claude Code, Codex, Cursor and others) to work with HttpDesk in this folder");
  // The Gemini caveat is a footnote to the files, under them.
  const gemini = form.getByText("Gemini CLI reads AGENTS.md only if");
  await expect(gemini).toContainText("context.fileName");
  expect((await box(gemini)).y).toBeGreaterThan((await box(files.nth(1))).y);
});

// The text is the file's, character for character: JetBrains Mono's ligatures would
// draw the block's `<!--` and `-->` as arrows.
test("the files' texts are drawn without ligatures", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");
  const pre = dialog(page, "Add Agent Instructions").locator("pre").first();
  const style = await pre.evaluate((el) => {
    const s = getComputedStyle(el);
    return { ligatures: s.fontVariantLigatures, features: s.fontFeatureSettings };
  });
  expect(style.ligatures).toBe("none");
  expect(style.features).toMatch(/"calt" 0/);
});

test("a file whose older block is replaced says so", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [{ ...PLAN.files[0], change: "replace" }] });
  await menuClick(page, "add-agent-instructions");
  const file = dialog(page, "Add Agent Instructions").getByRole("list", { name: "Files" }).getByRole("listitem");
  await expect(file).toHaveText(/^AGENTS\.md · Replaces the HttpDesk block/);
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

test("Write 2 files writes the plan the dialog showed", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");
  await expect(form.getByRole("listitem")).toHaveCount(2);

  await form.getByRole("button", { name: "Write 2 files", exact: true }).click();
  await expect(form).toBeHidden();
  expect(await mockState(page, "agentInstructionsAdded")).toEqual([PLAN]);
  await expect(page.locator(".toast")).toContainText("Agent instructions added");
});

test("the success message's Open AGENTS.md opens the file it wrote in the default app", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await menuClick(page, "add-agent-instructions");
  await dialog(page, "Add Agent Instructions").getByRole("button", { name: "Write 2 files", exact: true }).click();

  const toast = page.locator(".toast").filter({ hasText: "Agent instructions added" });
  await toast.getByRole("button", { name: "Open AGENTS.md" }).click();
  expect(await mockState(page, "openedInDefaultApp")).toEqual(["/demo/AGENTS.md"]);
  await expect(toast).toBeHidden();
});

test("with AGENTS.md already holding the block, the success message has nothing to open", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [PLAN.files[1]] });
  await menuClick(page, "add-agent-instructions");
  await dialog(page, "Add Agent Instructions").getByRole("button", { name: "Write 1 file", exact: true }).click();

  const toast = page.locator(".toast").filter({ hasText: "Agent instructions added" });
  await expect(toast).toBeVisible();
  await expect(toast.getByRole("button", { name: "Open AGENTS.md" })).toHaveCount(0);
});

test("a write that fails is said in the dialog, which stays open", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => ((window as unknown as { __mock: { agentInstructionsFail: string } }).__mock.agentInstructionsFail = "Could not write /demo/CLAUDE.md: it is read-only"));
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");

  await form.getByRole("button", { name: "Write 2 files", exact: true }).click();
  await expect(form.getByRole("alert")).toHaveText("Could not write /demo/CLAUDE.md: it is read-only");
});

test("with the instructions already there, there is nothing to add", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [] });
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");

  await expect(form).toContainText("already has the Agent instructions");
  await expect(form.getByRole("button", { name: "Nothing to change", exact: true })).toBeDisabled();
  await expect(form.getByText("Gemini CLI reads")).toBeHidden();
});

test("with one file to write, the button says so", async ({ page }) => {
  await openApp(page);
  await setPlan(page, { files: [PLAN.files[0]] });
  await menuClick(page, "add-agent-instructions");
  await expect(dialog(page, "Add Agent Instructions").getByRole("button", { name: "Write 1 file", exact: true })).toBeEnabled();
});

const box = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error("not on screen");
  return b;
};

test("while the files are read, the button says so, and what arrives grows the dialog downward, moving nothing above it", async ({ page }) => {
  await openApp(page);
  await setPlan(page, PLAN);
  await page.evaluate(() => (window as unknown as { __mock: { holdAgentInstructionsPlan: () => void } }).__mock.holdAgentInstructionsPlan());
  await menuClick(page, "add-agent-instructions");
  const form = dialog(page, "Add Agent Instructions");
  const intro = form.getByText("Teaches AI coding agents");
  await expect(form.getByRole("button", { name: "Reading the files…" })).toBeDisabled();
  // The Gemini caveat is about the files: it comes with them.
  await expect(form.getByText("Gemini CLI reads")).toBeHidden();
  await dialogSettled(form);
  const [before, note] = [await box(form), await box(intro)];
  const button = await box(form.getByRole("button", { name: "Reading the files…" }));

  await page.evaluate(() => (window as unknown as { __mock: { releaseAgentInstructionsPlan: () => void } }).__mock.releaseAgentInstructionsPlan());
  await expect(form.getByRole("listitem")).toHaveCount(2);
  await expect(form.getByRole("button", { name: "Write 2 files", exact: true })).toBeEnabled();
  // The button keeps its size whichever label it shows (it moves down with the dialog's growth).
  const added = await box(form.getByRole("button", { name: "Write 2 files", exact: true }));
  expect([added.width, added.height]).toEqual([button.width, button.height]);

  const after = await box(form);
  expect(after.y).toBe(before.y);
  expect(after.height).toBeGreaterThan(before.height);
  expect(await box(intro)).toEqual(note);

  // A write that fails says so below the files: nothing above it moves either.
  await page.evaluate(() => ((window as unknown as { __mock: { agentInstructionsFail: string } }).__mock.agentInstructionsFail = "Could not write /demo/AGENTS.md"));
  const files = await box(form.getByRole("list", { name: "Files" }));
  await form.getByRole("button", { name: "Write 2 files", exact: true }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  expect((await box(form)).y).toBe(before.y);
  expect(await box(intro)).toEqual(note);
  expect(await box(form.getByRole("list", { name: "Files" }))).toEqual(files);
});

test("the menu command is in File, and disabled with no workspace open", async ({ page }) => {
  await openApp(page);
  expect(await menuItem(page, "add-agent-instructions")).toMatchObject({ label: "Add Agent Instructions…", enabled: true });

  await page.goto("/?platform=mac&gone=/demo");
  await expect(page.getByRole("button", { name: "Open Folder" }).first()).toBeVisible();
  await expect.poll(() => menuItem(page, "add-agent-instructions")).toMatchObject({ enabled: false });
});
