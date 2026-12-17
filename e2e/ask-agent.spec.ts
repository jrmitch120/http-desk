// #367 (ADR-0018): Ask agent, from the response view. A popover shows what it's about, an
// editable ask, what the agent is told (on request) and, on its button, the agent it starts; Enter opens a new Terminal
// and has the shell type the Agent command into it with the prompt, which names where to
// look and never holds values. The mock backend records what it was asked to start.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, openRequest, showSettingsPage, userSends } from "./helpers";
import { input as terminalInput, panel as terminalPanel, tabs as terminalTabs } from "./terminalTabs";
import { agentStarts, ask, askAgent, askAgentAboutResponse, askAgentButton, CLAUDE_CHOSEN, hasAgentInstructions, pickInAgentMenu, PETS_RESPONSE_500, selectEnvironment, startButton, told } from "./askAgent";

/** List pets, sent, with the response the mock gives it (`?status=500`: a 500), in a workspace
 *  with the Agent instructions (without them the prompt starts with them: ask-agent-window.spec.ts). */
async function sent(page: Page, query = ""): Promise<void> {
  await openApp(page, query);
  await hasAgentInstructions(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText(query.includes("status=500") ? "500" : "200");
}

test("Ask agent on a response shows what it's about, an empty ask, the agent it starts and, on request, what the agent is told", async ({ page }) => {
  await sent(page, CLAUDE_CHOSEN);

  await askAgentAboutResponse(page);

  // The request's name as the title; its file and environment under it.
  await expect(askAgent(page).getByRole("heading")).toHaveText("List pets pets.http · local");
  await expect(startButton(page)).toHaveAccessibleName("Ask Claude Code");
  // What it's told is folded away until asked for.
  await expect(askAgent(page).getByRole("group", { name: "What the agent is told" })).toHaveCount(0);

  await expect(await told(page)).toHaveText(
    "In HttpDesk, `api/pets.http#List pets` got `200 OK` with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.",
  );
  await expect(ask(page)).toHaveValue("");
  // Showing it leaves focus in the ask, so Enter still starts the agent.
  await expect(ask(page)).toBeFocused();
});

test("a response that failed is asked about with the usual question, ready to send or change", async ({ page }) => {
  await sent(page, "?status=500");

  await askAgentAboutResponse(page);

  await expect(await told(page)).toHaveText(PETS_RESPONSE_500);
  await expect(ask(page)).toHaveValue("Find out why and suggest a fix.");
});

test("Escape starts nothing", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);

  await page.keyboard.press("Escape");

  await expect(askAgent(page)).toHaveCount(0);
  expect(await agentStarts(page)).toEqual([]);
  expect(await mockState(page, "terminals")).toEqual([]);
  await expect(terminalPanel(page)).toHaveCount(0);
});

test("Enter opens a new Terminal, focused, and has the Agent command typed into it with the prompt", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);

  await page.keyboard.press("Enter");

  await expect(askAgent(page)).toHaveCount(0);
  await expect(terminalTabs(page)).toHaveCount(1);
  await expect(terminalInput(page)).toBeFocused();
  expect(await agentStarts(page)).toEqual([{ cwd: "/demo", command: "claude {prompt}", prompt: `${PETS_RESPONSE_500} Find out why and suggest a fix.` }]);
  // The Terminal is an ordinary one, with no Terminal name: its tab says what runs in it.
  await expect(terminalTabs(page)).toHaveText(["zsh"]);
});

test("the prompt carries the user's own ask, and nothing of the response but its status line", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);

  await ask(page).fill("  Why is `owner` null?  ");
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  const [{ prompt }] = await agentStarts(page);
  expect(prompt).toBe(`${PETS_RESPONSE_500} Why is \`owner\` null?`);
  // Not the resolved URL, a header value, a variable's value or the body.
  for (const value of ["127.0.0.1", "8765", "dev-token-123", "application/json", "Rex"]) expect(prompt).not.toContain(value);
});

test("with no ask, the prompt is what the agent is told and nothing more", async ({ page }) => {
  await sent(page);
  await askAgentAboutResponse(page);

  await startButton(page).click();

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].prompt).toBe(
    "In HttpDesk, `api/pets.http#List pets` got `200 OK` with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.",
  );
});

test("each Ask agent opens a Terminal of its own, beside the ones already open", async ({ page }) => {
  await sent(page, "?status=500");
  await page.keyboard.press("Control+`");
  await expect(terminalTabs(page)).toHaveCount(1);

  for (const count of [2, 3]) {
    await askAgentAboutResponse(page);
    await page.keyboard.press("Enter");
    await expect(terminalTabs(page)).toHaveCount(count);
    await expect(terminalTabs(page).nth(count - 1)).toHaveAttribute("aria-selected", "true");
    await expect(terminalInput(page)).toBeFocused();
  }
  expect(await agentStarts(page)).toHaveLength(2);
});

test("Settings → General offers the four agents with their command lines, and a command of the user's own", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Meta+,");
  const general = await showSettingsPage(page, "General");

  // None is chosen until the user picks one, here or at the first Ask agent.
  const choice = general.getByRole("combobox", { name: "Agent command" });
  await expect(choice).toHaveText("Choose…");
  await choice.click();
  await expect(page.getByRole("listbox", { name: "Agent command" }).getByRole("option")).toHaveText([
    "Claude Codeclaude",
    "Codexcodex",
    "Gemini CLIgemini",
    "GitHub Copilot CLIcopilot",
    "Custom",
  ]);
});

test("Ask agent starts the agent chosen in Settings", async ({ page }) => {
  await sent(page, "?status=500");
  await page.keyboard.press("Meta+,");
  const general = await showSettingsPage(page, "General");
  await general.getByRole("combobox", { name: "Agent command" }).click();
  await page.getByRole("option", { name: "Gemini CLI" }).click();
  await expect(general.getByRole("combobox", { name: "Agent command" })).toHaveText("Gemini CLI");
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("gemini -i {prompt}");
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Settings")).toHaveCount(0);

  await askAgentAboutResponse(page);
  await expect(startButton(page)).toHaveAccessibleName("Ask Gemini CLI");
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("gemini -i {prompt}");
});

test("a Custom Agent command is typed as the user wrote it", async ({ page }) => {
  await sent(page, `${CLAUDE_CHOSEN}&status=500`);
  await page.keyboard.press("Meta+,");
  const general = await showSettingsPage(page, "General");
  await general.getByRole("combobox", { name: "Agent command" }).click();
  await page.getByRole("option", { name: "Custom" }).click();
  const custom = general.getByRole("textbox", { name: "Custom Agent command" });
  // It starts from the command line that was chosen, to change.
  await expect(custom).toHaveValue("claude {prompt}");
  await custom.fill("aider --message {prompt} --yes");
  await custom.blur();
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("aider --message {prompt} --yes");
  await page.keyboard.press("Escape");

  await askAgentAboutResponse(page);
  await expect(startButton(page)).toHaveAccessibleName("Ask agent");
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("aider --message {prompt} --yes");

  // Reopened, Settings still shows it as a command of the user's own.
  await page.keyboard.press("Meta+,");
  await expect(general.getByRole("combobox", { name: "Agent command" })).toHaveText("Custom");
  await expect(general.getByRole("textbox", { name: "Custom Agent command" })).toHaveValue("aider --message {prompt} --yes");
});

test("the response's Ask agent button is there once the tab has a response", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");

  await expect(askAgentButton(page)).toHaveCount(0);
  await userSends(page);
  await expect(askAgentButton(page)).toBeVisible();
});

test("with no Agent command chosen, the popover starts Claude Code; another picked with ▾ is used and saved on launch", async ({ page }) => {
  await sent(page, "?status=500");
  expect((await mockState(page, "settings")).agentCommand).toBeNull();

  await askAgentAboutResponse(page);
  await expect(startButton(page)).toHaveAccessibleName("Ask Claude Code");
  await pickInAgentMenu(page, "Codex");
  await expect(startButton(page)).toHaveAccessibleName("Ask Codex");
  // Nothing is saved until the user asks.
  expect((await mockState(page, "settings")).agentCommand).toBeNull();
  await expect(ask(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("codex {prompt}");
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("codex {prompt}");
  // The next Ask agent starts it again.
  await askAgentAboutResponse(page);
  await expect(startButton(page)).toHaveAccessibleName("Ask Codex");
});

test("the ▾ menu lists the four agents with their commands, ticks the one in use, and offers Custom… and the setting", async ({ page }) => {
  await sent(page, CLAUDE_CHOSEN);
  await askAgentAboutResponse(page);

  await askAgent(page).getByRole("button", { name: "Choose the agent" }).click();

  const menu = page.getByRole("menu", { name: "Agent" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Claude Code claude", "Codex codex", "Gemini CLI gemini", "GitHub Copilot CLI copilot", "Custom…"]);
  await expect(menu.getByRole("menuitemradio", { name: "Claude Code" })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitem", { name: "Agent settings…" })).toBeVisible();
});

test("Custom… in the popover starts a command of the user's own, and saves it", async ({ page }) => {
  await sent(page, `${CLAUDE_CHOSEN}&status=500`);
  await askAgentAboutResponse(page);

  await pickInAgentMenu(page, "Custom…");
  const custom = askAgent(page).getByRole("textbox", { name: "Custom Agent command" });
  await expect(custom).toBeFocused();
  await expect(custom).toHaveValue("claude {prompt}");
  await custom.fill("aider --message {prompt} --yes");
  await expect(startButton(page)).toHaveAccessibleName("Ask agent");
  await custom.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("aider --message {prompt} --yes");
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("aider --message {prompt} --yes");
});

test("cancelling after picking another agent starts nothing and saves nothing", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);
  await pickInAgentMenu(page, "Gemini CLI");

  await askAgent(page).getByRole("button", { name: "Cancel" }).click();

  await expect(askAgent(page)).toHaveCount(0);
  expect(await agentStarts(page)).toEqual([]);
  expect(await mockState(page, "terminals")).toEqual([]);
  expect((await mockState(page, "settings")).agentCommand).toBeNull();
  await askAgentAboutResponse(page);
  await expect(startButton(page)).toHaveAccessibleName("Ask Claude Code");
});

test("Agent settings… in the ▾ menu opens Settings → General at the Agent command", async ({ page }) => {
  await sent(page, CLAUDE_CHOSEN);
  await askAgentAboutResponse(page);

  await pickInAgentMenu(page, "Agent settings…");

  await expect(askAgent(page)).toHaveCount(0);
  await expect(dialog(page, "Settings").getByRole("tab", { name: "General", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(dialog(page, "Settings").getByRole("combobox", { name: "Agent command" })).toBeFocused();
  expect(await agentStarts(page)).toEqual([]);
});

test("a response is asked about with the environment it was sent with: none where the folder doesn't define the selected one", async ({ page }) => {
  // `?folderEnvs=1`: only api/ defines qa; samples/ gets the root's local and staging.
  await openApp(page, "?folderEnvs=1&status=500");
  await hasAgentInstructions(page);
  await openRequest(page, ["samples", "jetbrains.http"], "Get request with a header");
  await selectEnvironment(page, "qa");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText("500");

  await askAgentAboutResponse(page);

  await expect(await told(page)).toHaveText(
    "In HttpDesk, `samples/jetbrains.http#Get request with a header` got `500 Internal Server Error` with no environment. Run `httpdesk response 'samples/jetbrains.http#Get request with a header'` to see the exchange.",
  );
});

test("a response is asked about with the environment it was sent with, after another is selected", async ({ page }) => {
  await sent(page, "?status=500");
  await selectEnvironment(page, "staging");

  await askAgentAboutResponse(page);

  await expect(await told(page)).toHaveText(PETS_RESPONSE_500);
});
