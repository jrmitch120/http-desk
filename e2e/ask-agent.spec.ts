// #367 (ADR-0018): Ask agent, from the response view's menu. A popover shows what the
// agent will be told, an editable ask and the agent it starts; Enter opens a new Terminal
// and has the shell type the Agent command into it with the prompt, which names where to
// look and never holds values. The mock backend records what it was asked to start.
import { expect, test, type Page } from "@playwright/test";
import { dialog, mockState, openApp, openRequest, showSettingsPage, userSends } from "./helpers";
import { input as terminalInput, panel as terminalPanel, tabs as terminalTabs } from "./terminalTabs";
import { agentStarts, ask, askAgent, askAgentAboutResponse, CLAUDE_CHOSEN, hasAgentInstructions, PETS_RESPONSE_500, selectEnvironment, told } from "./askAgent";

/** List pets, sent, with the response the mock gives it (`?status=500`: a 500), in a workspace
 *  with the Agent instructions (without them the prompt starts with them: ask-agent-window.spec.ts). */
async function sent(page: Page, query = ""): Promise<void> {
  await openApp(page, query);
  await hasAgentInstructions(page);
  await openRequest(page, ["api", "pets.http"], "List pets");
  await userSends(page);
  await expect(page.locator(".statusbar")).toContainText(query.includes("status=500") ? "500" : "200");
}

test("Ask agent in the response's menu shows what the agent will be told, an empty ask and the agent it starts", async ({ page }) => {
  await sent(page, CLAUDE_CHOSEN);

  await askAgentAboutResponse(page);

  await expect(told(page)).toHaveText(
    "In HttpDesk, `api/pets.http#List pets` got `200 OK` with environment `local`. Run `httpdesk response 'api/pets.http#List pets'` to see the exchange.",
  );
  await expect(ask(page)).toHaveValue("");
  await expect(ask(page)).toBeFocused();
  await expect(askAgent(page).getByText("Starts: Claude Code")).toBeVisible();
});

test("a response that failed is asked about with the usual question, ready to send or change", async ({ page }) => {
  await sent(page, "?status=500");

  await askAgentAboutResponse(page);

  await expect(told(page)).toHaveText(PETS_RESPONSE_500);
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

  await askAgent(page).getByRole("button", { name: "Ask agent" }).click();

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
  await expect(general.getByTestId("agent-command-line")).toHaveCount(0);
  await choice.click();
  await expect(page.getByRole("listbox", { name: "Agent command" }).getByRole("option")).toHaveText([
    "Claude Codeclaude {prompt}",
    "Codexcodex {prompt}",
    "Gemini CLIgemini -i {prompt}",
    "GitHub Copilot CLIcopilot -i {prompt}",
    "Custom",
  ]);
});

test("Ask agent starts the agent chosen in Settings", async ({ page }) => {
  await sent(page, "?status=500");
  await page.keyboard.press("Meta+,");
  const general = await showSettingsPage(page, "General");
  await general.getByRole("combobox", { name: "Agent command" }).click();
  await page.getByRole("option", { name: "Gemini CLI" }).click();
  await expect(general.getByTestId("agent-command-line")).toHaveText("gemini -i {prompt}");
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("gemini -i {prompt}");
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Settings")).toHaveCount(0);

  await askAgentAboutResponse(page);
  await expect(askAgent(page).getByText("Starts: Gemini CLI")).toBeVisible();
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
  await expect(askAgent(page).getByText("Starts: aider --message {prompt} --yes")).toBeVisible();
  await page.keyboard.press("Enter");

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("aider --message {prompt} --yes");

  // Reopened, Settings still shows it as a command of the user's own.
  await page.keyboard.press("Meta+,");
  await expect(general.getByRole("combobox", { name: "Agent command" })).toHaveText("Custom");
  await expect(general.getByRole("textbox", { name: "Custom Agent command" })).toHaveValue("aider --message {prompt} --yes");
});

test("the response's menu is there once the tab has a response", async ({ page }) => {
  await openApp(page);
  await openRequest(page, ["api", "pets.http"], "List pets");

  await expect(page.getByRole("button", { name: "Response actions" })).toHaveCount(0);
  await userSends(page);
  await expect(page.getByRole("button", { name: "Response actions" })).toBeVisible();
});

test("with no Agent command chosen, the popover asks for one first, and the launch uses and saves the one chosen", async ({ page }) => {
  await sent(page, "?status=500");
  expect((await mockState(page, "settings")).agentCommand).toBeNull();

  await askAgentAboutResponse(page);
  const choice = askAgent(page).getByRole("combobox", { name: "Agent command" });
  await expect(choice).toBeVisible();
  await expect(askAgent(page).getByText(/^Starts:/)).toHaveCount(0);
  await choice.click();
  await page.getByRole("option", { name: "Codex" }).click();
  await expect(askAgent(page).getByTestId("agent-command-line")).toHaveText("codex {prompt}");
  // Nothing is saved until the user asks.
  expect((await mockState(page, "settings")).agentCommand).toBeNull();
  await askAgent(page).getByRole("button", { name: "Ask agent" }).click();

  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("codex {prompt}");
  await expect.poll(async () => (await mockState(page, "settings")).agentCommand).toBe("codex {prompt}");
});

test("once an agent is chosen, the next Ask agent goes straight to the usual popover", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);
  await page.keyboard.press("Enter");
  await expect(terminalTabs(page)).toHaveCount(1);
  expect((await agentStarts(page))[0].command).toBe("claude {prompt}");

  await askAgentAboutResponse(page);

  await expect(askAgent(page).getByRole("combobox", { name: "Agent command" })).toHaveCount(0);
  await expect(askAgent(page).getByText("Starts: Claude Code")).toBeVisible();
  await expect(ask(page)).toBeFocused();
});

test("cancelling the choice of agent starts nothing and saves nothing", async ({ page }) => {
  await sent(page, "?status=500");
  await askAgentAboutResponse(page);
  await askAgent(page).getByRole("combobox", { name: "Agent command" }).click();
  await page.getByRole("option", { name: "Gemini CLI" }).click();

  await askAgent(page).getByRole("button", { name: "Cancel" }).click();

  await expect(askAgent(page)).toHaveCount(0);
  expect(await agentStarts(page)).toEqual([]);
  expect(await mockState(page, "terminals")).toEqual([]);
  expect((await mockState(page, "settings")).agentCommand).toBeNull();
  // The next Ask agent asks again.
  await askAgentAboutResponse(page);
  await expect(askAgent(page).getByRole("combobox", { name: "Agent command" })).toBeVisible();
});

test("\"Starts: …\" opens Settings → General at the Agent command", async ({ page }) => {
  await sent(page, CLAUDE_CHOSEN);
  await askAgentAboutResponse(page);

  await askAgent(page).getByRole("button", { name: "Starts: Claude Code" }).click();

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

  await expect(told(page)).toHaveText(
    "In HttpDesk, `samples/jetbrains.http#Get request with a header` got `500 Internal Server Error` with no environment. Run `httpdesk response 'samples/jetbrains.http#Get request with a header'` to see the exchange.",
  );
});

test("a response is asked about with the environment it was sent with, after another is selected", async ({ page }) => {
  await sent(page, "?status=500");
  await selectEnvironment(page, "staging");

  await askAgentAboutResponse(page);

  await expect(told(page)).toHaveText(PETS_RESPONSE_500);
});
